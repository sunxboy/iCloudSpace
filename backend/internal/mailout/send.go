package mailout

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"mime"
	"strings"
	"time"

	"icloudspace/internal/content"
	"icloudspace/internal/sourceguard"
)

// sendState carries one Send across its phases. The tri-state contract is
// phase-ordered: an outcome is only ever settled by a durable finish or a
// matched provider receipt; every ambiguous acknowledgement stays Unknown
// and is never retried by a later phase.
type sendState struct {
	s      *Service
	ctx    context.Context
	r      Request
	p      *prepared
	source int64
	gate   *sourceguard.Lease
	scope  Scope
	owner  string
	rows   []contextRow
	op     Operation
	closed bool
	detail *Diagnostic
	route  Route
	// selected/reference/ready are the compose context and provider reference
	// chosen for this send; uploads/html/rpc are its final submission facts.
	selected  contextRow
	reference Reference
	ready     bool
	uploads   []Uploaded
	html      string
	rpc       string
	// Deferred releases, run by release in the original defer order.
	closeGate    func()
	waitCancel   context.CancelFunc
	uploadCancel context.CancelFunc
}

// Send runs the send phases in order; a phase that returns done has produced
// the final result (settled, replayed, or Unknown) and no later phase runs.
func (s *Service) Send(ctx context.Context, r Request) (Result, error) {
	st := &sendState{s: s, ctx: ctx, r: r}
	if result, err, done := st.replayExisting(); done {
		return result, err
	}
	defer st.release()
	if result, err, done := st.beginNew(); done {
		return result, err
	}
	if result, err, done := st.reserveAndOpen(); done {
		return result, err
	}
	if result, err, done := st.validateRoute(); done {
		return result, err
	}
	if result, err, done := st.selectReference(); done {
		return result, err
	}
	if result, err, done := st.registerRoute(); done {
		return result, err
	}
	if result, err, done := st.uploadAttachments(); done {
		return result, err
	}
	return st.finalSubmit()
}

// release runs the deferred cleanups in reverse acquisition order: upload
// and reference-wait contexts, the provider operation, then the source gate.
func (st *sendState) release() {
	if st.uploadCancel != nil {
		st.uploadCancel()
	}
	if st.waitCancel != nil {
		st.waitCancel()
	}
	if st.op != nil {
		_ = st.closeOperation()
	}
	if st.closeGate != nil {
		st.closeGate()
	}
}

func (st *sendState) closeOperation() error {
	if st.closed {
		return nil
	}
	st.closed = true
	return st.op.Close()
}

// done closes the provider operation and durably finishes the submission
// with the given outcome; a session persistence failure is recorded when no
// more specific code applies.
func (st *sendState) done(outcome Outcome, upstream, code string) (Result, error) {
	if st.closeOperation() != nil && code == "" {
		code = "session_persist_failed"
	}
	return st.s.finish(st.ctx, st.scope, st.r.Key, st.owner, outcome, upstream, code, st.detail)
}

// replayExisting answers from a stored submission for this key, if any:
// query-only rows replay verbatim, others are reconciled against the request.
func (st *sendState) replayExisting() (Result, error, bool) {
	s, r := st.s, st.r
	if s == nil || r.AddressID < 1 || !validQueryKey(r.Key) {
		return Result{}, ErrInvalid, true
	}
	row, e := s.submission(st.ctx, s.db, r.Key)
	if e == nil {
		if row.AddressID != r.AddressID {
			return Result{}, ErrConflict, true
		}
		if row.QueryOnly {
			return row.Result, nil, true
		}
		p, e := prepareVersion(r, row.FingerprintVersion)
		if e != nil {
			return Result{}, e, true
		}
		result, err := existing(row, r, p)
		return result, err, true
	}
	if !errors.Is(e, ErrNotFound) {
		return Result{}, e, true
	}
	return Result{}, nil, false
}

