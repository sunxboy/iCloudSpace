package installationresources_test

// Characterization tests for ValidateResources / Certificate, written
// before Cycle 3 extracts the web-asset loader out of httpapi into a
// lower package. They lock the accept/reject set as it stands; nothing
// here prescribes new behaviour. Hermetic: temp dirs + a generated
// self-signed certificate, no network, no database.

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"math/big"
	"os"
	"path/filepath"
	"testing"
	"time"

	"icloudspace/internal/installation"
	"icloudspace/internal/installationresources"
)

const testHost = "example.test"

func writeFile(t *testing.T, path, contents string, perm os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(contents), perm); err != nil {
		t.Fatal(err)
	}
}

func page(script string) string {
	return "<!doctype html><html><head><title>x</title>" +
		`<script src="./assets/` + script + `"></script></head><body></body></html>`
}

// fixture builds a valid web root + certificate and returns the
// process/settings pair ValidateResources accepts.
func fixture(t *testing.T) (installation.Process, installation.Settings, string) {
	t.Helper()
	dir := t.TempDir()
	web := filepath.Join(dir, "web")
	writeFile(t, filepath.Join(web, "index.html"), page("app.js"), 0o644)
	writeFile(t, filepath.Join(web, "viewer.html"), page("viewer.js"), 0o644)
	writeFile(t, filepath.Join(web, "docs.html"), page("docs.js"), 0o644)
	for _, asset := range []string{"app.js", "viewer.js", "docs.js"} {
		writeFile(t, filepath.Join(web, "assets", asset), "console.log(1)\n", 0o644)
	}

	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: testHost},
		DNSNames:     []string{testHost},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	certPath := filepath.Join(dir, "cert.pem")
	keyPath := filepath.Join(dir, "key.pem")
	writeFile(t, certPath, string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})), 0o644)
	writeFile(t, keyPath, string(pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})), 0o600)

	process := installation.Process{
		InstallationID: "install-1",
		WebDirectory:   web,
		MaximumSources: 10,
	}
	settings := installation.Settings{
		ID:              "install-1",
		ManagementPath:  "/admin",
		Revision:        1,
		HTTPAddress:     "127.0.0.1:8080",
		IMAPSAddress:    "127.0.0.1:1993",
		PublicHost:      testHost,
		TLSCertificate:  certPath,
		TLSPrivateKey:   keyPath,
		SyncConcurrency: 4,
	}
	return process, settings, web
}

func TestValidateResourcesAcceptsValidInstallation(t *testing.T) {
	process, settings, _ := fixture(t)
	if err := installationresources.ValidateResources(process, settings); err != nil {
		t.Fatalf("valid resources rejected: %v", err)
	}
}

func TestCertificateReturnsLeafForPublicHost(t *testing.T) {
	_, settings, _ := fixture(t)
	pair, err := installationresources.Certificate(settings)
	if err != nil {
		t.Fatalf("certificate rejected: %v", err)
	}
	if pair.Leaf == nil || pair.Leaf.VerifyHostname(testHost) != nil {
		t.Fatalf("leaf does not verify for %s: %+v", testHost, pair.Leaf)
	}
}

func TestValidateResourcesRejects(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(t *testing.T, process *installation.Process, settings *installation.Settings, web string)
	}{
		{"missing viewer page", func(t *testing.T, _ *installation.Process, _ *installation.Settings, web string) {
			if err := os.Remove(filepath.Join(web, "viewer.html")); err != nil {
				t.Fatal(err)
			}
		}},
		{"missing docs page", func(t *testing.T, _ *installation.Process, _ *installation.Settings, web string) {
			if err := os.Remove(filepath.Join(web, "docs.html")); err != nil {
				t.Fatal(err)
			}
		}},
		{"missing management page", func(t *testing.T, _ *installation.Process, _ *installation.Settings, web string) {
			if err := os.Remove(filepath.Join(web, "index.html")); err != nil {
				t.Fatal(err)
			}
		}},
		{"referenced asset missing", func(t *testing.T, _ *installation.Process, _ *installation.Settings, web string) {
			if err := os.Remove(filepath.Join(web, "assets", "app.js")); err != nil {
				t.Fatal(err)
			}
		}},
		{"referenced asset empty", func(t *testing.T, _ *installation.Process, _ *installation.Settings, web string) {
			writeFile(t, filepath.Join(web, "assets", "viewer.js"), "", 0o644)
		}},
		{"base marker in management page", func(t *testing.T, _ *installation.Process, _ *installation.Settings, web string) {
			writeFile(t, filepath.Join(web, "index.html"),
				`<!doctype html><html><head><base href="/admin/"><script src="./assets/app.js"></script></head></html>`, 0o644)
		}},
		{"runtime marker in viewer page", func(t *testing.T, _ *installation.Process, _ *installation.Settings, web string) {
			writeFile(t, filepath.Join(web, "viewer.html"),
				`<!doctype html><html><head><script id="space-runtime"></script><script src="./assets/viewer.js"></script></head></html>`, 0o644)
		}},
		{"no script in docs page", func(t *testing.T, _ *installation.Process, _ *installation.Settings, web string) {
			writeFile(t, filepath.Join(web, "docs.html"),
				`<!doctype html><html><head><title>x</title></head><body></body></html>`, 0o644)
		}},
		{"absolute asset reference", func(t *testing.T, _ *installation.Process, _ *installation.Settings, web string) {
			writeFile(t, filepath.Join(web, "index.html"),
				`<!doctype html><html><head><script src="https://example.test/app.js"></script></head></html>`, 0o644)
		}},
		{"installation id mismatch", func(_ *testing.T, process *installation.Process, _ *installation.Settings, _ string) {
			process.InstallationID = "install-2"
		}},
		{"certificate for another host", func(_ *testing.T, _ *installation.Process, settings *installation.Settings, _ string) {
			settings.PublicHost = "other.test"
		}},
		{"reserved management path viewer", func(_ *testing.T, _ *installation.Process, settings *installation.Settings, _ string) {
			settings.ManagementPath = "/viewer"
		}},
		{"reserved management path api", func(_ *testing.T, _ *installation.Process, settings *installation.Settings, _ string) {
			settings.ManagementPath = "/api"
		}},
		{"web directory missing", func(_ *testing.T, process *installation.Process, _ *installation.Settings, _ string) {
			process.WebDirectory = filepath.Join(process.WebDirectory, "nope")
		}},
		{"maximum sources zero", func(_ *testing.T, process *installation.Process, _ *installation.Settings, _ string) {
			process.MaximumSources = 0
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			process, settings, web := fixture(t)
			tc.mutate(t, &process, &settings, web)
			err := installationresources.ValidateResources(process, settings)
			if !errors.Is(err, installationresources.ErrResources) {
				t.Fatalf("want ErrResources, got %v", err)
			}
		})
	}
}
