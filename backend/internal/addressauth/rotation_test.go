package addressauth

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

// Characterization fences for credential rotation (Cycle 22): request
// validation, the query-only tri-state (a prepared/unknown receipt is
// never auto-replayed; only query/cancel reconcile it), audit-reference
// redaction, and UID-validity generation.

const rotationDigestHex = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

func TestRotationValidationMatrix(t *testing.T) {
	ctx := context.Background()
	a := &Authority{}
	valid := RotationRequest{OperationKey: "op-1", OwnerKey: "owner-1", AddressID: 2, ExpectedGeneration: 3, ExpectedScopeDigest: rotationDigestHex}
	cases := []struct {
		name string
		call func() (RotationResult, error)
	}{
		{"nil authority key", func() (RotationResult, error) { var nilA *Authority; return nilA.RotateKey(ctx, valid) }},
		{"empty operation key", func() (RotationResult, error) { r := valid; r.OperationKey = ""; return a.RotateKey(ctx, r) }},
		{"empty owner key", func() (RotationResult, error) { r := valid; r.OwnerKey = ""; return a.RotateBundle(ctx, r) }},
		{"key missing address", func() (RotationResult, error) { r := valid; r.AddressID = 0; return a.RotateKey(ctx, r) }},
		{"bundle missing generation", func() (RotationResult, error) { r := valid; r.ExpectedGeneration = 0; return a.RotateBundle(ctx, r) }},
		{"key short digest", func() (RotationResult, error) { r := valid; r.ExpectedScopeDigest = "abcd"; return a.RotateKey(ctx, r) }},
		{"key non-hex digest", func() (RotationResult, error) {
			r := valid
			r.ExpectedScopeDigest = strings.Repeat("zz", 32)
			return a.RotateKey(ctx, r)
		}},
		{"all with address", func() (RotationResult, error) {
			return a.RotateAll(ctx, valid, func(context.Context, *sql.Tx) error { return nil })
		}},
		{"all uppercase digest", func() (RotationResult, error) {
			r := RotationRequest{OperationKey: "op-1", OwnerKey: "owner-1", ExpectedScopeDigest: strings.ToUpper(rotationDigestHex)}
			return a.RotateAll(ctx, r, func(context.Context, *sql.Tx) error { return nil })
		}},
		{"all without fresh authorization", func() (RotationResult, error) {
			r := RotationRequest{OperationKey: "op-1", OwnerKey: "owner-1", ExpectedScopeDigest: rotationDigestHex}
			return a.RotateAll(ctx, r, nil)
		}},
		{"query empty key", func() (RotationResult, error) { return a.QueryRotation(ctx, "") }},
		{"cancel empty key", func() (RotationResult, error) { return a.CancelRotation(ctx, "") }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := tc.call(); !errors.Is(err, ErrInvalid) {
				t.Fatalf("err = %v, want ErrInvalid", err)
			}
		})
	}
}

// rotationFake serves one credential_rotations row; any exec is a
// failure signal recorded for the query-only fence.
type rotationFake struct {
	row       []driver.Value // nil => no rows
	execs     int
	committed bool
}

func (f *rotationFake) handler(query string) (driver.Rows, error) {
	if !strings.Contains(query, "space.credential_rotations") {
		return nil, errors.New("unexpected query: " + query)
	}
	if f.row == nil {
		return &pendingRows{cols: 5}, nil
	}
	return &pendingRows{cols: 5, data: [][]driver.Value{f.row}}, nil
}

type rotationConnector struct{ fake *rotationFake }

func (c rotationConnector) Connect(context.Context) (driver.Conn, error) {
	return &rotationConn{fake: c.fake}, nil
}
func (c rotationConnector) Driver() driver.Driver { return pendingDriver{} }

type rotationConn struct{ fake *rotationFake }

func (c *rotationConn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("unused") }
func (c *rotationConn) Close() error                        { return nil }
func (c *rotationConn) Begin() (driver.Tx, error) {
	return c.BeginTx(context.Background(), driver.TxOptions{})
}
func (c *rotationConn) BeginTx(context.Context, driver.TxOptions) (driver.Tx, error) {
	return rotationTx{fake: c.fake}, nil
}
func (c *rotationConn) QueryContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Rows, error) {
	return c.fake.handler(query)
}
func (c *rotationConn) ExecContext(_ context.Context, _ string, _ []driver.NamedValue) (driver.Result, error) {
	c.fake.execs++
	return nil, errors.New("unexpected exec")
}

type rotationTx struct{ fake *rotationFake }

func (tx rotationTx) Commit() error   { tx.fake.committed = true; return nil }
func (tx rotationTx) Rollback() error { return nil }

func rotationFixture(t *testing.T, fake *rotationFake) *Authority {
	t.Helper()
	a := &Authority{db: sql.OpenDB(rotationConnector{fake: fake})}
	t.Cleanup(func() { _ = a.db.Close() })
	return a
}

func rotationRequestDigest(t *testing.T, kind string, r RotationRequest) []byte {
	t.Helper()
	encoded, err := json.Marshal(struct {
		Kind    string
		Request RotationRequest
	}{kind, r})
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(encoded)
	return digest[:]
}