// beginNew prepares a fresh submission and enters the source gate, then
// re-checks for a submission a first caller may have completed while this
// caller waited for the source.
func (st *sendState) beginNew() (Result, error, bool) {
	s, r := st.s, st.r
	if !validNativeKey(r.Key) {
		return Result{}, ErrInvalid, true
	}
	p, e := prepare(r)
	if e != nil {
		return Result{}, e, true
	}
	st.p = p
	source, e := s.sourceID(st.ctx, r.AddressID)
	if e != nil {
		return Result{}, e, true
	}
	st.source = source
	ctx, gate, closeGate, e := s.enter(st.ctx, source)
	if e != nil {
		return Result{}, e, true
	}
	st.ctx, st.gate, st.closeGate = ctx, gate, closeGate
	if row, e := s.submission(st.ctx, s.db, r.Key); e == nil {
		result, err := existing(row, r, p)
		return result, err, true
	} else if !errors.Is(e, ErrNotFound) {
		return Result{}, e, true
	}
	scope, e := s.scope(st.ctx, source, r.AddressID, gate)
	if e != nil {
		return Result{}, e, true
	}
	st.scope = scope
	owner, e := randomID()
	if e != nil {
		return Result{}, e, true
	}
	st.owner = owner
	return Result{}, nil, false
}

// reserveAndOpen reserves the submission, refuses to proceed past an
// unresolved route from another key, ensures a compose context, and opens
// the provider operation. Failures before the provider is touched settle as
// NotSent; a lost preparing acknowledgement stays Unknown.
func (st *sendState) reserveAndOpen() (Result, error, bool) {
	s, r := st.s, st.r
	reserved, e := s.reserve(st.ctx, st.scope, r, st.p, st.owner)
	if e != nil {
		return reserved, e, true
	}
	pendingRoute, e := s.unresolvedRoute(st.ctx, s.db, st.scope, st.p.mail.To.Address, r.Key)
	if e != nil {
		result, err := s.finish(st.ctx, st.scope, r.Key, st.owner, NotSent, "", "route_intent_ack_unknown")
		return result, err, true
	}
	if pendingRoute {
		result, err := s.finish(st.ctx, st.scope, r.Key, st.owner, NotSent, "", "route_unknown")
		return result, err, true
	}
	rows, e := s.ensureContext(st.ctx, st.scope, "", st.p.mail.To.Address)
	if e != nil {
		result, err := s.finish(st.ctx, st.scope, r.Key, st.owner, NotSent, "", "context_unavailable")
		return result, err, true
	}
	st.rows = rows
	if e = s.submissionPhase(st.ctx, st.scope, r.Key, st.owner, "preparing", rows[0].ContextKey, "", nil); e != nil {
		return Result{Key: r.Key, AddressID: r.AddressID, Outcome: Unknown, State: "preparing", Code: "prepare_ack_unknown"}, ErrUnknown, true
	}
	op, e := s.provider.Open(st.ctx, st.scope)
	if e != nil {
		result, err := s.finish(st.ctx, st.scope, r.Key, st.owner, NotSent, "", "session_unavailable")
		return result, err, true
	}
	st.op = op
	return Result{}, nil, false
}

func (st *sendState) validateRoute() (Result, error, bool) {
	route, e := st.op.ValidateRoute(st.ctx, st.p.mail.To.Address)
	if e != nil || !st.s.route(st.scope, st.p.mail.To.Address, route) {
		st.detail = diagnose("route", e)
		result, err := st.done(NotSent, "", "route_rejected")
		return result, err, true
	}
	st.route = route
	return Result{}, nil, false
}

// selectReference picks the first context row with a readable provider
// reference, bootstrapping a fresh reserved context when none is ready.
func (st *sendState) selectReference() (Result, error, bool) {
	for _, row := range st.rows {
		ref, ok, e := st.s.readReference(st.ctx, st.op, st.scope, st.route, row.Evidence)
		if e != nil {
			st.detail = diagnose("reference", e)
			result, err := st.done(NotSent, "", "reference_unavailable")
			return result, err, true
		}
		if e == nil && ok {
			st.selected = row
			st.reference = ref
			st.ready = true
			break
		}
	}
	if st.ready {
		return Result{}, nil, false
	}
	return st.bootstrapReference()
}

