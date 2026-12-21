package mailout

import (
	"context"
	"time"
)

// Bootstrap stages extracted from bootstrapHeld (Cycle 22): the APPEND
// stage, candidate confirmation wait, and the Seed stage. The
// tri-state discipline is unchanged: an unknown outcome is persisted
// before the provider call and is never auto-retried; only a settled
// NotSent/Rejected observation marks the context failed.

// observeAppendReceipt maps an APPEND receipt to the persisted
// tri-state: only a matched Accepted/Rejected or an explicit NotSent
// settles the outcome; everything else stays Unknown.
func observeAppendReceipt(receipt AppendReceipt) Outcome {
	if receipt.Outcome == NotSent {
		return NotSent
	}
	if receipt.Matched && (receipt.Outcome == Accepted || receipt.Outcome == Rejected) {
		return receipt.Outcome
	}
	return Unknown
}

// bootstrapAppend runs the reserved-state APPEND stage. proceed=false
// means status/err are final for this call (settled failure, pending
// confirmation, or unknown outcome awaiting query).
func (s *Service) bootstrapAppend(ctx context.Context, op Operation, scope Scope, route Route, row contextRow, doc *contextDocument) (contextRow, ContextStatus, bool, error) {
	if s.options.AuthorizeBootstrap == nil {
		status := contextStatus(row)
		status.Code = "reference_pending"
		return row, status, false, ErrBudget
	}
	if e := s.options.AuthorizeBootstrap(ctx, scope, row.ContextKey, AppendStage); e != nil {
		status := contextStatus(row)
		status.Code = "reference_pending"
		return row, status, false, e
	}
	unknown := Unknown
	row.AppendOutcome = &unknown
	if e := s.writeContext(ctx, &row, *doc, "candidate_unknown", ""); e != nil {
		return row, contextStatus(row), false, e
	}
	appendPlan := doc.Plan
	appendPlan.RPCID = row.Nonce
	receipt, appendErr := op.AppendDraft(ctx, route, appendPlan)
	doc.Diagnostic = diagnose("append", appendErr)
	observed := observeAppendReceipt(receipt)
	row.AppendOutcome = &observed
	if observed == Rejected || observed == NotSent {
		if e := s.writeContext(ctx, &row, *doc, "failed", "append_rejected"); e != nil {
			return row, contextStatus(row), false, e
		}
		return row, contextStatus(row), false, nil
	}
	if receipt.Matched && validCandidate(receipt.Candidate, row.Evidence) {
		row.CandidateID = receipt.Candidate.ID
		row.CandidateMessageID = receipt.Candidate.MessageID
		row.CandidateUIDValidity = receipt.Candidate.UIDValidity
	}
	if e := s.writeContext(ctx, &row, *doc, "candidate_unknown", ""); e != nil {
		return row, contextStatus(row), false, e
	}
	return s.confirmCandidate(ctx, op, scope, route, row, doc)
}

// awaitCandidate waits for the appended draft to become visible. Only
// an Accepted APPEND observation polls; Unknown never re-appends.
func (s *Service) awaitCandidate(ctx context.Context, op Operation, scope Scope, route Route, row contextRow) (Candidate, bool, error) {
	wait, cancel := context.WithTimeout(ctx, min(s.options.ReferenceWait, 25*time.Second))
	defer cancel()
	candidate, found, e := op.FindCandidate(wait, route, row.Evidence)
	if row.AppendOutcome != nil && *row.AppendOutcome == Accepted && (e != nil || !found) {
		for !found && wait.Err() == nil {
			timer := time.NewTimer(2 * time.Second)
			select {
			case <-wait.Done():
				timer.Stop()
			case <-timer.C:
			}
			if wait.Err() != nil {
				break
			}
			if !s.fresh(route.CheckedAt) {
				route, e = op.ValidateRoute(wait, row.Recipient)
				if e != nil {
					break
				}
			}
			candidate, found, e = op.FindCandidate(wait, route, row.Evidence)
		}
	}
	return candidate, found, e
}

