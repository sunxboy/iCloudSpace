package blobstore

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testIdentity() Identity {
	return Identity{ObjectKey: "object-1", Generation: 1, OwnerKey: "owner-1"}
}

func openTestStore(t *testing.T, options Options) (*Store, string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "store")
	store, err := Open(dir, options)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { store.Close() })
	return store, dir
}

func TestDescribeIsPureAndValidatesIdentity(t *testing.T) {
	id := testIdentity()
	refs, err := Describe(id)
	if err != nil {
		t.Fatalf("Describe(valid): %v", err)
	}
	if len(refs.ReceiptKey) != 64 {
		t.Fatalf("ReceiptKey = %q, want 64 hex chars", refs.ReceiptKey)
	}
	if !strings.HasSuffix(refs.StagingRef, "/body.staged") || !strings.HasSuffix(refs.StorageRef, "/body.eml") {
		t.Fatalf("refs = %+v, want body.staged/body.eml suffixes", refs)
	}
	if !strings.Contains(refs.StagingRef, "/g1/") {
		t.Fatalf("StagingRef = %q, want generation segment g1", refs.StagingRef)
	}
	again, err := Describe(id)
	if err != nil || again != refs {
		t.Fatalf("Describe not deterministic: %+v vs %+v (%v)", again, refs, err)
	}
	other := id
	other.Generation = 2
	otherRefs, err := Describe(other)
	if err != nil || otherRefs.ReceiptKey == refs.ReceiptKey || otherRefs.StagingRef == refs.StagingRef {
		t.Fatalf("generation 2 refs = %+v, want distinct key and path", otherRefs)
	}
	for name, bad := range map[string]Identity{
		"zero generation":     {ObjectKey: "o", OwnerKey: "w"},
		"negative generation": {ObjectKey: "o", Generation: -1, OwnerKey: "w"},
		"empty object key":    {Generation: 1, OwnerKey: "w"},
		"path object key":     {ObjectKey: "../escape", Generation: 1, OwnerKey: "w"},
		"dot object key":      {ObjectKey: "..", Generation: 1, OwnerKey: "w"},
		"space owner key":     {ObjectKey: "o", Generation: 1, OwnerKey: "has space"},
		"long object key":     {ObjectKey: strings.Repeat("o", 257), Generation: 1, OwnerKey: "w"},
	} {
		if _, err := Describe(bad); !errors.Is(err, ErrIdentity) {
			t.Errorf("Describe(%s) error = %v, want ErrIdentity", name, err)
		}
	}
}

func TestOpenValidationAndPermissions(t *testing.T) {
	if _, err := Open("", Options{}); !errors.Is(err, ErrIdentity) {
		t.Fatalf("Open(empty) error = %v, want ErrIdentity", err)
	}
	if _, err := Open(filepath.Join(t.TempDir(), "s"), Options{MaxBytes: -1}); !errors.Is(err, ErrIdentity) {
		t.Fatalf("Open(negative limit) error = %v, want ErrIdentity", err)
	}
	store, dir := openTestStore(t, Options{})
	info, err := os.Stat(dir)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o700 {
		t.Fatalf("store dir perm = %o, want 700", info.Mode().Perm())
	}
	if store.maxBytes != DefaultMaxBytes {
		t.Fatalf("maxBytes = %d, want default %d", store.maxBytes, DefaultMaxBytes)
	}
	// A regular file where the directory should be fails in MkdirAll.
	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(file, Options{}); !errors.Is(err, ErrIO) {
		t.Fatalf("Open(file) error = %v, want ErrIO", err)
	}
}