// bootstrapReference prepares a fresh reserved context. Only this fresh
// reserved context can receive this Send's one-time preparation grant;
// recovered unknowns remain read-only and settle NotSent for this attempt.
func (st *sendState) bootstrapReference() (Result, error, bool) {
	st.selected = st.rows[0]
	if code, blocked := bootstrapBlock(st.selected); blocked {
		result, err := st.done(NotSent, "", code)
		return result, err, true
	}
	if st.scope.Source.Kind != "apple_direct" || st.s.options.AuthorizeBootstrap == nil {
		result, err := st.done(NotSent, "", "reference_pending")
		return result, err, true
	}
	status, prepareErr := st.s.bootstrapHeld(st.ctx, st.op, st.scope, st.route, st.selected, st.selected.State, true, func() error { return nil })
	st.detail = status.Diagnostic
	if prepareErr != nil && st.detail == nil {
		st.detail = diagnose("prepare", prepareErr)
	}
	selected, e := st.s.context(st.ctx, st.selected.ContextKey)
	if e != nil {
		result, err := st.done(NotSent, "", "bootstrap_unknown")
		return result, err, true
	}
	st.selected = selected
	if code, blocked := bootstrapOutcome(selected); blocked {
		result, err := st.done(NotSent, "", code)
		return result, err, true
	}
	route, e := st.op.ValidateRoute(st.ctx, st.p.mail.To.Address)
	if e != nil {
		st.detail = diagnose("route", e)
		result, err := st.done(NotSent, "", "reference_pending")
		return result, err, true
	}
	st.route = route
	st.waitReference(status, prepareErr)
	if !st.ready {
		code := "reference_pending"
		if *st.selected.SeedOutcome == Unknown {
			code = "bootstrap_unknown"
		}
		result, err := st.done(NotSent, "", code)
		return result, err, true
	}
	return Result{}, nil, false
}

// bootstrapBlock reports why a non-ready context may not receive the
// preparation grant, distinguishing historical unknowns from mere pending.
func bootstrapBlock(selected contextRow) (string, bool) {
	if !selected.QueryOnly && selected.State == "reserved" {
		return "", false
	}
	code := "reference_pending"
	if selected.QueryOnly || selected.AppendOutcome != nil && *selected.AppendOutcome == Unknown || selected.SeedOutcome != nil && *selected.SeedOutcome == Unknown {
		code = "historical_context_unknown"
	}
	return code, true
}

func bootstrapOutcome(selected contextRow) (string, bool) {
	if selected.State == "failed" {
		return "bootstrap_rejected", true
	}
	if selected.SeedOutcome == nil {
		return "bootstrap_unknown", true
	}
	return "", false
}

// waitReference polls for the bootstrapped reference until it is readable,
// preparation is known to have failed or turned read-only, or the wait ends.
func (st *sendState) waitReference(status ContextStatus, prepareErr error) {
	wait, cancel := context.WithTimeout(st.ctx, st.s.options.ReferenceWait)
	st.waitCancel = cancel
	for {
		if !st.s.fresh(st.route.CheckedAt) {
			route, e := st.op.ValidateRoute(wait, st.p.mail.To.Address)
			if e != nil {
				break
			}
			st.route = route
		}
		reference, ready, e := st.s.readReference(wait, st.op, st.scope, st.route, st.selected.Evidence)
		st.reference, st.ready = reference, ready
		if e == nil && ready {
			break
		}
		if prepareErr != nil || status.ReadOnly {
			break
		}
		timer := time.NewTimer(2 * time.Second)
		select {
		case <-wait.Done():
			timer.Stop()
		case <-timer.C:
		}
		if wait.Err() != nil {
			break
		}
	}
}

