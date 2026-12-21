package mailview

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"strings"
	"testing"

	"icloudspace/internal/addressauth"
	"icloudspace/internal/blobstore"
	"icloudspace/internal/content"
)

// fakeDB is a hermetic database/sql driver returning one configurable
// openObject row and recording the query/arguments it was asked with.
type fakeDB struct {
	row   []driver.Value // nil means no rows
	err   error
	query string
	args  []driver.Value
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
	row  []driver.Value
	done bool
}

func (*fakeRows) Columns() []string {
	return []string{"object_key", "manifest_version", "byte_size", "sha256", "storage_ref", "state", "publication_generation", "owner_key", "receipt_key", "staging_ref"}
}
func (*fakeRows) Close() error { return nil }
func (r *fakeRows) Next(dest []driver.Value) error {
	if r.done || r.row == nil {
		return io.EOF
	}
	r.done = true
	copy(dest, r.row)
	return nil
}

func (c *fakeConn) QueryContext(_ context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	c.db.query = query
	c.db.args = nil
	for _, arg := range args {
		c.db.args = append(c.db.args, arg.Value)
	}
	if c.db.err != nil {
		return nil, c.db.err
	}
	return &fakeRows{row: c.db.row}, nil
}

func openObjectService(fake *fakeDB) *Service {
	return &Service{
		db:      sql.OpenDB(fakeConnector{db: fake}),
		blobs:   &blobstore.Store{},
		options: Options{Limits: content.Limits{MessageBytes: 1000}},
	}
}

var testIdentity = addressauth.Identity{SourceID: 1, AddressID: 2, SourceGeneration: 3, Email: "user@example.com"}

// availableRow is a fully populated, available object row; tests mutate
// individual columns to reach each unavailable state.
func availableRow() []driver.Value {
	return []driver.Value{
		"object-1", int64(1), int64(500), make([]byte, 32),
		"storage-ref", "available", int64(7), "owner", "receipt", "staging",
	}
}

func bodyState(t *testing.T, err error) string {
	t.Helper()
	var bodyErr *BodyError
	if !errors.As(err, &bodyErr) {
		t.Fatalf("err = %v, want *BodyError", err)
	}
	if !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v, want it to unwrap to ErrUnavailable", err)
	}
	return bodyErr.State
}

func TestOpenObjectEntryQueryAndNotFound(t *testing.T) {
	fake := &fakeDB{}
	service := openObjectService(fake)
	defer service.db.Close()
	raw, err := service.openObject(context.Background(), testIdentity, 42, 9, nil)
	if raw != nil || !errors.Is(err, ErrNotFound) {
		t.Fatalf("openObject = (%v, %v), want (nil, ErrNotFound)", raw, err)
	}
	if !strings.Contains(fake.query, "space.mailbox_entries") || !strings.Contains(fake.query, "m.source_generation=$5") {
		t.Fatalf("query does not pin entry + generation: %s", fake.query)
	}
	want := []driver.Value{int64(1), int64(42), int64(2), int64(9), int64(3)}
	if len(fake.args) != len(want) {
		t.Fatalf("args = %v, want %v", fake.args, want)
	}
	for i := range want {
		if fake.args[i] != want[i] {
			t.Fatalf("args = %v, want %v", fake.args, want)
		}
	}
}

func TestOpenObjectSnapshotQuery(t *testing.T) {
	fake := &fakeDB{}
	service := openObjectService(fake)
	defer service.db.Close()
	ref := &SnapshotRef{SelectedAt: 100, ViewKey: "view", ViewScopeAddressID: 2}
	if _, err := service.openObject(context.Background(), testIdentity, 42, 0, ref); !errors.Is(err, ErrNotFound) {
		t.Fatalf("openObject err = %v, want ErrNotFound", err)
	}
	if !strings.Contains(fake.query, "space.address_snapshots") || !strings.Contains(fake.query, "m.source_generation=$7") {
		t.Fatalf("query does not pin snapshot + generation: %s", fake.query)
	}
	want := []driver.Value{int64(1), int64(42), int64(2), int64(100), "view", int64(2), int64(3)}
	if len(fake.args) != len(want) {
		t.Fatalf("args = %v, want %v", fake.args, want)
	}
	for i := range want {
		if fake.args[i] != want[i] {
			t.Fatalf("args = %v, want %v", fake.args, want)
		}
	}
}

func TestOpenObjectStorageError(t *testing.T) {
	fake := &fakeDB{err: errors.New("fake storage failure")}
	service := openObjectService(fake)
	defer service.db.Close()
	if _, err := service.openObject(context.Background(), testIdentity, 42, 9, nil); !errors.Is(err, ErrStorage) {
		t.Fatalf("openObject err = %v, want ErrStorage", err)
	}
}

