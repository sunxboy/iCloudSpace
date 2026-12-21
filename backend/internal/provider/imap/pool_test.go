package imap

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"sync"
	"testing"
	"time"

	"go.uber.org/goleak"
)

// goleak verifies the watch goroutines join: no goroutine outlives
// the test binary. (Idle-expiry time.AfterFunc timers hold no
// goroutine before firing and are not covered by this check.)
func TestMain(m *testing.M) {
	goleak.VerifyTestMain(m)
}

func fakeSession(keyByte byte, born time.Time) *session {
	client, server := net.Pipe()
	go func() { _ = server.Close() }()
	var key [32]byte
	key[0] = keyByte
	return &session{key: key, conn: client, born: born}
}

func testPool(t *testing.T, maxIdle int) *Pool {
	t.Helper()
	p, err := NewPool(Config{MaxIdle: maxIdle, IdleTTL: time.Minute, MaxLifetime: 10 * time.Minute})
	if err != nil {
		t.Fatalf("NewPool: %v", err)
	}
	t.Cleanup(func() { _ = p.Close() })
	return p
}

func TestNewPoolValidationAndDefaults(t *testing.T) {
	for _, cfg := range []Config{
		{MaxIdle: 0},
		{MaxIdle: 257},
		{MaxIdle: 1, IdleTTL: 3 * time.Minute},
		{MaxIdle: 1, MaxLifetime: 26 * time.Minute},
		{MaxIdle: 1, TLSConfig: &tls.Config{InsecureSkipVerify: true}}, //nolint:gosec // rejection case
	} {
		if _, err := NewPool(cfg); !errors.Is(err, ErrInvalid) {
			t.Fatalf("NewPool(%+v) err = %v, want ErrInvalid", cfg, err)
		}
	}
	p, err := NewPool(Config{MaxIdle: 2})
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	if p.cfg.IdleTTL != 2*time.Minute || p.cfg.MaxLifetime != 25*time.Minute ||
		p.cfg.ConnectTimeout != 15*time.Second || p.cfg.CommandTimeout != 45*time.Second {
		t.Fatalf("defaults = %+v", p.cfg)
	}
	if p.cfg.TLSConfig.MinVersion < tls.VersionTLS12 {
		t.Fatal("TLS floor below 1.2")
	}
	// Caller's TLS config is cloned, not mutated.
	caller := &tls.Config{MinVersion: tls.VersionTLS10}
	p2, err := NewPool(Config{MaxIdle: 1, TLSConfig: caller})
	if err != nil {
		t.Fatal(err)
	}
	defer p2.Close()
	if caller.MinVersion != tls.VersionTLS10 {
		t.Fatal("NewPool mutated caller's TLS config")
	}
	if p2.cfg.TLSConfig.MinVersion < tls.VersionTLS12 {
		t.Fatal("cloned TLS floor not raised")
	}
}

func TestIdentitySeparatesScopeAndCredentials(t *testing.T) {
	endpoint := Endpoint{Host: "imap.example.com", Port: 993, Username: "u@example.com", Password: "pw-one"}
	scope := Scope{SourceID: 1, SourceGeneration: 2, CredentialGeneration: 3}
	base := identity(endpoint, scope, "INBOX")
	if identity(endpoint, scope, "INBOX") != base {
		t.Fatal("identity not deterministic")
	}
	changed := endpoint
	changed.Password = "pw-two"
	if identity(changed, scope, "INBOX") == base {
		t.Fatal("password change must change identity")
	}
	if identity(endpoint, scope, "Archive") == base {
		t.Fatal("mailbox change must change identity")
	}
	scope.CredentialGeneration++
	if identity(endpoint, scope, "INBOX") == base {
		t.Fatal("credential generation change must change identity")
	}
}