func TestRotationQueryTriState(t *testing.T) {
	ctx := context.Background()
	scopeDigest, _ := hex.DecodeString(rotationDigestHex)
	committed := RotationResult{OperationKey: "op-1", Kind: "api_key", State: "committed", ScopeDigest: rotationDigestHex,
		Items: []RotationItem{{SourceID: 1, AddressID: 2, PreviousGeneration: 3, Generation: 3}}}
	encoded, err := json.Marshal(committed)
	if err != nil {
		t.Fatal(err)
	}

	// Committed receipt is returned verbatim by query.
	fake := &rotationFake{row: []driver.Value{"api_key", "committed", scopeDigest, []byte{1}, encoded}}
	got, err := rotationFixture(t, fake).QueryRotation(ctx, "op-1")
	if err != nil || got.State != "committed" || len(got.Items) != 1 || got.Items[0].Generation != 3 {
		t.Fatalf("committed query = %+v, %v", got, err)
	}
	if !fake.committed || fake.execs != 0 {
		t.Fatal("query must commit its read tx and never exec")
	}

	// Prepared receipt: query reports the state, never replays it.
	fake = &rotationFake{row: []driver.Value{"api_key", "prepared", scopeDigest, []byte{1}, nil}}
	got, err = rotationFixture(t, fake).QueryRotation(ctx, "op-1")
	if err != nil || got.State != "prepared" || got.ScopeDigest != rotationDigestHex {
		t.Fatalf("prepared query = %+v, %v", got, err)
	}
	if fake.execs != 0 {
		t.Fatal("prepared query must not exec")
	}

	// Missing receipt is ErrNoRows, distinct from unknown.
	fake = &rotationFake{}
	if _, err := rotationFixture(t, fake).QueryRotation(ctx, "op-1"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("missing query err = %v, want ErrNoRows", err)
	}
}

func TestRotationExistingReceiptIsQueryOnly(t *testing.T) {
	ctx := context.Background()
	scopeDigest, _ := hex.DecodeString(rotationDigestHex)
	req := RotationRequest{OperationKey: "op-1", OwnerKey: "owner-1", AddressID: 2, ExpectedGeneration: 3, ExpectedScopeDigest: rotationDigestHex}
	requestDigest := rotationRequestDigest(t, "api_key", req)

	// Same key + same request, still prepared: outcome unknown, and the
	// rotation is NOT replayed (no exec, no second attempt).
	fake := &rotationFake{row: []driver.Value{"api_key", "prepared", scopeDigest, requestDigest, nil}}
	got, err := rotationFixture(t, fake).RotateKey(ctx, req)
	if !errors.Is(err, ErrOutcomeUnknown) || got.State != "prepared" {
		t.Fatalf("prepared replay = %+v, %v, want prepared + ErrOutcomeUnknown", got, err)
	}
	if fake.execs != 0 {
		t.Fatal("prepared receipt must never be auto-replayed")
	}

	// Same key + different request digest: conflict, never replay.
	fake = &rotationFake{row: []driver.Value{"api_key", "prepared", scopeDigest, []byte{9, 9, 9}, nil}}
	if _, err := rotationFixture(t, fake).RotateKey(ctx, req); !errors.Is(err, ErrConflict) {
		t.Fatalf("digest mismatch err = %v, want ErrConflict", err)
	}
	if fake.execs != 0 {
		t.Fatal("conflicting receipt must not exec")
	}

	// Committed receipt returns the stored result idempotently.
	committed := RotationResult{OperationKey: "op-1", Kind: "api_key", State: "committed", ScopeDigest: rotationDigestHex}
	encoded, _ := json.Marshal(committed)
	fake = &rotationFake{row: []driver.Value{"api_key", "committed", scopeDigest, requestDigest, encoded}}
	got, err = rotationFixture(t, fake).RotateKey(ctx, req)
	if err != nil || got.State != "committed" {
		t.Fatalf("committed replay = %+v, %v", got, err)
	}
	if fake.execs != 0 {
		t.Fatal("committed replay must not exec")
	}
}

func TestRotationAuditReferenceRedaction(t *testing.T) {
	if got := rotationAuditReference("op-2026.12:abc_def"); got != "op-2026.12:abc_def" {
		t.Fatalf("plain key reference = %q", got)
	}
	for _, key := range []string{"", "has space", "my-password-1", "BearerToken", "a/b", strings.Repeat("k", 129)} {
		got := rotationAuditReference(key)
		if !strings.HasPrefix(got, "rotation:") || len(got) != len("rotation:")+64 {
			t.Fatalf("key %q reference = %q, want hashed reference", key, got)
		}
		if key != "" && strings.Contains(got, key) {
			t.Fatalf("reference leaks key %q", key)
		}
	}
}

func TestRotationEqualBytesAndUIDValidity(t *testing.T) {
	if !equalBytes([]byte{1, 2, 3}, []byte{1, 2, 3}) || equalBytes([]byte{1, 2}, []byte{1, 2, 3}) ||
		equalBytes([]byte{1, 2, 4}, []byte{1, 2, 3}) || !equalBytes(nil, nil) {
		t.Fatal("equalBytes mismatch")
	}
	for i := 0; i < 64; i++ {
		v, err := newUIDValidity(12345)
		if err != nil || v <= 0 || v == 12345 {
			t.Fatalf("newUIDValidity = %d, %v", v, err)
		}
	}
}
