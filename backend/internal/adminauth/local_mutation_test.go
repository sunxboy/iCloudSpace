package adminauth

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"strings"
	"testing"
)

// Characterization of VerifyLocalMutationTx (Cycle 8) against a hermetic
// fake driver: every authority fence must hold on the caller's tx.

type mutationFake struct {
	operatorRow []driver.Value // session_epoch, enabled; nil => no rows
	operatorErr error
	sessionRow  []driver.Value // operator_id, session_epoch, expires_at, revoked_at, csrf_hash
	sessionErr  error
	now         int64
	clockErr    error
	queries     int
}

func (f *mutationFake) handler(query string) (driver.Rows, error) {
	f.queries++
	switch {
	case strings.Contains(query, "FROM space.operators"):
		if f.operatorErr != nil {
			return nil, f.operatorErr
		}
		if f.operatorRow == nil {
			return &mutationRows{cols: 2}, nil
		}
		return &mutationRows{cols: 2, data: [][]driver.Value{f.operatorRow}}, nil
	case strings.Contains(query, "FROM space.operator_sessions"):
		if f.sessionErr != nil {
			return nil, f.sessionErr
		}
		if f.sessionRow == nil {
			return &mutationRows{cols: 5}, nil
		}
		return &mutationRows{cols: 5, data: [][]driver.Value{f.sessionRow}}, nil
	case strings.Contains(query, "space.clock_ns()"):
		if f.clockErr != nil {
			return nil, f.clockErr
		}
		return &mutationRows{cols: 1, data: [][]driver.Value{{f.now}}}, nil
	default:
		return nil, errors.New("unexpected query: " + query)
	}
}

type mutationRows struct {
	cols int
	data [][]driver.Value
	idx  int
}

func (r *mutationRows) Columns() []string {
	cols := make([]string, r.cols)
	for i := range cols {
		cols[i] = "c"
	}
	return cols
}
func (r *mutationRows) Close() error { return nil }
func (r *mutationRows) Next(dest []driver.Value) error {
	if r.idx >= len(r.data) {
		return io.EOF
	}
	copy(dest, r.data[r.idx])
	r.idx++
	return nil
}

type mutationConnector struct{ fake *mutationFake }

func (c mutationConnector) Connect(context.Context) (driver.Conn, error) {
	return &mutationConn{fake: c.fake}, nil
}
func (c mutationConnector) Driver() driver.Driver { return mutationDriver{} }

type mutationDriver struct{}

func (mutationDriver) Open(string) (driver.Conn, error) { return nil, errors.New("unused") }

type mutationConn struct{ fake *mutationFake }

func (c *mutationConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("unused") }
func (c *mutationConn) Close() error                        { return nil }
func (c *mutationConn) Begin() (driver.Tx, error) {
	return c.BeginTx(context.Background(), driver.TxOptions{})
}
func (c *mutationConn) BeginTx(context.Context, driver.TxOptions) (driver.Tx, error) {
	return mutationTx{}, nil
}
func (c *mutationConn) QueryContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Rows, error) {
	return c.fake.handler(query)
}
func (c *mutationConn) ExecContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Result, error) {
	return nil, errors.New("unexpected exec: " + query)
}

type mutationTx struct{}

func (mutationTx) Commit() error   { return nil }
func (mutationTx) Rollback() error { return nil }

const (
	mutationSession = "session-token"
	mutationCSRF    = "csrf-token"
	mutationNow     = int64(1_700_000_000_000_000_000)
)

func mutationFixture(t *testing.T) (*Service, *sql.Tx, *mutationFake) {
	t.Helper()
	fake := &mutationFake{
		operatorRow: []driver.Value{int64(5), true},
		sessionRow:  []driver.Value{int64(7), int64(5), mutationNow + 1_000_000, nil, tokenHash(mutationCSRF)},
		now:         mutationNow,
	}
	db := sql.OpenDB(mutationConnector{fake: fake})
	t.Cleanup(func() { _ = db.Close() })
	tx, err := db.BeginTx(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = tx.Rollback() })
	return &Service{}, tx, fake
}

func TestVerifyLocalMutationTxAcceptsCurrentAuthority(t *testing.T) {
	service, tx, _ := mutationFixture(t)
	if err := service.VerifyLocalMutationTx(context.Background(), tx, mutationSession, mutationCSRF, 7); err != nil {
		t.Fatalf("valid authority rejected: %v", err)
	}
}