func TestOpenObjectUnavailableStates(t *testing.T) {
	cases := []struct {
		name   string
		mutate func([]driver.Value)
		state  string
	}{
		{"metadata only", func(r []driver.Value) { r[0] = nil }, "metadata_only"},
		{"evicted", func(r []driver.Value) { r[5] = "evicted" }, "evicted"},
		{"missing state", func(r []driver.Value) { r[5] = nil }, ""},
		{"corrupt owner", func(r []driver.Value) { r[7] = nil }, "corrupt"},
		{"corrupt receipt", func(r []driver.Value) { r[8] = nil }, "corrupt"},
		{"corrupt staging", func(r []driver.Value) { r[9] = nil }, "corrupt"},
		{"corrupt version", func(r []driver.Value) { r[1] = nil }, "corrupt"},
		{"corrupt size", func(r []driver.Value) { r[2] = nil }, "corrupt"},
		{"corrupt generation", func(r []driver.Value) { r[6] = nil }, "corrupt"},
		{"corrupt digest", func(r []driver.Value) { r[3] = []byte{1, 2, 3} }, "corrupt"},
		{"over budget", func(r []driver.Value) { r[2] = int64(1001) }, "over_budget"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			row := availableRow()
			tc.mutate(row)
			fake := &fakeDB{row: row}
			service := openObjectService(fake)
			defer service.db.Close()
			raw, err := service.openObject(context.Background(), testIdentity, 42, 9, nil)
			if raw != nil {
				t.Fatalf("raw = %v, want nil", raw)
			}
			if got := bodyState(t, err); got != tc.state {
				t.Fatalf("state = %q, want %q", got, tc.state)
			}
		})
	}
}

func TestOpenObjectAtBudgetReachesBlobStore(t *testing.T) {
	row := availableRow()
	row[2] = int64(1000) // exactly at MessageBytes: not over budget
	fake := &fakeDB{row: row}
	service := openObjectService(fake)
	defer service.db.Close()
	// The zero-value blob store cannot open anything; reaching it proves the
	// row passed every availability check instead of failing as over_budget.
	raw, err := service.openObject(context.Background(), testIdentity, 42, 9, nil)
	if raw != nil || err == nil {
		t.Fatalf("openObject = (%v, %v), want nil raw and blob-store error", raw, err)
	}
	// Zero-value store fails verification as corrupt, not ErrClosed.
	if state := bodyState(t, err); state != "corrupt" {
		t.Fatalf("state = %q, want corrupt from unverifiable blob store", state)
	}
}

func TestValidPart(t *testing.T) {
	for _, part := range []string{"root", "1", "1.2", "12.3.456"} {
		if !validPart(part) {
			t.Errorf("validPart(%q) = false, want true", part)
		}
	}
	for _, part := range []string{"", "0", "01", "1.0", "1..2", ".1", "1.", "a", "1a", strings.Repeat("1", 129)} {
		if validPart(part) {
			t.Errorf("validPart(%q) = true, want false", part)
		}
	}
}

func TestPlaceholderAndHeaderSanitization(t *testing.T) {
	metadata := Metadata{
		MessageID:  42,
		Subject:    "hello\r\nInjected: yes",
		From:       []Mailbox{{Name: "Sender\r\nX-Evil: 1", Address: "sender@example.com"}},
		ReceivedAt: 1700000000000000000,
	}
	body := string(placeholder(testIdentity, metadata, "evicted"))
	for _, want := range []string{
		"X-Space-Original-Available: no",
		"X-Space-Body-State: evicted",
		"Message-ID: <unavailable-2-42@invalid>",
		"To: <user@example.com>",
	} {
		if !strings.Contains(body, want) {
			t.Errorf("placeholder missing %q:\n%s", want, body)
		}
	}
	if strings.Contains(body, "\r\nInjected:") || strings.Contains(body, "\r\nX-Evil:") {
		t.Errorf("placeholder allowed header injection:\n%s", body)
	}
	// Unknown states are normalized to corrupt, never echoed verbatim.
	body = string(placeholder(testIdentity, metadata, "weird\r\nstate"))
	if !strings.Contains(body, "X-Space-Body-State: corrupt") {
		t.Errorf("placeholder did not normalize unknown state:\n%s", body)
	}
	if got := boundedHeader(strings.Repeat("a", 20), 10); got != "aaaaaaa..." {
		t.Errorf("boundedHeader = %q, want truncated with ellipsis", got)
	}
	if got := headerText("a\tb\x7fc"); got != "a b c" {
		t.Errorf("headerText = %q, want control characters blanked", got)
	}
}
