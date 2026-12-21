package mailout

import (
	"context"
	"errors"
	"testing"
)

// Characterization fences for bootstrapHeld gates (Cycle 22): an
// unknown/preparing reference, a query-only row, missing authorization,
// a non-Apple-direct source, or a non-reserved state must return
// reference_pending without binding or touching the provider — an
// unknown outcome is never auto-retried with another APPEND/Seed.

func TestBootstrapHeldGatesNeverRetryUnknown(t *testing.T) {
	appleScope := Scope{Source: Source{Kind: "apple_direct"}}
	cases := []struct {
		name         string
		initialState string
		authorized   bool
		scope        Scope
		row          contextRow
	}{
		{"candidate unknown", "candidate_unknown", true, appleScope,
			contextRow{Evidence: Evidence{State: "reserved"}}},
		{"preparing", "preparing", true, appleScope,
			contextRow{Evidence: Evidence{State: "reserved"}}},
		{"seed unknown", "seed_unknown", true, appleScope,
			contextRow{Evidence: Evidence{State: "draft_ready"}}},
		{"unauthorized", "reserved", false, appleScope,
			contextRow{Evidence: Evidence{State: "reserved"}}},
		{"query only", "reserved", true, appleScope,
			contextRow{Evidence: Evidence{State: "reserved", QueryOnly: true}}},
		{"non apple direct", "reserved", true, Scope{Source: Source{Kind: "custom"}},
			contextRow{Evidence: Evidence{State: "reserved"}}},
		{"wrong state", "ready", true, appleScope,
			contextRow{Evidence: Evidence{State: "ready"}}},
		{"failed state", "failed", true, appleScope,
			contextRow{Evidence: Evidence{State: "failed"}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			bound := false
			s := &Service{}
			status, err := s.bootstrapHeld(context.Background(), nil, tc.scope, Route{}, tc.row, tc.initialState, tc.authorized,
				func() error { bound = true; return nil })
			if err != nil {
				t.Fatalf("err = %v, want nil pending", err)
			}
			if status.Code != "reference_pending" {
				t.Fatalf("code = %q, want reference_pending", status.Code)
			}
			if bound {
				t.Fatal("gated bootstrap must not bind the context request")
			}
		})
	}
}

func TestBootstrapHeldBindFailureAborts(t *testing.T) {
	s := &Service{}
	row := contextRow{Evidence: Evidence{State: "reserved"}}
	scope := Scope{Source: Source{Kind: "apple_direct"}}
	bindErr := errors.New("bind failed")
	status, err := s.bootstrapHeld(context.Background(), nil, scope, Route{}, row, "reserved", true,
		func() error { return bindErr })
	if !errors.Is(err, bindErr) || status.Code != "" {
		t.Fatalf("status=%+v err=%v, want empty status + bind error", status, err)
	}
}

func TestObserveReceiptTriState(t *testing.T) {
	// APPEND: only matched Accepted/Rejected or explicit NotSent settle.
	if got := observeAppendReceipt(AppendReceipt{Outcome: NotSent}); got != NotSent {
		t.Fatalf("append not_sent = %v", got)
	}
	if got := observeAppendReceipt(AppendReceipt{Matched: true, Outcome: Accepted}); got != Accepted {
		t.Fatalf("append matched accepted = %v", got)
	}
	if got := observeAppendReceipt(AppendReceipt{Matched: true, Outcome: Rejected}); got != Rejected {
		t.Fatalf("append matched rejected = %v", got)
	}
	if got := observeAppendReceipt(AppendReceipt{Outcome: Accepted}); got != Unknown {
		t.Fatalf("append unmatched accepted = %v, want Unknown", got)
	}
	if got := observeAppendReceipt(AppendReceipt{Matched: true, Outcome: Unknown}); got != Unknown {
		t.Fatalf("append matched unknown = %v", got)
	}

	// Seed: IDs recorded only on a matched receipt for this plan.
	doc := &contextDocument{Plan: BootstrapPlan{RPCID: "rpc-1"}}
	row := &contextRow{}
	observed, err := observeSeedReceipt(RPCReceipt{Matched: true, RPCID: "rpc-1", Outcome: Accepted, UpstreamID: "seed-1", ObservedMessageID: "<seed@example.com>"}, doc, row)
	if err != nil || observed != Accepted || row.SeedID != "seed-1" || row.SeedMessageID != "<seed@example.com>" {
		t.Fatalf("seed accepted = %v, %v, row=%+v", observed, err, row.Evidence)
	}
	row = &contextRow{}
	observed, err = observeSeedReceipt(RPCReceipt{Matched: true, RPCID: "rpc-other", Outcome: Accepted, UpstreamID: "seed-2"}, doc, row)
	if err != nil || observed != Unknown || row.SeedID != "" {
		t.Fatalf("seed unmatched = %v, %v, seedID=%q, want Unknown", observed, err, row.SeedID)
	}
	observed, err = observeSeedReceipt(RPCReceipt{Outcome: NotSent}, doc, &contextRow{})
	if err != nil || observed != NotSent {
		t.Fatalf("seed not_sent = %v, %v", observed, err)
	}
	if _, err = observeSeedReceipt(RPCReceipt{Matched: true, RPCID: "rpc-1", Outcome: Accepted, ObservedMessageID: "bad\x00id"}, doc, &contextRow{}); !errors.Is(err, ErrProvider) {
		t.Fatalf("seed bad message id err = %v, want ErrProvider", err)
	}
}

func TestBootstrapAppendBudgetStatusPending(t *testing.T) {
	s := &Service{}
	row := contextRow{Evidence: Evidence{State: "reserved"}}
	doc := &contextDocument{}
	_, status, proceed, err := s.bootstrapAppend(context.Background(), nil, Scope{}, Route{}, row, doc)
	if proceed || !errors.Is(err, ErrBudget) || status.Code != "reference_pending" {
		t.Fatalf("status=%+v proceed=%v err=%v, want reference_pending + ErrBudget", status, proceed, err)
	}
}
