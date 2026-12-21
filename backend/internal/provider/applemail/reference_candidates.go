package applemail

import (
	"bufio"
	"context"
	"net/textproto"
	"strconv"
	"strings"

	"icloudspace/internal/mailout"
	"icloudspace/internal/provider/apple"
)

// Reference candidate GUID collection extracted from ReadReference
// (Cycle 22): known-GUID priority, bounded WebMail searches, and
// native/remote/archive hints. Hints only locate candidates; the
// header/route proof in ReadReference remains mandatory and the
// observed mailbox epoch must still match.

// knownReferenceGUID picks the durable identity to prove first:
// recorded reference, then seed, then an INBOX candidate.
func knownReferenceGUID(e mailout.Evidence) string {
	known := e.ReferenceID
	if known == "" {
		known = e.SeedID
	}
	if known == "" && e.CandidateID != "" {
		if guid, ok := canonicalGUID(e.CandidateID); ok {
			folder, _, _ := apple.MailGUID(guid)
			if same(folder, "INBOX") {
				known = e.CandidateID
			}
		}
	}
	return known
}

// initialReferenceGUIDs returns the known GUID, or bounded nonce
// search results when no durable identity exists yet.
func (o *operation) initialReferenceGUIDs(ctx context.Context, client *apple.Client, e mailout.Evidence) ([]string, error) {
	if known := knownReferenceGUID(e); known != "" {
		guid, ok := canonicalGUID(known)
		if !ok {
			return nil, mailout.ErrReference
		}
		return []string{guid}, nil
	}
	if o.nativeMailbox() {
		return nil, nil
	}
	rows, e2 := client.MailSearch(ctx, "INBOX", e.Nonce, 20)
	if e2 != nil {
		return nil, o.checkpoint(ctx, e2)
	}
	if len(rows) >= 20 {
		return nil, o.checkpoint(ctx, mailout.ErrReference)
	}
	var guids []string
	for _, row := range rows {
		guids = append(guids, row.GUID)
	}
	return guids, nil
}

// recipientSearchGUIDs adds bounded recipient search results,
// de-duplicated against the GUIDs already collected.
func (o *operation) recipientSearchGUIDs(ctx context.Context, client *apple.Client, route mailout.Route, e mailout.Evidence, guids []string) ([]string, error) {
	if e.ReferenceID != "" || o.nativeMailbox() {
		return guids, nil
	}
	rows, e2 := client.MailSearch(ctx, "INBOX", route.Recipient, 20)
	if e2 != nil {
		return nil, o.checkpoint(ctx, e2)
	}
	if len(rows) >= 20 {
		return nil, o.checkpoint(ctx, mailout.ErrReference)
	}
	for _, row := range rows {
		duplicate := false
		for _, guid := range guids {
			duplicate = duplicate || guid == row.GUID
		}
		if !duplicate {
			guids = append(guids, row.GUID)
		}
	}
	return guids, nil
}

// nativeHintGUIDs adds bounded observations from the canonical mail
// owner for this exact direct Apple mailbox, including
// already-consumed entries.
func (o *operation) nativeHintGUIDs(ctx context.Context, route mailout.Route, e mailout.Evidence, guids []string, hintEpochs map[string]uint32) ([]string, error) {
	if !o.nativeMailbox() || e.ReferenceID != "" || e.SeedOutcome == nil {
		return guids, nil
	}
	hints, err := o.nativeSeeds(ctx, route, e)
	if err != nil {
		return nil, err
	}
	for _, hint := range hints {
		guid := "message:" + hint.folder + "/" + strconv.FormatUint(uint64(hint.UID), 10)
		guids = append(guids, guid)
		hintEpochs[guid] = hint.UIDValidity
	}
	return guids, nil
}

// remoteHintGUIDs adds caller-supplied remote/archive hints for a
// direct Apple source without a recorded reference. Conflicting hint
// epochs for one GUID are a reference error, never a guess.
func (o *operation) remoteHintGUIDs(ctx context.Context, route mailout.Route, e mailout.Evidence, guids []string, hintEpochs map[string]uint32) ([]string, error) {
	if e.ReferenceID != "" || o.scope.Source.Kind != "apple_direct" {
		return guids, nil
	}
	if len(o.scope.RemoteHints) > 20 {
		return nil, o.checkpoint(ctx, mailout.ErrReference)
	}
	for _, hint := range o.scope.RemoteHints {
		if hint.UID == 0 || hint.UIDValidity == 0 {
			continue
		}
		guid := "message:INBOX/" + strconv.FormatUint(uint64(hint.UID), 10)
		if epoch, duplicate := hintEpochs[guid]; duplicate && epoch != hint.UIDValidity {
			return nil, o.checkpoint(ctx, mailout.ErrReference)
		}
		hintEpochs[guid] = hint.UIDValidity
		duplicate := false
		for _, known := range guids {
			duplicate = duplicate || known == guid
		}
		if !duplicate {
			guids = append(guids, guid)
		}
	}
	return o.archiveHintGUID(route, guids, hintEpochs), nil
}

// archiveHintGUID adds the first archive hint whose header proves the
// recipient and relay for this route.
func (o *operation) archiveHintGUID(route mailout.Route, guids []string, hintEpochs map[string]uint32) []string {
	for _, hint := range o.scope.ArchiveHints {
		h, err := textproto.NewReader(bufio.NewReader(strings.NewReader(string(hint.Header)))).ReadMIMEHeader()
		if err != nil || !archiveRecipient(h, route) {
			continue
		}
		if _, ok := incomingRelay(h, route.Recipient); !ok {
			continue
		}
		guid := "message:INBOX/" + strconv.FormatUint(uint64(hint.UID), 10)
		if _, exists := hintEpochs[guid]; !exists {
			guids = append(guids, guid)
			hintEpochs[guid] = hint.UIDValidity
		}
		break
	}
	return guids
}
