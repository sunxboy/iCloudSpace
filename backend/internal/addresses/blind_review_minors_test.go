package addresses

// Characterization fences for the open blind-review minors: caller-level
// failed-state propagation from CreateHME/DeleteHME through the real
// claim+stage path, driven by a hermetic fake database/sql driver (the
// pattern used by creationengine's worker tests). A definitive provider
// rejection must surface to the caller as state=failed with its error
// code -- never the pre-attempt reserved/deactivate_unknown stage --
// while a non-definitive failure stays at the unknown stage.

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"io"
	"strings"
	"testing"

	"icloudspace/internal/sourceguard"
)

type hmeExec struct {
	query string
	args  []driver.Value
}

type hmeFakeDB struct{ execs []hmeExec }

type hmeConnector struct{ db *hmeFakeDB }

func (c hmeConnector) Connect(context.Context) (driver.Conn, error) {
	return &hmeConn{db: c.db}, nil
}
func (c hmeConnector) Driver() driver.Driver { return hmeDriver{} }

type hmeDriver struct{}

func (hmeDriver) Open(string) (driver.Conn, error) { return nil, errors.New("use OpenDB") }

type hmeConn struct{ db *hmeFakeDB }
type hmeTx struct{}

func (hmeTx) Commit() error   { return nil }
func (hmeTx) Rollback() error { return nil }

func (*hmeConn) Prepare(string) (driver.Stmt, error) {
	return nil, errors.New("prepare unsupported")
}
func (*hmeConn) Close() error              { return nil }
func (*hmeConn) Begin() (driver.Tx, error) { return hmeTx{}, nil }
func (*hmeConn) BeginTx(context.Context, driver.TxOptions) (driver.Tx, error) {
	return hmeTx{}, nil
}

type hmeRows struct {
	row  []driver.Value
	done bool
}

func (r *hmeRows) Columns() []string {
	cols := make([]string, len(r.row))
	for i := range cols {
		cols[i] = fmt.Sprintf("c%d", i)
	}
	return cols
}
func (*hmeRows) Close() error { return nil }
func (r *hmeRows) Next(dest []driver.Value) error {
	if r.done || r.row == nil {
		return io.EOF
	}
	r.done = true
	copy(dest, r.row)
	return nil
}

func hmeAddressRow() []driver.Value {
	return []driver.Value{
		int64(10), int64(1), "alias@icloud.com", "apple", "label", nil,
		"confirmed", true, nil, nil, nil, "remote-1", "subject-1", true,
		"dest@example.com", int64(3), int64(1), int64(1), int64(1), false,
		int64(100), int64(100), []byte("[]"), "", "", nil, nil, "mailbox",
		nil, nil, "source", "apple",
	}
}

func (c *hmeConn) QueryContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Rows, error) {
	switch {
	case strings.Contains(query, "EXISTS(SELECT 1 FROM space.address_operations"):
		return &hmeRows{row: []driver.Value{false}}, nil
	case strings.Contains(query, "FROM space.address_operations"):
		return &hmeRows{}, nil // no prior operation: fresh claim
	case strings.Contains(query, "FROM space.installation"):
		return &hmeRows{row: []driver.Value{"inst-1", true}}, nil
	case strings.Contains(query, "FROM space.apple_principals"):
		return &hmeRows{row: []driver.Value{"subject-1", int64(1)}}, nil
	case strings.Contains(query, "FROM space.private_addresses"):
		// Before mail_sources: the address projection embeds mail_sources
		// subqueries for source label/kind.
		return &hmeRows{row: hmeAddressRow()}, nil
	case strings.Contains(query, "FROM space.mail_sources"):
		return &hmeRows{row: []driver.Value{
			int64(1), "apple", "ns@example.com", "example.com",
			"dest@example.com", int64(1), int64(1), true,
		}}, nil
	}
	return nil, fmt.Errorf("hme fake: unexpected query %q", query)
}

func (c *hmeConn) ExecContext(_ context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	exec := hmeExec{query: query}
	for _, arg := range args {
		exec.args = append(exec.args, arg.Value)
	}
	c.db.execs = append(c.db.execs, exec)
	return driver.RowsAffected(1), nil
}

// stageTos returns the target states of stage() UPDATEs in order; the
// providerFailure UPDATE (state='failed' literal) is reported separately.
func (db *hmeFakeDB) stageTos() []string {
	var out []string
	for _, exec := range db.execs {
		if strings.Contains(exec.query, "SET state=$4") {
			out = append(out, exec.args[3].(string))
		}
	}
	return out
}

