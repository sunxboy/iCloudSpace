package compose

import (
	"bytes"
	"strings"
	"testing"

	"icloudspace/internal/content"
)

func draftForTest() content.Draft {
	return content.Draft{
		Recipient: "User@Example.COM",
		Subject:   "  Hello  ",
		Body:      content.Body{Format: content.BodyText, Source: "line one\nline two"},
	}
}

var pngBytesForTest = append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, make([]byte, 64)...)

func TestPrepareNormalizesRecipientSubjectAndBody(t *testing.T) {
	prepared, err := Prepare(draftForTest())
	if err != nil {
		t.Fatal(err)
	}
	if prepared.To.Address != "user@example.com" || prepared.Subject != "Hello" {
		t.Fatalf("prepared = %+v", prepared)
	}
	if prepared.Body.Text != "line one\nline two" || !strings.Contains(prepared.Body.HTML, "<div>line one</div>") {
		t.Fatalf("body = %+v", prepared.Body)
	}
	if len(prepared.Attachments) != 0 {
		t.Fatalf("attachments = %+v", prepared.Attachments)
	}
}

func TestPrepareRejectsInvalidRecipientAndSubject(t *testing.T) {
	for _, recipient := range []string{"", "not-an-address", "Name <user@example.com>", "user@example.com, other@example.com"} {
		draft := draftForTest()
		draft.Recipient = recipient
		if _, err := Prepare(draft); err == nil || err.Error() != "invalid recipient" {
			t.Errorf("recipient %q: err = %v", recipient, err)
		}
	}
	for _, subject := range []string{"", "   ", "bad\nsubject", "bad\x01subject", strings.Repeat("s", 999), "invalid\xffutf8"} {
		draft := draftForTest()
		draft.Subject = subject
		if _, err := Prepare(draft); err == nil || err.Error() != "invalid subject" {
			t.Errorf("subject %q: err = %v", subject, err)
		}
	}
	draft := draftForTest()
	draft.Subject = strings.Repeat("s", 998)
	if _, err := Prepare(draft); err != nil {
		t.Errorf("998-byte subject rejected: %v", err)
	}
}

func TestPrepareEmptyBodyNeedsAttachment(t *testing.T) {
	draft := draftForTest()
	draft.Body.Source = "  \n "
	if _, err := Prepare(draft); err == nil {
		t.Fatal("empty body without attachment accepted")
	}
	draft.Attachments = []content.DraftAttachment{{Filename: "note.txt", MediaType: "text/plain", Bytes: []byte("hi")}}
	prepared, err := Prepare(draft)
	if err != nil {
		t.Fatalf("empty body with attachment rejected: %v", err)
	}
	if len(prepared.Attachments) != 1 || prepared.Attachments[0].Inline {
		t.Fatalf("attachments = %+v", prepared.Attachments)
	}
}

func TestPrepareAttachmentNormalizationAndOwnership(t *testing.T) {
	draft := draftForTest()
	draft.Attachments = []content.DraftAttachment{
		{Filename: "  photo.PNG ", MediaType: " IMAGE/PNG ", Bytes: pngBytesForTest},
		{Filename: "data.bin", Bytes: []byte{0, 1, 2, 3}}, // type detected
		{Filename: "empty.txt", MediaType: "text/plain", Bytes: []byte{}},
		{Filename: "nil.txt", MediaType: "text/plain"},
	}
	prepared, err := Prepare(draft)
	if err != nil {
		t.Fatal(err)
	}
	if prepared.Attachments[0].Filename != "photo.PNG" || prepared.Attachments[0].MediaType != "image/png" {
		t.Fatalf("first attachment = %+v", prepared.Attachments[0])
	}
	if prepared.Attachments[1].MediaType != "application/octet-stream" {
		t.Fatalf("detected type = %q", prepared.Attachments[1].MediaType)
	}
	// Prepared owns independent bytes; nil-versus-empty is preserved.
	draft.Attachments[0].Bytes[8] = 0xff
	if prepared.Attachments[0].Bytes[8] == 0xff {
		t.Fatal("prepared attachment aliases draft bytes")
	}
	if prepared.Attachments[2].Bytes == nil || len(prepared.Attachments[2].Bytes) != 0 {
		t.Fatal("empty attachment bytes became nil")
	}
	if prepared.Attachments[3].Bytes != nil {
		t.Fatal("nil attachment bytes became non-nil")
	}
}

