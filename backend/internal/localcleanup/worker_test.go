package localcleanup

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"strings"
	"testing"
	"time"

	"icloudspace/internal/sourceguard"
)

// Characterization of worker.go Step/Run (Cycle 9) with a hermetic fake
// driver. Objects carry invalid receipts, so process() takes the
// ErrEvidence path and Step must record them as needs_review.

type wkFake struct {
	objects     [][]driver.Value
	objectsErr  error
	operations  [][]driver.Value
	sourceFound bool
	writes      bool
	recordRows  int64
	recordExecs []recordExec
	finishExecs int
	commits     int
}

type recordExec struct {
	state, code string
}

func (f *wkFake) query(q string) (driver.Rows, error) {
	switch {
	case strings.Contains(q, "FROM space.local_cleanup_objects"):
		if f.objectsErr != nil {
			return nil, f.objectsErr
		}
		return &wkRows{cols: 12, data: f.objects}, nil
	case strings.Contains(q, "FROM space.local_cleanup_operations"):
		return &wkRows{cols: 3, data: f.operations}, nil
	case strings.Contains(q, "FROM space.mail_sources WHERE id=$1 FOR UPDATE"):
		if !f.sourceFound {
			return &wkRows{cols: 1}, nil
		}
		return &wkRows{cols: 1, data: [][]driver.Value{{int64(1)}}}, nil
	case strings.Contains(q, "FROM space.installation"):
		return &wkRows{cols: 2, data: [][]driver.Value{{"inst-1", f.writes}}}, nil
	}
	return nil, errors.New("unexpected query: " + q)
}

func (f *wkFake) exec(q string, args []driver.NamedValue) (driver.Result, error) {
	switch {
	case strings.Contains(q, "UPDATE space.local_cleanup_objects"):
		f.recordExecs = append(f.recordExecs, recordExec{state: args[3].Value.(string), code: args[4].Value.(string)})
		return driver.RowsAffected(f.recordRows), nil
	case strings.Contains(q, "UPDATE space.local_cleanup_operations"):
		f.finishExecs++
		return driver.RowsAffected(1), nil
	}
	return nil, errors.New("unexpected exec: " + q)
}

type wkRows struct {
	cols int
	data [][]driver.Value
	idx  int
}

func (r *wkRows) Columns() []string {
	c := make([]string, r.cols)
	for i := range c {
		c[i] = "c"
	}
	return c
}
func (r *wkRows) Close() error { return nil }
func (r *wkRows) Next(dest []driver.Value) error {
	if r.idx >= len(r.data) {
		return io.EOF
	}
	copy(dest, r.data[r.idx])
	r.idx++
	return nil
}

type wkConnector struct{ f *wkFake }

func (c wkConnector) Connect(context.Context) (driver.Conn, error) { return &wkConn{f: c.f}, nil }
func (c wkConnector) Driver() driver.Driver                        { return wkDriver{} }

type wkDriver struct{}

func (wkDriver) Open(string) (driver.Conn, error) { return nil, errors.New("unused") }

type wkConn struct{ f *wkFake }

func (c *wkConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("unused") }
func (c *wkConn) Close() error                        { return nil }
func (c *wkConn) Begin() (driver.Tx, error)           { return wkTx{f: c.f}, nil }
func (c *wkConn) BeginTx(context.Context, driver.TxOptions) (driver.Tx, error) {
	return wkTx{f: c.f}, nil
}
func (c *wkConn) QueryContext(_ context.Context, q string, _ []driver.NamedValue) (driver.Rows, error) {
	return c.f.query(q)
}
func (c *wkConn) ExecContext(_ context.Context, q string, args []driver.NamedValue) (driver.Result, error) {
	return c.f.exec(q, args)
}

type wkTx struct{ f *wkFake }

func (tx wkTx) Commit() error   { tx.f.commits++; return nil }
func (tx wkTx) Rollback() error { return nil }

func wkService(t *testing.T, f *wkFake) *Service {
	t.Helper()
	db := sql.OpenDB(wkConnector{f: f})
	t.Cleanup(func() { _ = db.Close() })
	return &Service{
		db:           db,
		installation: "inst-1",
		guards:       sourceguard.New(),
		options:      Options{BatchSize: 32, Interval: time.Millisecond, Clock: func() int64 { return 12345 }},
		commit:       func(tx *sql.Tx) error { return tx.Commit() },
	}
}

// Invalid receipt (zero refs/digest): process must yield ErrEvidence.
func invalidObjectRow(key string) []driver.Value {
	return []driver.Value{key, int64(1), "obj-" + key, int64(1), int64(0), "owner", "", "", "", int64(10), "zz", "ready"}
}

