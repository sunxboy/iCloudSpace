package addressauth

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"strings"
	"testing"

	"icloudspace/internal/vault"
)

// Characterization of PendingBundle (Cycle 8) against a hermetic fake
// driver: the current tuple is returned only when every fence holds.

type pendingFake struct {
	pendingRow   []driver.Value // nil => no rows
	pendingErr   error
	addressRows  [][]driver.Value
	bundleRow    []driver.Value
	grantExists  bool
	commitErr    error
	committed    bool
	rolledBack   bool
	pendingQuery int
}

func (f *pendingFake) handler(query string) (driver.Rows, error) {
	switch {
	case strings.Contains(query, "space.pending_reveals"):
		f.pendingQuery++
		if f.pendingErr != nil {
			return nil, f.pendingErr
		}
		if f.pendingRow == nil {
			return &pendingRows{cols: 3}, nil
		}
		return &pendingRows{cols: 3, data: [][]driver.Value{f.pendingRow}}, nil
	case strings.Contains(query, "FROM space.mail_sources"):
		return &pendingRows{cols: 3, data: [][]driver.Value{{int64(1), int64(3), true}}}, nil
	case strings.Contains(query, "FROM space.private_addresses"):
		return &pendingRows{cols: 9, data: f.addressRows}, nil
	case strings.Contains(query, "address_credential_bundles"):
		if f.bundleRow == nil {
			return &pendingRows{cols: 1}, nil
		}
		return &pendingRows{cols: 1, data: [][]driver.Value{f.bundleRow}}, nil
	case strings.Contains(query, "SELECT EXISTS"):
		return &pendingRows{cols: 1, data: [][]driver.Value{{f.grantExists}}}, nil
	case strings.Contains(query, "space.address_grants"):
		return &pendingRows{cols: 8}, nil
	default:
		return nil, errors.New("unexpected query: " + query)
	}
}

type pendingRows struct {
	cols int
	data [][]driver.Value
	idx  int
}

func (r *pendingRows) Columns() []string {
	cols := make([]string, r.cols)
	for i := range cols {
		cols[i] = "c"
	}
	return cols
}
func (r *pendingRows) Close() error { return nil }
func (r *pendingRows) Next(dest []driver.Value) error {
	if r.idx >= len(r.data) {
		return io.EOF
	}
	copy(dest, r.data[r.idx])
	r.idx++
	return nil
}

type pendingConnector struct{ fake *pendingFake }

func (c pendingConnector) Connect(context.Context) (driver.Conn, error) {
	return &pendingConn{fake: c.fake}, nil
}
func (c pendingConnector) Driver() driver.Driver { return pendingDriver{} }

type pendingDriver struct{}

func (pendingDriver) Open(string) (driver.Conn, error) { return nil, errors.New("unused") }

type pendingConn struct{ fake *pendingFake }

func (c *pendingConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("unused") }
func (c *pendingConn) Close() error                        { return nil }
func (c *pendingConn) Begin() (driver.Tx, error) {
	return c.BeginTx(context.Background(), driver.TxOptions{})
}
func (c *pendingConn) BeginTx(context.Context, driver.TxOptions) (driver.Tx, error) {
	return pendingTx{fake: c.fake}, nil
}
func (c *pendingConn) QueryContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Rows, error) {
	return c.fake.handler(query)
}
func (c *pendingConn) ExecContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Result, error) {
	return nil, errors.New("unexpected exec: " + query)
}

type pendingTx struct{ fake *pendingFake }

func (tx pendingTx) Commit() error {
	tx.fake.committed = true
	return tx.fake.commitErr
}
func (tx pendingTx) Rollback() error {
	tx.fake.rolledBack = true
	return nil
}

func pendingFixture(t *testing.T) (*RevealScope, *pendingFake, Bundle) {
	t.Helper()
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i + 1)
	}
	box, err := vault.New(key)
	if err != nil {
		t.Fatal(err)
	}
	owner := Owner{InstallationID: "install-1", AddressID: 2, Generation: 3}
	bundle := Bundle{
		Version: DocumentVersion,
		API:     APISecret{Key: "spk_test"},
		IMAP:    IMAPSecret{Password: "spm_test"},
		OAuth:   OAuthSecrets{ClientID: "spc_test", RefreshToken: "spr_test"},
	}
	bundleEnvelope, err := SealBundle(box, owner, bundle)
	if err != nil {
		t.Fatal(err)
	}
	pendingEnvelope, err := SealPending(box, owner, Pending{Version: DocumentVersion, APIKey: bundle.API.Key})
	if err != nil {
		t.Fatal(err)
	}
	fake := &pendingFake{
		pendingRow:  []driver.Value{int64(2), int64(3), pendingEnvelope},
		addressRows: [][]driver.Value{{int64(1), int64(2), int64(3), int64(7), "a@example.com", "confirmed", true, nil, true}},
		bundleRow:   []driver.Value{bundleEnvelope},
		grantExists: true,
	}
	authority := &Authority{
		db:             sql.OpenDB(pendingConnector{fake: fake}),
		installationID: "install-1",
		box:            box,
		clock:          func() int64 { return 1_700_000_000_000_000_000 },
	}
	t.Cleanup(func() { _ = authority.db.Close() })
	return &RevealScope{a: authority, release: func() {}}, fake, bundle
}