// registerRoute persists the route intent, resolves the route with the
// provider, and persists the receipt. Anything but an Accepted receipt
// settles NotSent; an unmatched or unrecognized receipt outcome is Unknown
// for the route and is never treated as accepted.
func (st *sendState) registerRoute() (Result, error, bool) {
	s, r := st.s, st.r
	if e := s.submissionPhase(st.ctx, st.scope, r.Key, st.owner, "preparing", st.selected.ContextKey, "", nil); e != nil {
		return Result{Key: r.Key, AddressID: r.AddressID, Outcome: Unknown, State: "preparing", Code: "prepare_ack_unknown"}, ErrUnknown, true
	}
	if e := s.routeAttempt(st.ctx, st.scope, r.Key, st.owner, st.reference, st.route, nil); e != nil {
		result, err := st.done(NotSent, "", "route_intent_ack_unknown")
		return result, err, true
	}
	routeReceipt, routeErr := st.op.ResolveRoute(st.ctx, st.route, st.reference)
	if !routeReceipt.Matched || routeReceipt.Outcome != Accepted && routeReceipt.Outcome != Rejected && routeReceipt.Outcome != NotSent {
		routeReceipt.Outcome = Unknown
	}
	st.detail = diagnose("route_registration", routeErr)
	if e := s.routeAttempt(st.ctx, st.scope, r.Key, st.owner, st.reference, st.route, &routeReceipt); e != nil {
		result, err := st.done(NotSent, "", "route_unknown")
		return result, err, true
	}
	if routeReceipt.Outcome != Accepted {
		code := "route_rejected"
		if routeReceipt.Outcome == Unknown {
			code = "route_unknown"
		}
		result, err := st.done(NotSent, "", code)
		return result, err, true
	}
	return Result{}, nil, false
}

// uploadAttachments uploads every attachment under a fresh route/reference
// check, verifying each returned descriptor against the measured bytes.
func (st *sendState) uploadAttachments() (Result, error, bool) {
	st.uploads = make([]Uploaded, 0, len(st.p.mail.Attachments))
	uploadCtx, cancelUploads := context.WithTimeout(st.ctx, 4*time.Minute)
	st.uploadCancel = cancelUploads
	finalCIDs := map[string]bool{}
	uploadIDs := map[string]bool{}
	for _, file := range st.p.mail.Attachments {
		uploaded, result, err, done := st.uploadOne(uploadCtx, file, finalCIDs, uploadIDs)
		if done {
			return result, err, true
		}
		st.uploads = append(st.uploads, uploaded)
	}
	return Result{}, nil, false
}

func (st *sendState) uploadOne(uploadCtx context.Context, file content.DraftAttachment, finalCIDs, uploadIDs map[string]bool) (Uploaded, Result, error, bool) {
	if !st.s.fresh(st.route.CheckedAt) {
		route, e := st.op.ValidateRoute(uploadCtx, st.p.mail.To.Address)
		if e != nil {
			result, err := st.done(NotSent, "", "route_rejected")
			return Uploaded{}, result, err, true
		}
		st.route = route
	}
	reference, ready, e := st.s.readReference(uploadCtx, st.op, st.scope, st.route, st.selected.Evidence)
	st.reference, st.ready = reference, ready
	if e != nil || !ready {
		result, err := st.done(NotSent, "", "reference_pending")
		return Uploaded{}, result, err, true
	}
	hash := sha256.New()
	measured := &measuredReader{r: bytes.NewReader(file.Bytes), hash: hash}
	expected := sha256.Sum256(file.Bytes)
	uploaded, e := st.op.Upload(uploadCtx, st.route, st.reference, Upload{Filename: file.Filename, MediaType: file.MediaType, LogicalCID: file.ContentID, Inline: file.Inline, ByteSize: int64(len(file.Bytes)), SHA256: expected, Body: measured})
	if e != nil {
		st.detail = diagnose("upload", e)
		result, err := st.done(NotSent, "", "attachment_upload_unresolved")
		return Uploaded{}, result, err, true
	}
	if !descriptorValid(uploaded, file, measured, hash.Sum(nil), expected, uploadIDs) {
		result, err := st.done(NotSent, "", "attachment_descriptor_rejected")
		return Uploaded{}, result, err, true
	}
	uploadIDs[uploaded.ID] = true
	if file.Inline && uploaded.ContentID == "" {
		result, err := st.done(NotSent, "", "attachment_descriptor_rejected")
		return Uploaded{}, result, err, true
	}
	if uploaded.ContentID != "" {
		if !wireCID(uploaded.ContentID) || finalCIDs[uploaded.ContentID] {
			result, err := st.done(NotSent, "", "attachment_descriptor_rejected")
			return Uploaded{}, result, err, true
		}
		finalCIDs[uploaded.ContentID] = true
	}
	uploaded.Inline = file.Inline
	uploaded.LogicalCID = file.ContentID
	return uploaded, Result{}, nil, false
}

