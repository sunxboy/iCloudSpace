package intake

import (
	"bytes"
	"context"
	"errors"
	"strconv"
	"strings"

	messageMail "github.com/emersion/go-message/mail"
	"icloudspace/internal/content"
	upstream "icloudspace/internal/provider/imap"
)

func seen(flags []string) bool {
	for _, f := range flags {
		if strings.EqualFold(f, `\Seen`) {
			return true
		}
	}
	return false
}

// refreshPending invalidates pending entries whose generation or epoch is
// stale, or whose message is now Seen or gone. Still-unseen entries survive.
func refreshPending(ctx context.Context, l ReadLease, s Snapshot, uidv uint32) ([]Pending, error) {
	var invalid []Pending
	unique := make(map[uint32]bool)
	var ids []uint32
	for _, v := range s.Pending {
		if v.Generation != s.Source.Generation || v.UIDValidity != uidv {
			invalid = append(invalid, v)
			continue
		}
		if !unique[v.UID] {
			unique[v.UID] = true
			ids = append(ids, v.UID)
		}
	}
	if len(ids) == 0 {
		return invalid, nil
	}
	rows, err := l.Metadata(ctx, uidv, ids)
	if err != nil {
		return nil, err
	}
	live := make(map[uint32]bool)
	for _, m := range rows {
		live[m.UID] = !seen(m.Flags)
	}
	for _, v := range s.Pending {
		if v.Generation == s.Source.Generation && v.UIDValidity == uidv && !live[v.UID] {
			invalid = append(invalid, v)
		}
	}
	return invalid, nil
}

func headerComplete(m *content.Message) bool {
	return m != nil && m.HeaderComplete
}

// interpret projects one parsed message plus its envelope metadata into a
// retained draft. State is malformed unless parsing completed, and any
// budget truncation demotes it to metadata_only.
func interpret(uid uint32, meta upstream.Metadata, m *content.Message, parseErr error) (draft, error) {
	received, err := requiredInstant(meta.InternalDate)
	if err != nil {
		return draft{}, err
	}
	d := draft{UID: uid, Size: meta.Size, ReceivedAt: received, Seen: seen(meta.Flags), State: "malformed"}
	if m == nil {
		return d, nil
	}
	d.Header = m.RawHeader
	d.Evidence = &m.Recipients
	d.HeaderComplete = headerComplete(m)
	d.MessageID = pgText(m.MessageID)
	d.Subject = pgText(m.Subject)
	for _, a := range m.From {
		d.From = append(d.From, mailbox{Name: pgText(a.Name), Address: pgText(a.Address)})
	}
	d.SentAt = instant(m.Date)
	applyTimestampIssue(&d, m)
	d.Text = pgText(m.Text)
	d.BodyComplete = m.BodyComplete && parseErr == nil
	d.HTML, _ = content.RenderReceived(m, 4<<20)
	d.HTML = pgText(d.HTML)
	d.State = classifyState(m, parseErr)
	appendAttachments(&d, m)
	collectRecipients(&d, m)
	applyCodes(&d, m)
	return d, nil
}

func classifyState(m *content.Message, parseErr error) string {
	state := "malformed"
	if parseErr == nil {
		state = "complete"
	}
	var budget *content.BudgetError
	if errors.As(parseErr, &budget) || m.Truncated {
		state = "metadata_only"
	}
	return state
}

// applyTimestampIssue flags a present-but-unusable header Date instead of
// silently substituting another instant.
func applyTimestampIssue(d *draft, m *content.Message) {
	if d.SentAt != nil {
		return
	}
	if !m.Date.IsZero() {
		d.TimestampIssue = "header_date_unavailable"
	}
	for _, h := range m.Headers {
		if strings.EqualFold(h.Name, "Date") {
			d.TimestampIssue = "header_date_unavailable"
			break
		}
	}
}

// appendAttachments projects attachment metadata into the draft and drops
// the retained bytes from the parsed message.
func appendAttachments(d *draft, m *content.Message) {
	for i := range m.Attachments {
		a := &m.Attachments[i]
		d.Attachments = append(d.Attachments, attachment{Part: a.Part, Filename: pgText(a.Filename), MediaType: pgText(a.MediaType), ContentID: pgText(a.ContentID), Disposition: pgText(a.Disposition), Inline: a.Inline, Size: a.Size, Complete: a.Complete})
		a.Bytes = nil
	}
}

