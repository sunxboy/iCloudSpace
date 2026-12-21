package addresses

// Characterization tests for ExportSelection request validation, written
// before the Cycle 8 helper extraction. Hermetic: every case is rejected
// before the read transaction opens. The DB-backed eligibility/streaming
// path cannot be locked without a database and is left untouched.

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"testing"
)

func TestExportSelectionValidation(t *testing.T) {
	emit := func(Metadata) error { return nil }
	tooMany := make([]int64, MaximumLimit+1)
	for i := range tooMany {
		tooMany[i] = int64(i + 1)
	}
	cases := []struct {
		name string
		s    *Service
		ids  []int64
		emit func(Metadata) error
	}{
		{"nil service", nil, []int64{1}, emit},
		{"empty ids", &Service{}, nil, emit},
		{"too many ids", &Service{}, tooMany, emit},
		{"nil emit", &Service{}, []int64{1}, nil},
		{"zero id", &Service{}, []int64{0}, emit},
		{"negative id", &Service{}, []int64{1, -2}, emit},
		{"duplicate id", &Service{}, []int64{2, 1, 2}, emit},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := tc.s.ExportSelection(context.Background(), tc.ids, tc.emit)
			var fe *FieldError
			if !errors.As(err, &fe) || fe.Field != "selection" || !errors.Is(err, ErrInvalid) {
				t.Fatalf("ExportSelection err = %v, want selection FieldError", err)
			}
		})
	}
}

// A valid request proceeds to open the read transaction; a fake driver whose
// BeginTx fails stands in for that boundary without a database.
var errExportBegin = errors.New("test: begin failed")

type exportFakeDriver struct{}

func (exportFakeDriver) Open(string) (driver.Conn, error) { return exportFakeConn{}, nil }

type exportFakeConnector struct{}

func (exportFakeConnector) Connect(context.Context) (driver.Conn, error) {
	return exportFakeConn{}, nil
}
func (exportFakeConnector) Driver() driver.Driver { return exportFakeDriver{} }

type exportFakeConn struct{}

func (exportFakeConn) Prepare(string) (driver.Stmt, error) { return nil, errExportBegin }
func (exportFakeConn) Close() error                        { return nil }
func (exportFakeConn) Begin() (driver.Tx, error)           { return nil, errExportBegin }
func (exportFakeConn) BeginTx(context.Context, driver.TxOptions) (driver.Tx, error) {
	return nil, errExportBegin
}

func TestExportSelectionValidRequestReachesTransaction(t *testing.T) {
	s := &Service{db: sql.OpenDB(exportFakeConnector{})}
	defer s.db.Close()
	emitted := 0
	err := s.ExportSelection(context.Background(), []int64{2, 1}, func(Metadata) error {
		emitted++
		return nil
	})
	if !errors.Is(err, errExportBegin) || emitted != 0 {
		t.Fatalf("ExportSelection err = %v emitted=%d, want begin boundary, no emits", err, emitted)
	}
}
