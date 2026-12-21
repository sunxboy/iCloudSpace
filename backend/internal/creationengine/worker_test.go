package creationengine

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"log/slog"
	"math"
	"strings"
	"testing"
	"time"
)

// fakeDB is a hermetic database/sql driver: dispatch queries return the
// configured source IDs, every other query (Recover) returns no rows.
type fakeDB struct {
	ids      []driver.Value
	err      error
	rowsErr  error
	onQuery  func(query string)
	queries  []string
	lastArgs []driver.Value
}

type fakeConnector struct{ db *fakeDB }

func (c fakeConnector) Connect(context.Context) (driver.Conn, error) { return &fakeConn{db: c.db}, nil }
func (c fakeConnector) Driver() driver.Driver                        { return fakeDriver{} }

type fakeDriver struct{}

func (fakeDriver) Open(string) (driver.Conn, error) { return nil, errors.New("use OpenDB") }

type fakeConn struct{ db *fakeDB }

func (*fakeConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("prepare unsupported") }
func (*fakeConn) Close() error                        { return nil }
func (*fakeConn) Begin() (driver.Tx, error)           { return nil, errors.New("tx unsupported") }

type fakeRows struct {
	values []driver.Value
	next   int
	err    error
}

func (*fakeRows) Columns() []string { return []string{"source_id"} }
func (*fakeRows) Close() error      { return nil }
func (r *fakeRows) Next(dest []driver.Value) error {
	if r.next >= len(r.values) {
		if r.err != nil {
			return r.err
		}
		return io.EOF
	}
	dest[0] = r.values[r.next]
	r.next++
	return nil
}

func (c *fakeConn) QueryContext(_ context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	c.db.queries = append(c.db.queries, query)
	c.db.lastArgs = nil
	for _, arg := range args {
		c.db.lastArgs = append(c.db.lastArgs, arg.Value)
	}
	if c.db.onQuery != nil {
		c.db.onQuery(query)
	}
	if c.db.err != nil {
		return nil, c.db.err
	}
	if strings.Contains(query, "JOIN space.mail_sources") {
		return &fakeRows{values: c.db.ids, err: c.db.rowsErr}, nil
	}
	return &fakeRows{}, nil
}

func testEngine(fake *fakeDB) *Engine {
	return &Engine{
		db:           sql.OpenDB(fakeConnector{db: fake}),
		installation: "inst-1",
		options: Options{
			Clock:        func() int64 { return 1_700_000_000_000_000_000 },
			Workers:      2,
			PollInterval: time.Hour,
			Logger:       slog.New(slog.DiscardHandler),
		},
		active: map[int64]bool{},
		wake:   make(chan struct{}, 1),
	}
}

func TestNotifyCoalesces(t *testing.T) {
	engine := testEngine(&fakeDB{})
	defer engine.db.Close()
	engine.notify()
	engine.notify() // must not block: wake is a coalescing signal
	select {
	case <-engine.wake:
	default:
		t.Fatal("notify did not signal wake")
	}
	select {
	case <-engine.wake:
		t.Fatal("second notify queued a duplicate wake")
	default:
	}
}

func TestDispatchEnqueuesDueSourcesOnce(t *testing.T) {
	fake := &fakeDB{ids: []driver.Value{int64(7), int64(7), int64(8), int64(9)}}
	engine := testEngine(fake)
	defer engine.db.Close()
	engine.active[9] = true // already running elsewhere: must be skipped
	jobs := make(chan int64, 4)
	if err := engine.dispatch(context.Background(), jobs); err != nil {
		t.Fatalf("dispatch: %v", err)
	}
	close(jobs)
	var got []int64
	for id := range jobs {
		got = append(got, id)
	}
	if len(got) != 2 || got[0] != 7 || got[1] != 8 {
		t.Fatalf("dispatched = %v, want [7 8] (duplicate and active skipped)", got)
	}
	if !engine.active[7] || !engine.active[8] || !engine.active[9] {
		t.Fatalf("active = %v, want 7, 8, 9 marked", engine.active)
	}
	if engine.after != 8 {
		t.Fatalf("after = %d, want last dispatched 8", engine.after)
	}
	// Discovery arguments: now, latest-attempt cutoff, round cutoff, cursor,
	// limit (workers*4), installation.
	now := int64(1_700_000_000_000_000_000)
	want := []driver.Value{now, now - int64(MinimumInterval), now - int64(RoundDuration), int64(0), int64(8), "inst-1"}
	if len(fake.lastArgs) != len(want) {
		t.Fatalf("dispatch args = %v, want %v", fake.lastArgs, want)
	}
	for i := range want {
		if fake.lastArgs[i] != want[i] {
			t.Fatalf("dispatch args = %v, want %v", fake.lastArgs, want)
		}
	}
}

