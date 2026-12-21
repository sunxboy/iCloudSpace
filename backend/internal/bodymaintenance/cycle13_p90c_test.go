package bodymaintenance

import (
	"context"
	"testing"
)

// Characterization (Cycle 13 batch C): empty proof page and invalid
// references never reach storage or file work.
func TestCycle13CollectPageInvalidRefs(t *testing.T) {
	s := &Service{}
	proofs, err := s.proveCollectionPage(context.Background(), nil)
	if err != nil || proofs != nil {
		t.Fatalf("empty page: %v %v", proofs, err)
	}
	result, err := s.collectPage(context.Background(), []Reference{{}, {SourceID: -1}})
	if err != nil {
		t.Fatal(err)
	}
	if result.Unresolved != 2 || result.Collected != 0 || result.Protected != 0 {
		t.Fatalf("invalid refs must count unresolved only: %+v", result)
	}
}
