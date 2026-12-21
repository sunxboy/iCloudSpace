package intake

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"strconv"

	"icloudspace/internal/blobstore"
	"icloudspace/internal/content"
	upstream "icloudspace/internal/provider/imap"
)

// streamClaims fetches and stages the raw original for every claim. A
// MissingError is tolerated: vanished UIDs simply produce no draft and are
// skipped during assembly. Every other stream error aborts the run.
func (r *runState) streamClaims(ctx context.Context) error {
	r.cp = checkpoint{Plan: r.pl}
	r.rawDrafts = make(map[uint32]draft, len(r.pl.Claims))
	var rawUIDs []uint32
	for _, c := range r.pl.Claims {
		rawUIDs = append(rawUIDs, c.UID)
	}
	if len(rawUIDs) == 0 {
		return nil
	}
	err := r.streamRaw(ctx, r.selected.UIDValidity, rawUIDs, func(uid uint32, raw io.Reader) error {
		return r.consumeRaw(ctx, uid, raw)
	})
	var missing *upstream.MissingError
	if err != nil && !errors.As(err, &missing) {
		return err
	}
	return nil
}

// consumeRaw stages one claimed original, verifies it still matches the
// discovered metadata, and interprets it into a draft.
func (r *runState) consumeRaw(ctx context.Context, uid uint32, raw io.Reader) error {
	c, ok := r.claims[uid]
	if !ok {
		return ErrInvalid
	}
	meta := r.byUID[uid]
	receipt, parsed, parseErr, err := stageParseWithLimits(ctx, r.p.Files, c.Identity, raw, r.budget)
	if err != nil {
		return err
	}
	if receipt.ByteSize != meta.Size {
		return ErrSourceChanged
	}
	old := r.existing[uid]
	d, err := interpret(uid, meta, parsed, parseErr)
	if err != nil {
		return err
	}
	d.ExistingID = old.ExistingID
	d.ObjectGeneration = old.ObjectGeneration
	d.ObjectState = old.ObjectState
	d.ExpectedSize = old.ExpectedSize
	d.ExpectedSHA = old.ExpectedSHA
	d.ObjectKey = receipt.Identity.ObjectKey
	d.Receipt = &receipt
	if ban, ok := content.DetectRegistrationBan(parsed, sourceRoute(r.s), r.directory, 4<<20); ok {
		if id, err := strconv.ParseInt(ban.AddressID, 10, 64); err == nil && id > 0 {
			d.Ban = &banFact{AddressID: id, Detail: ban.Summary, DetectedAt: r.now().UnixNano()}
		}
	}
	r.rawDrafts[uid] = d
	return nil
}

type parsedResult struct {
	message *content.Message
	err     error
}

// The parser is joined even on a failed stage. Once Parse stops, its goroutine
// drains the pipe so an interpretation budget cannot truncate archived MIME.
func stageParse(ctx context.Context, files *blobstore.Store, id blobstore.Identity, raw io.Reader) (blobstore.Receipt, *content.Message, error, error) {
	return stageParseWithLimits(ctx, files, id, raw, limits())
}

func stageParseWithLimits(ctx context.Context, files *blobstore.Store, id blobstore.Identity, raw io.Reader, budget content.Limits) (blobstore.Receipt, *content.Message, error, error) {
	reader, writer := io.Pipe()
	done := make(chan parsedResult, 1)
	go func() {
		m, e := content.Parse(reader, budget)
		_, _ = io.Copy(io.Discard, reader)
		_ = reader.Close()
		done <- parsedResult{m, e}
	}()
	tee := io.TeeReader(raw, writer)
	receipt, stageErr := files.Stage(ctx, id, tee)
	if stageErr == nil && receipt.Reused {
		// Reused means Stage did not consume this literal. Verify the current
		// upstream bytes; only its subsequent tagged OK confirms this attempt.
		h := sha256.New()
		var n int64
		n, stageErr = io.Copy(h, tee)
		if stageErr == nil && (n != receipt.ByteSize || hex.EncodeToString(h.Sum(nil)) != receipt.SHA256) {
			stageErr = ErrSourceChanged
		}
	}
	_ = writer.CloseWithError(stageErr)
	parsed := <-done
	return receipt, parsed.message, parsed.err, stageErr
}

