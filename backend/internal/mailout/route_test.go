package mailout

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

// The mail-send tri-state invariant: only a durable, finished,
// not_sent/rejected result may be retried. Unknown is never retryable.
func TestRetryableOnlyForSettledNotSentOrRejected(t *testing.T) {
	base := Result{Durable: true, State: "finished", Outcome: NotSent}
	if !retryable(base) {
		t.Fatal("durable finished not_sent must be retryable")
	}
	base.Outcome = Rejected
	if !retryable(base) {
		t.Fatal("durable finished rejected must be retryable")
	}
	for name, mutate := range map[string]func(*Result){
		"accepted":       func(r *Result) { r.Outcome = Accepted },
		"unknown":        func(r *Result) { r.Outcome = Unknown },
		"not durable":    func(r *Result) { r.Durable = false },
		"query only":     func(r *Result) { r.QueryOnly = true },
		"not finished":   func(r *Result) { r.State = "running" },
		"route unknown":  func(r *Result) { o := Unknown; r.RouteOutcome = &o },
		"bootstrap unk":  func(r *Result) { r.Code = "bootstrap_unknown" },
		"route unk code": func(r *Result) { r.Code = "route_unknown" },
		"intent ack unk": func(r *Result) { r.Code = "route_intent_ack_unknown" },
		"historical unk": func(r *Result) { r.Code = "historical_context_unknown" },
	} {
		r := Result{Durable: true, State: "finished", Outcome: NotSent}
		mutate(&r)
		if retryable(r) {
			t.Fatalf("%s must not be retryable", name)
		}
	}
	// A settled route outcome does not block retry.
	r := Result{Durable: true, State: "finished", Outcome: Rejected}
	accepted := Accepted
	r.RouteOutcome = &accepted
	if !retryable(r) {
		t.Fatal("rejected with settled route outcome must be retryable")
	}
}

type safeError struct{ kind string }

func (e safeError) Error() string { return "provider secret detail" }
func (e safeError) SafeDiagnostic() (string, int, string) {
	return e.kind, 503, "provider_code"
}

func TestDiagnoseAllowlistOnly(t *testing.T) {
	if diagnose("send", nil) != nil {
		t.Fatal("diagnose(nil) must be nil")
	}
	d := diagnose("send", errors.New("raw provider response with secret"))
	if d == nil || d.Stage != "send" || d.Kind != "unavailable" {
		t.Fatalf("diagnose plain error = %+v", d)
	}
	d = diagnose("send", safeError{kind: "rate_limited"})
	if d.Kind != "rate_limited" || d.HTTPStatus != 503 || d.ProviderCode != "provider_code" {
		t.Fatalf("diagnose safe error = %+v", d)
	}
	// Unsafe token shapes fall back to the generic diagnostic; provider
	// text never leaks through Kind/ProviderCode.
	d = diagnose("send", safeError{kind: "bad kind with spaces"})
	if d.Kind != "unavailable" || d.ProviderCode != "" {
		t.Fatalf("diagnose unsafe kind = %+v, want generic fallback", d)
	}
}

func TestSafeDiagnosticBounds(t *testing.T) {
	valid := Diagnostic{Stage: "send", Kind: "rate_limited", HTTPStatus: 429, Attempts: 2}
	if !safeDiagnostic(valid) {
		t.Fatal("valid diagnostic rejected")
	}
	for name, d := range map[string]Diagnostic{
		"empty stage":    {Kind: "x"},
		"status too big": {Stage: "send", HTTPStatus: 600},
		"negative tries": {Stage: "send", Attempts: -1},
		"too many tries": {Stage: "send", Attempts: 4},
		"bad kind":       {Stage: "send", Kind: "has space"},
	} {
		if safeDiagnostic(d) {
			t.Fatalf("%s accepted: %+v", name, d)
		}
	}
}

func TestRedactedStringForms(t *testing.T) {
	secret := "super-secret-value"
	values := []any{
		Request{Key: secret},
		Result{Key: secret},
		Preview{Text: secret},
		Evidence{ContextKey: secret},
		Reference{ID: secret},
		Upload{Filename: secret},
		Submission{Key: secret, Subject: secret},
	}
	for _, v := range values {
		for _, rendered := range []string{fmt.Sprint(v), fmt.Sprintf("%#v", v)} {
			if strings.Contains(rendered, secret) {
				t.Fatalf("%T rendered secret: %s", v, rendered)
			}
		}
	}
}

func TestRouteFingerprintNormalizesRecipient(t *testing.T) {
	scope := Scope{
		Source:  Source{ID: 1, PrimaryAddress: "me@example.com"},
		Address: Address{ID: 2, Email: "alias@example.com"},
	}
	a := routeFingerprint(scope, "  User@Example.COM ")
	b := routeFingerprint(scope, "user@example.com")
	if a != b {
		t.Fatal("recipient case/whitespace must not change fingerprint")
	}
	if routeFingerprint(scope, "other@example.com") == a {
		t.Fatal("different recipient must change fingerprint")
	}
	scope.Address.ID = 3
	if routeFingerprint(scope, "user@example.com") == a {
		t.Fatal("different address must change fingerprint")
	}
}

func TestFreshWindowAndSameAddress(t *testing.T) {
	now := int64(1_700_000_000_000_000_000)
	s := &Service{options: Options{Clock: func() int64 { return now }}}
	if !s.fresh(now) || !s.fresh(now-int64(30*time.Second)) {
		t.Fatal("fresh window lower bound wrong")
	}
	if s.fresh(now+1) || s.fresh(now-int64(30*time.Second)-1) {
		t.Fatal("fresh window upper bound wrong")
	}
	if !sameAddress(" User@Example.com ", "user@example.COM") {
		t.Fatal("sameAddress must fold case and trim")
	}
	if sameAddress("a@example.com", "b@example.com") {
		t.Fatal("sameAddress matched different addresses")
	}
}

func TestStorageAndRandomID(t *testing.T) {
	if !errors.Is(storage(context.Background()), ErrStorage) {
		t.Fatal("storage must map to ErrStorage")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if !errors.Is(storage(ctx), context.Canceled) {
		t.Fatal("storage must surface context cancellation")
	}
	seen := map[string]bool{}
	for range 100 {
		id, err := randomID()
		if err != nil {
			t.Fatal(err)
		}
		if len(id) != 36 || id[14] != '4' {
			t.Fatalf("randomID %q is not a v4 UUID shape", id)
		}
		if seen[id] {
			t.Fatalf("randomID repeated %q", id)
		}
		seen[id] = true
	}
}
