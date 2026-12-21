package externalregistration

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"errors"
	"io"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"icloudspace/internal/addressauth"
)

// Characterization of service.go (Cycle 9) with a hermetic fake driver.
// material's acknowledged/revoked/bundle branches need a live
// addressauth.RevealScope, which has no exported fake seam; those paths
// are covered up to the Pending call (nil scope => ErrInvalid propagates).

type matFake struct {
	row   []driver.Value // nil => no rows
	err   error
	calls int
}

func (f *matFake) query(string) (driver.Rows, error) {
	f.calls++
	if f.err != nil {
		return nil, f.err
	}
	if f.row == nil {
		return &matRows{cols: 6}, nil
	}
	return &matRows{cols: 6, data: [][]driver.Value{f.row}}, nil
}

type matRows struct {
	cols int
	data [][]driver.Value
	idx  int
}

func (r *matRows) Columns() []string {
	c := make([]string, r.cols)
	for i := range c {
		c[i] = "c"
	}
	return c
}
func (r *matRows) Close() error { return nil }
func (r *matRows) Next(dest []driver.Value) error {
	if r.idx >= len(r.data) {
		return io.EOF
	}
	copy(dest, r.data[r.idx])
	r.idx++
	return nil
}

type matConnector struct{ f *matFake }

func (c matConnector) Connect(context.Context) (driver.Conn, error) { return &matConn{f: c.f}, nil }
func (c matConnector) Driver() driver.Driver                        { return matDriver{} }

type matDriver struct{}

func (matDriver) Open(string) (driver.Conn, error) { return nil, errors.New("unused") }

type matConn struct{ f *matFake }

func (c *matConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("unused") }
func (c *matConn) Close() error                        { return nil }
func (c *matConn) Begin() (driver.Tx, error)           { return nil, errors.New("unused") }
func (c *matConn) QueryContext(_ context.Context, q string, _ []driver.NamedValue) (driver.Rows, error) {
	return c.f.query(q)
}
func (c *matConn) ExecContext(context.Context, string, []driver.NamedValue) (driver.Result, error) {
	return nil, errors.New("unexpected exec")
}

func matService(t *testing.T, f *matFake) *Service {
	t.Helper()
	db := sql.OpenDB(matConnector{f: f})
	t.Cleanup(func() { _ = db.Close() })
	return &Service{db: db, tokenHash: sha256.Sum256([]byte("deployment-token"))}
}

func committedReg() registration {
	return registration{
		Receipt:       Receipt{OperationKey: "op-1", SourceID: 1, Address: "a@example.com", State: "committed", AddressID: 2, Generation: 3, DeliveryKey: "delivery-1"},
		deliveryOwner: "owner-1",
	}
}

// generation, lifecycle, deleted, addressEnabled, sourceEnabled, retired
func liveRow() []driver.Value {
	return []driver.Value{int64(3), "confirmed", nil, true, true, nil}
}

func TestMaterialNotCommittedSkipsStorage(t *testing.T) {
	f := &matFake{err: errors.New("must not query")}
	s := matService(t, f)
	for _, state := range []string{"prepared", "cancelled", "unknown", ""} {
		r := committedReg()
		r.State = state
		out, err := s.material(context.Background(), nil, r)
		if err != nil || out == nil || out.Receipt.UnavailableReason != "not_committed" || out.Receipt.Available || out.Bundle != nil {
			t.Fatalf("state %q: out=%+v err=%v", state, out, err)
		}
	}
	if f.calls != 0 {
		t.Fatal("storage queried for uncommitted registration")
	}
}

