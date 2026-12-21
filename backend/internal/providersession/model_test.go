package providersession

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"icloudspace/internal/provider/apple"
)

func validChallengeDocument() challengeDocument {
	return challengeDocument{
		Version:         1,
		Scope:           Scope{SourceID: 1, SourceRevision: 2, SourceGeneration: 3, CredentialGeneration: 4, PrincipalRevision: 5},
		OperatorEpoch:   1,
		Token:           strings.Repeat("a", 64),
		SessionRevision: 1,
		Receipts: []ActionReceipt{
			{RequestKey: "request-1", Action: Login, Outcome: Accepted, StartedAt: 10},
		},
	}
}

func TestPlainChallengeValidDocumentMarshals(t *testing.T) {
	doc := validChallengeDocument()
	doc.Receipts = append(doc.Receipts, ActionReceipt{
		RequestKey: "request-2", Action: ValidateSession, Outcome: Unknown, Prepared: true,
	})
	raw, err := plainChallenge(doc)
	if err != nil {
		t.Fatalf("plainChallenge(valid) error = %v", err)
	}
	var roundTrip challengeDocument
	if err := json.Unmarshal(raw, &roundTrip); err != nil {
		t.Fatalf("unmarshal plainChallenge output: %v", err)
	}
	if roundTrip.Version != doc.Version || roundTrip.Scope != doc.Scope ||
		roundTrip.Token != doc.Token || len(roundTrip.Receipts) != 2 ||
		roundTrip.Receipts[1].Outcome != Unknown || !roundTrip.Receipts[1].Prepared {
		t.Fatalf("round trip = %+v, want %+v", roundTrip, doc)
	}
}

func TestPlainChallengeRejectsInvalidDocuments(t *testing.T) {
	cases := map[string]func(*challengeDocument){
		"version":          func(d *challengeDocument) { d.Version = 2 },
		"scope source":     func(d *challengeDocument) { d.Scope.SourceID = 0 },
		"scope revision":   func(d *challengeDocument) { d.Scope.PrincipalRevision = 0 },
		"operator epoch":   func(d *challengeDocument) { d.OperatorEpoch = 0 },
		"short token":      func(d *challengeDocument) { d.Token = strings.Repeat("a", 63) },
		"session revision": func(d *challengeDocument) { d.SessionRevision = 0 },
		"no receipts":      func(d *challengeDocument) { d.Receipts = nil },
		"too many receipts": func(d *challengeDocument) {
			for i := len(d.Receipts); i < 25; i++ {
				d.Receipts = append(d.Receipts, ActionReceipt{
					RequestKey: fmt.Sprintf("request-x%02d", i), Outcome: Accepted,
				})
			}
		},
		"short request key": func(d *challengeDocument) { d.Receipts[0].RequestKey = "short" },
		"duplicate request key": func(d *challengeDocument) {
			d.Receipts = append(d.Receipts, d.Receipts[0])
		},
		"long error code": func(d *challengeDocument) { d.Receipts[0].ErrorCode = strings.Repeat("e", 81) },
		"long target":     func(d *challengeDocument) { d.Receipts[0].Target = strings.Repeat("t", 65) },
		"long mode":       func(d *challengeDocument) { d.Receipts[0].Mode = strings.Repeat("m", 17) },
		"unknown outcome": func(d *challengeDocument) { d.Receipts[0].Outcome = Outcome("bogus") },
		"prepared but not unknown": func(d *challengeDocument) {
			d.Receipts[0].Prepared = true // Outcome stays Accepted.
		},
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			doc := validChallengeDocument()
			mutate(&doc)
			if _, err := plainChallenge(doc); !errors.Is(err, ErrInvalid) {
				t.Fatalf("plainChallenge error = %v, want ErrInvalid", err)
			}
		})
	}
	// Boundary values that must stay valid.
	doc := validChallengeDocument()
	doc.Receipts[0].ErrorCode = strings.Repeat("e", 80)
	doc.Receipts[0].Target = strings.Repeat("t", 64)
	doc.Receipts[0].Mode = strings.Repeat("m", 16)
	if _, err := plainChallenge(doc); err != nil {
		t.Fatalf("plainChallenge(boundary lengths) error = %v", err)
	}
}