func TestStagePublishOpenVerifiedCollectLifecycle(t *testing.T) {
	ctx := context.Background()
	store, _ := openTestStore(t, Options{})
	id := testIdentity()
	body := []byte("Subject: hello\r\n\r\nbody bytes\x00\xff")

	inspection, err := store.Inspect(ctx, id)
	if err != nil || inspection.State != Absent || inspection.Receipt != nil {
		t.Fatalf("Inspect(absent) = %+v, %v", inspection, err)
	}

	receipt, err := store.Stage(ctx, id, bytes.NewReader(body))
	if err != nil {
		t.Fatalf("Stage: %v", err)
	}
	digest := sha256.Sum256(body)
	if receipt.ByteSize != int64(len(body)) || receipt.SHA256 != hex.EncodeToString(digest[:]) ||
		receipt.Version != ManifestVersion || receipt.Identity != id || receipt.Reused {
		t.Fatalf("receipt = %+v", receipt)
	}
	refs, _ := Describe(id)
	if receipt.ReceiptKey != refs.ReceiptKey || receipt.StagingRef != refs.StagingRef || receipt.StorageRef != refs.StorageRef {
		t.Fatalf("receipt refs = %+v, want %+v", receipt, refs)
	}

	inspection, err = store.Inspect(ctx, id)
	if err != nil || inspection.State != Staged || inspection.Receipt == nil || inspection.Receipt.SHA256 != receipt.SHA256 {
		t.Fatalf("Inspect(staged) = %+v, %v", inspection, err)
	}

	// Re-staging a staged generation reuses the receipt without reading.
	reused, err := store.Stage(ctx, id, errorReader{})
	if err != nil || !reused.Reused || reused.SHA256 != receipt.SHA256 {
		t.Fatalf("Stage(reuse) = %+v, %v", reused, err)
	}

	// OpenVerified requires Published, not merely Staged.
	if _, err := store.OpenVerified(ctx, receipt); !errors.Is(err, ErrIncomplete) {
		t.Fatalf("OpenVerified(staged) error = %v, want ErrIncomplete", err)
	}

	if err := store.Publish(ctx, receipt); err != nil {
		t.Fatalf("Publish: %v", err)
	}
	// Publish is idempotent for the exact same receipt.
	if err := store.Publish(ctx, receipt); err != nil {
		t.Fatalf("Publish(repeat): %v", err)
	}
	inspection, err = store.Inspect(ctx, id)
	if err != nil || inspection.State != Published {
		t.Fatalf("Inspect(published) = %+v, %v", inspection, err)
	}

	f, err := store.OpenVerified(ctx, receipt)
	if err != nil {
		t.Fatalf("OpenVerified: %v", err)
	}
	got, err := io.ReadAll(f)
	f.Close()
	if err != nil || !bytes.Equal(got, body) {
		t.Fatalf("OpenVerified content = %q, %v; want exact staged bytes", got, err)
	}

	collected, err := store.CollectVerified(ctx, receipt)
	if err != nil || !collected {
		t.Fatalf("CollectVerified = %v, %v; want true, nil", collected, err)
	}
	inspection, err = store.Inspect(ctx, id)
	if err != nil || inspection.State != Collected {
		t.Fatalf("Inspect(collected) = %+v, %v", inspection, err)
	}
	// A collected generation cannot be revived or re-staged.
	if err := store.Publish(ctx, receipt); !errors.Is(err, ErrCollected) {
		t.Fatalf("Publish(collected) error = %v, want ErrCollected", err)
	}
	if _, err := store.Stage(ctx, id, bytes.NewReader(body)); !errors.Is(err, ErrCollected) {
		t.Fatalf("Stage(collected) error = %v, want ErrCollected", err)
	}
	if _, err := store.OpenVerified(ctx, receipt); !errors.Is(err, ErrCollected) {
		t.Fatalf("OpenVerified(collected) error = %v, want ErrCollected", err)
	}
	// CollectVerified on a complete tombstone reports false, no error.
	collected, err = store.CollectVerified(ctx, receipt)
	if err != nil || collected {
		t.Fatalf("CollectVerified(tombstone) = %v, %v; want false, nil", collected, err)
	}
}

type errorReader struct{}

func (errorReader) Read([]byte) (int, error) { return 0, errors.New("must not be read") }

func TestStageRejectsInvalidAndOversized(t *testing.T) {
	ctx := context.Background()
	store, _ := openTestStore(t, Options{MaxBytes: 4})
	id := testIdentity()
	if _, err := store.Stage(ctx, Identity{}, bytes.NewReader(nil)); !errors.Is(err, ErrIdentity) {
		t.Fatalf("Stage(invalid identity) error = %v, want ErrIdentity", err)
	}
	if _, err := store.Stage(ctx, id, nil); !errors.Is(err, ErrIdentity) {
		t.Fatalf("Stage(nil reader) error = %v, want ErrIdentity", err)
	}
	if _, err := store.Stage(ctx, id, strings.NewReader("12345")); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("Stage(oversized) error = %v, want ErrTooLarge", err)
	}
	// Exactly at the budget succeeds (fresh generation: the failed attempt
	// above left a partial claim for generation 1).
	id.Generation = 2
	receipt, err := store.Stage(ctx, id, strings.NewReader("1234"))
	if err != nil || receipt.ByteSize != 4 {
		t.Fatalf("Stage(at budget) = %+v, %v", receipt, err)
	}
	// Empty body is a valid staged object.
	id.Generation = 3
	receipt, err = store.Stage(ctx, id, strings.NewReader(""))
	empty := sha256.Sum256(nil)
	if err != nil || receipt.ByteSize != 0 || receipt.SHA256 != hex.EncodeToString(empty[:]) {
		t.Fatalf("Stage(empty) = %+v, %v", receipt, err)
	}
}

