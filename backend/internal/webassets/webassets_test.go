package webassets

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func write(t *testing.T, dir, name, contents string) {
	t.Helper()
	path := filepath.Join(dir, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
		t.Fatal(err)
	}
}

// root builds a web root whose three entries each reference one asset.
func root(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	write(t, dir, "index.html", `<!doctype html><html><head><title>m</title><script src="./assets/app.js"></script></head><body></body></html>`)
	write(t, dir, "viewer.html", `<!doctype html><html><head><script src="./assets/viewer.js"></script></head></html>`)
	write(t, dir, "docs.html", `<!doctype html><html><head><script src="./assets/docs.js"></script></head></html>`)
	for _, asset := range []string{"app.js", "viewer.js", "docs.js"} {
		write(t, dir, "assets/"+asset, "console.log(1)\n")
	}
	return dir
}

func TestValidEntry(t *testing.T) {
	valid := []string{"/admin", "/a", "/manage/users-2_x.y", "/apiary", "/oauthx", "/viewerx", "/docsx", "/docs/guide", "/healthz/status", "/openapi.json/v2"}
	for _, entry := range valid {
		if !ValidEntry(entry) {
			t.Errorf("ValidEntry(%q) = false, want true", entry)
		}
	}
	invalid := []string{
		"", "/", "admin", "/admin/", "//admin", "/a//b", "/a/./b", "/a/../b", "/.", "/..",
		"/admin?x", "/admin#x", "/admin%20", "/{admin}", `/ad\min`, "/ad min", "/ad\tmin", "/ad\rmin", "/ad\nmin", "/ad\x00min",
		"/api", "/api/users", "/healthz", "/docs", "/openapi.json", "/oauth", "/oauth/callback", "/viewer", "/viewer/share",
	}
	for _, entry := range invalid {
		if ValidEntry(entry) {
			t.Errorf("ValidEntry(%q) = true, want false", entry)
		}
	}
}

func TestValidateAndOpenEntries(t *testing.T) {
	dir := root(t)
	if err := Validate(dir, "/admin"); err != nil {
		t.Fatalf("Validate valid root: %v", err)
	}
	if err := Validate(dir, "/viewer"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("Validate reserved entry: %v", err)
	}
	if err := Validate(filepath.Join(dir, "missing"), "/admin"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("Validate missing dir: %v", err)
	}
	for name, open := range map[string]func() (*Bundle, error){
		"management": func() (*Bundle, error) { return OpenManagement(dir, "/admin") },
		"viewer":     func() (*Bundle, error) { return OpenViewer(dir) },
		"docs":       func() (*Bundle, error) { return OpenDocs(dir) },
	} {
		bundle, err := open()
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if err := bundle.Close(); err != nil {
			t.Fatalf("%s close: %v", name, err)
		}
	}
	var nilBundle *Bundle
	if nilBundle.Close() != nil {
		t.Fatal("nil bundle Close not nil")
	}
}

func TestSpliceInsertsAfterRealHeadTag(t *testing.T) {
	dir := root(t)
	// A <head> inside a comment must not be the insertion point, and the
	// real tag may carry attributes / upper case.
	write(t, dir, "index.html", `<!doctype html><html><!-- <head> --><HEAD lang="en"><title>m</title><script src="./assets/app.js"></script></HEAD></html>`)
	bundle, err := OpenManagement(dir, "/admin")
	if err != nil {
		t.Fatal(err)
	}
	defer bundle.Close()
	got := string(bundle.Splice([]byte("<INJECT/>")))
	want := `<!doctype html><html><!-- <head> --><HEAD lang="en"><INJECT/><title>m</title>`
	if !strings.HasPrefix(got, want) {
		t.Fatalf("splice = %q, want prefix %q", got, want)
	}
}

