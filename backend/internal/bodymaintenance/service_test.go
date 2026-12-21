package bodymaintenance

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"encoding/hex"
	"errors"
	"io"
	"strings"
	"testing"
	"time"

	"icloudspace/internal/blobstore"
	"icloudspace/internal/pgschema"
	"icloudspace/internal/sourceguard"
)

// fakeDB is a hermetic database/sql driver that answers exactly the queries
// pgschema.Check and New issue, so the constructor's success path (defaults,
// installation binding) is characterized without a live PostgreSQL.
type fakeDB struct {
	installation string // row returned for the installation binding query
	failCheck    bool   // make the schema inspection fail
}

type fakeConnector struct{ db *fakeDB }

func (c fakeConnector) Connect(context.Context) (driver.Conn, error) { return &fakeConn{db: c.db}, nil }
func (c fakeConnector) Driver() driver.Driver                        { return fakeDriver{} }

type fakeDriver struct{}

func (fakeDriver) Open(string) (driver.Conn, error) { return nil, errors.New("use OpenDB") }

type fakeConn struct{ db *fakeDB }

func (*fakeConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("prepare unsupported") }
func (*fakeConn) Close() error                        { return nil }
func (*fakeConn) Begin() (driver.Tx, error)           { return fakeTx{}, nil }
func (*fakeConn) BeginTx(context.Context, driver.TxOptions) (driver.Tx, error) {
	return fakeTx{}, nil
}
func (*fakeConn) ExecContext(context.Context, string, []driver.NamedValue) (driver.Result, error) {
	return driver.RowsAffected(0), nil
}

type fakeTx struct{}

func (fakeTx) Commit() error   { return nil }
func (fakeTx) Rollback() error { return nil }

type fakeRows struct {
	columns []string
	rows    [][]driver.Value
	next    int
}

func (r *fakeRows) Columns() []string { return r.columns }
func (*fakeRows) Close() error        { return nil }
func (r *fakeRows) Next(dest []driver.Value) error {
	if r.next >= len(r.rows) {
		return io.EOF
	}
	copy(dest, r.rows[r.next])
	r.next++
	return nil
}

func (c *fakeConn) QueryContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Rows, error) {
	emptyCatalog := sha256.Sum256(nil)
	switch {
	case c.db.failCheck:
		return nil, errors.New("fake storage failure")
	case strings.Contains(query, "server_version_num"):
		return &fakeRows{columns: []string{"v"}, rows: [][]driver.Value{{int64(160000)}}}, nil
	case strings.Contains(query, "user_namespaces"):
		return &fakeRows{columns: []string{"exists", "objects", "foreign"}, rows: [][]driver.Value{{true, int64(10), int64(0)}}}, nil
	case strings.Contains(query, "schema_migrations' AND"):
		return &fakeRows{columns: []string{"shape"}, rows: [][]driver.Value{{true}}}, nil
	case strings.Contains(query, "FROM space.schema_migrations"):
		rows := &fakeRows{columns: []string{"version", "name", "checksum", "catalog_checksum"}}
		for _, migration := range pgschema.Migrations() {
			rows.rows = append(rows.rows, []driver.Value{int64(migration.Version), migration.Name, migration.SHA256, hex.EncodeToString(emptyCatalog[:])})
		}
		return rows, nil
	case strings.Contains(query, "WITH relations AS"):
		// No catalog lines: checksum is sha256 of the empty input, matching
		// the ledger rows above.
		return &fakeRows{columns: []string{"line"}}, nil
	case strings.Contains(query, "installation_id FROM space.installation"):
		if c.db.installation == "" {
			return &fakeRows{columns: []string{"installation_id"}}, nil
		}
		return &fakeRows{columns: []string{"installation_id"}, rows: [][]driver.Value{{c.db.installation}}}, nil
	default:
		return nil, errors.New("unexpected query: " + query)
	}
}

func openFakeDB(fake *fakeDB) *sql.DB { return sql.OpenDB(fakeConnector{db: fake}) }

func TestNewAppliesDefaultsAndBindsInstallation(t *testing.T) {
	db := openFakeDB(&fakeDB{installation: "inst-1"})
	defer db.Close()
	service, err := New(context.Background(), db, "inst-1", &blobstore.Store{}, sourceguard.New(), Options{})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if service.options.CapacityBytes != DefaultCapacityBytes {
		t.Errorf("CapacityBytes = %d, want default %d", service.options.CapacityBytes, DefaultCapacityBytes)
	}
	if service.options.BatchSize != DefaultBatchSize {
		t.Errorf("BatchSize = %d, want default %d", service.options.BatchSize, DefaultBatchSize)
	}
	if service.options.Interval != time.Minute {
		t.Errorf("Interval = %v, want default 1m", service.options.Interval)
	}
	if service.options.Clock == nil || service.options.Clock() <= 0 {
		t.Error("Clock default missing or non-positive")
	}
	if service.installation != "inst-1" || service.worker == nil || service.commit == nil {
		t.Errorf("service not fully constructed: %+v", service)
	}
}

