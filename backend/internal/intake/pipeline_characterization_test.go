package intake

import (
	"context"
	"errors"
	"io"
	"testing"
	"time"

	"icloudspace/internal/blobstore"
	"icloudspace/internal/content"
	upstream "icloudspace/internal/provider/imap"
	"icloudspace/internal/sourceguard"
)

// Characterization tests for Cycle 13 batch A: they lock the behaviour of
// pipeline.go before its deep-module extraction. They intentionally assert
// observable decisions (states, ordering, invalidation), not internals that
// the extraction is free to rearrange.

var charDate = time.Unix(1700000000, 0).UTC()

func charMeta(uid uint32) upstream.Metadata {
	return upstream.Metadata{UID: uid, Size: 100, InternalDate: charDate}
}

func TestCharacterizeInterpretStates(t *testing.T) {
	// Nil message: malformed draft carrying only envelope facts.
	d, err := interpret(7, charMeta(7), nil, nil)
	if err != nil || d.State != "malformed" || d.UID != 7 || d.Size != 100 || d.ReceivedAt != charDate.UnixNano() {
		t.Fatalf("nil message: %+v err=%v", d, err)
	}
	// Out-of-range internal date is a hard error, never a wrapped instant.
	if _, err := interpret(7, upstream.Metadata{UID: 7, InternalDate: time.Unix(1<<62, 0).UTC()}, nil, nil); !errors.Is(err, ErrTimestampRange) {
		t.Fatalf("timestamp range err=%v", err)
	}
	complete := &content.Message{HeaderComplete: true, BodyComplete: true, Subject: "hi\x00there", MessageID: "<a@b>"}
	d, err = interpret(7, charMeta(7), complete, nil)
	if err != nil || d.State != "complete" || !d.BodyComplete || d.Subject != "hithere" || !d.HeaderComplete {
		t.Fatalf("complete: %+v err=%v", d, err)
	}
	// Budget error or truncation demotes to metadata_only and body is not
	// claimed complete even if the parser retained a prefix.
	for name, tc := range map[string]struct {
		msg *content.Message
		err error
	}{
		"budget":    {&content.Message{HeaderComplete: true, BodyComplete: true}, &content.BudgetError{Resource: "body"}},
		"truncated": {&content.Message{HeaderComplete: true, BodyComplete: true, Truncated: true}, nil},
		"parse-err": {&content.Message{HeaderComplete: true, BodyComplete: true}, errors.New("boom")},
	} {
		d, err = interpret(7, charMeta(7), tc.msg, tc.err)
		want := "metadata_only"
		if name == "parse-err" {
			want = "malformed" // non-budget parse error never upgrades state
		}
		if err != nil || d.State != want {
			t.Fatalf("%s: state=%q err=%v", name, d.State, err)
		}
		if tc.err != nil && d.BodyComplete {
			t.Fatalf("%s: BodyComplete must be false on parse error", name)
		}
	}
	// Attachment bytes are dropped from the retained draft projection.
	withAtt := &content.Message{HeaderComplete: true, Attachments: []content.Attachment{{Part: "2", Filename: "a.txt", Bytes: []byte("secret"), Size: 6, Complete: true}}}
	d, err = interpret(7, charMeta(7), withAtt, nil)
	if err != nil || len(d.Attachments) != 1 || d.Attachments[0].Filename != "a.txt" || withAtt.Attachments[0].Bytes != nil {
		t.Fatalf("attachment projection: %+v err=%v", d.Attachments, err)
	}
	// Unusable header Date is flagged, not silently replaced.
	badDate := &content.Message{HeaderComplete: true, Headers: []content.HeaderField{{Name: "Date", Value: "not a date"}}}
	d, _ = interpret(7, charMeta(7), badDate, nil)
	if d.SentAt != nil || d.TimestampIssue != "header_date_unavailable" {
		t.Fatalf("bad date: sent=%v issue=%q", d.SentAt, d.TimestampIssue)
	}
	goodDate := &content.Message{HeaderComplete: true, Date: charDate}
	d, _ = interpret(7, charMeta(7), goodDate, nil)
	if d.SentAt == nil || *d.SentAt != charDate.UnixNano() || d.TimestampIssue != "" {
		t.Fatalf("good date: sent=%v issue=%q", d.SentAt, d.TimestampIssue)
	}
}

