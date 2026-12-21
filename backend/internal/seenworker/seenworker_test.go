package seenworker

import (
	"context"
	"crypto/tls"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2/imapclient"
	"icloudspace/internal/rounds"
	"icloudspace/internal/sourceguard"
	"icloudspace/internal/vault"
)

func validID() Identity {
	return Identity{SourceID: 1, SourceGeneration: 2, Mailbox: "INBOX", UIDValidity: 3, UID: 4}
}

func TestValidIdentity(t *testing.T) {
	if !validIdentity(validID()) {
		t.Fatal("valid identity rejected")
	}
	mutations := []func(*Identity){
		func(id *Identity) { id.SourceID = 0 },
		func(id *Identity) { id.SourceGeneration = -1 },
		func(id *Identity) { id.UIDValidity = 0 },
		func(id *Identity) { id.UID = 0 },
		func(id *Identity) { id.Mailbox = "" },
		func(id *Identity) { id.Mailbox = strings.Repeat("a", 1025) },
		func(id *Identity) { id.Mailbox = "IN\rBOX" },
		func(id *Identity) { id.Mailbox = "IN\nBOX" },
		func(id *Identity) { id.Mailbox = "IN\x00BOX" },
		func(id *Identity) { id.Mailbox = "\xff\xfe" },
	}
	for i, mutate := range mutations {
		id := validID()
		mutate(&id)
		if validIdentity(id) {
			t.Errorf("mutation %d accepted: %+v", i, id)
		}
	}
	id := validID()
	id.Mailbox = strings.Repeat("a", 1024)
	if !validIdentity(id) {
		t.Fatal("1024-byte mailbox rejected")
	}
}

func TestAddSaturatesAndRetryBackoffCaps(t *testing.T) {
	if got := add(100, 5); got != 105 {
		t.Fatalf("add = %d", got)
	}
	if got := add(math.MaxInt64-3, 10); got != math.MaxInt64 {
		t.Fatalf("add overflow = %d", got)
	}
	s := &Service{options: Options{
		Backoff:    time.Second,
		MaxBackoff: 10 * time.Second,
		Clock:      func() int64 { return 1000 },
	}}
	want := map[int32]int64{
		0:  1000 + int64(time.Second),
		1:  1000 + int64(2*time.Second),
		2:  1000 + int64(4*time.Second),
		3:  1000 + int64(8*time.Second),
		4:  1000 + int64(10*time.Second), // capped, not 16s
		30: 1000 + int64(10*time.Second),
	}
	for attempts, expected := range want {
		if got := s.retryAt(attempts); got != expected {
			t.Errorf("retryAt(%d) = %d, want %d", attempts, got, expected)
		}
	}
}

