package pgschema

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"strings"
	"testing"
)

// Characterization of UpgradeOneToTwo (Cycle 9) against a hermetic fake
// driver. Migration SQL itself is never edited; the fake only records it.

type upFake struct {
	ledger        []LedgerEntry
	catalogLines  []string
	exists        bool
	foreign       int64
	ledgerShape   bool
	serverVersion int64
	migrationErr  error
	commitErr     error
	committed     bool
	rolledBack    bool
	migrations    []string
	inserts       []LedgerEntry
}

func catalogDigest(lines []string) string {
	h := sha256.New()
	for _, line := range lines {
		fmt.Fprintf(h, "%d:", len(line))
		h.Write([]byte(line))
	}
	return hex.EncodeToString(h.Sum(nil))
}

func newUpFake(applied int) *upFake {
	f := &upFake{exists: true, ledgerShape: true, serverVersion: 170000, catalogLines: []string{"relation|t|r"}}
	for _, m := range Migrations()[:applied] {
		f.ledger = append(f.ledger, LedgerEntry{Version: m.Version, Name: m.Name, Checksum: m.SHA256, CatalogChecksum: catalogDigest(f.catalogLines)})
	}
	return f
}

func (f *upFake) query(q string) (driver.Rows, error) {
	switch {
	case strings.Contains(q, "server_version_num"):
		return &upRows{cols: 1, data: [][]driver.Value{{f.serverVersion}}}, nil
	case strings.Contains(q, "user_namespaces"):
		return &upRows{cols: 3, data: [][]driver.Value{{f.exists, int64(10), f.foreign}}}, nil
	case strings.Contains(q, "schema_migrations' AND"):
		return &upRows{cols: 1, data: [][]driver.Value{{f.ledgerShape}}}, nil
	case strings.Contains(q, "FROM space.schema_migrations ORDER BY"):
		var data [][]driver.Value
		for _, e := range f.ledger {
			data = append(data, []driver.Value{int64(e.Version), e.Name, e.Checksum, e.CatalogChecksum})
		}
		return &upRows{cols: 4, data: data}, nil
	case strings.Contains(q, "WITH relations"):
		var data [][]driver.Value
		for _, l := range f.catalogLines {
			data = append(data, []driver.Value{l})
		}
		return &upRows{cols: 1, data: data}, nil
	}
	return nil, errors.New("unexpected query: " + q)
}

func (f *upFake) exec(q string, args []driver.NamedValue) (driver.Result, error) {
	switch {
	case strings.HasPrefix(q, "SET LOCAL"), strings.Contains(q, "pg_advisory_xact_lock"):
		return driver.RowsAffected(0), nil
	case strings.HasPrefix(q, "INSERT INTO space.schema_migrations"):
		e := LedgerEntry{Version: int(args[0].Value.(int64)), Name: args[1].Value.(string), Checksum: args[2].Value.(string), CatalogChecksum: args[3].Value.(string)}
		f.inserts = append(f.inserts, e)
		f.ledger = append(f.ledger, e)
		return driver.RowsAffected(1), nil
	default: // a migration body
		f.migrations = append(f.migrations, q)
		if f.migrationErr != nil {
			return nil, f.migrationErr
		}
		return driver.RowsAffected(0), nil
	}
}

type upRows struct {
	cols int
	data [][]driver.Value
	idx  int
}

func (r *upRows) Columns() []string {
	c := make([]string, r.cols)
	for i := range c {
		c[i] = "c"
	}
	return c
}
func (r *upRows) Close() error { return nil }
func (r *upRows) Next(dest []driver.Value) error {
	if r.idx >= len(r.data) {
		return io.EOF
	}
	copy(dest, r.data[r.idx])
	r.idx++
	return nil
}

type upConnector struct{ f *upFake }

func (c upConnector) Connect(context.Context) (driver.Conn, error) { return &upConn{f: c.f}, nil }
func (c upConnector) Driver() driver.Driver                        { return upDriver{} }

type upDriver struct{}

func (upDriver) Open(string) (driver.Conn, error) { return nil, errors.New("unused") }

type upConn struct{ f *upFake }