// descriptorValid checks the provider's upload descriptor against the bytes
// actually measured, including a constant-time hash comparison and upload
// identity uniqueness.
func descriptorValid(uploaded Uploaded, file content.DraftAttachment, measured *measuredReader, actual []byte, expected [32]byte, uploadIDs map[string]bool) bool {
	return measured.size == int64(len(file.Bytes)) && subtle.ConstantTimeCompare(actual, expected[:]) == 1 && uploaded.ByteSize == int64(len(file.Bytes)) && uploaded.SHA256 == expected && uploaded.Filename == file.Filename && sameMedia(uploaded.MediaType, file.MediaType) && token(uploaded.ID, 2048) && !uploadIDs[uploaded.ID]
}

// finalSubmit rewrites inline CIDs, refreshes the observed route/reference
// after every upload, persists the exact proof with the submitting intent,
// and submits. A lost submit-intent acknowledgement stays Unknown.
func (st *sendState) finalSubmit() (Result, error) {
	s, r := st.s, st.r
	html, e := rewriteCIDs(st.p.mail.Body.HTML, st.uploads)
	if e != nil {
		return st.done(NotSent, "", "attachment_cid_rejected")
	}
	st.html = html
	rpc, e := randomID()
	if e != nil {
		return st.done(NotSent, "", "rpc_identity_unavailable")
	}
	st.rpc = rpc
	route, e := st.op.ValidateRoute(st.ctx, st.p.mail.To.Address)
	if e != nil || !s.route(st.scope, st.p.mail.To.Address, route) {
		return st.done(NotSent, "", "route_rejected")
	}
	st.route = route
	reference, ready, e := s.readReference(st.ctx, st.op, st.scope, st.route, st.selected.Evidence)
	st.reference, st.ready = reference, ready
	if e != nil || !ready {
		return st.done(NotSent, "", "reference_pending")
	}
	if e = s.submissionPhase(st.ctx, st.scope, r.Key, st.owner, "submitting", st.selected.ContextKey, rpc, &st.reference); e != nil {
		return Result{Key: r.Key, AddressID: r.AddressID, Outcome: Unknown, State: "submitting", ContextKey: st.selected.ContextKey, RPCID: rpc, ReferenceID: st.reference.ID, ReferenceKind: st.reference.Kind, Code: "submit_intent_ack_unknown"}, ErrUnknown
	}
	if !s.fresh(st.reference.CheckedAt) || !s.fresh(st.route.CheckedAt) || st.ctx.Err() != nil {
		return st.done(NotSent, "", "reference_expired")
	}
	receipt, sendErr := st.op.Submit(st.ctx, Submission{Key: r.Key, OwnerKey: st.owner, RPCID: rpc, Route: st.route, Reference: st.reference, Recipient: st.p.mail.To.Address, Subject: st.p.mail.Subject, Text: st.p.mail.Body.Text, HTML: html, Attachments: append([]Uploaded(nil), st.uploads...)})
	outcome, upstream, code := classifyReceipt(receipt, rpc)
	// A definite matched RPC result survives subsequent session/storage errors.
	st.detail = diagnose("submit", sendErr)
	return st.done(outcome, upstream, code)
}

// classifyReceipt settles the outcome only from a matched RPC receipt (or a
// definite provider NotSent); everything else remains Unknown.
func classifyReceipt(receipt RPCReceipt, rpc string) (Outcome, string, string) {
	outcome := Unknown
	code := "submission_unknown"
	upstream := ""
	if receipt.Outcome == NotSent {
		outcome = NotSent
		code = "provider_not_sent"
	}
	if receipt.Matched && receipt.RPCID == rpc {
		switch receipt.Outcome {
		case Accepted:
			if receipt.UpstreamID == "" || token(receipt.UpstreamID, 2048) {
				outcome = Accepted
				code = ""
				upstream = receipt.UpstreamID
			}
		case Rejected:
			outcome = Rejected
			code = "provider_rejected"
		case NotSent:
			outcome = NotSent
			code = "provider_not_sent"
		}
	}
	return outcome, upstream, code
}

func sameMedia(a, b string) bool {
	x, _, e := mime.ParseMediaType(a)
	if e != nil {
		return false
	}
	y, _, e := mime.ParseMediaType(b)
	return e == nil && strings.EqualFold(x, y)
}