func TestQueryCodeAndStorageError(t *testing.T) {
	if got := queryCode(job{State: "claimed", LastError: "store_unknown"}, "fallback"); got != "store_unknown" {
		t.Fatalf("claimed with code = %q", got)
	}
	if got := queryCode(job{State: "claimed"}, "fallback"); got != "fallback" {
		t.Fatalf("claimed without code = %q", got)
	}
	if got := queryCode(job{State: "pending", LastError: "store_unknown"}, "fallback"); got != "fallback" {
		t.Fatalf("pending = %q", got)
	}
	if err := storage(context.Background()); !errors.Is(err, ErrStorage) {
		t.Fatalf("storage live ctx: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := storage(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("storage cancelled ctx: %v", err)
	}
}

type fakeScanner struct{ values []any }

func (f fakeScanner) Scan(dest ...any) error {
	for i, d := range dest {
		switch p := d.(type) {
		case *int64:
			*p = f.values[i].(int64)
		case *string:
			*p = f.values[i].(string)
		case *uint32:
			*p = f.values[i].(uint32)
		case *int32:
			*p = f.values[i].(int32)
		case *sql.NullString:
			*p = f.values[i].(sql.NullString)
		default:
			return fmt.Errorf("unexpected dest %T", d)
		}
	}
	return nil
}

func TestScanJobArgsOwnerEqual(t *testing.T) {
	j, err := scanJob(fakeScanner{[]any{
		int64(1), int64(2), "INBOX", uint32(3), uint32(4), "claimed",
		sql.NullString{String: "owner-1", Valid: true}, int32(2), "store_inflight", int64(10), int64(20),
	}})
	if err != nil {
		t.Fatal(err)
	}
	if j.Identity != validID() || !j.HasOwner || j.Owner != "owner-1" || j.Attempts != 2 {
		t.Fatalf("scanned job = %+v", j)
	}
	if got := fmt.Sprint(j.args()); got != "[1 2 INBOX 3 4]" {
		t.Fatalf("args = %s", got)
	}
	if j.owner() != "owner-1" {
		t.Fatalf("owner = %v", j.owner())
	}
	unowned := j
	unowned.HasOwner = false
	unowned.Owner = ""
	if unowned.owner() != nil {
		t.Fatalf("unowned owner = %v, want nil (SQL NULL)", unowned.owner())
	}
	// equal ignores LastError/NextAttemptAt but not identity/state/owner/attempts/created.
	same := j
	same.LastError, same.NextAttemptAt = "other", 999
	if !j.equal(same) {
		t.Fatal("equal rejected LastError/NextAttemptAt-only difference")
	}
	for name, mutate := range map[string]func(*job){
		"state":    func(o *job) { o.State = "pending" },
		"owner":    func(o *job) { o.Owner = "owner-2" },
		"hasOwner": func(o *job) { o.HasOwner = false },
		"attempts": func(o *job) { o.Attempts++ },
		"created":  func(o *job) { o.CreatedAt++ },
		"uid":      func(o *job) { o.UID++ },
	} {
		other := j
		mutate(&other)
		if j.equal(other) {
			t.Errorf("equal ignored %s difference", name)
		}
	}
}

func TestOpaqueOwnerKeys(t *testing.T) {
	seen := map[string]bool{}
	for range 64 {
		key, err := opaque()
		if err != nil {
			t.Fatal(err)
		}
		if len(key) != 32 { // 24 bytes, raw URL base64
			t.Fatalf("opaque length = %d (%q)", len(key), key)
		}
		if strings.ContainsAny(key, "+/=") {
			t.Fatalf("opaque not URL-safe raw: %q", key)
		}
		if seen[key] {
			t.Fatalf("opaque repeated: %q", key)
		}
		seen[key] = true
	}
}

func TestCredentialsNeverStringified(t *testing.T) {
	source := Source{ID: 1, Host: "imap.example.test", Username: "user@example.test", Password: "s3cret-value"}
	for _, rendered := range []string{
		fmt.Sprint(source), fmt.Sprintf("%#v", source),
		fmt.Sprint(OpenRequest{Source: source, Identity: validID()}),
		fmt.Sprintf("%#v", OpenRequest{Source: source, Identity: validID()}),
	} {
		if strings.Contains(rendered, "s3cret-value") || strings.Contains(rendered, "user@example.test") {
			t.Fatalf("credentials leaked in %q", rendered)
		}
	}
}

func TestNewRejectsInvalidBeforeStorage(t *testing.T) {
	guards := sourceguard.New()
	slots, err := rounds.NewSlots(guards, 1)
	if err != nil {
		t.Fatal(err)
	}
	db := &sql.DB{}
	box := &vault.Vault{}
	cases := []struct {
		name string
		call func() (*Service, error)
	}{
		{"nil db", func() (*Service, error) { return New(context.Background(), nil, "inst", box, guards, slots, Options{}) }},
		{"nil vault", func() (*Service, error) { return New(context.Background(), db, "inst", nil, guards, slots, Options{}) }},
		{"nil guards", func() (*Service, error) { return New(context.Background(), db, "inst", box, nil, slots, Options{}) }},
		{"nil slots", func() (*Service, error) { return New(context.Background(), db, "inst", box, guards, nil, Options{}) }},
		{"empty installation", func() (*Service, error) { return New(context.Background(), db, "", box, guards, slots, Options{}) }},
		{"batch too large", func() (*Service, error) {
			return New(context.Background(), db, "inst", box, guards, slots, Options{BatchSize: 33})
		}},
		{"negative batch", func() (*Service, error) {
			return New(context.Background(), db, "inst", box, guards, slots, Options{BatchSize: -1})
		}},
		{"negative interval", func() (*Service, error) {
			return New(context.Background(), db, "inst", box, guards, slots, Options{Interval: -time.Second})
		}},
		{"negative backoff", func() (*Service, error) {
			return New(context.Background(), db, "inst", box, guards, slots, Options{Backoff: -time.Second})
		}},
		{"negative max backoff", func() (*Service, error) {
			return New(context.Background(), db, "inst", box, guards, slots, Options{MaxBackoff: -time.Second})
		}},
		{"negative query delay", func() (*Service, error) {
			return New(context.Background(), db, "inst", box, guards, slots, Options{QueryDelay: -time.Second})
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := tc.call(); !errors.Is(err, ErrInvalid) {
				t.Fatalf("want ErrInvalid, got %v", err)
			}
		})
	}
}

func writerFixture(t *testing.T, dial func(context.Context, string, string) (net.Conn, error)) (OpenFunc, OpenRequest) {
	t.Helper()
	guards := sourceguard.New()
	slots, err := rounds.NewSlots(guards, 1)
	if err != nil {
		t.Fatal(err)
	}
	open, err := NewWriter(guards, slots, WriterConfig{DialContext: dial})
	if err != nil {
		t.Fatal(err)
	}
	gate, err := guards.Acquire(context.Background(), 1)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { gate.Close() })
	permit, err := slots.Acquire(context.Background(), gate)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { permit.Close() })
	req := OpenRequest{
		Gate: gate, Permit: permit,
		Source:   Source{ID: 1, Generation: 2, Host: "imap.example.test", Port: 993, Username: "u", Password: "p"},
		Identity: validID(),
	}
	return open, req
}