func TestSafeCode(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want string
	}{
		{"nil", nil, ""},
		{"generic", errors.New("boom"), "provider_failed"},
		{"cancelled", fmt.Errorf("wrap: %w", context.Canceled), "cancelled"},
		{"timeout", fmt.Errorf("wrap: %w", context.DeadlineExceeded), "timeout"},
		{"second factor drops status and code",
			&apple.Error{Kind: apple.SecondFactorRequired, Status: 401, Code: "-123"},
			"second_factor_required"},
		{"status below range", &apple.Error{Kind: apple.Transport, Status: 99, Code: "-1"}, "transport"},
		{"status above range", &apple.Error{Kind: apple.Transport, Status: 600, Code: "-1"}, "transport"},
		{"negative numeric code kept",
			&apple.Error{Kind: apple.AppleRejected, Status: 400, Code: "-123"}, "apple_rejected:400:-123"},
		{"most negative code kept",
			&apple.Error{Kind: apple.AppleRejected, Status: 400, Code: "-9999999"}, "apple_rejected:400:-9999999"},
		{"code below floor cleared",
			&apple.Error{Kind: apple.AppleRejected, Status: 400, Code: "-10000000"}, "apple_rejected:400:"},
		{"positive code cleared",
			&apple.Error{Kind: apple.AppleRejected, Status: 400, Code: "123"}, "apple_rejected:400:"},
		{"zero code cleared",
			&apple.Error{Kind: apple.AppleRejected, Status: 400, Code: "0"}, "apple_rejected:400:"},
		{"non-canonical negative cleared",
			&apple.Error{Kind: apple.AppleRejected, Status: 400, Code: "-0123"}, "apple_rejected:400:"},
		{"free text code cleared",
			&apple.Error{Kind: apple.AppleRejected, Status: 400, Code: "oops"}, "apple_rejected:400:"},
		{"principal mismatch kept",
			&apple.Error{Kind: apple.AppleRejected, Status: 400, Code: "PRINCIPAL_MISMATCH"},
			"apple_rejected:400:PRINCIPAL_MISMATCH"},
		{"service origin kept",
			&apple.Error{Kind: apple.AppleRejected, Status: 400, Code: "SERVICE_ORIGIN"},
			"apple_rejected:400:SERVICE_ORIGIN"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := safeCode(tc.err); got != tc.want {
				t.Fatalf("safeCode(%v) = %q, want %q", tc.err, got, tc.want)
			}
		})
	}
}

func TestActionOutcome(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want Outcome
	}{
		{"nil", nil, Accepted},
		{"generic", errors.New("boom"), Rejected},
		{"cancelled is rejected", context.Canceled, Rejected},
		{"principal mismatch", &apple.Error{Kind: apple.Transport, Code: "PRINCIPAL_MISMATCH", Unknown: true}, Rejected},
		{"authorize shell not sent", &apple.Error{Kind: apple.Transport, Operation: "authorize_shell"}, NotSent},
		{"load challenge not sent", &apple.Error{Kind: apple.Transport, Operation: "load_challenge"}, NotSent},
		{"unknown", &apple.Error{Kind: apple.Transport, Unknown: true}, Unknown},
		{"second factor accepted", &apple.Error{Kind: apple.SecondFactorRequired}, Accepted},
		{"invalid not sent", &apple.Error{Kind: apple.Invalid}, NotSent},
		{"other provider error rejected", &apple.Error{Kind: apple.AppleRejected}, Rejected},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := actionOutcome(tc.err); got != tc.want {
				t.Fatalf("actionOutcome(%v) = %q, want %q", tc.err, got, tc.want)
			}
		})
	}
}