// confirmCandidate proves the appended draft and moves the context to
// draft_ready. An Unknown APPEND outcome stops here: the seed is not
// submitted until the append outcome is settled by query.
func (s *Service) confirmCandidate(ctx context.Context, op Operation, scope Scope, route Route, row contextRow, doc *contextDocument) (contextRow, ContextStatus, bool, error) {
	route, e := op.ValidateRoute(ctx, row.Recipient)
	if e != nil || !s.route(scope, row.Recipient, route) {
		return row, contextStatus(row), false, ErrReference
	}
	candidate, found, e := s.awaitCandidate(ctx, op, scope, route, row)
	if e != nil || !found {
		doc.Diagnostic = diagnose("draft_read", e)
		if writeErr := s.writeContext(ctx, &row, *doc, "candidate_unknown", "draft_not_visible"); writeErr != nil {
			return row, contextStatus(row), false, writeErr
		}
		return row, contextStatus(row), false, nil
	}
	if !validCandidate(candidate, row.Evidence) {
		return row, contextStatus(row), false, ErrProvider
	}
	row.CandidateID = candidate.ID
	row.CandidateMessageID = candidate.MessageID
	row.CandidateUIDValidity = candidate.UIDValidity
	doc.CandidateConfirmed = true
	doc.Candidate = &candidate
	if e = s.writeContext(ctx, &row, *doc, "draft_ready", ""); e != nil {
		return row, contextStatus(row), false, e
	}
	if row.AppendOutcome != nil && *row.AppendOutcome == Unknown {
		return row, contextStatus(row), false, nil
	}
	return row, ContextStatus{}, true, nil
}

// observeSeedReceipt maps a Seed RPC receipt to the persisted
// tri-state, recording the upstream seed/message IDs only on a matched
// receipt for this exact plan.
func observeSeedReceipt(receipt RPCReceipt, doc *contextDocument, row *contextRow) (Outcome, error) {
	observed := Unknown
	if receipt.Outcome == NotSent {
		observed = NotSent
	}
	if receipt.Matched && receipt.RPCID == doc.Plan.RPCID {
		if receipt.ObservedMessageID != "" {
			if !token(receipt.ObservedMessageID, 2048) {
				return Unknown, ErrProvider
			}
			row.SeedMessageID = receipt.ObservedMessageID
		}
		switch receipt.Outcome {
		case Accepted:
			observed = Accepted
			row.SeedID = receipt.UpstreamID
		case Rejected:
			observed = Rejected
		case NotSent:
			observed = NotSent
		}
	}
	return observed, nil
}

// bootstrapSeed submits the seed once the candidate is confirmed. The
// seed_unknown state is persisted before the RPC; an unknown outcome
// is reconciled by query, never resubmitted.
func (s *Service) bootstrapSeed(ctx context.Context, op Operation, scope Scope, route Route, row contextRow, doc *contextDocument) (ContextStatus, error) {
	if row.SeedOutcome != nil {
		return contextStatus(row), nil
	}
	if doc.Candidate == nil || !validCandidate(*doc.Candidate, row.Evidence) {
		return contextStatus(row), ErrReference
	}
	if s.options.AuthorizeBootstrap == nil {
		return contextStatus(row), ErrBudget
	}
	if e := s.options.AuthorizeBootstrap(ctx, scope, row.ContextKey, SeedStage); e != nil {
		return contextStatus(row), e
	}
	seedPlan := doc.Plan
	candidate := *doc.Candidate
	route, status, e := s.validateSeedRoute(ctx, op, scope, row)
	if e != nil {
		return status, e
	}
	unknown := Unknown
	row.SeedOutcome = &unknown
	if e = s.writeContext(ctx, &row, *doc, "seed_unknown", ""); e != nil {
		return contextStatus(row), e
	}
	receipt, seedErr := op.SubmitSeed(ctx, route, candidate, seedPlan)
	doc.Diagnostic = diagnose("seed", seedErr)
	observed, e := observeSeedReceipt(receipt, doc, &row)
	if e != nil {
		return contextStatus(row), e
	}
	row.SeedOutcome = &observed
	state := "seed_unknown"
	if observed == Rejected || observed == NotSent {
		state = "failed"
	}
	if e = s.writeContext(ctx, &row, *doc, state, ""); e != nil {
		return contextStatus(row), e
	}
	status, readErr := s.refreshContext(ctx, op, scope, route, &row)
	if readErr != nil && status.Diagnostic == nil {
		status.Diagnostic = diagnose("reference", readErr)
	}
	return status, readErr
}

// validateSeedRoute re-proves the provider route immediately before
// the seed RPC; a route mismatch is a provider error, not a retry.
func (s *Service) validateSeedRoute(ctx context.Context, op Operation, scope Scope, row contextRow) (Route, ContextStatus, error) {
	route, e := op.ValidateRoute(ctx, row.Recipient)
	if e != nil || !s.route(scope, row.Recipient, route) {
		if e == nil {
			e = ErrProvider
		}
		status := contextStatus(row)
		status.Diagnostic = diagnose("seed_route", e)
		return route, status, e
	}
	return route, ContextStatus{}, nil
}