func (db *hmeFakeDB) failedFrom() (string, string, bool) {
	for _, exec := range db.execs {
		if strings.Contains(exec.query, "SET state='failed'") {
			return exec.args[3].(string), exec.args[4].(string), true
		}
	}
	return "", "", false
}

type hmeRejection struct{ code string }

func (r hmeRejection) Error() string           { return "provider rejected: " + r.code }
func (hmeRejection) DefinitiveRejection() bool { return true }
func (r hmeRejection) FailureCode() string     { return r.code }

type hmeProvider struct {
	entries       []RemoteAddress
	generateErr   error
	reserveErr    error
	deactivateErr error
	deleteErr     error
	calls         []string
}

func (p *hmeProvider) Directory(context.Context) (Directory, error) {
	entries := p.entries
	if entries == nil {
		entries = []RemoteAddress{}
	}
	return Directory{Complete: true, Subject: "subject-1",
		SelectedForward:  "dest@example.com",
		ForwardAddresses: []string{"dest@example.com"}, Entries: entries}, nil
}
func (p *hmeProvider) Generate(context.Context) (Candidate, error) {
	p.calls = append(p.calls, "generate")
	if p.generateErr != nil {
		return Candidate{}, p.generateErr
	}
	return Candidate{Address: "alias@icloud.com", ID: "remote-1"}, nil
}
func (p *hmeProvider) Reserve(context.Context, Candidate, string, string) error {
	p.calls = append(p.calls, "reserve")
	return p.reserveErr
}
func (p *hmeProvider) Deactivate(context.Context, string) error {
	p.calls = append(p.calls, "deactivate")
	return p.deactivateErr
}
func (p *hmeProvider) Delete(context.Context, string) error {
	p.calls = append(p.calls, "delete")
	return p.deleteErr
}

func hmeService(db *hmeFakeDB) *Service {
	return &Service{
		db:           sql.OpenDB(hmeConnector{db: db}),
		installation: "inst-1",
		guards:       sourceguard.New(),
		clock:        func() int64 { return 1000 },
	}
}

func TestCreateHMEDefinitiveRejectionReturnsFailed(t *testing.T) {
	cases := []struct {
		name       string
		provider   *hmeProvider
		wantStages []string
		wantFrom   string
		wantCode   string
	}{
		{"generate rejected",
			&hmeProvider{generateErr: hmeRejection{"generate_rejected"}},
			[]string{"candidate_unknown"}, "candidate_unknown", "generate_rejected"},
		{"reserve rejected",
			&hmeProvider{reserveErr: hmeRejection{"reserve_rejected"}},
			[]string{"candidate_unknown", "candidate_known", "confirming"},
			"confirming", "reserve_rejected"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			db := &hmeFakeDB{}
			s := hmeService(db)
			defer s.db.Close()
			op, err := s.CreateHME(context.Background(), HMECreateInput{
				SourceID: 1, RequestKey: "create-1", ExpectedRevision: 1,
				Label: "label", OwnerKey: "owner", CredentialProfile: "api_key_only",
			}, tc.provider)
			if !errors.Is(err, ErrProvider) {
				t.Fatalf("err = %v, want ErrProvider", err)
			}
			if op.State != "failed" || op.ErrorCode != tc.wantCode {
				t.Fatalf("op = state %q code %q, want failed/%q (not reserved/unknown)",
					op.State, op.ErrorCode, tc.wantCode)
			}
			if got := fmt.Sprint(db.stageTos()); got != fmt.Sprint(tc.wantStages) {
				t.Fatalf("stages = %s, want %v", got, tc.wantStages)
			}
			from, code, ok := db.failedFrom()
			if !ok || from != tc.wantFrom || code != tc.wantCode {
				t.Fatalf("failed update from=%q code=%q ok=%v, want %q/%q",
					from, code, ok, tc.wantFrom, tc.wantCode)
			}
		})
	}
}