func TestRequestKeyActorAndScopeValidation(t *testing.T) {
	for _, key := range []string{"12345678", "AbC-._:09xyz", strings.Repeat("a", 128)} {
		if !requestKey(key) {
			t.Errorf("requestKey(%q) = false, want true", key)
		}
	}
	for _, key := range []string{"", "1234567", strings.Repeat("a", 129), "has space!", "slash/key1", "plus+key12"} {
		if requestKey(key) {
			t.Errorf("requestKey(%q) = true, want false", key)
		}
	}
	if !actorValid(Actor{OperatorID: 1, SessionEpoch: 1}) {
		t.Error("actorValid(1,1) = false")
	}
	for _, actor := range []Actor{{}, {OperatorID: 1}, {SessionEpoch: 1}, {OperatorID: -1, SessionEpoch: 1}} {
		if actorValid(actor) {
			t.Errorf("actorValid(%+v) = true, want false", actor)
		}
	}
	scope := Scope{SourceID: 1, SourceRevision: 1, SourceGeneration: 1, CredentialGeneration: 1, PrincipalRevision: 1}
	if !scopeValid(scope) {
		t.Error("scopeValid(all ones) = false")
	}
	scope.CredentialGeneration = 0
	if scopeValid(scope) {
		t.Error("scopeValid(zero credential generation) = true")
	}
}

func TestTokenHashAndChallengeBinding(t *testing.T) {
	raw := make([]byte, 32)
	for i := range raw {
		raw[i] = byte(i)
	}
	token := hex.EncodeToString(raw)
	hash, err := tokenHash(token)
	if err != nil {
		t.Fatalf("tokenHash(valid) error = %v", err)
	}
	want := sha256.Sum256(raw)
	if hex.EncodeToString(hash) != hex.EncodeToString(want[:]) {
		t.Fatalf("tokenHash = %x, want sha256 of decoded token %x", hash, want)
	}
	for _, bad := range []string{"", "zz", strings.ToUpper(token), token[:62], token + "00"} {
		if _, err := tokenHash(bad); !errors.Is(err, ErrInvalid) {
			t.Errorf("tokenHash(%q) error = %v, want ErrInvalid", bad, err)
		}
	}

	scope := Scope{SourceID: 7, PrincipalRevision: 3}
	binding, err := challengeBinding("install-1", scope, 9, hash)
	if err != nil {
		t.Fatalf("challengeBinding(valid) error = %v", err)
	}
	if binding.InstallationID != "install-1" || binding.SubjectType != "apple_challenge" ||
		binding.Purpose != "auth_request" || binding.Revision != 3 ||
		binding.SubjectID != "7:9:"+hex.EncodeToString(hash) {
		t.Fatalf("challengeBinding = %+v", binding)
	}
	for name, args := range map[string]struct {
		installation string
		scope        Scope
		operator     int64
		hash         []byte
	}{
		"no installation": {"", scope, 9, hash},
		"short hash":      {"install-1", scope, 9, hash[:31]},
		"no source":       {"install-1", Scope{PrincipalRevision: 3}, 9, hash},
		"no principal":    {"install-1", Scope{SourceID: 7}, 9, hash},
		"no operator":     {"install-1", scope, 0, hash},
	} {
		if _, err := challengeBinding(args.installation, args.scope, args.operator, args.hash); !errors.Is(err, ErrBinding) {
			t.Errorf("challengeBinding(%s) error = %v, want ErrBinding", name, err)
		}
	}
}

func TestTextInstantAndPersistenceError(t *testing.T) {
	if !text("abc", 3) || text("", 3) || text("abcd", 3) || text("a\nb", 8) || text("a\x00b", 8) {
		t.Fatal("text boundary/control-character behaviour changed")
	}
	at := time.Unix(1700000000, 123).UTC()
	n, err := instant(at)
	if err != nil || n != at.UnixNano() {
		t.Fatalf("instant(%v) = %d, %v", at, n, err)
	}
	if _, err := instant(time.Unix(1<<62, 0).UTC()); !errors.Is(err, ErrTimestampRange) {
		t.Fatalf("instant(out of range) error = %v, want ErrTimestampRange", err)
	}
	provider := errors.New("provider")
	persistence := errors.New("persistence")
	combined := &PersistenceError{Provider: provider, Persistence: persistence}
	if !errors.Is(combined, provider) || !errors.Is(combined, persistence) {
		t.Fatal("PersistenceError must unwrap to both causes")
	}
	if combined.Error() != "providersession: provider snapshot could not be acknowledged" {
		t.Fatalf("PersistenceError.Error() = %q, want exact acknowledgement message without cause text", combined.Error())
	}
}
