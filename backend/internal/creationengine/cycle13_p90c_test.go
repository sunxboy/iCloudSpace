package creationengine

import (
	"context"
	"testing"
)

// Characterization (Cycle 13 batch C): policy entry gates reject before
// storage; Set validates settings even on a nil engine.
func TestCycle13PolicyEntryGates(t *testing.T) {
	ctx := context.Background()
	var e *Engine
	if _, err := e.Set(ctx, 1, 0, Settings{MaximumAddresses: -1, AttemptsPerRound: 1}); err != ErrInvalid {
		t.Fatalf("negative maximum: %v", err)
	}
	if _, err := e.Set(ctx, 1, 0, Settings{AttemptsPerRound: 0}); err != ErrInvalid {
		t.Fatalf("zero attempts: %v", err)
	}
	if _, err := e.Set(ctx, 1, 0, Settings{AttemptsPerRound: MaximumAttempts + 1}); err != ErrInvalid {
		t.Fatalf("attempts over max: %v", err)
	}
	if _, err := e.Set(ctx, 1, 0, Settings{AttemptsPerRound: 1}); err != ErrInvalid {
		t.Fatalf("nil engine change: %v", err)
	}
	if _, err := e.Enable(ctx, 0, 0); err != ErrInvalid {
		t.Fatalf("enable bad source: %v", err)
	}
	if _, err := e.Disable(ctx, 1, -1); err != ErrInvalid {
		t.Fatalf("disable bad revision: %v", err)
	}
	if _, err := e.Get(ctx, 0); err != ErrInvalid {
		t.Fatalf("get bad source: %v", err)
	}
}

func TestCycle13ApplyPolicyChange(t *testing.T) {
	eligibleSource := sourceState{kind: "apple", enabled: true, principal: true}
	base := Policy{ScheduleKind: "scheduled", AttemptsPerRound: 2, MaximumAddresses: 10}
	on, off := true, false
	p, err := applyPolicyChange(base, nil, &on, eligibleSource)
	if err != nil || !p.Enabled {
		t.Fatalf("enable eligible: %+v %v", p, err)
	}
	p, err = applyPolicyChange(base, nil, &off, eligibleSource)
	if err != nil || p.Enabled {
		t.Fatalf("disable: %+v %v", p, err)
	}
	if _, err = applyPolicyChange(base, nil, &on, sourceState{kind: "custom", enabled: true, principal: true}); err != ErrIneligible {
		t.Fatalf("enable custom source: %v", err)
	}
	settings := Settings{MaximumAddresses: 5, AttemptsPerRound: 3}
	p, err = applyPolicyChange(Policy{Enabled: true, ScheduleKind: "interval", AttemptsPerRound: 1}, &settings, nil, eligibleSource)
	if err != nil || p.MaximumAddresses != 5 || p.AttemptsPerRound != 3 || p.ScheduleKind != "scheduled" || p.IntervalMilliseconds != nil {
		t.Fatalf("settings apply: %+v %v", p, err)
	}
}
