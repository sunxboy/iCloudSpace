package operatorctl

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestPrivateFileAndGenerateKey(t *testing.T) {
	dir := t.TempDir()
	keyPath := filepath.Join(dir, "master.key")
	if err := GenerateKey(keyPath); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(keyPath)
	if err != nil || info.Mode().Perm() != 0600 || info.Size() != 32 {
		t.Fatalf("key info=%v err=%v", info, err)
	}
	raw, err := privateFile(keyPath, 32)
	if err != nil || len(raw) != 32 {
		t.Fatalf("privateFile len=%d err=%v", len(raw), err)
	}
	if err := GenerateKey(keyPath); !errors.Is(err, ErrPrivateFile) {
		t.Errorf("overwrite must fail: %v", err)
	}
	if err := GenerateKey("relative.key"); !errors.Is(err, ErrInput) {
		t.Errorf("relative path err=%v", err)
	}
	if _, err := privateFile(keyPath, 31); !errors.Is(err, ErrPrivateFile) {
		t.Errorf("over limit err=%v", err)
	}
	open := filepath.Join(dir, "open.key")
	if err := os.WriteFile(open, []byte("secret"), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := privateFile(open, 64); !errors.Is(err, ErrPrivateFile) {
		t.Errorf("world-readable err=%v", err)
	}
	link := filepath.Join(dir, "link.key")
	if err := os.Symlink(keyPath, link); err != nil {
		t.Fatal(err)
	}
	if _, err := privateFile(link, 64); !errors.Is(err, ErrPrivateFile) {
		t.Errorf("symlink err=%v", err)
	}
	if _, err := privateFile("relative", 64); !errors.Is(err, ErrPrivateFile) {
		t.Errorf("relative err=%v", err)
	}
	if _, err := Inspect(t.Context(), filepath.Join(dir, "missing.json")); err == nil {
		t.Error("inspect missing process file must fail")
	}
}
