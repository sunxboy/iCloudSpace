package localcleanup

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"encoding/hex"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"icloudspace/internal/blobstore"
	"icloudspace/internal/sourceguard"
)

// failingDB is a non-nil pool whose connections always fail, so New's
// argument gate can be exercised in isolation from storage.
type failingConnector struct{}

func (failingConnector) Connect(context.Context) (driver.Conn, error) {
	return nil, errors.New("no database in test")
}
func (failingConnector) Driver() driver.Driver { return failingDriver{} }

type failingDriver struct{}

func (failingDriver) Open(string) (driver.Conn, error) {
	return nil, errors.New("no database in test")
}

func validOptionsForTest() Options {
	return Options{
		BeginFence:   func(context.Context, *sourceguard.Lease) (Fence, error) { return nil, nil },
		ResolveFence: func(context.Context, *sourceguard.Lease) error { return nil },
	}
}

// New rejects every invalid argument combination before touching storage, so
// these cases need no database: connections fail, but the argument gate
// must reject before storage is ever consulted.
func TestNewRejectsInvalidArgumentsBeforeStorage(t *testing.T) {
	files := &blobstore.Store{}
	guards := sourceguard.New()
	db := sql.OpenDB(failingConnector{})
	defer db.Close()
	cases := []struct {
		name         string
		installation string
		files        *blobstore.Store
		guards       *sourceguard.Registry
		mutate       func(*Options)
	}{
		{"nil files", "inst-1", nil, guards, nil},
		{"nil guards", "inst-1", files, nil, nil},
		{"empty installation", "", files, guards, nil},
		{"installation too long", strings.Repeat("i", 257), files, guards, nil},
		{"installation with newline", "inst\n1", files, guards, nil},
		{"installation with NUL", "inst\x001", files, guards, nil},
		{"nil begin fence", "inst-1", files, guards, func(o *Options) { o.BeginFence = nil }},
		{"nil resolve fence", "inst-1", files, guards, func(o *Options) { o.ResolveFence = nil }},
		{"negative batch", "inst-1", files, guards, func(o *Options) { o.BatchSize = -1 }},
		{"batch too large", "inst-1", files, guards, func(o *Options) { o.BatchSize = 129 }},
		{"negative interval", "inst-1", files, guards, func(o *Options) { o.Interval = -time.Second }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			options := validOptionsForTest()
			if tc.mutate != nil {
				tc.mutate(&options)
			}
			service, err := New(context.Background(), db, tc.installation, tc.files, tc.guards, options)
			if service != nil || !errors.Is(err, ErrInvalid) {
				t.Fatalf("New = (%v, %v), want (nil, ErrInvalid)", service, err)
			}
		})
	}
	// A nil pool is itself an invalid argument.
	if _, err := New(context.Background(), nil, "inst-1", files, guards, validOptionsForTest()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil db: err = %v, want ErrInvalid", err)
	}
	// Boundary values pass the argument gate and fail later at storage,
	// proving 128 / 256 are accepted (zero defaults are applied after).
	options := validOptionsForTest()
	options.BatchSize = 128
	if _, err := New(context.Background(), db, strings.Repeat("i", 256), files, guards, options); !errors.Is(err, ErrStorage) {
		t.Fatalf("boundary arguments: err = %v, want ErrStorage", err)
	}
}

func TestTextAndKeyValidation(t *testing.T) {
	for _, tc := range []struct {
		value string
		max   int
		want  bool
	}{
		{"a", 1, true}, {"ab", 1, false}, {"", 8, false},
		{"a\rb", 8, false}, {"a\nb", 8, false}, {"a\x00b", 8, false},
		{"sp ace", 8, true},
	} {
		if got := text(tc.value, tc.max); got != tc.want {
			t.Errorf("text(%q, %d) = %v, want %v", tc.value, tc.max, got, tc.want)
		}
	}
	for _, tc := range []struct {
		value string
		want  bool
	}{
		{"op-1_A", true}, {"", false}, {"has space", false},
		{"dot.key", false}, {"slash/key", false}, {strings.Repeat("k", 129), false},
		{strings.Repeat("k", 128), true},
	} {
		if got := key(tc.value); got != tc.want {
			t.Errorf("key(%q) = %v, want %v", tc.value, got, tc.want)
		}
	}
}