func TestCreateHMENonDefinitiveFailureStaysUnknown(t *testing.T) {
	db := &hmeFakeDB{}
	s := hmeService(db)
	defer s.db.Close()
	provider := &hmeProvider{generateErr: errors.New("connection lost")}
	op, err := s.CreateHME(context.Background(), HMECreateInput{
		SourceID: 1, RequestKey: "create-1", ExpectedRevision: 1,
		Label: "label", OwnerKey: "owner", CredentialProfile: "api_key_only",
	}, provider)
	if !errors.Is(err, ErrProvider) {
		t.Fatalf("err = %v, want ErrProvider", err)
	}
	if op.State != "candidate_unknown" || op.ErrorCode != "" {
		t.Fatalf("op = state %q code %q, want candidate_unknown with no code",
			op.State, op.ErrorCode)
	}
	if _, _, ok := db.failedFrom(); ok {
		t.Fatal("non-definitive failure recorded a failed transition")
	}
}

func TestDeleteHMEDefinitiveRejectionReturnsFailed(t *testing.T) {
	entry := []RemoteAddress{{ID: "remote-1", Address: "alias@icloud.com",
		Forward: "dest@example.com", Active: true}}
	cases := []struct {
		name       string
		provider   *hmeProvider
		wantStages []string
		wantFrom   string
		wantCode   string
	}{
		{"deactivate rejected",
			&hmeProvider{entries: entry, deactivateErr: hmeRejection{"deactivate_rejected"}},
			[]string{"deactivate_unknown"}, "deactivate_unknown", "deactivate_rejected"},
		{"delete rejected",
			&hmeProvider{entries: entry, deleteErr: hmeRejection{"delete_rejected"}},
			[]string{"deactivate_unknown", "deactivated", "delete_unknown"},
			"delete_unknown", "delete_rejected"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			db := &hmeFakeDB{}
			s := hmeService(db)
			defer s.db.Close()
			op, err := s.DeleteHME(context.Background(), HMEDeleteInput{
				AddressID: 10, RequestKey: "delete-1", ExpectedRevision: 3,
				ConfirmAddress: "alias@icloud.com", OwnerKey: "owner",
			}, tc.provider)
			if !errors.Is(err, ErrProvider) {
				t.Fatalf("err = %v, want ErrProvider", err)
			}
			if op.State != "failed" || op.ErrorCode != tc.wantCode {
				t.Fatalf("op = state %q code %q, want failed/%q (not reserved/deactivate_unknown)",
					op.State, op.ErrorCode, tc.wantCode)
			}
			if got := fmt.Sprint(db.stageTos()); got != fmt.Sprint(tc.wantStages) {
				t.Fatalf("stages = %s, want %v", got, tc.wantStages)
			}
			from, code, ok := db.failedFrom()
			if !ok || from != tc.wantFrom || code != tc.wantCode {
				t.Fatalf("failed update from=%q code=%q ok=%v, want %q/%q",
					from, code, ok, tc.wantFrom, tc.wantCode)
			}
			// A rejected deletion restores local eligibility (confirmed,
			// still disabled) in the same failure transition.
			restored := false
			for _, exec := range db.execs {
				if strings.Contains(exec.query, "lifecycle='confirmed',enabled=false") {
					restored = true
				}
			}
			if !restored {
				t.Fatal("rejected delete did not restore local eligibility")
			}
		})
	}
}

func TestDeleteHMENonDefinitiveFailureStaysUnknown(t *testing.T) {
	db := &hmeFakeDB{}
	s := hmeService(db)
	defer s.db.Close()
	provider := &hmeProvider{
		entries: []RemoteAddress{{ID: "remote-1", Address: "alias@icloud.com",
			Forward: "dest@example.com", Active: true}},
		deactivateErr: errors.New("connection lost"),
	}
	op, err := s.DeleteHME(context.Background(), HMEDeleteInput{
		AddressID: 10, RequestKey: "delete-1", ExpectedRevision: 3,
		ConfirmAddress: "alias@icloud.com", OwnerKey: "owner",
	}, provider)
	if !errors.Is(err, ErrProvider) {
		t.Fatalf("err = %v, want ErrProvider", err)
	}
	if op.State != "deactivate_unknown" || op.ErrorCode != "" {
		t.Fatalf("op = state %q code %q, want deactivate_unknown with no code",
			op.State, op.ErrorCode)
	}
	if _, _, ok := db.failedFrom(); ok {
		t.Fatal("non-definitive failure recorded a failed transition")
	}
	if fmt.Sprint(provider.calls) != "[deactivate]" {
		t.Fatalf("provider calls = %v, want exactly one deactivate attempt", provider.calls)
	}
}