func TestMaterialAddressAvailabilityReasons(t *testing.T) {
	cases := map[string]struct {
		row    []driver.Value
		err    error
		reason string
	}{
		"no row":           {nil, nil, "deleted"},
		"deleted":          {[]driver.Value{int64(3), "confirmed", int64(9), true, true, nil}, nil, "deleted_or_retired"},
		"not confirmed":    {[]driver.Value{int64(3), "pending", nil, true, true, nil}, nil, "deleted_or_retired"},
		"source retired":   {[]driver.Value{int64(3), "confirmed", nil, true, true, int64(9)}, nil, "deleted_or_retired"},
		"generation moved": {[]driver.Value{int64(4), "confirmed", nil, true, true, nil}, nil, "rotated"},
	}
	for name, tc := range cases {
		f := &matFake{row: tc.row, err: tc.err}
		out, err := matService(t, f).material(context.Background(), nil, committedReg())
		if err != nil || out == nil || out.Receipt.UnavailableReason != tc.reason || out.Receipt.Available || out.Bundle != nil {
			t.Fatalf("%s: reason=%q err=%v, want %q", name, out.Receipt.UnavailableReason, err, tc.reason)
		}
	}
	// Deleted/retired is reported before rotation when both hold.
	f := &matFake{row: []driver.Value{int64(4), "confirmed", int64(9), true, true, nil}}
	out, err := matService(t, f).material(context.Background(), nil, committedReg())
	if err != nil || out.Receipt.UnavailableReason != "deleted_or_retired" {
		t.Fatalf("deleted+rotated reason=%q err=%v", out.Receipt.UnavailableReason, err)
	}
}

func TestMaterialStorageErrorAndPendingPropagation(t *testing.T) {
	f := &matFake{err: errors.New("connection reset")}
	out, err := matService(t, f).material(context.Background(), nil, committedReg())
	if out != nil || !errors.Is(err, ErrStorage) {
		t.Fatalf("out=%v err=%v, want ErrStorage", out, err)
	}
	// Live, current-generation address reaches reveal.Pending; a nil
	// scope's ErrInvalid propagates unwrapped (not an unavailable reason).
	f = &matFake{row: liveRow()}
	out, err = matService(t, f).material(context.Background(), nil, committedReg())
	if out != nil || !errors.Is(err, addressauth.ErrInvalid) {
		t.Fatalf("out=%v err=%v, want addressauth.ErrInvalid", out, err)
	}
}

func TestAuthenticateAndAuthorizationGates(t *testing.T) {
	s := matService(t, &matFake{})
	var nilService *Service
	if _, err := nilService.Authenticate("deployment-token"); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("nil service err=%v", err)
	}
	if _, err := (&Service{}).Authenticate("deployment-token"); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("zero hash err=%v", err)
	}
	for _, raw := range []string{"", "wrong-token", "deployment-token\n", strings.Repeat("a", 4097)} {
		if _, err := s.Authenticate(raw); !errors.Is(err, ErrUnauthorized) {
			t.Fatalf("raw %q err=%v", raw, err)
		}
	}
	access, err := s.Authenticate("deployment-token")
	if err != nil || !s.authorized(access) {
		t.Fatalf("valid token rejected: %v", err)
	}
	other := matService(t, &matFake{})
	if other.authorized(access) {
		t.Fatal("access accepted by a different service instance")
	}
	ctx := context.Background()
	if _, err := s.Register(ctx, Access{}, Request{SourceID: 1, Address: "a@example.com", OperationKey: "op"}); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("register unauthorized err=%v", err)
	}
	if _, err := s.Query(ctx, Access{}, Query{SourceID: 1, OperationKey: "op"}); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("query unauthorized err=%v", err)
	}
	for _, q := range []Query{{SourceID: 0, OperationKey: "op"}, {SourceID: 1, OperationKey: ""}, {SourceID: 1, OperationKey: "has space"}} {
		if _, err := s.Query(ctx, access, q); !errors.Is(err, ErrInvalid) {
			t.Fatalf("query %+v err=%v, want ErrInvalid", q, err)
		}
	}
	// Authorized but malformed register input fails before any guard/DB use.
	if _, err := s.Register(ctx, access, Request{SourceID: 1, Address: "not-an-address", OperationKey: "op"}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("register invalid address err=%v", err)
	}
}