func TestStorageAndSQLFailureClassification(t *testing.T) {
	if err := storage(context.Background()); !errors.Is(err, ErrStorage) {
		t.Fatalf("storage(live ctx) = %v, want ErrStorage", err)
	}
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if err := storage(cancelled); !errors.Is(err, context.Canceled) {
		t.Fatalf("storage(cancelled) = %v, want context.Canceled", err)
	}
	// A pg error surfaces only the fixed stage label and SQLSTATE, never the
	// driver message (which may embed bound values).
	pgErr := &pgconn.PgError{Code: "23505", Message: "duplicate key value secret-owner"}
	err := sqlFailure(context.Background(), pgErr, "insert_receipt")
	if !errors.Is(err, ErrStorage) || !strings.Contains(err.Error(), "insert_receipt") ||
		!strings.Contains(err.Error(), "23505") || strings.Contains(err.Error(), "secret-owner") {
		t.Fatalf("sqlFailure(pg) = %v", err)
	}
	if err := sqlFailure(context.Background(), errors.New("boom secret"), "stage"); !errors.Is(err, ErrStorage) || strings.Contains(err.Error(), "secret") {
		t.Fatalf("sqlFailure(generic) = %v", err)
	}
	if err := sqlFailure(cancelled, pgErr, "stage"); !errors.Is(err, context.Canceled) {
		t.Fatalf("sqlFailure(cancelled) = %v, want context.Canceled", err)
	}
}

func receiptForTest(t *testing.T) blobstore.Receipt {
	t.Helper()
	identity := blobstore.Identity{ObjectKey: "object-1", Generation: 3, OwnerKey: "owner-1"}
	refs, err := blobstore.Describe(identity)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256([]byte("body"))
	return blobstore.Receipt{
		Version: blobstore.ManifestVersion, Identity: identity,
		ReceiptKey: refs.ReceiptKey, StagingRef: refs.StagingRef, StorageRef: refs.StorageRef,
		ByteSize: 4, SHA256: hex.EncodeToString(digest[:]),
	}
}

func TestValidReceipt(t *testing.T) {
	valid := receiptForTest(t)
	if !validReceipt(valid) {
		t.Fatal("well-formed receipt rejected")
	}
	mutations := map[string]func(*blobstore.Receipt){
		"wrong version":   func(r *blobstore.Receipt) { r.Version++ },
		"negative size":   func(r *blobstore.Receipt) { r.ByteSize = -1 },
		"uppercase hash":  func(r *blobstore.Receipt) { r.SHA256 = strings.ToUpper(r.SHA256) },
		"short hash":      func(r *blobstore.Receipt) { r.SHA256 = r.SHA256[:62] },
		"non-hex hash":    func(r *blobstore.Receipt) { r.SHA256 = strings.Repeat("z", 64) },
		"wrong receipt k": func(r *blobstore.Receipt) { r.ReceiptKey = strings.Repeat("0", 64) },
		"wrong staging":   func(r *blobstore.Receipt) { r.StagingRef = r.StorageRef },
		"wrong storage":   func(r *blobstore.Receipt) { r.StorageRef = r.StagingRef },
		"bad identity":    func(r *blobstore.Receipt) { r.Identity.Generation = 0 },
	}
	for name, mutate := range mutations {
		r := valid
		mutate(&r)
		if validReceipt(r) {
			t.Errorf("%s: receipt accepted", name)
		}
	}
	zero := valid
	zero.ByteSize = 0
	if !validReceipt(zero) {
		t.Error("zero byte size rejected")
	}
}

func TestQueryValidationAndFencePropagation(t *testing.T) {
	fenceErr := errors.New("fence denied")
	fenceCalls := 0
	service := &Service{
		guards: sourceguard.New(),
		options: Options{ResolveFence: func(context.Context, *sourceguard.Lease) error {
			fenceCalls++
			return fenceErr
		}},
	}
	var nilService *Service
	for _, tc := range []struct {
		name      string
		service   *Service
		source    int64
		operation string
		owner     string
	}{
		{"nil service", nilService, 1, "op-1", "owner"},
		{"zero source", service, 0, "op-1", "owner"},
		{"negative source", service, -2, "op-1", "owner"},
		{"bad operation key", service, 1, "bad key", "owner"},
		{"empty owner", service, 1, "op-1", ""},
		{"owner with newline", service, 1, "op-1", "own\ner"},
	} {
		if _, err := tc.service.Query(context.Background(), tc.source, tc.operation, tc.owner); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: Query err = %v, want ErrInvalid", tc.name, err)
		}
	}
	if fenceCalls != 0 {
		t.Fatalf("fence called %d times for invalid queries", fenceCalls)
	}
	// Valid arguments reach the resolve fence; its error propagates verbatim
	// and the database is never consulted (db is nil here).
	if _, err := service.Query(context.Background(), 7, "op-1", "owner"); !errors.Is(err, fenceErr) {
		t.Fatalf("Query fence err = %v, want fence error", err)
	}
	if fenceCalls != 1 {
		t.Fatalf("fence called %d times, want 1", fenceCalls)
	}
}