// assemble builds the checkpoint drafts in UID order from existing drafts,
// header-only over-budget interpretations, and freshly streamed originals.
// UIDs with no metadata, no header, or no streamed draft are skipped.
func (r *runState) assemble() error {
	for _, uid := range r.uids {
		meta, ok := r.byUID[uid]
		if !ok {
			continue
		}
		d, fresh, ok, err := r.draftFor(uid, meta)
		if err != nil {
			return err
		}
		if !ok {
			continue
		}
		if fresh {
			r.finalizeFresh(&d)
			delete(r.rawDrafts, uid)
		}
		r.cp.Messages = append(r.cp.Messages, d)
	}
	return nil
}

// draftFor selects the draft source for one UID: an existing draft that is
// not being re-fetched, a header-only over-budget draft, or a streamed draft.
func (r *runState) draftFor(uid uint32, meta upstream.Metadata) (draft, bool, bool, error) {
	d := r.existing[uid]
	if d.ExistingID != 0 && r.claims[uid].UID == 0 {
		d, err := r.existingDraft(uid, meta, d)
		return d, false, true, err
	}
	if meta.Size > r.budget.MessageBytes {
		d, ok, err := r.overBudgetDraft(uid, meta)
		return d, true, ok, err
	}
	d, ok := r.rawDrafts[uid]
	return d, true, ok, nil
}

// existingDraft refreshes Seen and, when a header was fetched, the header
// evidence of an already-stored draft, then re-attributes it.
func (r *runState) existingDraft(uid uint32, meta upstream.Metadata, d draft) (draft, error) {
	d.Seen = seen(meta.Flags)
	if h, ok := r.headers[uid]; ok {
		m, e := content.Parse(bytes.NewReader(h.RawHeader), r.headerBudget)
		d.Header = h.RawHeader
		d.HeaderComplete = h.Complete && !h.Truncated && headerComplete(m)
		if m != nil {
			d.Evidence = &m.Recipients
			hd, err := interpret(uid, meta, m, e)
			if err != nil {
				return d, err
			}
			d.Recipients = hd.Recipients
			d.To = hd.To
			d.CC = hd.CC
		}
	}
	attribute(&d, r.directory, r.s)
	return d, nil
}

// overBudgetDraft interprets only the bounded header of a message too large
// to fetch whole; it is settled as over_budget, never claimed for raw fetch.
func (r *runState) overBudgetDraft(uid uint32, meta upstream.Metadata) (draft, bool, error) {
	h, exists := r.headers[uid]
	if !exists {
		return draft{}, false, nil
	}
	parsed, parseErr := content.Parse(bytes.NewReader(h.RawHeader), r.headerBudget)
	if parsed == nil {
		parsed = &content.Message{RawHeader: h.RawHeader}
	}
	parsed.Complete = false
	parsed.BodyComplete = false
	d, err := interpret(uid, meta, parsed, parseErr)
	if err != nil {
		return d, false, err
	}
	d.State = "over_budget"
	d.HeaderComplete = h.Complete && !h.Truncated && headerComplete(parsed)
	return d, true, nil
}

// finalizeFresh attributes a new draft, drops a registration-ban fact that
// does not link to an attributed alias, and clears transient evidence.
func (r *runState) finalizeFresh(d *draft) {
	attribute(d, r.directory, r.s)
	if d.Ban != nil {
		linked := false
		for _, id := range d.Links {
			linked = linked || id == d.Ban.AddressID
		}
		if !linked {
			d.Ban = nil
		}
	}
	d.Evidence = nil
}
