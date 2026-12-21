package seenworker

// Characterization fence for the open blind-review minor: panic-path
// close ordering in process(). The deferred closes must run LIFO --
// connection first, while the source gate and global permit are still
// held -- and the gate/permit must be released even when the panic
// happens before a connection exists. The panic itself propagates.

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"io"
	"strings"
	"testing"
	"time"

	"icloudspace/internal/accounts"
	"icloudspace/internal/rounds"
	"icloudspace/internal/sourceguard"
	"icloudspace/internal/vault"
)

type panicFakeDB struct{ envelope []byte }

type panicConnector struct{ db *panicFakeDB }

func (c panicConnector) Connect(context.Context) (driver.Conn, error) {
	return &panicConn{db: c.db}, nil
}
func (c panicConnector) Driver() driver.Driver { return panicDriver{} }

type panicDriver struct{}

func (panicDriver) Open(string) (driver.Conn, error) { return nil, errors.New("use OpenDB") }

type panicConn struct{ db *panicFakeDB }
type panicTx struct{}

func (panicTx) Commit() error   { return nil }
func (panicTx) Rollback() error { return nil }

func (*panicConn) Prepare(string) (driver.Stmt, error) {
	return nil, errors.New("prepare unsupported")
}
func (*panicConn) Close() error              { return nil }
func (*panicConn) Begin() (driver.Tx, error) { return panicTx{}, nil }
func (*panicConn) BeginTx(context.Context, driver.TxOptions) (driver.Tx, error) {
	return panicTx{}, nil
}

type panicRows struct {
	row  []driver.Value
	done bool
}

func (r *panicRows) Columns() []string {
	cols := make([]string, len(r.row))
	for i := range cols {
		cols[i] = fmt.Sprintf("c%d", i)
	}
	return cols
}
func (*panicRows) Close() error { return nil }
func (r *panicRows) Next(dest []driver.Value) error {
	if r.done || r.row == nil {
		return io.EOF
	}
	r.done = true
	copy(dest, r.row)
	return nil
}

func (c *panicConn) QueryContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Rows, error) {
	switch {
	case strings.Contains(query, "FROM space.mail_sources"):
		return &panicRows{row: []driver.Value{
			int64(1), int64(1), int64(2), int64(1), true,
			"imap.example.test", int64(993), "user@example.test", c.db.envelope,
		}}, nil
	case strings.Contains(query, "FROM space.installation"):
		return &panicRows{row: []driver.Value{"inst-1", true}}, nil
	case strings.Contains(query, "FROM space.mailbox_cursors"):
		return &panicRows{row: []driver.Value{int64(3)}}, nil
	case strings.Contains(query, "FROM space.seen_jobs"):
		return &panicRows{row: []driver.Value{
			int64(1), int64(2), "INBOX", int64(3), int64(4), "pending",
			nil, int64(0), "", int64(10), int64(0),
		}}, nil
	}
	return nil, fmt.Errorf("panic fake: unexpected query %q", query)
}

func (c *panicConn) ExecContext(_ context.Context, _ string, _ []driver.NamedValue) (driver.Result, error) {
	return driver.RowsAffected(1), nil
}

// panicConnection records, at Close time, whether the gate and permit
// were still held -- the observable signature of LIFO close order.
type panicConnection struct {
	guards       *sourceguard.Registry
	slots        *rounds.Slots
	gate         *sourceguard.Lease
	permit       *rounds.Permit
	flags        Flags
	panicInFlags bool
	closes       int
	gateHeld     bool
	permitHeld   bool
	slotsActive  int
}

func (c *panicConnection) UIDValidity() uint32 { return 3 }
func (c *panicConnection) Flags(context.Context, uint32) (Flags, error) {
	if c.panicInFlags {
		panic("flags exploded")
	}
	return c.flags, nil
}
func (c *panicConnection) StoreSeen(context.Context, uint32) (Outcome, error) {
	return NotSent, ErrInvalid
}
func (c *panicConnection) Close() error {
	c.closes++
	c.gateHeld = c.gate.ValidFor(c.guards, 1)
	c.permitHeld = c.permit.ValidFor(c.gate)
	c.slotsActive = c.slots.Active()
	return nil
}