func TestReceiptValidationAndConflict(t *testing.T) {
	ctx := context.Background()
	store, _ := openTestStore(t, Options{})
	id := testIdentity()
	receipt, err := store.Stage(ctx, id, strings.NewReader("data"))
	if err != nil {
		t.Fatal(err)
	}
	// Tampered receipts are rejected before touching the filesystem state.
	for name, mutate := range map[string]func(*Receipt){
		"version":     func(r *Receipt) { r.Version = 2 },
		"digest case": func(r *Receipt) { r.SHA256 = strings.ToUpper(r.SHA256) },
		"receipt key": func(r *Receipt) { r.ReceiptKey = strings.Repeat("0", 64) },
		"staging ref": func(r *Receipt) { r.StagingRef = "elsewhere/body.staged" },
	} {
		bad := receipt
		mutate(&bad)
		if err := store.Publish(ctx, bad); !errors.Is(err, ErrIdentity) {
			t.Errorf("Publish(tampered %s) error = %v, want ErrIdentity", name, err)
		}
	}
	// A size-tampered receipt is still well-formed (refs do not encode the
	// size), so it conflicts with the stored receipt instead.
	badSize := receipt
	badSize.ByteSize++
	if err := store.Publish(ctx, badSize); !errors.Is(err, ErrConflict) {
		t.Fatalf("Publish(size-tampered) error = %v, want ErrConflict", err)
	}
	// A well-formed receipt for different bytes conflicts with the stored one.
	otherDigest := sha256.Sum256([]byte("other"))
	foreign := receiptFor(id, 5, hex.EncodeToString(otherDigest[:]))
	if err := store.Publish(ctx, foreign); !errors.Is(err, ErrConflict) {
		t.Fatalf("Publish(foreign receipt) error = %v, want ErrConflict", err)
	}
}

func TestStageExpectedLifecycle(t *testing.T) {
	ctx := context.Background()
	store, _ := openTestStore(t, Options{})
	id := testIdentity()
	body := []byte("expected bytes")
	digest := sha256.Sum256(body)
	expected := Expected{ByteSize: int64(len(body)), SHA256: hex.EncodeToString(digest[:])}

	if _, err := store.StageExpected(ctx, id, Expected{ByteSize: -1, SHA256: expected.SHA256}, bytes.NewReader(body)); !errors.Is(err, ErrIdentity) {
		t.Fatalf("StageExpected(negative size) error = %v, want ErrIdentity", err)
	}
	if _, err := store.StageExpected(ctx, id, Expected{ByteSize: 1, SHA256: strings.ToUpper(expected.SHA256)}, bytes.NewReader(body)); !errors.Is(err, ErrIdentity) {
		t.Fatalf("StageExpected(uppercase digest) error = %v, want ErrIdentity", err)
	}
	// Bytes that do not match the authorized digest fail integrity.
	if _, err := store.StageExpected(ctx, id, expected, strings.NewReader("wrong bytes!!!")); !errors.Is(err, ErrIntegrity) {
		t.Fatalf("StageExpected(mismatched bytes) error = %v, want ErrIntegrity", err)
	}
	receipt, err := store.StageExpected(ctx, id, expected, bytes.NewReader(body))
	if err != nil {
		t.Fatalf("StageExpected: %v", err)
	}
	if receipt.ByteSize != expected.ByteSize || receipt.SHA256 != expected.SHA256 {
		t.Fatalf("receipt = %+v", receipt)
	}
	inspection, err := store.Inspect(ctx, id)
	if err != nil || inspection.State != Staged {
		t.Fatalf("Inspect = %+v, %v; want staged", inspection, err)
	}
	// Repeating with the same intent reuses without reading the source.
	reused, err := store.StageExpected(ctx, id, expected, errorReader{})
	if err != nil || !reused.Reused {
		t.Fatalf("StageExpected(repeat) = %+v, %v; want reused", reused, err)
	}
}

func TestClosedStoreAndCancelledContext(t *testing.T) {
	ctx := context.Background()
	store, _ := openTestStore(t, Options{})
	id := testIdentity()
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := store.Inspect(cancelled, id); !errors.Is(err, context.Canceled) {
		t.Fatalf("Inspect(cancelled) error = %v, want context.Canceled", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("Close(repeat): %v", err)
	}
	if _, err := store.Inspect(ctx, id); !errors.Is(err, ErrClosed) {
		t.Fatalf("Inspect(closed) error = %v, want ErrClosed", err)
	}
	if _, err := store.Stage(ctx, id, strings.NewReader("x")); !errors.Is(err, ErrClosed) {
		t.Fatalf("Stage(closed) error = %v, want ErrClosed", err)
	}
}