func TestNewWriterValidation(t *testing.T) {
	guards := sourceguard.New()
	slots, _ := rounds.NewSlots(guards, 1)
	if _, err := NewWriter(nil, slots, WriterConfig{}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil guards: %v", err)
	}
	if _, err := NewWriter(guards, nil, WriterConfig{}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil slots: %v", err)
	}
	if _, err := NewWriter(guards, slots, WriterConfig{ConnectTimeout: -time.Second}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("negative connect timeout: %v", err)
	}
	if _, err := NewWriter(guards, slots, WriterConfig{CommandTimeout: -time.Second}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("negative command timeout: %v", err)
	}
	// TLS verification can never be disabled through this writer.
	if _, err := NewWriter(guards, slots, WriterConfig{TLSConfig: &tls.Config{InsecureSkipVerify: true}}); !errors.Is(err, ErrInvalid) { //nolint:gosec // test asserts rejection
		t.Fatalf("insecure TLS accepted: %v", err)
	}
	if open, err := NewWriter(guards, slots, WriterConfig{}); err != nil || open == nil {
		t.Fatalf("valid writer: open=%v err=%v", open != nil, err)
	}
}

func TestWriterOpenRejectsBeforeDial(t *testing.T) {
	dials := 0
	open, req := writerFixture(t, func(context.Context, string, string) (net.Conn, error) {
		dials++
		return nil, errors.New("must not dial")
	})
	mutations := []func(*OpenRequest){
		func(r *OpenRequest) { r.Gate = nil },
		func(r *OpenRequest) { r.Permit = nil },
		func(r *OpenRequest) { r.Source.ID = 9 },
		func(r *OpenRequest) { r.Source.Generation = 9 },
		func(r *OpenRequest) { r.Source.Host = "" },
		func(r *OpenRequest) { r.Source.Port = 0 },
		func(r *OpenRequest) { r.Source.Username = "" },
		func(r *OpenRequest) { r.Source.Password = "" },
		func(r *OpenRequest) { r.Identity.UID = 0 },
		func(r *OpenRequest) { r.Identity.Mailbox = "IN\nBOX" },
	}
	for i, mutate := range mutations {
		bad := req
		mutate(&bad)
		if _, err := open(context.Background(), bad); !errors.Is(err, ErrInvalid) {
			t.Errorf("mutation %d: want ErrInvalid, got %v", i, err)
		}
	}
	if dials != 0 {
		t.Fatalf("invalid requests dialed %d times", dials)
	}
}

func TestWriterOpenDialFailuresAreSanitized(t *testing.T) {
	// Dial error (which may embed host/credentials detail) becomes ErrNetwork.
	var network, address string
	open, req := writerFixture(t, func(_ context.Context, n, a string) (net.Conn, error) {
		network, address = n, a
		return nil, errors.New("dial imap.example.test: secret detail")
	})
	if _, err := open(context.Background(), req); !errors.Is(err, ErrNetwork) || strings.Contains(err.Error(), "secret") {
		t.Fatalf("dial error = %v", err)
	}
	if network != "tcp" || address != "imap.example.test:993" {
		t.Fatalf("dialed %s %s", network, address)
	}
	// A dialer returning (nil, nil) is a network failure, not a panic.
	open, req = writerFixture(t, func(context.Context, string, string) (net.Conn, error) { return nil, nil })
	if _, err := open(context.Background(), req); !errors.Is(err, ErrNetwork) {
		t.Fatalf("nil conn: %v", err)
	}
	// Caller cancellation wins over the dial error.
	open, req = writerFixture(t, func(ctx context.Context, _, _ string) (net.Conn, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	})
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := open(ctx, req); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled dial: %v", err)
	}
}

func TestSafeErrorMapping(t *testing.T) {
	if err := safeError(context.Background(), ErrStale); !errors.Is(err, ErrStale) {
		t.Fatalf("stale: %v", err)
	}
	if err := safeError(context.Background(), fmt.Errorf("wrap: %w", ErrProtocol)); !errors.Is(err, ErrProtocol) {
		t.Fatalf("protocol: %v", err)
	}
	if err := safeError(context.Background(), errors.New("boom with secret")); !errors.Is(err, ErrNetwork) {
		t.Fatalf("generic: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := safeError(ctx, ErrStale); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled wins: %v", err)
	}
}

