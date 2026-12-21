package operationlog

import (
	"context"
	"errors"
	"strings"
	"testing"
)

// Characterization of WithActor/ContextActor/ActorRecord (Cycle 8): actor
// metadata is verified at install time and never carries a bearer.

func TestWithActorValidOperatorAndSystem(t *testing.T) {
	ctx, err := WithActor(context.Background(), Actor{
		Kind: "operator", Ref: "42", Origin: "203.0.113.7", RequestID: "req-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := ContextActor(ctx); got != (Actor{Kind: "operator", Ref: "42", Origin: "203.0.113.7", RequestID: "req-1"}) {
		t.Fatalf("actor = %+v", got)
	}

	ctx, err = WithActor(context.Background(), Actor{Kind: "system", Ref: "sync_worker"})
	if err != nil {
		t.Fatal(err)
	}
	if got := ContextActor(ctx); got.Kind != "system" || got.Ref != "sync_worker" || got.Origin != "" || got.RequestID != "" {
		t.Fatalf("system actor = %+v", got)
	}
}

func TestWithActorNormalizesOrigin(t *testing.T) {
	// IPv6 zone is stripped; the address is canonicalized.
	ctx, err := WithActor(context.Background(), Actor{Kind: "system", Ref: "worker", Origin: "FE80::1%eth0"})
	if err != nil {
		t.Fatal(err)
	}
	if got := ContextActor(ctx).Origin; got != "fe80::1" {
		t.Fatalf("zoned origin = %q, want fe80::1", got)
	}
	// A non-IP origin survives only as a plain token.
	ctx, err = WithActor(context.Background(), Actor{Kind: "system", Ref: "worker", Origin: "edge-1.internal"})
	if err != nil {
		t.Fatal(err)
	}
	if got := ContextActor(ctx).Origin; got != "edge-1.internal" {
		t.Fatalf("token origin = %q", got)
	}
}

func TestWithActorRejectsInvalidMetadata(t *testing.T) {
	valid := Actor{Kind: "operator", Ref: "42", Origin: "203.0.113.7", RequestID: "req-1"}
	cases := map[string]func(*Actor){
		"unknown kind":      func(a *Actor) { a.Kind = "address" },
		"empty kind":        func(a *Actor) { a.Kind = "" },
		"empty ref":         func(a *Actor) { a.Ref = "" },
		"ref with space":    func(a *Actor) { a.Ref = "4 2" },
		"secret-shaped ref": func(a *Actor) { a.Kind, a.Ref = "system", "access_token_value" },
		"operator zero":     func(a *Actor) { a.Ref = "0" },
		"operator negative": func(a *Actor) { a.Ref = "-1" },
		"operator leading0": func(a *Actor) { a.Ref = "042" },
		"operator plus":     func(a *Actor) { a.Ref = "+42" },
		"operator word":     func(a *Actor) { a.Ref = "forty-two" },
		"origin too long":   func(a *Actor) { a.Origin = strings.Repeat("a", 129) },
		"origin bad token":  func(a *Actor) { a.Origin = "not an origin!" },
		"request bad token": func(a *Actor) { a.RequestID = "req 1" },
		"request too long":  func(a *Actor) { a.RequestID = strings.Repeat("r", 129) },
	}
	for name, mutate := range cases {
		actor := valid
		mutate(&actor)
		if _, err := WithActor(context.Background(), actor); !errors.Is(err, ErrInvalid) {
			t.Fatalf("%s: err = %v, want ErrInvalid", name, err)
		}
	}
	if _, err := WithActor(nil, valid); !errors.Is(err, ErrInvalid) { //nolint:staticcheck // nil ctx is the case under test
		t.Fatalf("nil ctx err = %v, want ErrInvalid", err)
	}
}

func TestContextActorDefaultsToSystem(t *testing.T) {
	want := Actor{Kind: "system", Ref: "system"}
	if got := ContextActor(context.Background()); got != want {
		t.Fatalf("bare ctx actor = %+v, want %+v", got, want)
	}
	if got := ContextActor(nil); got != want { //nolint:staticcheck // nil ctx is the case under test
		t.Fatalf("nil ctx actor = %+v, want %+v", got, want)
	}
}

func TestActorRecordAttachesMetadata(t *testing.T) {
	ctx, err := WithActor(context.Background(), Actor{
		Kind: "operator", Ref: "7", Origin: "198.51.100.9", RequestID: "req-9",
	})
	if err != nil {
		t.Fatal(err)
	}
	record := ActorRecord(ctx, Record{
		Action: "credentials.issue",
		Fields: map[string]string{"component": "worker"},
	})
	if record.ActorKind != "operator" || record.ActorRef != "7" || record.Origin != "198.51.100.9" {
		t.Fatalf("record actor = %+v", record)
	}
	if record.Fields["component"] != "worker" || record.Fields["request_id"] != "req-9" {
		t.Fatalf("record fields = %v", record.Fields)
	}
	// Empty correlation key adopts the request id.
	if record.CorrelationKey != "req-9" {
		t.Fatalf("correlation = %q, want req-9", record.CorrelationKey)
	}
	// An existing correlation key is never overwritten, but request_id is
	// still recorded separately.
	record = ActorRecord(ctx, Record{CorrelationKey: "op-1"})
	if record.CorrelationKey != "op-1" || record.Fields["request_id"] != "req-9" {
		t.Fatalf("record = %+v fields=%v", record, record.Fields)
	}
	// Fields map is copied, not aliased.
	original := map[string]string{"component": "worker"}
	record = ActorRecord(ctx, Record{Fields: original})
	record.Fields["component"] = "tampered"
	if original["component"] != "worker" {
		t.Fatal("ActorRecord aliased caller's fields map")
	}
	// No request id: no request_id field, correlation untouched.
	record = ActorRecord(context.Background(), Record{})
	if record.ActorKind != "system" || record.ActorRef != "system" {
		t.Fatalf("default record actor = %+v", record)
	}
	if _, ok := record.Fields["request_id"]; ok || record.CorrelationKey != "" {
		t.Fatalf("default record = %+v fields=%v", record, record.Fields)
	}
}
