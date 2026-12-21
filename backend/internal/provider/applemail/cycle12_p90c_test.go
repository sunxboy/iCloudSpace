package applemail

import (
	"context"
	"errors"
	"net/textproto"
	"testing"

	"icloudspace/internal/content"
	"icloudspace/internal/mailout"
	upstream "icloudspace/internal/provider/imap"
)

// Characterization (Cycle 12 Task C): mailbox reads fail closed without a
// draft writer/read pool, and header identity checks are exact.
func TestCycle12P90CReadMailboxNoWriter(t *testing.T) {
	op := &operation{provider: &Provider{}}
	called := false
	err := op.readMailbox(context.Background(), mailout.Route{}, "Drafts",
		func(*upstream.Lease) error { called = true; return nil })
	if !errors.Is(err, mailout.ErrReference) || called {
		t.Fatalf("err = %v called = %v, want ErrReference without read", err, called)
	}
	if op.nativeMailbox() {
		t.Fatal("no draft writer must not be a native mailbox")
	}
}

func TestCycle12P90CHeaderIdentityChecks(t *testing.T) {
	header := textproto.MIMEHeader{
		"Subject":    {"nonce-1234"},
		"From":       {"Owner <owner@example.com>"},
		"To":         {"alias@icloud.com"},
		"Reply-To":   {"rcpt@example.com"},
		"Message-Id": {"<seed@example.com>"},
	}
	if !nonceMatch(header, "nonce-1234") || nonceMatch(header, "nonce-9999") || nonceMatch(header, "short") {
		t.Fatal("nonce matching must be exact and bounded")
	}
	if !exactAddress(header, "From", "OWNER@example.com") || exactAddress(header, "From", "other@example.com") {
		t.Fatal("address matching must be exact up to case")
	}
	if messageID(header) != "<seed@example.com>" {
		t.Fatalf("messageID = %q", messageID(header))
	}
	header["Message-Id"] = []string{"not bracketed"}
	if messageID(header) != "" {
		t.Fatal("malformed message ID must be rejected")
	}
}

func TestCycle12P90CParsedCandidateID(t *testing.T) {
	route := mailout.Route{ProviderFrom: "owner@example.com", Alias: "alias@icloud.com", Recipient: "rcpt@example.com"}
	evidence := mailout.Evidence{Nonce: "nonce-1234"}
	header := "Subject: nonce-1234\r\nFrom: owner@example.com\r\nTo: alias@icloud.com\r\n" +
		"Reply-To: rcpt@example.com\r\nMessage-ID: <seed@example.com>\r\n\r\n"
	complete := func(raw string) *content.Message {
		return &content.Message{RawHeader: []byte(raw), Complete: true, HeaderComplete: true, BodyComplete: true}
	}
	id, ok := parsedCandidateID(complete(header), route, evidence)
	if !ok || id != "<seed@example.com>" {
		t.Fatalf("valid candidate id=%q ok=%v", id, ok)
	}
	reject := map[string]*content.Message{
		"nil":          nil,
		"incomplete":   {RawHeader: []byte(header), Complete: false, HeaderComplete: true, BodyComplete: true},
		"cc widening":  complete(header[:len(header)-2] + "Cc: other@example.com\r\n\r\n"),
		"resent":       complete(header[:len(header)-2] + "Resent-From: other@example.com\r\n\r\n"),
		"wrong alias":  complete("Subject: nonce-1234\r\nFrom: owner@example.com\r\nTo: other@icloud.com\r\nReply-To: rcpt@example.com\r\nMessage-ID: <seed@example.com>\r\n\r\n"),
		"wrong nonce":  complete("Subject: nonce-9999\r\nFrom: owner@example.com\r\nTo: alias@icloud.com\r\nReply-To: rcpt@example.com\r\nMessage-ID: <seed@example.com>\r\n\r\n"),
		"no messageid": complete("Subject: nonce-1234\r\nFrom: owner@example.com\r\nTo: alias@icloud.com\r\nReply-To: rcpt@example.com\r\n\r\n"),
	}
	for name, parsed := range reject {
		if id, ok := parsedCandidateID(parsed, route, evidence); ok || id != "" {
			t.Errorf("%s: id=%q ok=%v, want rejection", name, id, ok)
		}
	}
	// Recorded Message-ID must match exactly.
	recorded := evidence
	recorded.CandidateMessageID = "<other@example.com>"
	if _, ok := parsedCandidateID(complete(header), route, recorded); ok {
		t.Fatal("recorded Message-ID mismatch must reject")
	}
	recorded.CandidateMessageID = "<seed@example.com>"
	if _, ok := parsedCandidateID(complete(header), route, recorded); !ok {
		t.Fatal("recorded Message-ID match must accept")
	}
	// Draft intent requires the marker and exact text.
	draft := evidence
	draft.Draft = &mailout.DraftIntent{Text: "hello"}
	if _, ok := parsedCandidateID(complete(header), route, draft); ok {
		t.Fatal("draft without marker must reject")
	}
	marked := complete(header[:len(header)-2] + "X-ICloudSpace-Compose-Nonce: nonce-1234\r\n\r\n")
	marked.Text = " hello \n"
	if _, ok := parsedCandidateID(marked, route, draft); !ok {
		t.Fatal("marked draft with matching text must accept")
	}
	marked.Text = "different"
	if _, ok := parsedCandidateID(marked, route, draft); ok {
		t.Fatal("marked draft with different text must reject")
	}
}
