package vault

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"strings"
	"sync"
	"testing"
)

func testVault(t *testing.T) *Vault {
	t.Helper()
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i + 1)
	}
	v, err := New(key)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	// Caller may clear its input; the vault took its own copy.
	for i := range key {
		key[i] = 0
	}
	return v
}

func testBinding() Binding {
	return Binding{
		InstallationID: "install-1",
		SubjectType:    "credential",
		SubjectID:      "subject-1",
		Purpose:        "provider_session",
		Revision:       1,
	}
}

func TestNewRejectsWrongKeyLength(t *testing.T) {
	for _, n := range []int{0, 16, 31, 33} {
		if _, err := New(make([]byte, n)); !errors.Is(err, ErrRejected) {
			t.Fatalf("New(%d bytes) err = %v, want ErrRejected", n, err)
		}
	}
}

func TestSealOpenRoundTrip(t *testing.T) {
	v := testVault(t)
	for _, plaintext := range [][]byte{[]byte(""), []byte("secret-value"), bytes.Repeat([]byte("x"), 4096)} {
		encoded, err := v.Seal(testBinding(), plaintext)
		if err != nil {
			t.Fatalf("Seal(%d bytes): %v", len(plaintext), err)
		}
		if !strings.HasPrefix(encoded, "sp1.") {
			t.Fatalf("envelope %q lacks sp1. prefix", encoded[:min(len(encoded), 8)])
		}
		opened, err := v.Open(testBinding(), encoded)
		if err != nil {
			t.Fatalf("Open: %v", err)
		}
		if !bytes.Equal(opened, plaintext) {
			t.Fatalf("round trip mismatch: got %d bytes, want %d", len(opened), len(plaintext))
		}
	}
	// Fresh nonce: sealing the same value twice differs.
	a, _ := v.Seal(testBinding(), []byte("same"))
	b, _ := v.Seal(testBinding(), []byte("same"))
	if a == b {
		t.Fatal("two seals of the same plaintext are identical; nonce not fresh")
	}
}

func TestOpenRejectsWrongBindingAndTampering(t *testing.T) {
	v := testVault(t)
	encoded, err := v.Seal(testBinding(), []byte("secret"))
	if err != nil {
		t.Fatal(err)
	}
	wrong := testBinding()
	wrong.Revision = 2
	if _, err := v.Open(wrong, encoded); !errors.Is(err, ErrRejected) {
		t.Fatalf("wrong revision err = %v", err)
	}
	wrong = testBinding()
	wrong.Purpose = "other_purpose"
	if _, err := v.Open(wrong, encoded); !errors.Is(err, ErrRejected) {
		t.Fatalf("wrong purpose err = %v", err)
	}
	// Flip one payload character (keeping canonical base64 shape).
	tampered := []byte(encoded)
	i := len(tampered) - 2
	if tampered[i] == 'A' {
		tampered[i] = 'B'
	} else {
		tampered[i] = 'A'
	}
	if _, err := v.Open(testBinding(), string(tampered)); !errors.Is(err, ErrRejected) {
		t.Fatalf("tampered envelope err = %v", err)
	}
	for _, bad := range []string{"", "sp1.", "sp2." + encoded[4:], encoded + "=", "not-an-envelope"} {
		if _, err := v.Open(testBinding(), bad); !errors.Is(err, ErrRejected) {
			t.Fatalf("Open(%q) err = %v, want ErrRejected", bad, err)
		}
	}
	// A different key cannot open it.
	other, err := New(bytes.Repeat([]byte{9}, 32))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.Open(testBinding(), encoded); !errors.Is(err, ErrRejected) {
		t.Fatalf("wrong key err = %v", err)
	}
}

func TestSealRejectsInvalidBindingAndOversize(t *testing.T) {
	v := testVault(t)
	for name, mutate := range map[string]func(*Binding){
		"empty installation": func(b *Binding) { b.InstallationID = "" },
		"empty purpose":      func(b *Binding) { b.Purpose = "" },
		"zero revision":      func(b *Binding) { b.Revision = 0 },
		"oversize subject":   func(b *Binding) { b.SubjectID = strings.Repeat("s", 257) },
		"invalid utf8":       func(b *Binding) { b.SubjectType = "\xff" },
	} {
		b := testBinding()
		mutate(&b)
		if _, err := v.Seal(b, []byte("x")); !errors.Is(err, ErrRejected) {
			t.Fatalf("%s: err = %v, want ErrRejected", name, err)
		}
	}
	if _, err := v.Seal(testBinding(), make([]byte, MaxPlaintextBytes+1)); !errors.Is(err, ErrRejected) {
		t.Fatalf("oversize plaintext err = %v", err)
	}
	var zero Vault
	if _, err := zero.Seal(testBinding(), []byte("x")); !errors.Is(err, ErrRejected) {
		t.Fatalf("zero vault err = %v", err)
	}
}

