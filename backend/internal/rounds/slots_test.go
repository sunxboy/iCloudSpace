package rounds

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"icloudspace/internal/sourceguard"
)

func TestNewSlotsValidation(t *testing.T) {
	if _, err := NewSlots(nil, 2); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil registry err = %v", err)
	}
	if _, err := NewSlots(sourceguard.New(), 0); !errors.Is(err, ErrInvalid) {
		t.Fatalf("zero capacity err = %v", err)
	}
	slots, err := NewSlots(sourceguard.New(), 3)
	if err != nil {
		t.Fatal(err)
	}
	if slots.Capacity() != 3 || slots.Active() != 0 {
		t.Fatalf("capacity/active = %d/%d", slots.Capacity(), slots.Active())
	}
}

func TestSlotsCapacityAndPermitLifecycle(t *testing.T) {
	registry := sourceguard.New()
	slots, err := NewSlots(registry, 2)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	lease1, err := registry.Acquire(ctx, 1)
	if err != nil {
		t.Fatal(err)
	}
	defer lease1.Close()
	lease2, err := registry.Acquire(ctx, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer lease2.Close()
	lease3, err := registry.Acquire(ctx, 3)
	if err != nil {
		t.Fatal(err)
	}
	defer lease3.Close()

	p1, err := slots.Acquire(ctx, lease1)
	if err != nil {
		t.Fatal(err)
	}
	p2, err := slots.Acquire(ctx, lease2)
	if err != nil {
		t.Fatal(err)
	}
	if slots.Active() != 2 || !slots.Owns(p1, lease1) || slots.Owns(p1, lease2) {
		t.Fatalf("active/owns wrong: active=%d", slots.Active())
	}
	// Capacity exhausted: third acquire waits and times out.
	short, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	if _, err := slots.Acquire(short, lease3); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("over-capacity acquire err = %v", err)
	}
	if err := p1.Close(); err != nil {
		t.Fatal(err)
	}
	if err := p1.Close(); err != nil { // idempotent, no double token return
		t.Fatal(err)
	}
	if slots.Active() != 1 {
		t.Fatalf("active after close = %d, want 1", slots.Active())
	}
	p3, err := slots.Acquire(ctx, lease3)
	if err != nil {
		t.Fatalf("acquire after release: %v", err)
	}
	_ = p2.Close()
	_ = p3.Close()
	if slots.Active() != 0 {
		t.Fatalf("active at end = %d", slots.Active())
	}
}

func TestSlotsRejectForeignOrStaleGate(t *testing.T) {
	registry := sourceguard.New()
	slots, err := NewSlots(registry, 1)
	if err != nil {
		t.Fatal(err)
	}
	foreign, err := sourceguard.New().Acquire(context.Background(), 1)
	if err != nil {
		t.Fatal(err)
	}
	defer foreign.Close()
	if _, err := slots.Acquire(context.Background(), foreign); !errors.Is(err, ErrInvalid) {
		t.Fatalf("foreign gate err = %v, want ErrInvalid", err)
	}
	if _, err := slots.Acquire(context.Background(), nil); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil gate err = %v, want ErrInvalid", err)
	}
}

func TestSlotsConcurrentAcquire(t *testing.T) {
	registry := sourceguard.New()
	slots, err := NewSlots(registry, 4)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	maxActive := 0
	for g := range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			lease, err := registry.Acquire(context.Background(), int64(g+1))
			if err != nil {
				t.Errorf("registry acquire: %v", err)
				return
			}
			defer lease.Close()
			for range 25 {
				permit, err := slots.Acquire(context.Background(), lease)
				if err != nil {
					t.Errorf("slots acquire: %v", err)
					return
				}
				mu.Lock()
				if slots.Active() > maxActive {
					maxActive = slots.Active()
				}
				mu.Unlock()
				_ = permit.Close()
			}
		}()
	}
	wg.Wait()
	if maxActive > 4 {
		t.Fatalf("max active permits = %d, capacity 4", maxActive)
	}
	if slots.Active() != 0 {
		t.Fatalf("active at end = %d", slots.Active())
	}
}
