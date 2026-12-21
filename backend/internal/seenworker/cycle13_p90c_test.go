package seenworker

import (
	"context"
	"testing"
)

// Characterization (Cycle 13 batch C): deferred honours a cancelled
// context before touching storage, and queryCode keeps the original
// claimed error code (query-only, never a fresh submission).
func TestCycle13DeferredCancelled(t *testing.T) {
	s := &Service{}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	var result Result
	if err := s.deferred(ctx, job{}, "code", false, &result); err != context.Canceled {
		t.Fatalf("cancelled deferred: %v", err)
	}
	if result.Deferred != 0 {
		t.Fatalf("cancelled deferred counted: %+v", result)
	}
	claimed := job{State: "claimed", LastError: "store_unknown"}
	if queryCode(claimed, "connect_failed") != "store_unknown" {
		t.Fatal("claimed job must keep original code")
	}
	if queryCode(job{State: "pending", LastError: "x"}, "connect_failed") != "connect_failed" {
		t.Fatal("pending job uses fallback")
	}
}
