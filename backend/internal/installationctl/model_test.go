package installationctl

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestValidatorsAndPrivateFile(t *testing.T) {
	if n, err := positive("42"); err != nil || n != 42 {
		t.Fatalf("positive=%d %v", n, err)
	}
	for _, bad := range []string{"0", "-1", "01", "+1", "x", ""} {
		if _, err := positive(bad); !errors.Is(err, ErrInput) {
			t.Errorf("positive(%q) err=%v", bad, err)
		}
	}
	if n, err := nonnegative("0"); err != nil || n != 0 {
		t.Fatalf("nonnegative=%d %v", n, err)
	}
	if _, err := nonnegative("-1"); !errors.Is(err, ErrInput) {
		t.Errorf("nonnegative(-1) err=%v", err)
	}
	if !validLogin("operator") || validLogin("") || validLogin(" op") || validLogin("op\t") || validLogin(strings.Repeat("x", 257)) {
		t.Fatal("validLogin changed")
	}
	if !validOperationKey("op-1") || validOperationKey("") || validOperationKey("a\nb") || validOperationKey(strings.Repeat("x", 257)) {
		t.Fatal("validOperationKey changed")
	}
	if !oneObject([]byte(`{"a":1}`)) || oneObject([]byte(`{"a":1}{}`)) || oneObject([]byte(`{"A":1,"a":2}`)) || oneObject(nil) {
		t.Fatal("oneObject changed")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "spec.json")
	if err := os.WriteFile(path, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	raw, err := privateFile(path, 16)
	if err != nil || string(raw) != "{}" {
		t.Fatalf("privateFile %q %v", raw, err)
	}
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := privateFile(path, 16); err == nil {
		t.Fatal("world-readable private file must fail")
	}
}
