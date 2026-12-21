package mailout

import (
	"errors"
	"testing"

	"icloudspace/internal/vault"
)

// Characterization of contextRouteMatches/contextScope (Cycle 8): a
// retained context owner matches only its original route identity; the
// mail tri-state invariant is untouched (unknown is never retryable —
// see route_test.go).

func routeScopeFixture() Scope {
	return Scope{
		Source: Source{
			ID: 1, Revision: 10, Generation: 2, CredentialGeneration: 3,
			PrincipalRevision: 4, Kind: "icloud", PrimaryAddress: "me@example.com",
		},
		Address: Address{ID: 2, Revision: 20, Email: "alias@example.com", ProviderID: "p1", ProviderOwner: "owner1"},
	}
}

func TestContextRouteMatchesQueryOnly(t *testing.T) {
	service := &Service{}
	scope := routeScopeFixture()
	row := contextRow{
		Evidence:  Evidence{ContextKey: "ctx-1", Recipient: "User@Example.com", QueryOnly: true},
		sourceID:  1,
		addressID: 2,
	}
	matches, err := service.contextRouteMatches(row, scope, " user@example.COM ")
	if err != nil || !matches {
		t.Fatalf("query-only match = %v, %v", matches, err)
	}
	// Query-only rows are strict: any identity drift is a conflict,
	// never a silent non-match.
	for name, mutate := range map[string]func(*contextRow, *Scope, *string){
		"source drift":    func(r *contextRow, s *Scope, _ *string) { s.Source.ID = 9 },
		"address drift":   func(r *contextRow, s *Scope, _ *string) { s.Address.ID = 9 },
		"recipient drift": func(_ *contextRow, _ *Scope, rcpt *string) { *rcpt = "other@example.com" },
	} {
		r, s, rcpt := row, scope, "user@example.com"
		mutate(&r, &s, &rcpt)
		if _, err := service.contextRouteMatches(r, s, rcpt); !errors.Is(err, ErrConflict) {
			t.Fatalf("%s err = %v, want ErrConflict", name, err)
		}
	}
}

func sealedRouteFixture(t *testing.T) (*Service, contextRow, Scope) {
	t.Helper()
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i + 1)
	}
	box, err := vault.New(key)
	if err != nil {
		t.Fatal(err)
	}
	service := &Service{installation: "install-1", box: box}
	scope := routeScopeFixture()
	doc := contextDocument{
		Version: 1,
		Source:  scope.Source,
		Address: scope.Address,
		Plan: BootstrapPlan{
			ContextKey: "ctx-1", OwnerKey: "owner-1", Nonce: "nonce-1",
			Draft: DraftIntent{
				From: "me@example.com", To: "alias@example.com",
				ReplyTo: "user@example.com", Subject: "nonce-1",
			},
		},
	}
	envelope, err := service.sealContext("ctx-1", doc)
	if err != nil {
		t.Fatal(err)
	}
	fingerprint := routeFingerprint(scope, "user@example.com")
	row := contextRow{
		Evidence: Evidence{
			ContextKey: "ctx-1", OwnerKey: "owner-1", Nonce: "nonce-1",
			Recipient: "user@example.com", FingerprintScheme: routeScheme,
			Fingerprint: fingerprint[:],
		},
		sourceID:  1,
		addressID: 2,
		envelope:  envelope,
	}
	return service, row, scope
}

func TestContextRouteMatchesSealedOwner(t *testing.T) {
	service, row, scope := sealedRouteFixture(t)
	matches, err := service.contextRouteMatches(row, scope, "user@example.com")
	if err != nil || !matches {
		t.Fatalf("sealed match = %v, %v", matches, err)
	}
	if err := service.contextScope(row, scope, "user@example.com"); err != nil {
		t.Fatalf("contextScope = %v", err)
	}
	// Metadata revisions may advance without breaking the route identity.
	advanced := scope
	advanced.Source.Revision++
	advanced.Address.Revision++
	matches, err = service.contextRouteMatches(row, advanced, "user@example.com")
	if err != nil || !matches {
		t.Fatalf("revision-advanced match = %v, %v", matches, err)
	}
	// Address case differences are the same route.
	folded := scope
	folded.Source.PrimaryAddress = "ME@Example.COM"
	folded.Address.Email = "ALIAS@example.com"
	matches, err = service.contextRouteMatches(row, folded, "USER@example.com")
	if err != nil || !matches {
		t.Fatalf("case-folded match = %v, %v", matches, err)
	}
}

func TestContextRouteMatchesIdentityDriftIsNonMatch(t *testing.T) {
	service, row, scope := sealedRouteFixture(t)
	// Route identity drift (not integrity failure) is a clean non-match:
	// a fresh request key may select a current owner instead.
	for name, mutate := range map[string]func(*Scope){
		"source generation":     func(s *Scope) { s.Source.Generation++ },
		"credential generation": func(s *Scope) { s.Source.CredentialGeneration++ },
		"principal revision":    func(s *Scope) { s.Source.PrincipalRevision++ },
		"source kind":           func(s *Scope) { s.Source.Kind = "other" },
		"primary address":       func(s *Scope) { s.Source.PrimaryAddress = "other@example.com" },
		"address email":         func(s *Scope) { s.Address.Email = "other@example.com" },
		"provider id":           func(s *Scope) { s.Address.ProviderID = "p2" },
		"provider owner":        func(s *Scope) { s.Address.ProviderOwner = "owner2" },
	} {
		drifted := scope
		mutate(&drifted)
		matches, err := service.contextRouteMatches(row, drifted, "user@example.com")
		if err != nil || matches {
			t.Fatalf("%s = %v, %v; want clean non-match", name, matches, err)
		}
		if err := service.contextScope(row, drifted, "user@example.com"); !errors.Is(err, ErrConflict) {
			t.Fatalf("%s contextScope err = %v, want ErrConflict", name, err)
		}
	}
	// Recipient drift with intact identity is also a non-match.
	matches, err := service.contextRouteMatches(row, scope, "other@example.com")
	if err != nil || matches {
		t.Fatalf("recipient drift = %v, %v; want clean non-match", matches, err)
	}
}

func TestContextRouteMatchesFingerprintIntegrity(t *testing.T) {
	service, row, scope := sealedRouteFixture(t)
	// Fingerprint integrity failures remain errors, never non-matches.
	tampered := row
	tampered.Fingerprint = append([]byte(nil), row.Fingerprint...)
	tampered.Fingerprint[0] ^= 0xff
	if _, err := service.contextRouteMatches(tampered, scope, "user@example.com"); !errors.Is(err, ErrConflict) {
		t.Fatalf("tampered fingerprint err = %v, want ErrConflict", err)
	}
	wrongScheme := row
	wrongScheme.FingerprintScheme = "mailout-route/v0"
	if _, err := service.contextRouteMatches(wrongScheme, scope, "user@example.com"); !errors.Is(err, ErrConflict) {
		t.Fatalf("wrong scheme err = %v, want ErrConflict", err)
	}
	truncated := row
	truncated.Fingerprint = row.Fingerprint[:16]
	if _, err := service.contextRouteMatches(truncated, scope, "user@example.com"); !errors.Is(err, ErrConflict) {
		t.Fatalf("truncated fingerprint err = %v, want ErrConflict", err)
	}
	// A corrupt envelope is a storage error, not a conflict or non-match.
	corrupt := row
	corrupt.envelope = []byte("not-an-envelope")
	if _, err := service.contextRouteMatches(corrupt, scope, "user@example.com"); !errors.Is(err, ErrStorage) {
		t.Fatalf("corrupt envelope err = %v, want ErrStorage", err)
	}
}