func (c *upConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("unused") }
func (c *upConn) Close() error                        { return nil }
func (c *upConn) Begin() (driver.Tx, error)           { return upTx{f: c.f}, nil }
func (c *upConn) BeginTx(context.Context, driver.TxOptions) (driver.Tx, error) {
	return upTx{f: c.f}, nil
}
func (c *upConn) QueryContext(_ context.Context, q string, _ []driver.NamedValue) (driver.Rows, error) {
	return c.f.query(q)
}
func (c *upConn) ExecContext(_ context.Context, q string, args []driver.NamedValue) (driver.Result, error) {
	return c.f.exec(q, args)
}

type upTx struct{ f *upFake }

func (tx upTx) Commit() error   { tx.f.committed = true; return tx.f.commitErr }
func (tx upTx) Rollback() error { tx.f.rolledBack = true; return nil }

func upDB(t *testing.T, f *upFake) *sql.DB {
	t.Helper()
	db := sql.OpenDB(upConnector{f: f})
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func TestUpgradeRequiresPoolAndVerify(t *testing.T) {
	ctx := context.Background()
	verify := func(context.Context, *sql.Tx) error { return nil }
	if _, err := UpgradeOneToTwo(ctx, nil, verify); err == nil {
		t.Fatal("nil db accepted")
	}
	if _, err := UpgradeOneToTwo(ctx, upDB(t, newUpFake(4)), nil); err == nil {
		t.Fatal("nil verify accepted")
	}
}

func TestUpgradeReadyIsVerifiedNoOp(t *testing.T) {
	f := newUpFake(4)
	verified := 0
	applied, err := UpgradeOneToTwo(context.Background(), upDB(t, f), func(context.Context, *sql.Tx) error {
		verified++
		return nil
	})
	if err != nil || applied {
		t.Fatalf("applied=%v err=%v, want false,nil", applied, err)
	}
	if verified != 1 {
		t.Fatalf("verify called %d times, want 1 even when ready", verified)
	}
	if len(f.migrations) != 0 || len(f.inserts) != 0 || f.committed {
		t.Fatalf("ready path mutated: migrations=%d inserts=%d committed=%v", len(f.migrations), len(f.inserts), f.committed)
	}
}

func TestUpgradeRefusesNonUpgradeableStatesBeforeVerify(t *testing.T) {
	cases := map[string]struct {
		mutate func(*upFake)
		want   error
	}{
		"empty":          {func(f *upFake) { f.exists = false; f.ledger = nil }, ErrUninitialized},
		"foreign":        {func(f *upFake) { f.foreign = 1 }, ErrForeign},
		"partial":        {func(f *upFake) { f.ledgerShape = false }, ErrPartial},
		"unsupported pg": {func(f *upFake) { f.serverVersion = 150000 }, ErrUnsupportedPG},
		"catalog drift": {func(f *upFake) {
			f.ledger[1].CatalogChecksum = strings.Repeat("0", 64)
		}, ErrIncompatible},
	}
	for name, tc := range cases {
		f := newUpFake(2)
		tc.mutate(f)
		verified := false
		applied, err := UpgradeOneToTwo(context.Background(), upDB(t, f), func(context.Context, *sql.Tx) error {
			verified = true
			return nil
		})
		if applied || !errors.Is(err, tc.want) {
			t.Fatalf("%s: applied=%v err=%v, want %v", name, applied, err, tc.want)
		}
		if verified || len(f.migrations) != 0 {
			t.Fatalf("%s: verify/migration ran on refused state", name)
		}
	}
}

func TestUpgradeAppliesPendingMigrationsInOrderAndCommits(t *testing.T) {
	f := newUpFake(2)
	applied, err := UpgradeOneToTwo(context.Background(), upDB(t, f), func(context.Context, *sql.Tx) error { return nil })
	if err != nil || !applied {
		t.Fatalf("applied=%v err=%v, want true,nil", applied, err)
	}
	want := Migrations()[2:]
	if len(f.migrations) != len(want) || len(f.inserts) != len(want) {
		t.Fatalf("migrations=%d inserts=%d, want %d each", len(f.migrations), len(f.inserts), len(want))
	}
	for i, m := range want {
		if f.migrations[i] != m.SQL {
			t.Fatalf("migration %d body differs from canonical SQL", m.Version)
		}
		if f.inserts[i].Version != m.Version || f.inserts[i].Name != m.Name || f.inserts[i].Checksum != m.SHA256 {
			t.Fatalf("ledger insert %d = %+v, want version %d", i, f.inserts[i], m.Version)
		}
		if f.inserts[i].CatalogChecksum != catalogDigest(f.catalogLines) {
			t.Fatalf("ledger insert %d catalog checksum not the post-migration catalog", i)
		}
	}
	if !f.committed {
		t.Fatal("upgrade did not commit")
	}
}

func TestUpgradeVerifyErrorAbortsBeforeMigrations(t *testing.T) {
	f := newUpFake(1)
	sentinel := errors.New("identity mismatch")
	applied, err := UpgradeOneToTwo(context.Background(), upDB(t, f), func(context.Context, *sql.Tx) error { return sentinel })
	if applied || !errors.Is(err, sentinel) {
		t.Fatalf("applied=%v err=%v, want sentinel", applied, err)
	}
	if len(f.migrations) != 0 || f.committed {
		t.Fatal("migration/commit ran despite verify failure")
	}
}

func TestUpgradeMigrationAndCommitErrors(t *testing.T) {
	f := newUpFake(3)
	f.migrationErr = errors.New("ddl boom")
	applied, err := UpgradeOneToTwo(context.Background(), upDB(t, f), func(context.Context, *sql.Tx) error { return nil })
	if applied || !errors.Is(err, f.migrationErr) || !strings.Contains(err.Error(), "apply canonical migration 4") {
		t.Fatalf("applied=%v err=%v, want wrapped migration 4 error", applied, err)
	}
	if len(f.inserts) != 0 || f.committed {
		t.Fatal("ledger/commit after failed migration")
	}

	f = newUpFake(3)
	f.commitErr = errors.New("ack lost")
	applied, err = UpgradeOneToTwo(context.Background(), upDB(t, f), func(context.Context, *sql.Tx) error { return nil })
	if applied || !errors.Is(err, ErrCommitUnknown) {
		t.Fatalf("applied=%v err=%v, want ErrCommitUnknown", applied, err)
	}
}

func TestMigrationsAreCanonicalAndLedgerValidation(t *testing.T) {
	ms := Migrations()
	if len(ms) != CurrentVersion {
		t.Fatalf("have %d migrations, CurrentVersion=%d", len(ms), CurrentVersion)
	}
	var full []LedgerEntry
	for i, m := range ms {
		if m.Version != i+1 || m.Name == "" || m.SQL == "" {
			t.Fatalf("migration %d malformed: %+v", i, m)
		}
		sum := sha256.Sum256([]byte(m.SQL))
		if m.SHA256 != hex.EncodeToString(sum[:]) {
			t.Fatalf("migration %d checksum does not cover its SQL bytes", m.Version)
		}
		full = append(full, LedgerEntry{Version: m.Version, Name: m.Name, Checksum: m.SHA256, CatalogChecksum: strings.Repeat("a", 64)})
	}
	if err := ValidateLedger(full); err != nil {
		t.Fatalf("full ledger rejected: %v", err)
	}
	if err := ValidateLedger(nil); !errors.Is(err, ErrUninitialized) {
		t.Fatalf("empty ledger err=%v", err)
	}
	if err := ValidateLedger(full[:2]); !errors.Is(err, ErrIncompatible) {
		t.Fatalf("prefix ledger err=%v, want incompatible for ValidateLedger", err)
	}
	tampered := append([]LedgerEntry{}, full...)
	tampered[0].Checksum = strings.Repeat("b", 64)
	if err := ValidateLedger(tampered); !errors.Is(err, ErrIncompatible) {
		t.Fatalf("tampered ledger err=%v", err)
	}
	badCatalog := append([]LedgerEntry{}, full...)
	badCatalog[3].CatalogChecksum = "not-a-digest"
	if err := ValidateLedger(badCatalog); !errors.Is(err, ErrIncompatible) {
		t.Fatalf("bad catalog digest err=%v", err)
	}
}
