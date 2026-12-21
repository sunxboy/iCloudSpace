package applemail

import (
	"testing"

	"icloudspace/internal/mailout"
)

// Characterization fences for reference candidate selection (Cycle 22):
// canonical GUID forms, evidence validity, and the known-GUID priority
// (reference > seed > INBOX candidate) that ReadReference relies on.

func TestCanonicalGUIDForms(t *testing.T) {
	valid := map[string]string{
		"message:INBOX/42": "message:INBOX/42",
		"INBOX/42":         "message:INBOX/42",
		"message:Junk/7":   "message:Junk/7",
	}
	for raw, want := range valid {
		got, ok := canonicalGUID(raw)
		if !ok || got != want {
			t.Fatalf("canonicalGUID(%q) = %q,%v want %q,true", raw, got, ok, want)
		}
	}
	for _, raw := range []string{"", "message:INBOX/0", "message:INBOX/042", "message:/42", "message:INBOX/", "message:INBOX/abc", "INBOX"} {
		if _, ok := canonicalGUID(raw); ok {
			t.Fatalf("canonicalGUID(%q) accepted", raw)
		}
	}
}

func TestEvidenceValidFences(t *testing.T) {
	route := mailout.Route{Recipient: "rcpt@example.com"}
	good := mailout.Evidence{ContextKey: "ctx-1", OwnerKey: "owner-1", Nonce: "nonce-1234", Recipient: "RCPT@example.com"}
	if !evidenceValid(good, route) {
		t.Fatal("valid evidence rejected")
	}
	for name, mutate := range map[string]func(*mailout.Evidence){
		"empty context":   func(e *mailout.Evidence) { e.ContextKey = "" },
		"empty owner":     func(e *mailout.Evidence) { e.OwnerKey = "" },
		"empty nonce":     func(e *mailout.Evidence) { e.Nonce = "" },
		"wrong recipient": func(e *mailout.Evidence) { e.Recipient = "other@example.com" },
	} {
		e := good
		mutate(&e)
		if evidenceValid(e, route) {
			t.Fatalf("%s accepted", name)
		}
	}
	if referenceKey(good) != "ctx-1\x00owner-1\x00nonce-1234" {
		t.Fatal("referenceKey composition changed")
	}
}

func TestKnownReferenceGUIDPriority(t *testing.T) {
	cases := []struct {
		name string
		e    mailout.Evidence
		want string
	}{
		{"reference wins", mailout.Evidence{ReferenceID: "message:INBOX/1", SeedID: "message:INBOX/2", CandidateID: "message:INBOX/3"}, "message:INBOX/1"},
		{"seed next", mailout.Evidence{SeedID: "message:INBOX/2", CandidateID: "message:INBOX/3"}, "message:INBOX/2"},
		{"inbox candidate", mailout.Evidence{CandidateID: "message:INBOX/3"}, "message:INBOX/3"},
		{"junk candidate ignored", mailout.Evidence{CandidateID: "message:Junk/3"}, ""},
		{"invalid candidate ignored", mailout.Evidence{CandidateID: "nonsense"}, ""},
		{"none", mailout.Evidence{}, ""},
	}
	for _, tc := range cases {
		if got := knownReferenceGUID(tc.e); got != tc.want {
			t.Fatalf("%s: knownReferenceGUID = %q, want %q", tc.name, got, tc.want)
		}
	}
}
