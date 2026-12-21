package bodymaintenance

import (
	"context"
	"database/sql"
	"errors"

	"icloudspace/internal/blobstore"
)

// The caller holds one source guard for this bounded page. Lock and validate
// every observed generation before reading files, then acknowledge their exact
// verification results together. File hashes and later collection proofs stay
// independent; only the repeated SQL round trips are shared.
func (s *Service) verifyPageHeld(ctx context.Context, refs []Reference) (result Result, err error) {
	if len(refs) == 0 {
		return result, nil
	}
	keys := make([]string, len(refs))
	for i, ref := range refs {
		if ref.SourceID != refs[0].SourceID {
			return result, ErrEvidence
		}
		keys[i] = ref.Receipt.Identity.ObjectKey
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return result, storage(ctx)
	}
	defer tx.Rollback()
	if e = s.lockSource(ctx, tx, refs[0].SourceID); e != nil {
		return result, e
	}
	if e = s.writable(ctx, tx); e != nil {
		return result, e
	}
	current, e := loadVerifyCurrent(ctx, tx, refs[0].SourceID, keys)
	if e != nil {
		return result, e
	}
	protection, e := loadVerifyProtection(ctx, tx, keys)
	if e != nil {
		return result, e
	}
	keys, states := keys[:0], make([]string, 0, len(refs))
	var damaged []string
	for _, ref := range refs {
		state, protected, verifyErr := s.verifyOne(ctx, ref, current, protection)
		if verifyErr != nil {
			return Result{}, verifyErr
		}
		if protected {
			result.Protected++
			continue
		}
		keys = append(keys, ref.Receipt.Identity.ObjectKey)
		states = append(states, state)
		if state != "available" {
			damaged = append(damaged, ref.Receipt.Identity.ObjectKey)
		}
	}
	if len(keys) == 0 {
		return result, nil
	}
	now := s.options.Clock()
	// The exact rows were checked and remain locked under the source guard.
	changed, e := tx.ExecContext(ctx, `UPDATE space.content_objects o SET state=v.state,verified_at=$3
 FROM unnest($1::text[],$2::text[]) AS v(object_key,state)
 WHERE o.object_key=v.object_key AND o.state='available'`, keys, states, now)
	if e != nil {
		return Result{}, storage(ctx)
	}
	if count, e := changed.RowsAffected(); e != nil || count != int64(len(keys)) {
		return Result{}, ErrStale
	}
	if len(damaged) != 0 {
		if _, e = tx.ExecContext(ctx, `UPDATE space.source_messages SET content_state='metadata_only' WHERE source_id=$1 AND object_key=ANY($2::text[])`, refs[0].SourceID, damaged); e != nil {
			return Result{}, storage(ctx)
		}
	}
	if e = s.commit(tx); e != nil {
		// Do not repeat the update after a lost acknowledgement. Reconcile the
		// original exact generations and timestamp in one fresh read instead.
		tx.Rollback()
		if e = s.reconcileVerifyCommit(ctx, keys, states, current, now); e != nil {
			return Result{}, e
		}
		result.Recovered = len(keys)
	}
	result.Verified = len(keys)
	result.Damaged = len(damaged)
	return result, nil
}

// loadVerifyCurrent locks and reads every observed generation in one query.
func loadVerifyCurrent(ctx context.Context, tx *sql.Tx, sourceID int64, keys []string) (map[string]object, error) {
	rows, e := tx.QueryContext(ctx, `SELECT `+objectColumns+objectJoin+` WHERE o.source_id=$1 AND o.object_key=ANY($2::text[]) ORDER BY o.object_key FOR UPDATE OF o`, sourceID, keys)
	if e != nil {
		return nil, storage(ctx)
	}
	current := make(map[string]object, len(keys))
	for rows.Next() {
		o, scanErr := scanObject(rows)
		if scanErr != nil {
			rows.Close()
			return nil, storage(ctx)
		}
		current[o.Receipt.Identity.ObjectKey] = o
	}
	e = rows.Err()
	rows.Close()
	if e != nil {
		return nil, storage(ctx)
	}
	return current, nil
}

