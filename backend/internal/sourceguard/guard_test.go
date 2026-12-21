package sourceguard

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestAcquireRejectsInvalidAndCancelled(t *testing.T) {
	var nilRegistry *Registry
	if _, err := nilRegistry.Acquire(context.Background(), 1); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil registry: %v", err)
	}
	r := New()
	for _, id := range []int64{0, -1} {
		if _, err := r.Acquire(context.Background(), id); !errors.Is(err, ErrInvalid) {
			t.Fatalf("source %d: %v", id, err)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := r.Acquire(ctx, 1); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled: %v", err)
	}
	if len(r.entries) != 0 {
		t.Fatalf("rejected acquires left entries: %v", r.entries)
	}
}

func TestAcquireSerializesPerSourceOnly(t *testing.T) {
	r := New()
	first, err := r.Acquire(context.Background(), 7)
	if err != nil {
		t.Fatal(err)
	}
	// A different source is not blocked by source 7.
	other, err := r.Acquire(context.Background(), 8)
	if err != nil {
		t.Fatalf("different source blocked: %v", err)
	}
	other.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := r.Acquire(ctx, 7); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("same source while held: %v", err)
	}
	first.Close()
	second, err := r.Acquire(context.Background(), 7)
	if err != nil {
		t.Fatalf("after release: %v", err)
	}
	second.Close()
	if len(r.entries) != 0 {
		t.Fatalf("entries not cleaned up: %v", r.entries)
	}
}

func TestCancelledWaiterDoesNotStealToken(t *testing.T) {
	r := New()
	holder, _ := r.Acquire(context.Background(), 3)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, err := r.Acquire(ctx, 3)
		done <- err
	}()
	// Give the waiter a chance to queue, then cancel it.
	time.Sleep(20 * time.Millisecond)
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("waiter: %v", err)
	}
	holder.Close()
	// The cancelled waiter must not have consumed the released token.
	ctx2, cancel2 := context.WithTimeout(context.Background(), time.Second)
	defer cancel2()
	lease, err := r.Acquire(ctx2, 3)
	if err != nil {
		t.Fatalf("token lost to cancelled waiter: %v", err)
	}
	lease.Close()
	if len(r.entries) != 0 {
		t.Fatalf("entries leaked: %v", r.entries)
	}
}

func TestLeaseValidityAndIdempotentClose(t *testing.T) {
	r, other := New(), New()
	lease, err := r.Acquire(context.Background(), 5)
	if err != nil {
		t.Fatal(err)
	}
	if lease.SourceID() != 5 || !lease.ValidFor(r, 5) {
		t.Fatal("fresh lease not valid for its registry/source")
	}
	if lease.ValidFor(other, 5) || lease.ValidFor(r, 6) || lease.ValidFor(nil, 5) {
		t.Fatal("lease valid for foreign registry/source")
	}
	lease.Close()
	lease.Close() // must not release a second token
	if lease.ValidFor(r, 5) {
		t.Fatal("closed lease still valid")
	}
	next, err := r.Acquire(context.Background(), 5)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := r.Acquire(ctx, 5); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("double Close minted an extra token: %v", err)
	}
	next.Close()

	var nilLease *Lease
	if nilLease.SourceID() != 0 || nilLease.ValidFor(r, 5) || nilLease.Close() != nil {
		t.Fatal("nil lease mishandled")
	}
}

func TestZeroValueRegistryUsable(t *testing.T) {
	var r Registry
	lease, err := r.Acquire(context.Background(), 1)
	if err != nil {
		t.Fatal(err)
	}
	lease.Close()
}

func TestConcurrentAcquireMutualExclusion(t *testing.T) {
	r := New()
	var inside, maxInside atomic.Int64
	var wg sync.WaitGroup
	for range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 10 {
				lease, err := r.Acquire(context.Background(), 9)
				if err != nil {
					t.Error(err)
					return
				}
				n := inside.Add(1)
				for {
					m := maxInside.Load()
					if n <= m || maxInside.CompareAndSwap(m, n) {
						break
					}
				}
				inside.Add(-1)
				lease.Close()
			}
		}()
	}
	wg.Wait()
	if maxInside.Load() != 1 {
		t.Fatalf("max concurrent holders = %d, want 1", maxInside.Load())
	}
	if len(r.entries) != 0 {
		t.Fatalf("entries leaked: %v", r.entries)
	}
}

func TestLeaseContextRoundTrip(t *testing.T) {
	if LeaseFromContext(context.Background()) != nil {
		t.Fatal("empty context yielded a lease")
	}
	r := New()
	lease, _ := r.Acquire(context.Background(), 2)
	defer lease.Close()
	ctx := WithLease(context.Background(), lease)
	if LeaseFromContext(ctx) != lease {
		t.Fatal("lease not carried by context")
	}
	// Carrying transfers no ownership: lease stays valid until owner closes.
	if !lease.ValidFor(r, 2) {
		t.Fatal("context carriage invalidated lease")
	}
}

func TestLocalMutationCheckRunsOnceAndRetainsResult(t *testing.T) {
	if err := CheckLocalMutation(context.Background()); err != nil {
		t.Fatalf("no check installed: %v", err)
	}
	denied := errors.New("denied")
	var calls atomic.Int64
	ctx := WithLocalMutationCheck(context.Background(), func(context.Context) error {
		calls.Add(1)
		return denied
	})
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := CheckLocalMutation(ctx); !errors.Is(err, denied) {
				t.Errorf("concurrent check: %v", err)
			}
		}()
	}
	wg.Wait()
	if err := CheckLocalMutation(ctx); !errors.Is(err, denied) {
		t.Fatalf("retained result: %v", err)
	}
	if calls.Load() != 1 {
		t.Fatalf("check ran %d times, want 1", calls.Load())
	}
	// Nil check installs nothing.
	ctx2 := WithLocalMutationCheck(context.Background(), nil)
	if err := CheckLocalMutation(ctx2); err != nil {
		t.Fatalf("nil check: %v", err)
	}
}
