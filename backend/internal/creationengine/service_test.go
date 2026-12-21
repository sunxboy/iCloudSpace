package creationengine

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
)

// Characterization tests for New validation and code/key helpers
// (Cycle 12 breadth, written before extracting option normalization).
func TestNewRejectsIncompleteComposition(t *testing.T) {
	if _, err := New(context.Background(), nil, "inst", nil, nil, nil, Options{}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil db err = %v, want ErrInvalid", err)
	}
	fake := &fakeDB{}
	db := sql.OpenDB(fakeConnector{db: fake})
	defer db.Close()
	// fakeDB returns no installation row, so a fully wired call still
	// fails the installation binding before option validation.
	if _, err := New(context.Background(), db, "", nil, nil, nil, Options{}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("empty installation err = %v, want ErrInvalid", err)
	}
}

func TestSafeCode(t *testing.T) {
	if got := safeCode("creation_failed:retry-1.x"); got != "creation_failed:retry-1.x" {
		t.Fatalf("safeCode valid = %q", got)
	}
	if got := safeCode("bad code!"); got != "creation_failed" {
		t.Fatalf("safeCode invalid = %q", got)
	}
	if got := safeCode(strings.Repeat("a", 81)); got != "creation_failed" {
		t.Fatalf("safeCode long = %q", got)
	}
}

func TestOperationKeyShape(t *testing.T) {
	owner := "creation-v1:" + strings.Repeat("ab", 24)
	key := operationKey(7, owner)
	if !strings.HasPrefix(key, "auto_") || len(key) != len("auto_")+64 {
		t.Fatalf("operationKey = %q", key)
	}
	if operationKey(7, owner) != key {
		t.Fatal("operationKey must be deterministic")
	}
	if operationKey(0, owner) != "" || operationKey(7, "owner") != "" {
		t.Fatal("operationKey must reject invalid id/owner")
	}
}