// loadVerifyProtection reads the publication/intake protection facts for the
// same page; a protected object is never reclassified by file inspection.
func loadVerifyProtection(ctx context.Context, tx *sql.Tx, keys []string) (map[string]bool, error) {
	rows, e := tx.QueryContext(ctx, `SELECT o.object_key,
 EXISTS(SELECT 1 FROM space.content_publications p WHERE p.object_key=o.object_key AND p.state IN ('staged','published','sql_unknown'))
 OR EXISTS(SELECT 1 FROM space.intake_batches b WHERE b.source_id=o.source_id AND b.state='prepared')
 FROM space.content_objects o WHERE o.object_key=ANY($1::text[])`, keys)
	if e != nil {
		return nil, storage(ctx)
	}
	protection := make(map[string]bool, len(keys))
	for rows.Next() {
		var key string
		var protected bool
		if e = rows.Scan(&key, &protected); e != nil {
			rows.Close()
			return nil, storage(ctx)
		}
		protection[key] = protected
	}
	e = rows.Err()
	rows.Close()
	if e != nil {
		return nil, storage(ctx)
	}
	return protection, nil
}

// verifyOne classifies one locked generation. Protected generations are
// reported without touching the file; storage/context failures abort the
// page (the caller discards the partial result), while a readable failure
// is distinguished as missing only on positive absent evidence.
func (s *Service) verifyOne(ctx context.Context, ref Reference, current map[string]object, protection map[string]bool) (string, bool, error) {
	o, exists := current[ref.Receipt.Identity.ObjectKey]
	if !exists || !same(o.Reference, ref) || o.State != "available" || o.PublicationState != "committed" || protection[ref.Receipt.Identity.ObjectKey] {
		return "", true, nil
	}
	file, openErr := s.files.OpenVerified(ctx, ref.Receipt)
	if openErr == nil {
		file.Close()
		return "available", false, nil
	}
	if ctx.Err() != nil {
		return "", false, ctx.Err()
	}
	if errors.Is(openErr, blobstore.ErrClosed) || errors.Is(openErr, blobstore.ErrIO) {
		return "", false, ErrStorage
	}
	inspection, inspectErr := s.files.Inspect(ctx, ref.Receipt.Identity)
	if inspectErr == nil && inspection.State == blobstore.Absent {
		return "missing", false, nil
	}
	return "corrupt", false, nil
}

// reconcileVerifyCommit proves a lost commit acknowledgement by matching the
// exact original generations, states and verification timestamp in a fresh
// read. Anything short of a full match stays unknown; never re-apply.
func (s *Service) reconcileVerifyCommit(ctx context.Context, keys, states []string, current map[string]object, now int64) error {
	rows, e := s.db.QueryContext(ctx, `SELECT `+objectColumns+`,o.verified_at`+objectJoin+` WHERE o.object_key=ANY($1::text[])`, keys)
	if e != nil {
		return ErrUnknown
	}
	defer rows.Close()
	matched := make(map[string]bool, len(keys))
	for rows.Next() {
		var o object
		r := &o.Receipt
		var verified *int64
		if e = rows.Scan(&o.SourceID, &r.Identity.ObjectKey, &r.Version, &r.ByteSize, &r.SHA256, &r.StorageRef, &o.State, &r.Identity.Generation, &o.RetentionOrderAt, &r.Identity.OwnerKey, &r.ReceiptKey, &r.StagingRef, &o.PublicationState, &verified); e != nil {
			return ErrUnknown
		}
		original, exists := current[r.Identity.ObjectKey]
		if exists && same(original.Reference, o.Reference) && verified != nil && *verified == now {
			for i, key := range keys {
				if key == r.Identity.ObjectKey && states[i] == o.State {
					matched[key] = true
				}
			}
		}
	}
	if rows.Err() != nil || len(matched) != len(keys) {
		return ErrUnknown
	}
	return nil
}