func TestPoolRetainTakeRoundTrip(t *testing.T) {
	p := testPool(t, 2)
	s := fakeSession(1, time.Now())
	p.retain(s)
	got, err := p.take(s.key)
	if err != nil || got != s {
		t.Fatalf("take = %v, %v; want retained session", got, err)
	}
	// Second take: empty pool is (nil, nil), not an error.
	got, err = p.take(s.key)
	if err != nil || got != nil {
		t.Fatalf("take empty = %v, %v", got, err)
	}
	_ = s.conn.Close()
}

func TestPoolEvictsOldestAndDiscardsBad(t *testing.T) {
	p := testPool(t, 1)
	first := fakeSession(1, time.Now())
	second := fakeSession(2, time.Now())
	p.retain(first)
	p.retain(second) // over MaxIdle: first evicted and discarded
	if !first.bad.Load() {
		t.Fatal("evicted session not discarded")
	}
	if got, _ := p.take(first.key); got != nil {
		t.Fatal("evicted session still in pool")
	}
	if got, _ := p.take(second.key); got != second {
		t.Fatal("newest session not retained")
	}
	_ = second.conn.Close()

	bad := fakeSession(3, time.Now())
	bad.bad.Store(true)
	p.retain(bad)
	if got, _ := p.take(bad.key); got != nil {
		t.Fatal("bad session was retained")
	}
}

func TestPoolTakeDiscardsExpired(t *testing.T) {
	p := testPool(t, 2)
	s := fakeSession(1, time.Now().Add(-time.Hour)) // beyond MaxLifetime
	// Insert directly with a live timer, as retain would refuse it.
	p.mu.Lock()
	entry := &idleEntry{s: s, expires: time.Now().Add(time.Minute)}
	entry.timer = time.AfterFunc(time.Minute, func() {})
	p.idle = append(p.idle, entry)
	p.mu.Unlock()
	got, err := p.take(s.key)
	if err != nil || got != nil {
		t.Fatalf("take expired = %v, %v; want nil, nil", got, err)
	}
	if !s.bad.Load() {
		t.Fatal("expired session not discarded on take")
	}
}

func TestPoolCloseDiscardsIdleAndRejectsTake(t *testing.T) {
	p, err := NewPool(Config{MaxIdle: 2})
	if err != nil {
		t.Fatal(err)
	}
	s := fakeSession(1, time.Now())
	p.retain(s)
	if err := p.Close(); err != nil {
		t.Fatal(err)
	}
	if !s.bad.Load() {
		t.Fatal("Close did not discard idle session")
	}
	if _, err := p.take(s.key); !errors.Is(err, ErrClosed) {
		t.Fatalf("take after Close err = %v, want ErrClosed", err)
	}
	late := fakeSession(2, time.Now())
	p.retain(late) // closed pool discards instead of retaining
	if !late.bad.Load() {
		t.Fatal("retain into closed pool did not discard")
	}
}

func TestPoolConcurrentRetainTake(t *testing.T) {
	p := testPool(t, 8)
	var wg sync.WaitGroup
	for g := range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 50 {
				s := fakeSession(byte(g), time.Now())
				p.retain(s)
				if got, err := p.take(s.key); err == nil && got != nil {
					_ = got.conn.Close()
				}
			}
		}()
	}
	wg.Wait()
}

func TestLeaseReleaseIdempotentAndRetains(t *testing.T) {
	p := testPool(t, 2)
	s := fakeSession(1, time.Now())
	stopped := 0
	lease := &Lease{
		pool: p, s: s, ctx: context.Background(),
		stop: func() { stopped++ }, mailbox: "INBOX",
		snapshot: Snapshot{UIDValidity: 7, UIDNext: 10, Messages: 3},
	}
	if lease.Snapshot().UIDValidity != 7 {
		t.Fatal("snapshot mismatch")
	}
	lease.Release()
	lease.Release() // idempotent: watcher stopped once, retained once
	if stopped != 1 {
		t.Fatalf("watcher stopped %d times, want 1", stopped)
	}
	if got, _ := p.take(s.key); got != s {
		t.Fatal("released session not retained in pool")
	}
	_ = s.conn.Close()
}

