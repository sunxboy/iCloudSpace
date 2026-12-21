package creationengine

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
)

// Characterization tests for attempt reads/validation (Cycle 12
// breadth, written before extracting the pause attempt update).
type attemptScanner struct {
	values []any
	err    error
}

func (s attemptScanner) Scan(dest ...any) error {
	if s.err != nil {
		return s.err
	}
	for i, target := range dest {
		switch out := target.(type) {
		case *int64:
			*out = s.values[i].(int64)
		case *string:
			*out = s.values[i].(string)
		case *sql.NullString:
			*out = s.values[i].(sql.NullString)
		case *sql.NullInt64:
			*out = s.values[i].(sql.NullInt64)
		}
	}
	return nil
}

func TestReadAttemptDerivesOperationKey(t *testing.T) {
	owner := "creation-v1:" + strings.Repeat("cd", 24)
	attempt, err := readAttempt(attemptScanner{values: []any{
		int64(7), int64(3), int64(2), int64(100), int64(1), "claimed",
		sql.NullString{String: owner, Valid: true}, sql.NullString{},
		sql.NullInt64{Int64: 50, Valid: true}, sql.NullInt64{}, "", int64(10),
	}})
	if err != nil {
		t.Fatal(err)
	}
	if attempt.OwnerKey != owner || attempt.OperationKey != operationKey(7, owner) {
		t.Fatalf("attempt keys = %q %q", attempt.OwnerKey, attempt.OperationKey)
	}
	if attempt.ClaimedAt == nil || *attempt.ClaimedAt != 50 || attempt.FinishedAt != nil {
		t.Fatalf("attempt times = %v %v", attempt.ClaimedAt, attempt.FinishedAt)
	}
	if _, err := readAttempt(attemptScanner{err: sql.ErrNoRows}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("no rows err = %v, want ErrNotFound", err)
	}
	if _, err := readAttempt(attemptScanner{err: errors.New("db")}); !errors.Is(err, ErrStorage) {
		t.Fatalf("db err = %v, want ErrStorage", err)
	}
}

func TestAttemptValidation(t *testing.T) {
	var engine *Engine
	if _, err := engine.Attempt(context.Background(), 1, 1); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil engine Attempt err = %v", err)
	}
	if _, err := engine.Attempts(context.Background(), 1, 0, 10); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil engine Attempts err = %v", err)
	}
	if err := engine.Recover(context.Background()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil engine Recover err = %v", err)
	}
	live := &Engine{}
	if _, err := live.Attempts(context.Background(), 1, 0, 1001); !errors.Is(err, ErrInvalid) {
		t.Fatalf("oversized limit err = %v", err)
	}
	if _, err := live.Attempt(context.Background(), 0, 1); !errors.Is(err, ErrInvalid) {
		t.Fatalf("bad source err = %v", err)
	}
}
