package providersession

import (
	"context"
	"errors"
	"testing"

	"icloudspace/internal/provider/apple"
)

// The argument guard runs before any repository or provider access, so a
// zero Service (no DB, no vault, no registry) must reject these calls with
// ErrInvalid instead of touching infrastructure.
func TestLocalEntryPointsRejectInvalidArguments(t *testing.T) {
	service := &Service{}
	ctx := context.Background()
	validActor := Actor{OperatorID: 1, SessionEpoch: 1}
	cases := []struct {
		name  string
		id    int64
		actor Actor
		key   string
	}{
		{"zero id", 0, validActor, "request-1"},
		{"negative id", -3, validActor, "request-1"},
		{"zero actor", 1, Actor{}, "request-1"},
		{"actor without epoch", 1, Actor{OperatorID: 1}, "request-1"},
		{"short key", 1, validActor, "short"},
		{"key with space", 1, validActor, "has space in it"},
		{"empty key", 1, validActor, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if result, err := service.Validate(ctx, tc.id, tc.actor, tc.key); !errors.Is(err, ErrInvalid) || result.RequestKey != "" {
				t.Errorf("Validate = %+v, %v; want zero result, ErrInvalid", result, err)
			}
			if result, err := service.ClearAuth(ctx, tc.id, tc.actor, tc.key); !errors.Is(err, ErrInvalid) || result.RequestKey != "" {
				t.Errorf("ClearAuth = %+v, %v; want zero result, ErrInvalid", result, err)
			}
			if result, err := service.Restore(ctx, tc.id, tc.actor, tc.key, apple.SessionDocument{}); !errors.Is(err, ErrInvalid) || result.RequestKey != "" {
				t.Errorf("Restore = %+v, %v; want zero result, ErrInvalid", result, err)
			}
		})
	}
}

// restoreDocument is the binding check Restore applies to an imported
// capsule before it is stored; it performs no network or DB access.
func TestRestoreDocumentBinding(t *testing.T) {
	validated := int64(12345)
	newDocument := func(appleID string, region apple.Region, dsid string) apple.SessionDocument {
		document, err := apple.NewSession(apple.Principal{AppleID: appleID, Region: region, DSID: dsid})
		if err != nil {
			t.Fatalf("NewSession(%q): %v", appleID, err)
		}
		document.ValidatedAtUnixNano = &validated
		return document
	}
	src := source{AppleID: "user@example.com", Region: apple.Global, DSID: "999"}

	// Matching principal (Apple ID case-insensitively): the imported
	// validated claim is dropped, the bound DSID is kept.
	got, err := restoreDocument(newDocument("USER@example.com", apple.Global, "999"), src)
	if err != nil {
		t.Fatalf("restoreDocument(match): %v", err)
	}
	if got.ValidatedAtUnixNano != nil {
		t.Fatal("imported ValidatedAtUnixNano must be cleared")
	}
	if got.Principal.DSID != "999" {
		t.Fatalf("DSID = %q, want bound 999 kept", got.Principal.DSID)
	}

	// No trusted DSID anchor yet: an imported DSID is stripped, not trusted.
	unanchored := src
	unanchored.DSID = ""
	got, err = restoreDocument(newDocument("user@example.com", apple.Global, "555"), unanchored)
	if err != nil {
		t.Fatalf("restoreDocument(unanchored): %v", err)
	}
	if got.Principal.DSID != "" {
		t.Fatalf("DSID = %q, want imported DSID stripped", got.Principal.DSID)
	}

	for name, document := range map[string]apple.SessionDocument{
		"different apple id": newDocument("other@example.com", apple.Global, "999"),
		"different region":   newDocument("user@example.com", apple.China, "999"),
		"different dsid":     newDocument("user@example.com", apple.Global, "111"),
		"missing dsid":       newDocument("user@example.com", apple.Global, ""),
		"empty document":     {},
	} {
		if _, err := restoreDocument(document, src); !errors.Is(err, ErrBinding) {
			t.Errorf("restoreDocument(%s) error = %v, want ErrBinding", name, err)
		}
	}
}