func panicService(t *testing.T, open OpenFunc) (*Service, *sourceguard.Registry, *rounds.Slots) {
	t.Helper()
	box, err := vault.New(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	envelope, err := accounts.SealCredentials(box,
		accounts.CredentialOwner{InstallationID: "inst-1", SourceID: 1, Revision: 1},
		accounts.Credentials{Version: 1, IMAPPassword: "secret"})
	if err != nil {
		t.Fatal(err)
	}
	guards := sourceguard.New()
	slots, err := rounds.NewSlots(guards, 1)
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{
		db:              sql.OpenDB(panicConnector{db: &panicFakeDB{envelope: envelope}}),
		installation:    "inst-1",
		box:             box,
		guards:          guards,
		slots:           slots,
		options:         Options{Clock: func() int64 { return 100 }, QueryDelay: time.Second},
		open:            open,
		commit:          func(tx *sql.Tx) error { return tx.Commit() },
		admissionBudget: time.Second,
		sourceBudget:    time.Minute,
	}
	t.Cleanup(func() { s.db.Close() })
	return s, guards, slots
}

func assertAdmissionReleased(t *testing.T, guards *sourceguard.Registry, slots *rounds.Slots) {
	t.Helper()
	if slots.Active() != 0 {
		t.Fatalf("slots active = %d, want 0 (permit leaked)", slots.Active())
	}
	gate, err := guards.Acquire(context.Background(), 1)
	if err != nil {
		t.Fatalf("re-acquire gate after process: %v (gate leaked)", err)
	}
	permit, err := slots.Acquire(context.Background(), gate)
	if err != nil {
		t.Fatalf("re-acquire permit after process: %v (permit leaked)", err)
	}
	permit.Close()
	gate.Close()
}

func TestProcessPanicClosesConnectionBeforeGateAndPermit(t *testing.T) {
	var conn *panicConnection
	var guards *sourceguard.Registry
	var slots *rounds.Slots
	open := func(_ context.Context, req OpenRequest) (Connection, error) {
		conn = &panicConnection{guards: guards, slots: slots,
			gate: req.Gate, permit: req.Permit, panicInFlags: true}
		return conn, nil
	}
	var s *Service
	s, guards, slots = panicService(t, open)

	var result Result
	var recovered any
	func() {
		defer func() { recovered = recover() }()
		_ = s.process(context.Background(),
			job{Identity: validID(), State: "pending", CreatedAt: 10}, &result)
	}()
	if recovered != "flags exploded" {
		t.Fatalf("panic = %v, want it to propagate unchanged", recovered)
	}
	if conn == nil || conn.closes != 1 {
		t.Fatalf("connection closes = %+v, want exactly 1", conn)
	}
	if !conn.gateHeld || !conn.permitHeld || conn.slotsActive != 1 {
		t.Fatalf("at connection Close: gateHeld=%v permitHeld=%v slotsActive=%d, "+
			"want all still held (connection closes first, LIFO)",
			conn.gateHeld, conn.permitHeld, conn.slotsActive)
	}
	if result != (Result{}) {
		t.Fatalf("result mutated on panic path: %+v", result)
	}
	assertAdmissionReleased(t, guards, slots)
}

func TestProcessNormalCloseOrderMatchesPanicPath(t *testing.T) {
	var conn *panicConnection
	var guards *sourceguard.Registry
	var slots *rounds.Slots
	open := func(_ context.Context, req OpenRequest) (Connection, error) {
		conn = &panicConnection{guards: guards, slots: slots,
			gate: req.Gate, permit: req.Permit,
			flags: Flags{Exists: true, Seen: true}}
		return conn, nil
	}
	var s *Service
	s, guards, slots = panicService(t, open)

	var result Result
	err := s.process(context.Background(),
		job{Identity: validID(), State: "pending", CreatedAt: 10}, &result)
	if err != nil {
		t.Fatalf("process: %v", err)
	}
	if result.Completed != 1 {
		t.Fatalf("result = %+v, want one completion", result)
	}
	if conn.closes != 1 || !conn.gateHeld || !conn.permitHeld || conn.slotsActive != 1 {
		t.Fatalf("close order: closes=%d gateHeld=%v permitHeld=%v slotsActive=%d",
			conn.closes, conn.gateHeld, conn.permitHeld, conn.slotsActive)
	}
	assertAdmissionReleased(t, guards, slots)
}

func TestProcessPanicBeforeConnectionStillReleasesAdmission(t *testing.T) {
	open := func(context.Context, OpenRequest) (Connection, error) {
		panic("open exploded")
	}
	s, guards, slots := panicService(t, open)

	var result Result
	var recovered any
	func() {
		defer func() { recovered = recover() }()
		_ = s.process(context.Background(),
			job{Identity: validID(), State: "pending", CreatedAt: 10}, &result)
	}()
	if recovered != "open exploded" {
		t.Fatalf("panic = %v, want it to propagate unchanged", recovered)
	}
	assertAdmissionReleased(t, guards, slots)
}