func TestServiceLifecycleGuards(t *testing.T) {
	var nilService *Service
	if nilService.Close() != nil {
		t.Fatal("nil service Close")
	}
	if _, _, err := nilService.begin(context.Background()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil service begin: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	s := &Service{worker: make(chan struct{}, 1), ctx: ctx, cancel: cancel}
	// Occupy the single worker: Step and Run are both busy, without touching storage.
	s.worker <- struct{}{}
	if _, err := s.Step(context.Background()); !errors.Is(err, ErrBusy) {
		t.Fatalf("Step while busy: %v", err)
	}
	if err := s.Run(context.Background()); !errors.Is(err, ErrBusy) {
		t.Fatalf("Run while busy: %v", err)
	}
	<-s.worker

	// Concurrent Close is idempotent; afterwards begin/Step/Run report closed.
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() { defer wg.Done(); s.Close() }()
	}
	wg.Wait()
	if _, err := s.Step(context.Background()); !errors.Is(err, ErrClosed) {
		t.Fatalf("Step after Close: %v", err)
	}
	if err := s.Run(context.Background()); !errors.Is(err, ErrClosed) {
		t.Fatalf("Run after Close: %v", err)
	}
}

func TestClaimGuardsAndDeferredCancellation(t *testing.T) {
	s := &Service{options: Options{Clock: func() int64 { return 0 }}}
	// Non-pending and attempt-exhausted jobs are rejected before any storage.
	for _, j := range []job{
		{Identity: validID(), State: "claimed"},
		{Identity: validID(), State: "pending", Attempts: math.MaxInt32},
	} {
		if _, err := s.claim(context.Background(), Source{}, j); !errors.Is(err, ErrInvalid) {
			t.Fatalf("claim %+v: %v", j, err)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	var result Result
	if err := s.deferred(ctx, job{Identity: validID()}, "code", false, &result); !errors.Is(err, context.Canceled) {
		t.Fatalf("deferred cancelled: %v", err)
	}
	if result.Deferred != 0 {
		t.Fatalf("cancelled defer counted: %+v", result)
	}
}

// Admission pacing: while another owner holds the source gate, process
// defers (errAdmissionUnavailable) instead of touching storage or upstream.
func TestProcessAdmissionUnavailableWhileGateHeld(t *testing.T) {
	guards := sourceguard.New()
	slots, err := rounds.NewSlots(guards, 1)
	if err != nil {
		t.Fatal(err)
	}
	holder, err := guards.Acquire(context.Background(), 1)
	if err != nil {
		t.Fatal(err)
	}
	defer holder.Close()
	s := &Service{
		guards: guards, slots: slots,
		admissionBudget: 20 * time.Millisecond, sourceBudget: time.Second,
	}
	var result Result
	err = s.process(context.Background(), job{Identity: validID(), State: "pending"}, &result)
	if !errors.Is(err, errAdmissionUnavailable) {
		t.Fatalf("process while gate held: %v", err)
	}
	if result != (Result{}) {
		t.Fatalf("result mutated on admission failure: %+v", result)
	}
}

func TestWriteConnectionGuardsAndConcurrentClose(t *testing.T) {
	clientEnd, serverEnd := net.Pipe()
	defer serverEnd.Close()
	c := &writeConnection{
		socket: clientEnd, client: imapclient.New(clientEnd, nil),
		mailbox: "INBOX", uidValidity: 3, timeout: time.Second, queryOnly: true,
	}
	if c.UIDValidity() != 3 {
		t.Fatalf("UIDValidity = %d", c.UIDValidity())
	}
	if _, err := c.Flags(context.Background(), 0); !errors.Is(err, ErrInvalid) {
		t.Fatalf("Flags uid 0: %v", err)
	}
	// Query-only connections can never STORE, and the refusal is NotSent.
	if outcome, err := c.StoreSeen(context.Background(), 4); outcome != NotSent || !errors.Is(err, ErrInvalid) {
		t.Fatalf("query-only StoreSeen = %v, %v", outcome, err)
	}
	if outcome, err := c.StoreSeen(context.Background(), 0); outcome != NotSent || !errors.Is(err, ErrInvalid) {
		t.Fatalf("StoreSeen uid 0 = %v, %v", outcome, err)
	}
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() { defer wg.Done(); c.Close() }()
	}
	wg.Wait()
	if !c.closed.Load() {
		t.Fatal("connection not closed")
	}
	// Single-use: a spent connection refuses a second STORE as NotSent.
	spent := &writeConnection{queryOnly: false}
	spent.used.Store(true)
	if outcome, err := spent.StoreSeen(context.Background(), 4); outcome != NotSent || !errors.Is(err, ErrInvalid) {
		t.Fatalf("spent StoreSeen = %v, %v", outcome, err)
	}
}