func TestVerifyLocalMutationTxValidation(t *testing.T) {
	service, tx, fake := mutationFixture(t)
	ctx := context.Background()
	var nilService *Service
	if err := nilService.VerifyLocalMutationTx(ctx, tx, mutationSession, mutationCSRF, 7); !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("nil service err = %v", err)
	}
	if err := service.VerifyLocalMutationTx(ctx, nil, mutationSession, mutationCSRF, 7); !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("nil tx err = %v", err)
	}
	for name, call := range map[string]func() error{
		"zero operator": func() error { return service.VerifyLocalMutationTx(ctx, tx, mutationSession, mutationCSRF, 0) },
		"empty session": func() error { return service.VerifyLocalMutationTx(ctx, tx, "", mutationCSRF, 7) },
		"empty csrf":    func() error { return service.VerifyLocalMutationTx(ctx, tx, mutationSession, "", 7) },
		"oversize token": func() error {
			return service.VerifyLocalMutationTx(ctx, tx, strings.Repeat("s", MaxOpaqueTokenBytes+1), mutationCSRF, 7)
		},
	} {
		if err := call(); !errors.Is(err, ErrUnauthenticated) {
			t.Fatalf("%s err = %v, want ErrUnauthenticated", name, err)
		}
	}
	if fake.queries != 0 {
		t.Fatal("validation failures must not reach storage")
	}
}

func TestVerifyLocalMutationTxAuthorityFences(t *testing.T) {
	ctx := context.Background()
	cases := map[string]func(*mutationFake){
		"operator missing":  func(f *mutationFake) { f.operatorRow = nil },
		"operator disabled": func(f *mutationFake) { f.operatorRow[1] = false },
		"session missing":   func(f *mutationFake) { f.sessionRow = nil },
		"owner mismatch":    func(f *mutationFake) { f.sessionRow[0] = int64(8) },
		"epoch mismatch":    func(f *mutationFake) { f.sessionRow[1] = int64(6) },
		"revoked":           func(f *mutationFake) { f.sessionRow[3] = mutationNow - 1 },
		"expires at now":    func(f *mutationFake) { f.sessionRow[2] = mutationNow },
		"expired":           func(f *mutationFake) { f.sessionRow[2] = mutationNow - 1 },
		"csrf mismatch":     func(f *mutationFake) { f.sessionRow[4] = tokenHash("other-csrf") },
	}
	for name, mutate := range cases {
		service, tx, fake := mutationFixture(t)
		mutate(fake)
		if err := service.VerifyLocalMutationTx(ctx, tx, mutationSession, mutationCSRF, 7); !errors.Is(err, ErrUnauthenticated) {
			t.Fatalf("%s err = %v, want ErrUnauthenticated", name, err)
		}
	}
	// Expiry one tick in the future is still current.
	service, tx, fake := mutationFixture(t)
	fake.sessionRow[2] = mutationNow + 1
	if err := service.VerifyLocalMutationTx(ctx, tx, mutationSession, mutationCSRF, 7); err != nil {
		t.Fatalf("expiry now+1 rejected: %v", err)
	}
}

func TestVerifyLocalMutationTxStorageErrorsPropagate(t *testing.T) {
	ctx := context.Background()
	boom := errors.New("storage boom")
	for name, mutate := range map[string]func(*mutationFake){
		"operator query": func(f *mutationFake) { f.operatorErr = boom },
		"session query":  func(f *mutationFake) { f.sessionErr = boom },
		"clock query":    func(f *mutationFake) { f.clockErr = boom },
	} {
		service, tx, fake := mutationFixture(t)
		mutate(fake)
		if err := service.VerifyLocalMutationTx(ctx, tx, mutationSession, mutationCSRF, 7); !errors.Is(err, boom) {
			t.Fatalf("%s err = %v, want raw storage error", name, err)
		}
	}
}

func TestVerifyLocalMutationTxCanceledContext(t *testing.T) {
	service, tx, _ := mutationFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	// The fake driver ignores ctx, so this locks the final ctx.Err()
	// return: a canceled caller never gets a clean authority verdict.
	if err := service.VerifyLocalMutationTx(ctx, tx, mutationSession, mutationCSRF, 7); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled ctx err = %v, want context.Canceled", err)
	}
}