func TestBindingAtLimitsAccepted(t *testing.T) {
	v := testVault(t)
	b := Binding{
		InstallationID: strings.Repeat("i", 256),
		SubjectType:    strings.Repeat("t", 128),
		SubjectID:      strings.Repeat("s", 256),
		Purpose:        strings.Repeat("p", 128),
		Revision:       1,
	}
	encoded, err := v.Seal(b, []byte("x"))
	if err != nil {
		t.Fatalf("at-limit binding rejected: %v", err)
	}
	if _, err := v.Open(b, encoded); err != nil {
		t.Fatalf("at-limit open: %v", err)
	}
	if _, err := v.Fingerprint(strings.Repeat("i", 256)); err != nil {
		t.Fatalf("at-limit fingerprint rejected: %v", err)
	}
}

func TestFingerprintDomainSeparation(t *testing.T) {
	v := testVault(t)
	a, err := v.Fingerprint("install-1")
	if err != nil {
		t.Fatal(err)
	}
	again, _ := v.Fingerprint("install-1")
	if a != again {
		t.Fatal("fingerprint not deterministic")
	}
	other, _ := v.Fingerprint("install-2")
	if a == other {
		t.Fatal("fingerprint does not separate installations")
	}
	if _, err := v.Fingerprint(""); !errors.Is(err, ErrRejected) {
		t.Fatalf("empty installation err = %v", err)
	}
}

func TestPublicLinkRoundTripAndRejects(t *testing.T) {
	v := testVault(t)
	keyHash := sha256.Sum256([]byte("api-key"))
	for _, version := range []byte{1, 2, 3, 11, 12, 13} {
		token, err := v.PublicLink(version, 42, keyHash[:])
		if err != nil {
			t.Fatalf("PublicLink(v%d): %v", version, err)
		}
		id, gotVersion, ok := PublicLinkIdentity(token)
		if !ok || id != 42 || gotVersion != version {
			t.Fatalf("identity = %d v%d %v, want 42 v%d true", id, gotVersion, ok, version)
		}
		if !v.VerifyPublicLink(token, keyHash[:]) {
			t.Fatalf("VerifyPublicLink(v%d) = false", version)
		}
		wrongHash := sha256.Sum256([]byte("other-key"))
		if v.VerifyPublicLink(token, wrongHash[:]) {
			t.Fatalf("VerifyPublicLink(v%d) accepted wrong key hash", version)
		}
	}
	if _, err := v.PublicLink(99, 42, keyHash[:]); !errors.Is(err, ErrRejected) {
		t.Fatalf("unknown version err = %v", err)
	}
	if _, err := v.PublicLink(11, 0, keyHash[:]); !errors.Is(err, ErrRejected) {
		t.Fatalf("zero address err = %v", err)
	}
	if _, err := v.PublicLink(11, 42, []byte("short")); !errors.Is(err, ErrRejected) {
		t.Fatalf("short keyHash err = %v", err)
	}
	for _, bad := range []string{"", "icm_short", strings.Repeat("x", 47)} {
		if _, _, ok := PublicLinkIdentity(bad); ok {
			t.Fatalf("identity accepted %q", bad)
		}
	}
}

// Vault is documented immutable and safe for concurrent calls; exercise
// Seal/Open/PublicLink from many goroutines so -race can check it.
func TestVaultConcurrentUse(t *testing.T) {
	v := testVault(t)
	keyHash := sha256.Sum256([]byte("api-key"))
	var wg sync.WaitGroup
	for g := range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range 25 {
				plaintext := []byte{byte(g), byte(i)}
				encoded, err := v.Seal(testBinding(), plaintext)
				if err != nil {
					t.Errorf("Seal: %v", err)
					return
				}
				opened, err := v.Open(testBinding(), encoded)
				if err != nil || !bytes.Equal(opened, plaintext) {
					t.Errorf("Open = %v, %v", opened, err)
					return
				}
				if _, err := v.PublicLink(11, int64(g+1), keyHash[:]); err != nil {
					t.Errorf("PublicLink: %v", err)
					return
				}
			}
		}()
	}
	wg.Wait()
}
