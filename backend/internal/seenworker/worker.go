package seenworker

import (
	"context"
	"errors"

	"icloudspace/internal/rounds"
	"icloudspace/internal/sourceguard"
)

func queryCode(j job, fallback string) string {
	if j.State == "claimed" && j.LastError != "" {
		return j.LastError
	}
	return fallback
}

func (s *Service) deferred(ctx context.Context, j job, code string, pending bool, result *Result) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	e := s.deferJob(ctx, j, code, pending)
	if errors.Is(e, ErrStale) {
		return nil
	}
	if e != nil {
		return e
	}
	result.Deferred++
	return nil
}

// acquireAdmission takes the source gate and the shared global slot under
// one admission budget. Credentials/source generation/job ownership are
// read only afterward, since both may have waited.
func (s *Service) acquireAdmission(ctx context.Context, original job) (*sourceguard.Lease, *rounds.Permit, error) {
	admission, cancelAdmission := context.WithTimeout(ctx, s.admissionBudget)
	gate, e := s.guards.Acquire(admission, original.SourceID)
	if e != nil {
		cancelAdmission()
		if ctx.Err() != nil {
			return nil, nil, ctx.Err()
		}
		return nil, nil, errAdmissionUnavailable
	}
	permit, e := s.slots.Acquire(admission, gate)
	cancelAdmission()
	if e != nil {
		gate.Close()
		if ctx.Err() != nil {
			return nil, nil, ctx.Err()
		}
		return nil, nil, errAdmissionUnavailable
	}
	return gate, permit, nil
}

func (s *Service) loadFailure(ctx context.Context, original job, e error, result *Result) error {
	switch {
	case errors.Is(e, ErrDisabled):
		return s.deferred(ctx, original, queryCode(original, "source_disabled"), false, result)
	case errors.Is(e, ErrStale):
		return s.deferred(ctx, original, queryCode(original, "scope_changed"), false, result)
	case errors.Is(e, ErrCredentials):
		return s.deferred(ctx, original, queryCode(original, "credentials_unavailable"), false, result)
	case errors.Is(e, ErrUnknown):
		result.Unknown++
		return nil
	default:
		return e
	}
}

// openConnection opens the independent write connection and proves the
// UID validity still matches. handled=false means the outcome was
// already recorded in result and err is the process result; a non-nil
// connection is still returned so the caller closes it after recording.
func (s *Service) openConnection(ctx context.Context, gate *sourceguard.Lease, permit *rounds.Permit, source Source, j job, result *Result) (connection Connection, handled bool, err error) {
	connection, e := s.open(ctx, OpenRequest{Gate: gate, Permit: permit, Source: source, Identity: j.Identity, QueryOnly: j.State == "claimed"})
	if e != nil {
		if errors.Is(e, ErrStale) {
			return nil, false, s.deferred(ctx, j, queryCode(j, "uid_validity_changed"), false, result)
		}
		return nil, false, s.deferred(ctx, j, queryCode(j, "connect_failed"), false, result)
	}
	if connection == nil {
		return nil, false, s.deferred(ctx, j, queryCode(j, "connect_failed"), false, result)
	}
	if connection.UIDValidity() != j.UIDValidity {
		return connection, false, s.deferred(ctx, j, queryCode(j, "uid_validity_changed"), false, result)
	}
	return connection, true, nil
}

// completeJob records durable completion; unknown stays unknown and is
// only ever settled by a later flags query, never a repeated STORE.
func (s *Service) completeJob(ctx context.Context, source Source, j job, result *Result) error {
	e := s.complete(ctx, source, j)
	if errors.Is(e, ErrUnknown) {
		result.Unknown++
		return nil
	}
	if errors.Is(e, ErrStale) || errors.Is(e, ErrDisabled) {
		return s.deferred(ctx, j, "scope_changed", false, result)
	}
	if e != nil {
		return e
	}
	result.Completed++
	return nil
}

// claimJob durably claims the STORE attempt. handled=false means the
// outcome was recorded and err is the process result.
func (s *Service) claimJob(ctx context.Context, source Source, j job, result *Result) (claimed job, handled bool, err error) {
	claimed, e := s.claim(ctx, source, j)
	if errors.Is(e, ErrUnknown) {
		result.Unknown++
		return j, false, nil
	}
	if errors.Is(e, ErrStale) || errors.Is(e, ErrDisabled) {
		return j, false, s.deferred(ctx, j, "scope_changed", false, result)
	}
	if errors.Is(e, ErrInvalid) {
		return j, false, s.deferred(ctx, j, "attempt_limit", false, result)
	}
	if e != nil {
		return j, false, e
	}
	result.Claimed++
	return claimed, true, nil
}

func (s *Service) storeSeen(ctx context.Context, connection Connection, source Source, j job, result *Result) error {
	outcome, storeErr := connection.StoreSeen(ctx, j.UID)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if outcome == Accepted && storeErr == nil {
		result.Stored++
		return s.completeJob(ctx, source, j, result)
	}
	switch outcome {
	case NotSent:
		return s.deferred(ctx, j, "before_write_failed", true, result)
	case Rejected:
		result.Rejected++
		return s.deferred(ctx, j, "store_rejected", false, result)
	default:
		result.Unknown++
		return s.deferred(ctx, j, "store_unknown", false, result)
	}
}

func (s *Service) process(ctx context.Context, original job, result *Result) error {
	ctx, cancelWork := context.WithTimeout(ctx, s.sourceBudget)
	defer cancelWork()
	gate, permit, e := s.acquireAdmission(ctx, original)
	if e != nil {
		return e
	}
	defer gate.Close()
	defer permit.Close()
	source, j, e := s.load(ctx, original)
	if e != nil {
		return s.loadFailure(ctx, original, e, result)
	}
	connection, handled, e := s.openConnection(ctx, gate, permit, source, j, result)
	if connection != nil {
		defer connection.Close()
	}
	if !handled {
		return e
	}
	flags, e := connection.Flags(ctx, j.UID)
	if e != nil {
		return s.deferred(ctx, j, queryCode(j, "flags_query_failed"), false, result)
	}
	if !flags.Exists || flags.Seen {
		return s.completeJob(ctx, source, j, result)
	}
	if j.State == "claimed" {
		// Imported/in-flight/lost-ACK claims are observation-only forever. A
		// currently Unseen message is not proof that a previous STORE was unsent.
		return s.deferred(ctx, j, queryCode(j, "unconfirmed_unseen"), false, result)
	}
	claimed, handled, e := s.claimJob(ctx, source, j, result)
	if !handled {
		return e
	}
	return s.storeSeen(ctx, connection, source, claimed, result)
}
