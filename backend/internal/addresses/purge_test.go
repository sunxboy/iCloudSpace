package addresses

import (
	"context"
	"errors"
	"testing"
)

// Characterization tests for purge input validation (Cycle 12 breadth,
// written before extracting replay/confirm helpers from purge.go).
// Invalid inputs must fail before any storage access (nil db here).
func TestPurgeArchivedValidation(t *testing.T) {
	service := &Service{}
	cases := []HMEDeleteInput{
		{},
		{AddressID: 1},
		{AddressID: 1, ExpectedRevision: 1},
		{AddressID: 1, ExpectedRevision: 1, RequestKey: "purge-1"},
		{AddressID: 0, ExpectedRevision: 1, RequestKey: "purge-1", OwnerKey: "owner-1"},
	}
	for i, in := range cases {
		_, err := service.PurgeArchived(context.Background(), in)
		var fieldErr *FieldError
		if !errors.As(err, &fieldErr) || fieldErr.Field != "archive_purge" {
			t.Fatalf("case %d err = %v, want archive_purge FieldError", i, err)
		}
	}
}

func TestQueryPurgeValidation(t *testing.T) {
	service := &Service{}
	for _, tc := range []struct {
		addressID int64
		key       string
		owner     string
	}{
		{0, "purge-1", "owner-1"},
		{1, "", "owner-1"},
		{1, "purge-1", ""},
	} {
		_, err := service.QueryPurge(context.Background(), tc.addressID, tc.key, tc.owner)
		var fieldErr *FieldError
		if !errors.As(err, &fieldErr) || fieldErr.Field != "archive_purge_query" {
			t.Fatalf("QueryPurge(%+v) err = %v, want archive_purge_query FieldError", tc, err)
		}
	}
}