func TestCanonicalRequestDigestAndValidation(t *testing.T) {
	in, digest, err := canonicalRequest(Request{SourceID: 7, Address: "User@Example.COM", OperationKey: "op-1"})
	if err != nil || in.Address != "user@example.com" {
		t.Fatalf("in=%+v err=%v", in, err)
	}
	_, again, _ := canonicalRequest(Request{SourceID: 7, Address: "user@example.com", OperationKey: "other-key"})
	if digest != again {
		t.Fatal("digest must depend on source+address only, not operation key")
	}
	_, otherSource, _ := canonicalRequest(Request{SourceID: 8, Address: "user@example.com", OperationKey: "op-1"})
	if digest == otherSource {
		t.Fatal("digest must differ across sources")
	}
	for _, r := range []Request{
		{SourceID: 0, Address: "a@example.com", OperationKey: "op"},
		{SourceID: 1, Address: "a@example.com", OperationKey: ""},
		{SourceID: 1, Address: "a@example.com", OperationKey: strings.Repeat("k", 129)},
		{SourceID: 1, Address: "a b@example.com", OperationKey: "op"},
		{SourceID: 1, Address: "a@example.com ", OperationKey: "op"},
	} {
		if _, _, err := canonicalRequest(r); !errors.Is(err, ErrInvalid) {
			t.Fatalf("request %+v err=%v, want ErrInvalid", r, err)
		}
	}
}

func TestKeyOwnerClassifyAndScanHelpers(t *testing.T) {
	if !validKey("abc-123_~") || validKey("") || validKey("a b") || validKey(strings.Repeat("k", 129)) {
		t.Fatal("validKey boundary mismatch")
	}
	owner := deliveryOwner(sha256.Sum256([]byte("t")), "op-1")
	if !strings.HasPrefix(owner, "external/") || len(owner) != len("external/")+64 {
		t.Fatalf("deliveryOwner=%q", owner)
	}
	if owner == deliveryOwner(sha256.Sum256([]byte("t")), "op-2") {
		t.Fatal("deliveryOwner must differ per operation key")
	}
	for code, want := range map[string]error{"23505": ErrConflict, "23503": ErrConflict, "40001": ErrConflict, "40P01": ErrConflict, "42P01": ErrStorage} {
		if got := classify(&pgconn.PgError{Code: code}); !errors.Is(got, want) {
			t.Fatalf("classify %s=%v, want %v", code, got, want)
		}
	}
	if got := classify(errors.New("boom")); !errors.Is(got, ErrStorage) {
		t.Fatalf("classify plain=%v", got)
	}
	// scanRegistration maps NULL address/generation/delivery to zero values.
	r, err := scanRegistration(fakeScanner{values: []any{"op", int64(1), []byte("h"), []byte("d"), "a@example.com", "owner", "prepared", nil, nil, nil}})
	if err != nil || r.AddressID != 0 || r.Generation != 0 || r.DeliveryKey != "" || !r.QueryOnly || r.State != "prepared" {
		t.Fatalf("scan nulls: %+v err=%v", r, err)
	}
	s := matService(t, &matFake{})
	access, _ := s.Authenticate("deployment-token")
	r.ownerHash = access.hash[:]
	if !matchOwner(r, access, 1) || matchOwner(r, access, 2) {
		t.Fatal("matchOwner source check mismatch")
	}
	r.ownerHash = []byte("short")
	if matchOwner(r, access, 1) {
		t.Fatal("matchOwner accepted short hash")
	}
}

type fakeScanner struct{ values []any }

func (f fakeScanner) Scan(dest ...any) error {
	for i, d := range dest {
		switch p := d.(type) {
		case *string:
			*p = f.values[i].(string)
		case *int64:
			*p = f.values[i].(int64)
		case *[]byte:
			*p = f.values[i].([]byte)
		case *sql.NullInt64:
			if f.values[i] != nil {
				p.Int64, p.Valid = f.values[i].(int64), true
			}
		case *sql.NullString:
			if f.values[i] != nil {
				p.String, p.Valid = f.values[i].(string), true
			}
		}
	}
	return nil
}