// collectRecipients gathers display (To/Cc/Bcc) and strong envelope
// recipients under one shared address budget; exceeding it demotes the draft
// to metadata_only.
func collectRecipients(d *draft, m *content.Message) {
	left, limited := displayRecipients(d, m, limits().Addresses)
	limited = strongRecipients(d, m, left) || limited
	if limited {
		d.State = "metadata_only"
	}
}

func displayRecipients(d *draft, m *content.Message, addressesLeft int) (int, bool) {
	ordinal := make(map[string]int)
	limited := false
	for _, h := range m.Headers {
		role := recipientRole(h.Name)
		if role == "" {
			continue
		}
		addresses, err := messageMail.ParseAddressList(h.Value)
		if err != nil {
			continue
		}
		if len(addresses) > addressesLeft {
			addresses = addresses[:addressesLeft]
			limited = true
		}
		for _, a := range addresses {
			addressesLeft--
			d.Recipients = append(d.Recipients, recipient{Role: role, Ordinal: ordinal[role], Email: pgText(strings.ToLower(a.Address)), Name: pgText(a.Name), Evidence: "display"})
			ordinal[role]++
			if role == "to" {
				d.To = append(d.To, mailbox{Name: pgText(a.Name), Address: pgText(a.Address)})
			}
			if role == "cc" {
				d.CC = append(d.CC, mailbox{Name: pgText(a.Name), Address: pgText(a.Address)})
			}
		}
	}
	return addressesLeft, limited
}

func recipientRole(name string) string {
	switch strings.ToLower(name) {
	case "to":
		return "to"
	case "cc":
		return "cc"
	case "bcc":
		return "bcc"
	}
	return ""
}

func strongRecipients(d *draft, m *content.Message, addressesLeft int) bool {
	ordinal := make(map[string]int)
	limited := false
	for _, h := range m.Recipients.Strong {
		role := "envelope_to"
		if h.Tier == 3 {
			role = "delivered_to"
		}
		for _, a := range h.Addresses {
			if addressesLeft == 0 {
				limited = true
				break
			}
			addressesLeft--
			d.Recipients = append(d.Recipients, recipient{Role: role, Ordinal: ordinal[role], Email: pgText(a), Evidence: "strong"})
			ordinal[role]++
		}
	}
	return limited
}

// applyCodes mines verification codes only from a complete body, collapsing
// duplicates and selecting the preferred 6-digit code when present.
func applyCodes(d *draft, m *content.Message) {
	if !d.BodyComplete {
		return
	}
	candidates, err := content.FindCodes(m.Subject, m.Text, m.HTML, 64, 4<<20)
	if err != nil {
		return
	}
	seenCodes := make(map[string]bool)
	for _, c := range candidates {
		if !seenCodes[c.Code] {
			d.Codes = append(d.Codes, c.Code)
			seenCodes[c.Code] = true
		}
	}
	if c, ok := content.SelectCode(candidates, 6); ok {
		d.Code = &c.Code
	}
}

// PostgreSQL text/jsonb cannot represent U+0000. This changes only the parsed
// projection; the staged MIME and binary raw_header retain the original octets.
func pgText(s string) string { return strings.ReplaceAll(strings.ToValidUTF8(s, ""), "\x00", "") }

// attribute links a draft to directory aliases only on complete header
// evidence and a determinate attribution; backfills link only their address.
func attribute(d *draft, directory *content.Directory, s Snapshot) {
	d.Links = nil
	if !d.HeaderComplete {
		return
	}
	// Header-only interpretation does not retain or copy a raw body.
	evidence := d.Evidence
	if evidence == nil {
		// A header-only multipart replay has no body boundary. Its body parse
		// error does not invalidate independently complete recipient headers.
		m, _ := content.Parse(bytes.NewReader(d.Header), limits())
		if m == nil || !headerComplete(m) {
			return
		}
		evidence = &m.Recipients
	}
	a := directory.Attribute(*evidence, sourceRoute(s), s.Source.AllowWeak)
	if !a.Determinate {
		return
	}
	for _, match := range a.Matches {
		id, err := strconv.ParseInt(match.ID, 10, 64)
		if err == nil && (s.Backfill == nil || s.Backfill.AddressID == id) {
			d.Links = append(d.Links, id)
		}
	}
}

func sourceRoute(s Snapshot) content.SourceRoute {
	kind := content.SourceCustom
	switch s.Source.Kind {
	case "apple_direct":
		kind = content.SourceDirect
	case "apple_forwarded":
		kind = content.SourceForwarded
	}
	return content.SourceRoute{Kind: kind, PrimaryAddress: s.Source.Namespace, IMAPUsername: s.Source.Username}
}
