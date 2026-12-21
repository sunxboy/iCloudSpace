package operationlog

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"testing"
)

// Characterization tests for audit/record validation (Cycle 12 breadth,
// written before extracting validation helpers from postgres.go).
// Invalid inputs must be rejected before any SQL is attempted.
func TestRecordAuditTxValidation(t *testing.T) {
	valid := Record{
		OccurredAt: 1, ActorKind: "operator", ActorRef: "op-1",
		Action: "purge", ResourceKind: "address", ResourceRef: "a-1",
		Outcome: "success",
	}
	if err := RecordAuditTx(context.Background(), nil, valid); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil tx err = %v, want ErrInvalid", err)
	}
	tx := &sql.Tx{}
	bad := []Record{
		{},
		{OccurredAt: 1, ActorKind: "root", ActorRef: "op-1", Action: "purge", ResourceKind: "address", ResourceRef: "a-1", Outcome: "success"},
		{OccurredAt: 1, ActorKind: "operator", ActorRef: "bad ref!", Action: "purge", ResourceKind: "address", ResourceRef: "a-1", Outcome: "success"},
		{OccurredAt: 1, ActorKind: "operator", ActorRef: "op-1", Action: "", ResourceKind: "address", ResourceRef: "a-1", Outcome: "success"},
		{OccurredAt: 1, ActorKind: "operator", ActorRef: "op-1", Action: "purge", ResourceKind: "address", ResourceRef: "a-1", Outcome: "maybe"},
	}
	zero := int64(0)
	withSource := valid
	withSource.SourceID = &zero
	bad = append(bad, withSource)
	withCorrelation := valid
	withCorrelation.CorrelationKey = "bad key!"
	bad = append(bad, withCorrelation)
	for i, record := range bad {
		if err := RecordAuditTx(context.Background(), tx, record); !errors.Is(err, ErrInvalid) {
			t.Fatalf("case %d err = %v, want ErrInvalid", i, err)
		}
	}
}

func TestAuditsValidationBeforeStorage(t *testing.T) {
	service := &Service{}
	cases := []struct {
		filter AuditFilter
		page   Page
	}{
		{AuditFilter{}, Page{Limit: 0}},
		{AuditFilter{}, Page{Limit: 101}},
		{AuditFilter{}, Page{Limit: 10, Offset: -1}},
		{AuditFilter{}, Page{Limit: 10, Offset: math.MaxInt64}},
		{AuditFilter{Action: "bad action!"}, Page{Limit: 10}},
		{AuditFilter{Outcome: "maybe"}, Page{Limit: 10}},
	}
	for i, tc := range cases {
		result, err := service.Audits(context.Background(), tc.filter, tc.page)
		if !errors.Is(err, ErrInvalid) || result.Items == nil {
			t.Fatalf("case %d = %+v, %v; want empty items + ErrInvalid", i, result, err)
		}
	}
}

func TestRuntimeRejectsUnknownStream(t *testing.T) {
	ring, err := NewRing(Options{})
	if err != nil {
		t.Fatal(err)
	}
	service := &Service{ring: ring}
	if _, err := service.Runtime(context.Background(), "bogus", Filter{}, Cursor{Limit: 10}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("bogus stream err = %v, want ErrInvalid", err)
	}
	page, err := service.Runtime(context.Background(), "live", Filter{}, Cursor{Limit: 10})
	if err != nil || page.Stream != "live" || len(page.Items) != 0 {
		t.Fatalf("live page = %+v, %v", page, err)
	}
	if _, err := service.Runtime(context.Background(), "live", Filter{}, Cursor{Limit: 0}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("bad cursor err = %v, want ErrInvalid", err)
	}
}