func TestPendingBundleReturnsCurrentTuple(t *testing.T) {
	scope, fake, want := pendingFixture(t)
	bundle, err := scope.PendingBundle(context.Background(), 1, "delivery-1", "owner-1")
	if err != nil {
		t.Fatal(err)
	}
	if bundle != want {
		t.Fatalf("bundle mismatch: %+v", bundle)
	}
	if !fake.committed {
		t.Fatal("read transaction was not committed")
	}
}

func TestPendingBundleValidation(t *testing.T) {
	scope, fake, _ := pendingFixture(t)
	ctx := context.Background()
	var nilScope *RevealScope
	if _, err := nilScope.PendingBundle(ctx, 1, "delivery-1", "owner-1"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil scope err = %v", err)
	}
	for name, args := range map[string][3]any{
		"zero source":    {int64(0), "delivery-1", "owner-1"},
		"empty delivery": {int64(1), "", "owner-1"},
		"empty owner":    {int64(1), "delivery-1", ""},
		"newline key":    {int64(1), "del\nivery", "owner-1"},
		"oversize key":   {int64(1), strings.Repeat("d", 257), "owner-1"},
	} {
		if _, err := scope.PendingBundle(ctx, args[0].(int64), args[1].(string), args[2].(string)); !errors.Is(err, ErrInvalid) {
			t.Fatalf("%s err = %v, want ErrInvalid", name, err)
		}
	}
	if fake.pendingQuery != 0 {
		t.Fatal("validation failures must not reach storage")
	}
	closed := &RevealScope{a: scope.a, release: func() {}, closed: true}
	if _, err := closed.PendingBundle(ctx, 1, "delivery-1", "owner-1"); !errors.Is(err, ErrInvalid) {
		t.Fatalf("closed scope err = %v, want ErrInvalid", err)
	}
}

func TestPendingBundleUnavailableFences(t *testing.T) {
	ctx := context.Background()
	cases := map[string]func(*pendingFake){
		"pending row missing": func(f *pendingFake) { f.pendingRow = nil },
		"no address":          func(f *pendingFake) { f.addressRows = nil },
		"two addresses": func(f *pendingFake) {
			f.addressRows = append(f.addressRows, f.addressRows[0])
		},
		"source mismatch":     func(f *pendingFake) { f.addressRows[0][0] = int64(9) },
		"generation mismatch": func(f *pendingFake) { f.addressRows[0][2] = int64(4) },
		"deleted address":     func(f *pendingFake) { f.addressRows[0][7] = int64(123) },
		"not a mailbox":       func(f *pendingFake) { f.addressRows[0][8] = false },
		"grant missing":       func(f *pendingFake) { f.grantExists = false },
		"bundle row missing":  func(f *pendingFake) { f.bundleRow = nil },
	}
	for name, mutate := range cases {
		scope, fake, _ := pendingFixture(t)
		mutate(fake)
		if _, err := scope.PendingBundle(ctx, 1, "delivery-1", "owner-1"); !errors.Is(err, ErrUnavailable) {
			t.Fatalf("%s err = %v, want ErrUnavailable", name, err)
		}
		if fake.committed {
			t.Fatalf("%s: transaction committed on unavailable bundle", name)
		}
	}
}

func TestPendingBundleStorageAndCommitErrors(t *testing.T) {
	ctx := context.Background()
	scope, fake, _ := pendingFixture(t)
	fake.pendingErr = errors.New("connection reset with secret detail")
	if _, err := scope.PendingBundle(ctx, 1, "delivery-1", "owner-1"); !errors.Is(err, ErrStorage) {
		t.Fatalf("storage err = %v, want ErrStorage", err)
	}

	scope, fake, _ = pendingFixture(t)
	fake.commitErr = errors.New("commit ack lost")
	if _, err := scope.PendingBundle(ctx, 1, "delivery-1", "owner-1"); !errors.Is(err, ErrStorage) {
		t.Fatalf("commit err = %v, want ErrStorage", err)
	}
}

func TestPendingBundleAPIKeyMismatchUnavailable(t *testing.T) {
	scope, fake, _ := pendingFixture(t)
	// A pending delivery whose API key is not the bundle's current key
	// cannot borrow the current generation's bundle.
	envelope, err := SealPending(scope.a.box,
		Owner{InstallationID: "install-1", AddressID: 2, Generation: 3},
		Pending{Version: DocumentVersion, APIKey: "spk_superseded"})
	if err != nil {
		t.Fatal(err)
	}
	fake.pendingRow[2] = envelope
	if _, err := scope.PendingBundle(context.Background(), 1, "delivery-1", "owner-1"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("mismatched pending key err = %v, want ErrUnavailable", err)
	}
	if fake.committed {
		t.Fatal("transaction committed on mismatched pending key")
	}
}