func TestNewPreservesExplicitOptions(t *testing.T) {
	db := openFakeDB(&fakeDB{installation: "inst-1"})
	defer db.Close()
	clock := func() int64 { return 42 }
	service, err := New(context.Background(), db, "inst-1", &blobstore.Store{}, sourceguard.New(),
		Options{CapacityBytes: 123, BatchSize: 128, Interval: 5 * time.Second, Clock: clock})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if service.options.CapacityBytes != 123 || service.options.BatchSize != 128 ||
		service.options.Interval != 5*time.Second || service.options.Clock() != 42 {
		t.Errorf("explicit options not preserved: %+v", service.options)
	}
}

func TestNewRejectsInvalidArguments(t *testing.T) {
	db := openFakeDB(&fakeDB{installation: "inst-1"})
	defer db.Close()
	files, guards := &blobstore.Store{}, sourceguard.New()
	cases := []struct {
		name         string
		db           *sql.DB
		installation string
		files        *blobstore.Store
		guards       *sourceguard.Registry
		options      Options
	}{
		{"nil db", nil, "inst-1", files, guards, Options{}},
		{"nil files", db, "inst-1", nil, guards, Options{}},
		{"nil guards", db, "inst-1", files, nil, Options{}},
		{"empty installation", db, "", files, guards, Options{}},
		{"oversized installation", db, strings.Repeat("x", 257), files, guards, Options{}},
		{"installation with newline", db, "inst\n1", files, guards, Options{}},
		{"installation with NUL", db, "inst\x001", files, guards, Options{}},
		{"negative capacity", db, "inst-1", files, guards, Options{CapacityBytes: -1}},
		{"negative batch", db, "inst-1", files, guards, Options{BatchSize: -1}},
		{"oversized batch", db, "inst-1", files, guards, Options{BatchSize: 129}},
		{"negative interval", db, "inst-1", files, guards, Options{Interval: -time.Second}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			service, err := New(context.Background(), tc.db, tc.installation, tc.files, tc.guards, tc.options)
			if service != nil || !errors.Is(err, ErrInvalid) {
				t.Fatalf("New = (%v, %v), want (nil, ErrInvalid)", service, err)
			}
		})
	}
}

func TestNewStorageFailureAndInstallationMismatch(t *testing.T) {
	files, guards := &blobstore.Store{}, sourceguard.New()

	db := openFakeDB(&fakeDB{installation: "inst-1", failCheck: true})
	defer db.Close()
	if _, err := New(context.Background(), db, "inst-1", files, guards, Options{}); !errors.Is(err, ErrStorage) {
		t.Fatalf("New with failing schema check err = %v, want ErrStorage", err)
	}

	db = openFakeDB(&fakeDB{installation: "other-inst"})
	defer db.Close()
	if _, err := New(context.Background(), db, "inst-1", files, guards, Options{}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("New with mismatched installation err = %v, want ErrInvalid", err)
	}

	db = openFakeDB(&fakeDB{installation: ""})
	defer db.Close()
	if _, err := New(context.Background(), db, "inst-1", files, guards, Options{}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("New with missing installation row err = %v, want ErrInvalid", err)
	}
}

func TestUsageArithmetic(t *testing.T) {
	service := &Service{options: Options{CapacityBytes: 100}}
	usage, err := service.usage("100")
	if err != nil || usage.AvailableBytes != "100" || usage.CapacityBytes != 100 || usage.OverCapacity {
		t.Fatalf("usage(100) = (%+v, %v), want at-capacity not over", usage, err)
	}
	usage, err = service.usage("101")
	if err != nil || !usage.OverCapacity {
		t.Fatalf("usage(101) = (%+v, %v), want over capacity", usage, err)
	}
	// Beyond int64: the big-int path must not overflow.
	usage, err = service.usage("99999999999999999999999")
	if err != nil || usage.AvailableBytes != "99999999999999999999999" || !usage.OverCapacity {
		t.Fatalf("usage(huge) = (%+v, %v)", usage, err)
	}
	for _, bad := range []string{"-1", "abc", ""} {
		if _, err := service.usage(bad); !errors.Is(err, ErrStorage) {
			t.Errorf("usage(%q) err = %v, want ErrStorage", bad, err)
		}
	}
	var nilService *Service
	if _, err := nilService.Usage(context.Background()); !errors.Is(err, ErrInvalid) {
		t.Errorf("nil Usage err = %v, want ErrInvalid", err)
	}
}

func TestEnterExclusion(t *testing.T) {
	service := &Service{worker: make(chan struct{}, 1)}
	leave, err := service.enter(context.Background())
	if err != nil {
		t.Fatalf("enter: %v", err)
	}
	if _, err := service.enter(context.Background()); !errors.Is(err, ErrBusy) {
		t.Fatalf("second enter err = %v, want ErrBusy", err)
	}
	leave()
	leave, err = service.enter(context.Background())
	if err != nil {
		t.Fatalf("enter after leave: %v", err)
	}
	leave()

	var nilService *Service
	if _, err := nilService.enter(context.Background()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil enter err = %v, want ErrInvalid", err)
	}
}