func TestCharacterizeInterpretRecipientsAndCodes(t *testing.T) {
	msg := &content.Message{
		HeaderComplete: true, BodyComplete: true,
		Subject: "Your verification code is 123456",
		Text:    "code 123456 again",
		Headers: []content.HeaderField{
			{Name: "To", Value: "Alice <Alice@Example.COM>, bob@example.com"},
			{Name: "Cc", Value: "carol@example.com"},
			{Name: "Bcc", Value: "dan@example.com"},
			{Name: "To", Value: "not an address"},
		},
		Recipients: content.RecipientEvidence{Strong: []content.RecipientField{
			{Header: "Envelope-To", Tier: 2, Addresses: []string{"env@example.com"}, Valid: true},
			{Header: "Delivered-To", Tier: 3, Addresses: []string{"del@example.com"}, Valid: true},
		}},
	}
	d, err := interpret(9, charMeta(9), msg, nil)
	if err != nil {
		t.Fatal(err)
	}
	wantRoles := []string{"to", "to", "cc", "bcc", "envelope_to", "delivered_to"}
	if len(d.Recipients) != len(wantRoles) {
		t.Fatalf("recipients=%+v", d.Recipients)
	}
	for i, role := range wantRoles {
		if d.Recipients[i].Role != role {
			t.Fatalf("recipient %d role=%q want %q (%+v)", i, d.Recipients[i].Role, role, d.Recipients)
		}
	}
	if d.Recipients[0].Email != "alice@example.com" || d.Recipients[0].Ordinal != 0 || d.Recipients[1].Ordinal != 1 {
		t.Fatalf("display recipients not lowercased/ordered: %+v", d.Recipients[:2])
	}
	if len(d.To) != 2 || len(d.CC) != 1 {
		t.Fatalf("to/cc projection: to=%v cc=%v", d.To, d.CC)
	}
	// Duplicate codes collapse; the selected 6-digit code is exposed.
	if len(d.Codes) != 1 || d.Codes[0] != "123456" || d.Code == nil || *d.Code != "123456" {
		t.Fatalf("codes=%v selected=%v", d.Codes, d.Code)
	}
	// Codes are only mined from a complete body.
	msg.BodyComplete = false
	d, _ = interpret(9, charMeta(9), msg, nil)
	if len(d.Codes) != 0 || d.Code != nil {
		t.Fatalf("incomplete body mined codes: %v", d.Codes)
	}
}

type charLease struct {
	metadata    []upstream.Metadata
	metadataErr error
	metadataReq [][]uint32
}

func (l *charLease) Snapshot() upstream.Snapshot { return upstream.Snapshot{} }
func (l *charLease) Discover(context.Context, upstream.Discovery) (upstream.DiscoveryPage, error) {
	return upstream.DiscoveryPage{}, nil
}
func (l *charLease) Metadata(_ context.Context, _ uint32, uids []uint32) ([]upstream.Metadata, error) {
	l.metadataReq = append(l.metadataReq, append([]uint32(nil), uids...))
	return l.metadata, l.metadataErr
}
func (l *charLease) Headers(context.Context, uint32, []uint32) ([]upstream.Header, error) {
	return nil, nil
}
func (l *charLease) StreamRawBatch(context.Context, uint32, []uint32, func(uint32, io.Reader) error) error {
	return nil
}
func (l *charLease) ValidateSelection(context.Context, uint32) error { return nil }
func (l *charLease) Release()                                        {}

func TestCharacterizeRefreshPending(t *testing.T) {
	s := Snapshot{Source: Source{Generation: 3}, Pending: []Pending{
		{AddressID: 1, Generation: 3, UIDValidity: 10, UID: 100}, // still unseen: kept
		{AddressID: 2, Generation: 3, UIDValidity: 10, UID: 101}, // now seen: invalid
		{AddressID: 3, Generation: 3, UIDValidity: 10, UID: 102}, // vanished: invalid
		{AddressID: 4, Generation: 2, UIDValidity: 10, UID: 103}, // stale generation
		{AddressID: 5, Generation: 3, UIDValidity: 9, UID: 104},  // stale epoch
		{AddressID: 6, Generation: 3, UIDValidity: 10, UID: 100}, // duplicate UID, kept
	}}
	lease := &charLease{metadata: []upstream.Metadata{
		{UID: 100}, {UID: 101, Flags: []string{`\Seen`}},
	}}
	invalid, err := refreshPending(context.Background(), lease, s, 10)
	if err != nil {
		t.Fatal(err)
	}
	got := map[int64]bool{}
	for _, p := range invalid {
		got[p.AddressID] = true
	}
	for _, id := range []int64{2, 3, 4, 5} {
		if !got[id] {
			t.Fatalf("pending %d must be invalidated: %v", id, invalid)
		}
	}
	if got[1] || got[6] || len(invalid) != 4 {
		t.Fatalf("unseen pending must survive: %v", invalid)
	}
	// Metadata is requested once, deduplicated, current-epoch only.
	if len(lease.metadataReq) != 1 || len(lease.metadataReq[0]) != 3 {
		t.Fatalf("metadata requests=%v", lease.metadataReq)
	}
	// No live candidates: no metadata call at all.
	lease2 := &charLease{}
	invalid, err = refreshPending(context.Background(), lease2,
		Snapshot{Source: Source{Generation: 3}, Pending: []Pending{{AddressID: 4, Generation: 2, UIDValidity: 10, UID: 103}}}, 10)
	if err != nil || len(invalid) != 1 || len(lease2.metadataReq) != 0 {
		t.Fatalf("stale-only: invalid=%v req=%v err=%v", invalid, lease2.metadataReq, err)
	}
	// Metadata failure propagates; nothing is guessed invalid.
	boom := errors.New("imap down")
	lease3 := &charLease{metadataErr: boom}
	if _, err = refreshPending(context.Background(), lease3, s, 10); !errors.Is(err, boom) {
		t.Fatalf("metadata err=%v", err)
	}
}

