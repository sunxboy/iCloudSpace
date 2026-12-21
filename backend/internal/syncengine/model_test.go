package syncengine

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"icloudspace/internal/accounts"
	"icloudspace/internal/intake"
	"icloudspace/internal/providersession"
	"icloudspace/internal/rounds"
)

func TestNewRejectsIncompleteComposition(t *testing.T) {
	if _, err := New(Config{}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("empty config err = %v, want ErrInvalid", err)
	}
}

func TestPendingCursorScopeAndEviction(t *testing.T) {
	e := &Executor{
		config:  Config{MaxPendingSources: 2},
		pending: map[int64]pendingCursor{},
	}
	scope := func(id, generation int64) rounds.Scope {
		return rounds.Scope{SourceID: id, Generation: generation}
	}
	e.remember(scope(1, 1), 100)
	if got := e.pendingAfter(scope(1, 1)); got != 100 {
		t.Fatalf("pendingAfter = %d, want 100", got)
	}
	// A different generation of the same source must not inherit the cursor.
	if got := e.pendingAfter(scope(1, 2)); got != 0 {
		t.Fatalf("pendingAfter other generation = %d, want 0", got)
	}
	e.remember(scope(2, 1), 200)
	e.remember(scope(1, 1), 101) // refresh: source 2 is now oldest
	e.remember(scope(3, 1), 300) // at capacity: evicts oldest (source 2)
	if got := e.pendingAfter(scope(2, 1)); got != 0 {
		t.Fatalf("evicted source cursor = %d, want 0", got)
	}
	if got := e.pendingAfter(scope(1, 1)); got != 101 {
		t.Fatalf("refreshed source cursor = %d, want 101", got)
	}
	if got := e.pendingAfter(scope(3, 1)); got != 300 {
		t.Fatalf("new source cursor = %d, want 300", got)
	}
}

func TestPendingCursorConcurrent(t *testing.T) {
	e := &Executor{
		config:  Config{MaxPendingSources: 16},
		pending: map[int64]pendingCursor{},
	}
	var wg sync.WaitGroup
	for g := range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			scope := rounds.Scope{SourceID: int64(g + 1), Generation: 1}
			for i := range 100 {
				e.remember(scope, int64(i))
				_ = e.pendingAfter(scope)
			}
		}()
	}
	wg.Wait()
	if len(e.pending) > 16 {
		t.Fatalf("pending map grew to %d, cap is 16", len(e.pending))
	}
}

func TestProviderFailureClassification(t *testing.T) {
	cases := []struct {
		err       error
		code      string
		uncertain bool
	}{
		{providersession.ErrLoginRequired, "login_required", false},
		{providersession.ErrBinding, "session_binding", false},
		{providersession.ErrReadOnly, "read_only", false},
		{rounds.ErrStale, "source_changed", false},
		{ErrBackfillUnknown, "backfill_prepare_unknown", true},
		{intake.ErrTimestampRange, "mail_timestamp_range", false},
		{intake.ErrUIDExhausted, "mail_uid_exhausted", false},
		{context.Canceled, "mail_cancelled", false},
		{context.DeadlineExceeded, "mail_cancelled", false},
	}
	for _, tc := range cases {
		result, err := providerFailure(tc.err, "mail")
		if !errors.Is(err, tc.err) {
			t.Fatalf("%v: returned err %v", tc.err, err)
		}
		if result.State != rounds.StepFailed || result.Problem.Code != tc.code ||
			result.Problem.Uncertain != tc.uncertain || result.Problem.Retryable {
			t.Fatalf("%v: result = %+v, want code %s uncertain %v",
				tc.err, result, tc.code, tc.uncertain)
		}
	}
	// sourceFailure maps stale/not-found before delegating.
	if result, _ := sourceFailure(accounts.ErrNotFound); result.Problem.Code != "source_changed" {
		t.Fatalf("sourceFailure(not found) code = %s", result.Problem.Code)
	}
}

func TestFrontierCountersAndSameSource(t *testing.T) {
	f := frontier(intake.Cursor{UIDValidity: 7, Observed: 100, Committed: 90})
	if f.UIDValidity != 7 || f.CapturedUpper != 100 || f.Committed != 90 {
		t.Fatalf("frontier = %+v", f)
	}
	if backfill(nil) != nil {
		t.Fatal("backfill(nil) must stay nil")
	}
	b := backfill(&intake.Backfill{AddressID: 3, ScanEpoch: 2, UIDValidity: 7, Upper: 50, Committed: 40})
	if b.AddressID != 3 || b.ScanEpoch != 2 || b.CapturedUpper != 50 || b.Committed != 40 {
		t.Fatalf("backfill = %+v", b)
	}
	c := counters(intake.Result{Messages: 5, Publications: 4, Links: 3, Bytes: 1234})
	if c.Discovered != 5 || c.Archived != 4 || c.Links != 3 || c.Bytes != 1234 {
		t.Fatalf("counters = %+v", c)
	}

	metadata := accounts.Metadata{
		ID: 1, Revision: 2, SourceGeneration: 3, CredentialGeneration: 4,
		Enabled: true, Kind: accounts.Kind("apple"), AddressNamespace: "ns",
	}
	metadata.Endpoint.Host = "imap.example.com"
	metadata.Endpoint.Port = 993
	metadata.Endpoint.Username = "user@example.com"
	source := intake.Source{
		ID: 1, Revision: 2, Generation: 3, CredentialGeneration: 4,
		Enabled: true, Kind: "apple", Namespace: "ns",
		Host: "imap.example.com", Port: 993, Username: "user@example.com",
	}
	if !sameSource(metadata, source) {
		t.Fatal("identical source facts must match")
	}
	source.CredentialGeneration = 5
	if sameSource(metadata, source) {
		t.Fatal("credential generation change must not match")
	}
}

func TestCheckedNowRange(t *testing.T) {
	at := time.Date(2026, 12, 12, 10, 0, 0, 123, time.UTC)
	ns, err := checkedNow(at)
	if err != nil || ns != at.UnixNano() {
		t.Fatalf("checkedNow = %d, %v", ns, err)
	}
	if _, err := checkedNow(time.Date(3000, 1, 1, 0, 0, 0, 0, time.UTC)); !errors.Is(err, ErrInvalid) {
		t.Fatalf("out-of-range time err = %v, want ErrInvalid", err)
	}
}
