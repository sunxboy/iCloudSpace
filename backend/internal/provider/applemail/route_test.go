package applemail

// Characterization tests for the ResolveRoute reference guard, written
// before the Cycle 8 helper extraction. Hermetic: guard failures return
// before any client use, and a closed operation makes the guard-passing
// path stop at client() with ErrConflict instead of touching a session.
// The provider route-resolution call itself needs a live session and is
// left untouched.

import (
	"context"
	"errors"
	"testing"
	"time"

	"icloudspace/internal/mailout"
)

var routeTestNow = time.Unix(1_700_000_000, 0)

func routeTestOperation() (*operation, mailout.Route, mailout.Reference) {
	route := mailout.Route{
		SourceID: 1, AddressID: 2, Alias: "alias@icloud.com",
		Recipient: "friend@example.com", ProviderFrom: "owner@example.com",
		OwnerVerified: true, Active: true, CheckedAt: routeTestNow.UnixNano(),
	}
	reference := mailout.Reference{ContextKey: "ctx", OwnerKey: "owner", Nonce: "nonce", ID: "ref-1"}
	op := &operation{
		provider: &Provider{config: Config{Clock: func() time.Time { return routeTestNow }}},
		scope: mailout.Scope{
			Source:  mailout.Source{ID: 1},
			Address: mailout.Address{ID: 2},
		},
		route: route,
		references: map[string]referenceProof{
			referenceID(reference): {reference: reference, relay: "relay@icloud.com", from: "Owner@Example.com"},
		},
		closed: true,
	}
	return op, route, reference
}

func TestResolveRouteGuardPassesToClosedClient(t *testing.T) {
	op, route, reference := routeTestOperation()
	receipt, err := op.ResolveRoute(context.Background(), route, reference)
	if !errors.Is(err, mailout.ErrConflict) {
		t.Fatalf("ResolveRoute err = %v, want ErrConflict from closed client", err)
	}
	if receipt != (mailout.RouteReceipt{Outcome: mailout.NotSent, Matched: true}) {
		t.Fatalf("receipt = %+v, want NotSent/Matched", receipt)
	}
	if op.routeAttempted {
		t.Fatal("routeAttempted set before a client was obtained")
	}
}

func TestResolveRouteGuardRejects(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(op *operation, route *mailout.Route, reference *mailout.Reference)
	}{
		{"already attempted", func(op *operation, _ *mailout.Route, _ *mailout.Reference) {
			op.routeAttempted = true
		}},
		{"unknown reference", func(_ *operation, _ *mailout.Route, reference *mailout.Reference) {
			reference.Nonce = "other"
		}},
		{"proof reference mismatch", func(op *operation, _ *mailout.Route, reference *mailout.Reference) {
			proof := op.references[referenceID(*reference)]
			proof.reference.ID = "ref-2"
			op.references[referenceID(*reference)] = proof
		}},
		{"route differs from validated route", func(_ *operation, route *mailout.Route, _ *mailout.Reference) {
			route.Recipient = "someone-else@example.com"
		}},
		{"route source mismatch", func(op *operation, _ *mailout.Route, _ *mailout.Reference) {
			op.scope.Source.ID = 9
		}},
		{"route not owner verified", func(op *operation, route *mailout.Route, _ *mailout.Reference) {
			route.OwnerVerified = false
			op.route = *route
		}},
		{"route stale", func(op *operation, route *mailout.Route, _ *mailout.Reference) {
			route.CheckedAt = routeTestNow.Add(-time.Minute).UnixNano()
			op.route = *route
		}},
		{"proof from mismatch", func(op *operation, _ *mailout.Route, reference *mailout.Reference) {
			proof := op.references[referenceID(*reference)]
			proof.from = "stranger@example.com"
			op.references[referenceID(*reference)] = proof
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			op, route, reference := routeTestOperation()
			tc.mutate(op, &route, &reference)
			receipt, err := op.ResolveRoute(context.Background(), route, reference)
			if !errors.Is(err, mailout.ErrReference) {
				t.Fatalf("ResolveRoute err = %v, want ErrReference", err)
			}
			if receipt != (mailout.RouteReceipt{Outcome: mailout.NotSent, Matched: true}) {
				t.Fatalf("receipt = %+v, want NotSent/Matched", receipt)
			}
		})
	}
}
