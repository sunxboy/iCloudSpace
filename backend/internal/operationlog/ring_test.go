package operationlog

import (
	"errors"
	"strings"
	"sync"
	"testing"
)

func testRing(t *testing.T, entries int) *Ring {
	t.Helper()
	ring, err := NewRing(Options{
		MaximumEntries: entries,
		Clock:          func() int64 { return 1_700_000_000_000_000_000 },
	})
	if err != nil {
		t.Fatalf("NewRing: %v", err)
	}
	return ring
}

func TestNewRingValidation(t *testing.T) {
	for _, options := range []Options{
		{MaximumEntries: -1},
		{MaximumEntries: MaximumEntries + 1},
		{MaximumBytes: -1},
		{MaximumBytes: MaximumBytes + 1},
	} {
		if _, err := NewRing(options); !errors.Is(err, ErrInvalid) {
			t.Fatalf("NewRing(%+v) err = %v", options, err)
		}
	}
	ring, err := NewRing(Options{})
	if err != nil {
		t.Fatal(err)
	}
	if ring.maximumEntries != MaximumEntries || ring.maximumBytes != MaximumBytes {
		t.Fatal("defaults not applied")
	}
}

func TestRingAppendSanitizesAndListsNewestFirst(t *testing.T) {
	ring := testRing(t, 10)
	entry, ok := ring.Append(Event{
		Level: "warning", Phase: "sync", Outcome: "success",
		Message: "raw secret message must not survive",
		Fields: map[string]string{
			"component": "worker", "fetched": "42",
			"password": "hunter2", "unknown_field": "x",
			"duration_ms": "not-a-number",
		},
	})
	if !ok || entry.ID != 1 {
		t.Fatalf("Append = %+v, %v", entry, ok)
	}
	if entry.Level != "warn" || entry.Message != "sync: success" {
		t.Fatalf("cleaned entry = %+v", entry.Event)
	}
	if entry.Fields["component"] != "worker" || entry.Fields["fetched"] != "42" {
		t.Fatalf("allowlisted fields lost: %v", entry.Fields)
	}
	if _, leaked := entry.Fields["password"]; leaked {
		t.Fatal("password field retained")
	}
	if _, leaked := entry.Fields["unknown_field"]; leaked {
		t.Fatal("unknown field retained")
	}
	if _, leaked := entry.Fields["duration_ms"]; leaked {
		t.Fatal("non-numeric numeric field retained")
	}

	ring.Append(Event{Level: "error", Phase: "sync", Outcome: "failure", ErrorCode: "my secret code"})
	page, err := ring.List(Filter{}, Cursor{Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 2 || len(page.Items) != 2 || page.Items[0].ID != 2 || page.Items[1].ID != 1 {
		t.Fatalf("page = %+v", page)
	}
	if page.Items[0].ErrorCode != "redacted_error" {
		t.Fatalf("unsafe error code = %q, want redacted_error", page.Items[0].ErrorCode)
	}
	// Filter by level.
	page, err = ring.List(Filter{Level: "warn"}, Cursor{Limit: 10})
	if err != nil || page.Total != 1 || page.Items[0].ID != 1 {
		t.Fatalf("filtered page = %+v, %v", page, err)
	}
	// Returned entries are clones: mutating them does not poison the ring.
	page.Items[0].Fields["component"] = "tampered"
	again, _ := ring.List(Filter{Level: "warn"}, Cursor{Limit: 10})
	if again.Items[0].Fields["component"] != "worker" {
		t.Fatal("ring entry mutated through returned clone")
	}
}

func TestRingEvictionAndCursor(t *testing.T) {
	ring := testRing(t, 3)
	for range 5 {
		if _, ok := ring.Append(Event{Level: "info", Phase: "tick", Outcome: "success"}); !ok {
			t.Fatal("append rejected")
		}
	}
	entries, _ := ring.Size()
	if entries != 3 {
		t.Fatalf("size = %d, want 3", entries)
	}
	page, err := ring.List(Filter{}, Cursor{Limit: 2})
	if err != nil {
		t.Fatal(err)
	}
	if !page.Evicted || page.Items[0].ID != 5 || page.Items[1].ID != 4 {
		t.Fatalf("page = %+v", page)
	}
	if page.NextBeforeID == nil || *page.NextBeforeID != 4 {
		t.Fatalf("NextBeforeID = %v, want 4", page.NextBeforeID)
	}
	if page.EarliestID == nil || *page.EarliestID != 3 || page.LatestID == nil || *page.LatestID != 5 {
		t.Fatalf("earliest/latest = %v/%v", page.EarliestID, page.LatestID)
	}
	before := int64(4)
	page, err = ring.List(Filter{}, Cursor{Limit: 10, BeforeID: &before})
	if err != nil || len(page.Items) != 1 || page.Items[0].ID != 3 {
		t.Fatalf("before-cursor page = %+v, %v", page, err)
	}
	if _, err := ring.List(Filter{}, Cursor{Limit: 0}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("zero limit err = %v", err)
	}
	both := int64(1)
	if _, err := ring.List(Filter{}, Cursor{Limit: 1, BeforeID: &both, AfterID: &both}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("both cursors err = %v", err)
	}
}

func TestRingConcurrentAppendList(t *testing.T) {
	ring := testRing(t, 100)
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 100 {
				ring.Append(Event{Level: "info", Phase: "tick", Outcome: "success"})
				if _, err := ring.List(Filter{}, Cursor{Limit: 5}); err != nil {
					t.Errorf("List: %v", err)
					return
				}
			}
		}()
	}
	wg.Wait()
	entries, _ := ring.Size()
	if entries != 100 {
		t.Fatalf("size = %d, want cap 100", entries)
	}
}

func TestTokenRejectsSecretShapes(t *testing.T) {
	if token("sync_worker-1", 128) == "" {
		t.Fatal("plain token rejected")
	}
	for _, bad := range []string{"", "has space", "my-password", "BearerToken", "access_token_value", strings.Repeat("a", 129)} {
		if token(bad, 128) != "" {
			t.Fatalf("token(%q) accepted", bad)
		}
	}
}