func TestLeaseReleaseWithCanceledContextDiscards(t *testing.T) {
	p := testPool(t, 2)
	s := fakeSession(1, time.Now())
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	lease := &Lease{pool: p, s: s, ctx: ctx, stop: func() {}, mailbox: "INBOX"}
	lease.Release()
	if !s.bad.Load() {
		t.Fatal("session from canceled lease not discarded")
	}
	if got, _ := p.take(s.key); got != nil {
		t.Fatal("canceled session returned to pool")
	}
}

func TestWatchCancelsSessionAndJoins(t *testing.T) {
	s := fakeSession(1, time.Now())
	ctx, cancel := context.WithCancel(context.Background())
	join := watch(ctx, s)
	cancel()
	// Wait for the watcher to observe cancellation before joining:
	// joining first races stop vs ctx.Done in its select.
	deadline := time.Now().Add(2 * time.Second)
	for !s.bad.Load() && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	join() // must return: watcher goroutine joined (goleak checks the rest)
	if !s.bad.Load() {
		t.Fatal("watch did not discard session on cancel")
	}

	s2 := fakeSession(2, time.Now())
	join2 := watch(context.Background(), s2)
	join2() // stop without cancel: session untouched
	if s2.bad.Load() {
		t.Fatal("watch discarded session without cancel")
	}
	_ = s2.conn.Close()
}

func TestDiagnosticClassification(t *testing.T) {
	if diagnostic("login", nil) != nil {
		t.Fatal("diagnostic(nil) must be nil")
	}
	cases := []struct {
		stage string
		err   error
		kind  ErrorKind
	}{
		{"connect", context.Canceled, KindCanceled},
		{"connect", context.DeadlineExceeded, KindTimeout},
		{"examine", ErrGenerationChanged, KindProtocol},
		{"login", errors.New("boom"), KindAuth},
		{"tls", errors.New("boom"), KindTLS},
		{"connect", errors.New("boom"), KindConnect},
		{"fetch", errors.New("boom"), KindCommand},
	}
	for _, tc := range cases {
		err := diagnostic(tc.stage, tc.err)
		var typed *Error
		if !errors.As(err, &typed) || typed.Kind != tc.kind || typed.Stage != tc.stage {
			t.Fatalf("diagnostic(%s, %v) = %v, want kind %s", tc.stage, tc.err, err, tc.kind)
		}
	}
	// Already-typed errors pass through unchanged.
	original := &Error{Stage: "login", Kind: KindAuth}
	if diagnostic("fetch", original) != error(original) {
		t.Fatal("typed error was re-wrapped")
	}
	// MissingError unwraps to ErrNotFound.
	if !errors.Is(&MissingError{UIDs: []uint32{1}}, ErrNotFound) {
		t.Fatal("MissingError must unwrap to ErrNotFound")
	}
}

func TestAcquireRejectsInvalidInput(t *testing.T) {
	p := testPool(t, 1)
	good := Endpoint{Host: "imap.example.com", Port: 993, Username: "u", Password: "p"}
	scope := Scope{SourceID: 1, SourceGeneration: 1, CredentialGeneration: 1}
	for name, mutate := range map[string]func(*Endpoint, *Scope, *string){
		"empty host":     func(e *Endpoint, s *Scope, m *string) { e.Host = "" },
		"host with CRLF": func(e *Endpoint, s *Scope, m *string) { e.Host = "a\r\nb" },
		"zero port":      func(e *Endpoint, s *Scope, m *string) { e.Port = 0 },
		"empty mailbox":  func(e *Endpoint, s *Scope, m *string) { *m = "" },
		"zero source":    func(e *Endpoint, s *Scope, m *string) { s.SourceID = 0 },
	} {
		endpoint, sc, mailbox := good, scope, "INBOX"
		mutate(&endpoint, &sc, &mailbox)
		if _, err := p.Acquire(context.Background(), endpoint, sc, mailbox); !errors.Is(err, ErrInvalid) {
			t.Fatalf("%s: err = %v, want ErrInvalid", name, err)
		}
	}
}
