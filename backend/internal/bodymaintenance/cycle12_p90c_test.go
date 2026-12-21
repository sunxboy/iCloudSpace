package bodymaintenance

import (
	"context"
	"errors"
	"testing"

	"icloudspace/internal/blobstore"
)

// Characterization (Cycle 12 Task C): empty page and mixed-source page are
// decided before any storage access.
func TestCycle12P90CVerifyPageHeldPreconditions(t *testing.T) {
	service := &Service{}
	result, err := service.verifyPageHeld(context.Background(), nil)
	if err != nil || result != (Result{}) {
		t.Fatalf("empty page = %+v, %v", result, err)
	}
	refs := []Reference{
		{SourceID: 1, Receipt: blobstore.Receipt{Identity: blobstore.Identity{ObjectKey: "a"}}},
		{SourceID: 2, Receipt: blobstore.Receipt{Identity: blobstore.Identity{ObjectKey: "b"}}},
	}
	if _, err := service.verifyPageHeld(context.Background(), refs); !errors.Is(err, ErrEvidence) {
		t.Fatalf("mixed sources err = %v, want ErrEvidence", err)
	}
}

func TestCycle12P90CSameReference(t *testing.T) {
	base := Reference{SourceID: 1, Receipt: blobstore.Receipt{Version: 1, ByteSize: 3, SHA256: "abc",
		Identity:   blobstore.Identity{ObjectKey: "k", Generation: 2, OwnerKey: "o"},
		ReceiptKey: "r", StagingRef: "s", StorageRef: "t"}}
	if !same(base, base) {
		t.Fatal("identical references must match")
	}
	changed := base
	changed.Receipt.SHA256 = "def"
	if same(base, changed) {
		t.Fatal("different digest must not match")
	}
	changed = base
	changed.SourceID = 2
	if same(base, changed) {
		t.Fatal("different source must not match")
	}
}

func TestCycle12P90CVerifyOneProtectedAndStorage(t *testing.T) {
	ref := Reference{SourceID: 1, Receipt: blobstore.Receipt{Version: 1,
		Identity: blobstore.Identity{ObjectKey: "k", Generation: 1, OwnerKey: "o"}}}
	available := object{Reference: ref, State: "available", PublicationState: "committed"}
	// Protected generations never touch the file store (nil here).
	service := &Service{}
	for name, tc := range map[string]struct {
		current    map[string]object
		protection map[string]bool
	}{
		"absent row":      {map[string]object{}, nil},
		"state changed":   {map[string]object{"k": {Reference: ref, State: "missing", PublicationState: "committed"}}, nil},
		"uncommitted":     {map[string]object{"k": {Reference: ref, State: "available", PublicationState: "staged"}}, nil},
		"protected flag":  {map[string]object{"k": available}, map[string]bool{"k": true}},
		"generation diff": {map[string]object{"k": {Reference: Reference{SourceID: 1, Receipt: blobstore.Receipt{Version: 1, Identity: blobstore.Identity{ObjectKey: "k", Generation: 2, OwnerKey: "o"}}}, State: "available", PublicationState: "committed"}}, nil},
	} {
		state, protected, err := service.verifyOne(context.Background(), ref, tc.current, tc.protection)
		if err != nil || !protected || state != "" {
			t.Errorf("%s: state=%q protected=%v err=%v", name, state, protected, err)
		}
	}
	// Cancellation during file verification aborts with the context error,
	// never a corrupt/missing reclassification.
	service = &Service{files: &blobstore.Store{}}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	state, protected, err := service.verifyOne(ctx, ref,
		map[string]object{"k": available}, nil)
	if !errors.Is(err, context.Canceled) || protected || state != "" {
		t.Fatalf("cancelled: state=%q protected=%v err=%v, want context.Canceled", state, protected, err)
	}
}
