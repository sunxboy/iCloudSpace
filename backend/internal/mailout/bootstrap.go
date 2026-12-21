package mailout

import (
	"context"
	"icloudspace/internal/content"
)

func recipient(raw string) (string, error) {
	p, e := content.Prepare(content.Draft{Recipient: raw, Body: content.Body{Format: content.BodyText}})
	if e != nil {
		return "", ErrInvalid
	}
	return p.To.Address, nil
}

// PrepareContext performs explicit reference preparation for an owned request.
// Management performs preparation within Send using the held helper below;
// queries never grant another APPEND or Seed attempt.
func (s *Service) PrepareContext(ctx context.Context, r ContextRequest) (result ContextStatus, retErr error) {
	if r.AddressID < 1 || !validQueryKey(r.Key) {
		return ContextStatus{}, ErrInvalid
	}
	to, e := recipient(r.Recipient)
	if e != nil {
		return ContextStatus{}, e
	}
	source, e := s.sourceID(ctx, r.AddressID)
	if e != nil {
		return ContextStatus{}, e
	}
	ctx, gate, close, e := s.enter(ctx, source)
	if e != nil {
		return ContextStatus{}, e
	}
	defer close()
	scope, e := s.scope(ctx, source, r.AddressID, gate)
	if e != nil {
		return ContextStatus{}, e
	}
	rows, e := s.ensureContext(ctx, scope, r.Key, to)
	if e != nil {
		return ContextStatus{}, e
	}
	selected := rows[0]
	bound := false
	bind := func() error {
		if bound {
			return nil
		}
		bound = true
		return s.bindContextRequest(ctx, scope, r.Key, selected)
	}
	defer func() {
		if e := bind(); e != nil {
			result = ContextStatus{}
			retErr = e
		}
	}()
	initialState := rows[0].State
	op, e := s.provider.Open(ctx, scope)
	if e != nil {
		return contextStatus(rows[0]), ErrProvider
	}
	defer func() {
		if op.Close() != nil {
			result.Code = "session_persist_failed"
			if retErr == nil {
				retErr = ErrUnknown
			}
		}
	}()
	route, e := op.ValidateRoute(ctx, to)
	if e != nil || !s.route(scope, to, route) {
		return contextStatus(rows[0]), ErrProvider
	}
	for i := range rows {
		status, e := s.refreshContext(ctx, op, scope, route, &rows[i])
		if e != nil {
			selected = rows[i]
			return status, e
		}
		if status.Ready {
			selected = rows[i]
			return status, nil
		}
	}
	return s.bootstrapHeld(ctx, op, scope, route, rows[0], initialState, r.Bootstrap, bind)
}

// bootstrapHeld uses the caller's original source lease and provider session.
// It is invoked inside the new Send, never by a result-query operation.
func (s *Service) bootstrapHeld(ctx context.Context, op Operation, scope Scope, route Route, row contextRow, initialState string, authorized bool, bind func() error) (ContextStatus, error) {
	status := contextStatus(row)
	status.Code = "reference_pending"
	if initialState == "candidate_unknown" || initialState == "preparing" || initialState == "seed_unknown" {
		return status, nil
	}
	if !authorized || row.QueryOnly || scope.Source.Kind != "apple_direct" {
		return status, nil
	}
	if row.State != "reserved" && row.State != "draft_ready" {
		return status, nil
	}
	if e := bind(); e != nil {
		return ContextStatus{}, e
	}
	doc, e := s.openContext(row)
	if e != nil {
		return status, e
	}
	// Display labels/groups may advance generic metadata revisions while the
	// reserved, immutable envelope still names this exact mailbox and HME.
	// Current provider ownership is re-proved above; never replace its nonce.
	if doc.Source.ID != scope.Source.ID || doc.Address.ID != scope.Address.ID || !sameAddress(doc.Plan.Draft.From, scope.Source.PrimaryAddress) || !sameAddress(doc.Plan.Draft.To, scope.Address.Email) || !sameAddress(doc.Plan.Draft.ReplyTo, row.Recipient) {
		return status, ErrConflict
	}
	if row.State == "reserved" {
		var status ContextStatus
		var proceed bool
		var e error
		row, status, proceed, e = s.bootstrapAppend(ctx, op, scope, route, row, &doc)
		if !proceed {
			return status, e
		}
	}
	return s.bootstrapSeed(ctx, op, scope, route, row, &doc)
}