func TestBundleOpenReadsAssetUnderRoot(t *testing.T) {
	dir := root(t)
	bundle, err := OpenViewer(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer bundle.Close()
	file, err := bundle.Open("assets/viewer.js")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	raw, err := io.ReadAll(file)
	if err != nil || string(raw) != "console.log(1)\n" {
		t.Fatalf("asset = %q, %v", raw, err)
	}
	if _, err := bundle.Open("../outside.js"); err == nil {
		t.Fatal("bundle Open escaped its root")
	}
}

func TestOpenRejects(t *testing.T) {
	cases := []struct {
		name  string
		setup func(t *testing.T, dir string)
	}{
		{"missing entry page", func(t *testing.T, dir string) { os.Remove(filepath.Join(dir, "index.html")) }},
		{"entry page is directory", func(t *testing.T, dir string) {
			os.Remove(filepath.Join(dir, "index.html"))
			os.Mkdir(filepath.Join(dir, "index.html"), 0o755)
		}},
		{"oversized entry page", func(t *testing.T, dir string) {
			write(t, dir, "index.html", "<html><head><!--"+strings.Repeat("x", 1<<20)+`--><script src="./assets/app.js"></script></head></html>`)
		}},
		{"no head", func(t *testing.T, dir string) {
			write(t, dir, "index.html", `<html><body><script src="./assets/app.js"></script></body></html>`)
		}},
		{"head only in comment", func(t *testing.T, dir string) {
			write(t, dir, "index.html", `<html><!-- <head> --><body><script src="./assets/app.js"></script></body></html>`)
		}},
		{"base marker any case", func(t *testing.T, dir string) {
			write(t, dir, "index.html", `<html><head><BASE href="/admin/"><script src="./assets/app.js"></script></head></html>`)
		}},
		{"runtime id marker", func(t *testing.T, dir string) {
			write(t, dir, "index.html", `<html><head><script id="space-runtime"></script><script src="./assets/app.js"></script></head></html>`)
		}},
		{"no script asset", func(t *testing.T, dir string) {
			write(t, dir, "index.html", `<html><head><link href="./assets/app.js"></head></html>`)
		}},
		{"missing script asset", func(t *testing.T, dir string) { os.Remove(filepath.Join(dir, "assets", "app.js")) }},
		{"empty script asset", func(t *testing.T, dir string) { write(t, dir, "assets/app.js", "") }},
		{"missing link asset", func(t *testing.T, dir string) {
			write(t, dir, "index.html", `<html><head><link href="./assets/gone.css"><script src="./assets/app.js"></script></head></html>`)
		}},
		{"absolute url asset", func(t *testing.T, dir string) {
			write(t, dir, "index.html", `<html><head><script src="https://example.test/app.js"></script></head></html>`)
		}},
		{"protocol relative asset", func(t *testing.T, dir string) {
			write(t, dir, "index.html", `<html><head><script src="//example.test/app.js"></script></head></html>`)
		}},
		{"asset escapes root", func(t *testing.T, dir string) {
			write(t, dir, "index.html", `<html><head><script src="../app.js"></script></head></html>`)
		}},
		{"unclean asset path", func(t *testing.T, dir string) {
			write(t, dir, "index.html", `<html><head><script src="./assets//app.js"></script></head></html>`)
		}},
		{"backslash asset path", func(t *testing.T, dir string) {
			write(t, dir, "index.html", `<html><head><script src="assets\app.js"></script></head></html>`)
		}},
		{"asset outside entry base", func(t *testing.T, dir string) {
			write(t, dir, "index.html", `<html><head><script src="/other/assets/app.js"></script></head></html>`)
		}},
		{"asset under lookalike base", func(t *testing.T, dir string) {
			write(t, dir, "index.html", `<html><head><script src="/adminx/assets/app.js"></script></head></html>`)
		}},
		{"empty asset reference", func(t *testing.T, dir string) {
			write(t, dir, "index.html", `<html><head><script src="./"></script></head></html>`)
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := root(t)
			tc.setup(t, dir)
			bundle, err := OpenManagement(dir, "/admin")
			if bundle != nil {
				bundle.Close()
			}
			if !errors.Is(err, ErrInvalid) {
				t.Fatalf("want ErrInvalid, got bundle=%v err=%v", bundle != nil, err)
			}
		})
	}
}

func TestOpenAcceptsEntryBaseAndQueryAssets(t *testing.T) {
	dir := root(t)
	write(t, dir, "index.html", `<html><head><script src="/admin/assets/app.js?v=3"></script></head></html>`)
	bundle, err := OpenManagement(dir, "/admin")
	if err != nil {
		t.Fatalf("entry-base asset with query rejected: %v", err)
	}
	bundle.Close()
}

// The marker sets differ per entry: management forbids only the runtime
// element id, viewer/docs forbid any runtime/viewer marker text.
func TestPerEntryForbiddenMarkers(t *testing.T) {
	dir := root(t)
	write(t, dir, "index.html", `<html><head><title>space-runtime space-public-viewer</title><script src="./assets/app.js"></script></head></html>`)
	bundle, err := OpenManagement(dir, "/admin")
	if err != nil {
		t.Fatalf("management rejected bare marker text: %v", err)
	}
	bundle.Close()

	for _, page := range []string{"viewer.html", "docs.html"} {
		for _, marker := range []string{"space-runtime", "SPACE-PUBLIC-VIEWER"} {
			dir := root(t)
			asset := strings.TrimSuffix(page, ".html") + ".js"
			write(t, dir, page, `<html><head><title>`+marker+`</title><script src="./assets/`+asset+`"></script></head></html>`)
			open := OpenViewer
			if page == "docs.html" {
				open = OpenDocs
			}
			if _, err := open(dir); !errors.Is(err, ErrInvalid) {
				t.Fatalf("%s with marker %q: %v", page, marker, err)
			}
		}
	}
}