func TestDispatchFullQueueReleasesClaim(t *testing.T) {
	fake := &fakeDB{ids: []driver.Value{int64(7), int64(8)}}
	engine := testEngine(fake)
	defer engine.db.Close()
	jobs := make(chan int64, 1)
	jobs <- 99 // queue full before dispatch
	if err := engine.dispatch(context.Background(), jobs); err != nil {
		t.Fatalf("dispatch with full queue: %v, want nil (backpressure)", err)
	}
	if engine.active[7] || engine.active[8] {
		t.Fatalf("active = %v, want claim released on backpressure", engine.active)
	}
	if engine.after != 0 {
		t.Fatalf("after = %d, want unchanged 0", engine.after)
	}
}

func TestDispatchStorageAndClockFailures(t *testing.T) {
	engine := testEngine(&fakeDB{err: errors.New("fake storage failure")})
	defer engine.db.Close()
	if err := engine.dispatch(context.Background(), make(chan int64, 1)); !errors.Is(err, ErrStorage) {
		t.Fatalf("dispatch query failure err = %v, want ErrStorage", err)
	}

	engine = testEngine(&fakeDB{ids: []driver.Value{"not-an-id"}})
	defer engine.db.Close()
	if err := engine.dispatch(context.Background(), make(chan int64, 1)); !errors.Is(err, ErrStorage) {
		t.Fatalf("dispatch scan failure err = %v, want ErrStorage", err)
	}

	engine = testEngine(&fakeDB{ids: []driver.Value{int64(7)}, rowsErr: errors.New("row stream failed")})
	defer engine.db.Close()
	if err := engine.dispatch(context.Background(), make(chan int64, 1)); !errors.Is(err, ErrStorage) {
		t.Fatalf("dispatch rows failure err = %v, want ErrStorage", err)
	}

	engine = testEngine(&fakeDB{})
	defer engine.db.Close()
	engine.options.Clock = func() int64 { return math.MinInt64 }
	if err := engine.dispatch(context.Background(), make(chan int64, 1)); !errors.Is(err, ErrInvalid) {
		t.Fatalf("dispatch clock underflow err = %v, want ErrInvalid", err)
	}
}

func TestRunGuardsAndCancellation(t *testing.T) {
	var nilEngine *Engine
	if err := nilEngine.Run(context.Background()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil Run err = %v, want ErrInvalid", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	fake := &fakeDB{onQuery: func(query string) {
		if strings.Contains(query, "JOIN space.mail_sources") {
			cancel() // first discovery pass ends the run
		}
	}}
	engine := testEngine(fake)
	defer engine.db.Close()

	engine.running.Store(true)
	if err := engine.Run(context.Background()); !errors.Is(err, ErrConflict) {
		t.Fatalf("second Run err = %v, want ErrConflict", err)
	}
	engine.running.Store(false)

	if err := engine.Run(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("Run err = %v, want context.Canceled", err)
	}
	if engine.running.Load() {
		t.Fatal("running flag not reset after Run returned")
	}
	// Recover must run before the first discovery query.
	if len(fake.queries) < 2 || strings.Contains(fake.queries[0], "JOIN space.mail_sources") ||
		!strings.Contains(fake.queries[1], "JOIN space.mail_sources") {
		t.Fatalf("query order = %q, want Recover then dispatch", fake.queries)
	}
}
