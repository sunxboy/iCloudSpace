package addressauth

import (
	"context"
	"errors"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// credentialGate is the revocation barrier: a pending writer stops
// admission of new readers, waiting is cancelable, and release is
// idempotent. These tests lock that contract under -race.

func TestGateReadersShareAndReleaseIdempotent(t *testing.T) {
	var g credentialGate
	ctx := context.Background()
	r1, err := g.read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	r2, err := g.read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	r1()
	r1() // idempotent: must not decrement twice
	// Writer still blocked by r2.
	wctx, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	if _, err := g.write(wctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("write with active reader err = %v, want deadline", err)
	}
	r2()
	w, err := g.write(ctx)
	if err != nil {
		t.Fatalf("write after readers released: %v", err)
	}
	w()
	w()
}

func TestGateWriterExcludesReadersAndWriters(t *testing.T) {
	var g credentialGate
	ctx := context.Background()
	w, err := g.write(ctx)
	if err != nil {
		t.Fatal(err)
	}
	short, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	if _, err := g.read(short); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("read during write err = %v", err)
	}
	short2, cancel2 := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel2()
	if _, err := g.write(short2); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("second write err = %v", err)
	}
	w()
	r, err := g.read(ctx)
	if err != nil {
		t.Fatalf("read after write released: %v", err)
	}
	r()
}

func TestGatePendingWriterStopsNewReaders(t *testing.T) {
	var g credentialGate
	ctx := context.Background()
	r1, err := g.read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	writerDone := make(chan func(), 1)
	go func() {
		w, err := g.write(ctx)
		if err != nil {
			t.Errorf("queued write: %v", err)
			writerDone <- func() {}
			return
		}
		writerDone <- w
	}()
	// Give the writer time to register as waiting.
	deadline := time.Now().Add(2 * time.Second)
	for {
		g.mu.Lock()
		waiting := g.waitingWriters
		g.mu.Unlock()
		if waiting == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("writer never registered as waiting")
		}
		time.Sleep(time.Millisecond)
	}
	// New readers must not jump ahead of the pending writer.
	short, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	if _, err := g.read(short); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("reader jumped pending writer, err = %v", err)
	}
	r1()
	select {
	case w := <-writerDone:
		w()
	case <-time.After(2 * time.Second):
		t.Fatal("writer never admitted after reader released")
	}
}

func TestGateCanceledWaiterDoesNotLeakCounts(t *testing.T) {
	var g credentialGate
	ctx := context.Background()
	w, err := g.write(ctx)
	if err != nil {
		t.Fatal(err)
	}
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := g.read(canceled); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled read err = %v", err)
	}
	if _, err := g.write(canceled); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled write err = %v", err)
	}
	w()
	// Gate is usable again: counts were not leaked by canceled waiters.
	r, err := g.read(ctx)
	if err != nil {
		t.Fatalf("read after canceled waiters: %v", err)
	}
	r()
	w2, err := g.write(ctx)
	if err != nil {
		t.Fatalf("write after canceled waiters: %v", err)
	}
	w2()
}

func TestGateConcurrentReadersAndWriters(t *testing.T) {
	var g credentialGate
	ctx := context.Background()
	var wg sync.WaitGroup
	var activeWriters, activeReaders, maxWriters atomic.Int32
	var overlap atomic.Bool
	hold := func() {
		runtime.Gosched()
		time.Sleep(200 * time.Microsecond)
	}
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 50 {
				r, err := g.read(ctx)
				if err != nil {
					t.Errorf("read: %v", err)
					return
				}
				activeReaders.Add(1)
				if activeWriters.Load() > 0 {
					overlap.Store(true)
				}
				hold()
				activeReaders.Add(-1)
				r()
			}
		}()
	}
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 25 {
				w, err := g.write(ctx)
				if err != nil {
					t.Errorf("write: %v", err)
					return
				}
				n := activeWriters.Add(1)
				for {
					old := maxWriters.Load()
					if n <= old || maxWriters.CompareAndSwap(old, n) {
						break
					}
				}
				if activeReaders.Load() > 0 {
					overlap.Store(true)
				}
				hold()
				activeWriters.Add(-1)
				w()
			}
		}()
	}
	wg.Wait()
	if maxWriters.Load() > 1 {
		t.Fatalf("max concurrent writers = %d, want 1", maxWriters.Load())
	}
	if overlap.Load() {
		t.Fatal("writer overlapped a reader")
	}
}