func TestPrepareRejectsInvalidAttachments(t *testing.T) {
	cases := map[string][]content.DraftAttachment{
		"path filename":      {{Filename: "dir/file.txt", MediaType: "text/plain", Bytes: []byte("x")}},
		"backslash filename": {{Filename: `dir\file.txt`, MediaType: "text/plain", Bytes: []byte("x")}},
		"dotdot filename":    {{Filename: "..", MediaType: "text/plain", Bytes: []byte("x")}},
		"empty filename":     {{Filename: "  ", MediaType: "text/plain", Bytes: []byte("x")}},
		"control filename":   {{Filename: "a\x01b.txt", MediaType: "text/plain", Bytes: []byte("x")}},
		"type with params":   {{Filename: "a.txt", MediaType: "text/plain; charset=utf-8", Bytes: []byte("x")}},
		"malformed type":     {{Filename: "a.txt", MediaType: "not a type", Bytes: []byte("x")}},
		"oversize total":     {{Filename: "big.bin", MediaType: "application/octet-stream", Bytes: make([]byte, MaxMailAttachmentBytes+1)}},
	}
	for name, attachments := range cases {
		draft := draftForTest()
		draft.Attachments = attachments
		if _, err := Prepare(draft); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	draft := draftForTest()
	for range MaxMailAttachments + 1 {
		draft.Attachments = append(draft.Attachments, content.DraftAttachment{Filename: "a.txt", MediaType: "text/plain", Bytes: []byte("x")})
	}
	if _, err := Prepare(draft); err == nil {
		t.Error("11 attachments accepted")
	}
	draft.Attachments = draft.Attachments[:MaxMailAttachments]
	if _, err := Prepare(draft); err != nil {
		t.Errorf("10 attachments rejected: %v", err)
	}
}

func TestPrepareInlineImagesAndCIDReferences(t *testing.T) {
	inline := content.DraftAttachment{Filename: "pic.png", MediaType: "image/png", ContentID: "pic1@example.com", Bytes: pngBytesForTest}
	draft := draftForTest()
	draft.Body = content.Body{Format: content.BodyHTML, Source: `<p>hi</p><img src="cid:pic1@example.com">`}
	draft.Attachments = []content.DraftAttachment{inline}
	prepared, err := Prepare(draft)
	if err != nil {
		t.Fatal(err)
	}
	if !prepared.Attachments[0].Inline || prepared.Attachments[0].ContentID != "pic1@example.com" {
		t.Fatalf("inline attachment = %+v", prepared.Attachments[0])
	}

	// A CID referenced by the body but not attached is an error, never a fetch.
	draft.Attachments = nil
	if _, err := Prepare(draft); err == nil {
		t.Error("unknown CID reference accepted")
	}
	// Duplicate Content-IDs are rejected.
	draft.Attachments = []content.DraftAttachment{inline, inline}
	if _, err := Prepare(draft); err == nil {
		t.Error("duplicate Content-ID accepted")
	}
	// Malformed Content-ID, non-image inline, and content/type mismatch.
	for name, attachment := range map[string]content.DraftAttachment{
		"bad cid":        {Filename: "pic.png", MediaType: "image/png", ContentID: "no-at-sign", Bytes: pngBytesForTest},
		"non-image":      {Filename: "a.txt", MediaType: "text/plain", ContentID: "a@example.com", Bytes: []byte("hello")},
		"type mismatch":  {Filename: "pic.jpg", MediaType: "image/jpeg", ContentID: "a@example.com", Bytes: pngBytesForTest},
		"svg not inline": {Filename: "pic.svg", MediaType: "image/svg+xml", ContentID: "a@example.com", Bytes: []byte("<svg/>")},
	} {
		d := draftForTest()
		d.Attachments = []content.DraftAttachment{attachment}
		if _, err := Prepare(d); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestNormalizeHMEAddress(t *testing.T) {
	if got, err := normalizeHMEAddress("  Mixed.Case@Example.COM "); err != nil || got != "mixed.case@example.com" {
		t.Fatalf("normalize = %q, %v", got, err)
	}
	for _, value := range []string{"", "  ", "plain", "Name <a@example.com>", "<a@example.com>"} {
		if _, err := normalizeHMEAddress(value); err == nil {
			t.Errorf("normalizeHMEAddress(%q) accepted", value)
		}
	}
}

func TestNormalizeMailAttachmentsEmpty(t *testing.T) {
	for _, input := range [][]MailAttachment{nil, {}} {
		result, err := normalizeMailAttachments(input)
		if err != nil || result != nil {
			t.Fatalf("normalizeMailAttachments(%v) = %v, %v", input, result, err)
		}
	}
	result, err := normalizeMailAttachments([]MailAttachment{{Filename: "a.txt", Data: []byte("hello world")}})
	if err != nil || len(result) != 1 || result[0].ContentType != "text/plain" || !bytes.Equal(result[0].Data, []byte("hello world")) {
		t.Fatalf("detected = %+v, %v", result, err)
	}
}