func TestStepNilBusyAndEmptyPage(t *testing.T) {
	var nilService *Service
	if _, err := nilService.Step(context.Background()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil Step err=%v", err)
	}
	if err := nilService.Run(context.Background()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil Run err=%v", err)
	}
	s := wkService(t, &wkFake{writes: true})
	s.worker.Store(true)
	if _, err := s.Step(context.Background()); !errors.Is(err, ErrBusy) {
		t.Fatalf("busy Step err=%v", err)
	}
	s.worker.Store(false)
	progress, err := s.Step(context.Background())
	if err != nil || progress != (Progress{}) {
		t.Fatalf("empty progress=%+v err=%v", progress, err)
	}
	// Worker flag is released: a second Step also succeeds.
	if _, err := s.Step(context.Background()); err != nil {
		t.Fatalf("second Step err=%v (flag not released)", err)
	}
}

func TestStepQueryAndScanErrorsAreStorage(t *testing.T) {
	s := wkService(t, &wkFake{objectsErr: errors.New("boom"), writes: true})
	if _, err := s.Step(context.Background()); !errors.Is(err, ErrStorage) {
		t.Fatalf("query err=%v, want ErrStorage", err)
	}
	bad := invalidObjectRow("op-1")
	bad[1] = "not-an-int" // source_id scan failure
	s = wkService(t, &wkFake{objects: [][]driver.Value{bad}, writes: true})
	if _, err := s.Step(context.Background()); !errors.Is(err, ErrStorage) {
		t.Fatalf("scan err=%v, want ErrStorage", err)
	}
}

func TestStepEvidenceFailuresRecordedNeedsReview(t *testing.T) {
	f := &wkFake{
		objects:    [][]driver.Value{invalidObjectRow("op-1"), invalidObjectRow("op-2")},
		writes:     true,
		recordRows: 1,
	}
	progress, err := wkService(t, f).Step(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if progress != (Progress{Visited: 2, NeedsReview: 2}) {
		t.Fatalf("progress=%+v, want Visited=2 NeedsReview=2", progress)
	}
	if len(f.recordExecs) != 2 {
		t.Fatalf("record execs=%d, want 2", len(f.recordExecs))
	}
	for _, e := range f.recordExecs {
		if e.state != "needs_review" || e.code != "sql_evidence_mismatch" {
			t.Fatalf("recorded %+v, want needs_review/sql_evidence_mismatch", e)
		}
	}
}

func TestStepRecordFailureAbortsWithProgressSoFar(t *testing.T) {
	f := &wkFake{
		objects:    [][]driver.Value{invalidObjectRow("op-1"), invalidObjectRow("op-2")},
		writes:     true,
		recordRows: 0, // record() => ErrConflict
	}
	progress, err := wkService(t, f).Step(context.Background())
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("err=%v, want ErrConflict", err)
	}
	if progress.Visited != 0 {
		t.Fatalf("progress=%+v, failed object must not count as visited", progress)
	}
	if len(f.recordExecs) != 1 {
		t.Fatalf("record execs=%d, want abort after first failure", len(f.recordExecs))
	}
}

func TestStepFinishPageCompletesOperations(t *testing.T) {
	f := &wkFake{
		operations:  [][]driver.Value{{"op-9", int64(1), "address_purge"}},
		sourceFound: true,
		writes:      true,
		recordRows:  1,
	}
	progress, err := wkService(t, f).Step(context.Background())
	if err != nil || progress != (Progress{}) {
		t.Fatalf("progress=%+v err=%v", progress, err)
	}
	if f.finishExecs != 1 || f.commits != 1 {
		t.Fatalf("finishExecs=%d commits=%d, want 1/1", f.finishExecs, f.commits)
	}
	// Missing source row in finishHeld is an evidence failure, propagated.
	f = &wkFake{
		operations:  [][]driver.Value{{"op-9", int64(1), "address_purge"}},
		sourceFound: false,
		writes:      true,
	}
	if _, err := wkService(t, f).Step(context.Background()); !errors.Is(err, ErrEvidence) {
		t.Fatalf("missing source err=%v, want ErrEvidence", err)
	}
	if f.finishExecs != 0 {
		t.Fatal("operation finish update ran without source evidence")
	}
}

func TestRunBusyAndCancellation(t *testing.T) {
	s := wkService(t, &wkFake{writes: true})
	s.running.Store(true)
	if err := s.Run(context.Background()); !errors.Is(err, ErrBusy) {
		t.Fatalf("busy Run err=%v", err)
	}
	s.running.Store(false)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	// Fake driver ignores ctx, so the first Step succeeds and Run then
	// observes cancellation instead of ticking forever.
	if err := s.Run(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled Run err=%v, want context.Canceled", err)
	}
	if s.running.Load() || s.worker.Load() {
		t.Fatal("running/worker flags not released after Run")
	}
}