func charInput(t *testing.T) (InputSnapshot, *sourceguard.Registry) {
	t.Helper()
	registry := sourceguard.New()
	gate, err := registry.Acquire(context.Background(), 42)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = gate.Close() })
	return InputSnapshot{
		Gate:     gate,
		Snapshot: Snapshot{Source: Source{ID: 42, Enabled: true, Host: "imap.example.com", Port: 993, Username: "u"}, Mailbox: "INBOX"},
		Endpoint: upstream.Endpoint{Host: "imap.example.com", Port: 993, Username: "u"},
	}, registry
}

func TestCharacterizeRunValidationOrdering(t *testing.T) {
	input, registry := charInput(t)
	acquired := false
	p := &Pipeline{Registry: registry, Repository: &Repository{}, Files: &blobstore.Store{},
		Acquire: func(context.Context, upstream.Endpoint, upstream.Scope, string) (ReadLease, error) {
			acquired = true
			return &charLease{}, nil
		}}
	var nilPipeline *Pipeline
	if _, err := nilPipeline.Run(context.Background(), input); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil pipeline err=%v", err)
	}
	disabled := input
	disabled.Snapshot.Source.Enabled = false
	if _, err := p.Run(context.Background(), disabled); !errors.Is(err, ErrInvalid) {
		t.Fatalf("disabled err=%v", err)
	}
	mismatch := input
	mismatch.Endpoint.Host = "other.example.com"
	if _, err := p.Run(context.Background(), mismatch); !errors.Is(err, ErrInvalid) {
		t.Fatalf("endpoint mismatch err=%v", err)
	}
	tooMany := input
	tooMany.Snapshot.Pending = make([]Pending, MaxSegment+1)
	if _, err := p.Run(context.Background(), tooMany); !errors.Is(err, ErrInvalid) {
		t.Fatalf("oversized pending err=%v", err)
	}
	// A valid shape reaches CheckPending before any IMAP acquisition: with no
	// DB behind the repository that fails closed and Acquire is never called.
	if _, err := p.Run(context.Background(), input); !errors.Is(err, ErrInvalid) {
		t.Fatalf("check-pending err=%v", err)
	}
	if acquired {
		t.Fatal("Acquire must not run before pending check passes")
	}
}

func TestCharacterizeConfigureLimits(t *testing.T) {
	p := &Pipeline{}
	if got := p.parseLimits(); got.MessageBytes != DefaultIncomingMessageBytes || got.BodyBytes != DefaultBodyBytes {
		t.Fatalf("defaults=%+v", got)
	}
	if err := p.ConfigureLimits(0, 10); !errors.Is(err, ErrInvalid) {
		t.Fatalf("zero limit err=%v", err)
	}
	if err := p.ConfigureLimits(1234, 567); err != nil {
		t.Fatal(err)
	}
	if got := p.parseLimits(); got.MessageBytes != 1234 || got.BodyBytes != 567 {
		t.Fatalf("configured=%+v", got)
	}
	var nilPipeline *Pipeline
	if err := nilPipeline.ConfigureLimits(1, 1); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil configure err=%v", err)
	}
	if got := nilPipeline.parseLimits(); got.MessageBytes != DefaultIncomingMessageBytes {
		t.Fatalf("nil defaults=%+v", got)
	}
}

func TestCharacterizeSourceRouteAndAttribute(t *testing.T) {
	for kind, want := range map[string]content.SourceKind{
		"apple_direct": content.SourceDirect, "apple_forwarded": content.SourceForwarded, "other": content.SourceCustom,
	} {
		s := Snapshot{Source: Source{Kind: kind, Namespace: "ns@example.com", Username: "u"}}
		if got := sourceRoute(s); got.Kind != want || got.PrimaryAddress != "ns@example.com" || got.IMAPUsername != "u" {
			t.Fatalf("route %q=%+v", kind, got)
		}
	}
	// Incomplete headers never attribute, whatever the evidence says.
	directory := content.NewDirectory([]content.Alias{{ID: "5", Address: "alias@example.com", Enabled: true}})
	d := draft{HeaderComplete: false, Evidence: &content.RecipientEvidence{Strong: []content.RecipientField{
		{Header: "Delivered-To", Tier: 3, Addresses: []string{"alias@example.com"}, Valid: true}}}}
	attribute(&d, directory, Snapshot{Source: Source{Kind: "custom"}})
	if len(d.Links) != 0 {
		t.Fatalf("incomplete header attributed: %v", d.Links)
	}
}
