package creationengine

import "testing"

// Characterization (Cycle 12 Task C): claim eligibility gate inputs.
func TestCycle12P90CEligible(t *testing.T) {
	cases := []struct {
		source sourceState
		want   bool
	}{
		{sourceState{kind: "apple_direct", enabled: true, principal: true}, true},
		{sourceState{kind: "apple_forwarded", enabled: true, principal: true}, true},
		{sourceState{kind: "custom", enabled: true, principal: true}, false},
		{sourceState{kind: "apple_direct", enabled: false, principal: true}, false},
		{sourceState{kind: "apple_direct", enabled: true, principal: false}, false},
	}
	for _, tc := range cases {
		if got := eligible(tc.source); got != tc.want {
			t.Errorf("eligible(%+v) = %v, want %v", tc.source, got, tc.want)
		}
	}
}

func TestCycle12P90CClaimGates(t *testing.T) {
	source := sourceState{kind: "apple_direct", enabled: true, principal: true}
	policy := Policy{ScheduleKind: "scheduled", AttemptsPerRound: MaximumAttempts}
	if err := claimEligibilityGate(source, policy); err != nil {
		t.Fatalf("eligible policy rejected: %v", err)
	}
	for _, mutate := range []func(*Policy){
		func(p *Policy) { p.ScheduleKind = "manual" },
		func(p *Policy) { p.AttemptsPerRound = 0 },
		func(p *Policy) { p.AttemptsPerRound = MaximumAttempts + 1 },
	} {
		changed := policy
		mutate(&changed)
		if err := claimEligibilityGate(source, changed); err != ErrIneligible {
			t.Errorf("policy %+v err = %v, want ErrIneligible", changed, err)
		}
	}
	if err := claimEligibilityGate(sourceState{kind: "custom", enabled: true, principal: true}, policy); err != ErrIneligible {
		t.Errorf("custom source err = %v, want ErrIneligible", err)
	}
	now := int64(1_000_000_000_000)
	cooldown := now + 1
	if err := claimTimingGate(Policy{CooldownUntil: &cooldown}, now); err != ErrNotDue {
		t.Errorf("cooldown err = %v, want ErrNotDue", err)
	}
	cooldown = now
	if err := claimTimingGate(Policy{CooldownUntil: &cooldown}, now); err != nil {
		t.Errorf("cooldown expiring now must pass: %v", err)
	}
	last := now - int64(MinimumInterval) + 1
	if err := claimTimingGate(Policy{LastAttemptedAt: &last}, now); err != ErrNotDue {
		t.Errorf("inside minimum interval err = %v, want ErrNotDue", err)
	}
	last = now - int64(MinimumInterval)
	if err := claimTimingGate(Policy{LastAttemptedAt: &last}, now); err != nil {
		t.Errorf("exactly at minimum interval must pass: %v", err)
	}
	if err := claimTimingGate(Policy{}, now); err != nil {
		t.Errorf("no timing facts must pass: %v", err)
	}
}
