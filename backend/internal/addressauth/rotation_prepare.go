package addressauth

import (
	"context"
	"database/sql"
	"encoding/hex"
	"errors"
	"math"
	"strings"
)

// Rotation preparation concerns extracted from rotate (Cycle 22):
// request validation, query-only reconciliation of an existing receipt,
// and plan construction. Behaviour is unchanged; the tri-state fence
// (committed returns, anything else is outcome-unknown and is never
// auto-replayed) lives in reconcileRotation.

func validScopeDigest(digest string, requireLower bool) bool {
	decoded, e := hex.DecodeString(digest)
	if e != nil || len(decoded) != 32 {
		return false
	}
	if requireLower && digest != strings.ToLower(digest) {
		return false
	}
	return true
}

func (a *Authority) validateRotation(kind string, r RotationRequest, fresh func(context.Context, *sql.Tx) error) error {
	if a == nil || !validKey(r.OperationKey) || !validKey(r.OwnerKey) {
		return ErrInvalid
	}
	if kind == "all" {
		if !validScopeDigest(r.ExpectedScopeDigest, true) || r.AddressID != 0 || r.ExpectedGeneration != 0 || fresh == nil {
			return ErrInvalid
		}
	} else if r.AddressID < 1 || r.ExpectedGeneration < 1 {
		return ErrInvalid
	}
	if kind == "api_key" && !validScopeDigest(r.ExpectedScopeDigest, false) {
		return ErrInvalid
	}
	return nil
}

// reconcileRotation reports an existing receipt for the operation key.
// found=true means the caller must return the receipt as-is: committed
// receipts succeed idempotently, any other state is ErrOutcomeUnknown
// (query/cancel only, never auto-replay).
func (a *Authority) reconcileRotation(ctx context.Context, key string, requestDigest []byte) (RotationResult, bool, error) {
	existing, e := a.lookupRotation(ctx, key, requestDigest)
	if e == nil {
		if existing.State == "committed" {
			return existing, true, nil
		}
		return existing, true, ErrOutcomeUnknown
	}
	if !errors.Is(e, sql.ErrNoRows) {
		return RotationResult{}, false, e
	}
	return RotationResult{}, false, nil
}

func buildRotationPlan(kind string, snapshot scopeSnapshot) (rotationPlan, error) {
	plan := rotationPlan{Version: 1}
	for _, address := range snapshot.Addresses {
		if kind == "all" && address.Deleted.Valid {
			continue
		}
		if kind != "api_key" && address.Generation == math.MaxInt64 {
			return rotationPlan{}, ErrConflict
		}
		generation := address.Generation
		if kind != "api_key" {
			generation++
		}
		uidValidity := address.UIDValidity
		upgrade := kind == "all" && !address.Mailbox
		if upgrade {
			var e error
			uidValidity, e = newUIDValidity(address.UIDValidity)
			if e != nil {
				return rotationPlan{}, e
			}
		}
		plan.Items = append(plan.Items, RotationItem{SourceID: address.SourceID, AddressID: address.ID, PreviousGeneration: address.Generation, Generation: generation, PreviousUIDValidity: address.UIDValidity, UIDValidity: uidValidity, Upgraded: upgrade})
	}
	return plan, nil
}
