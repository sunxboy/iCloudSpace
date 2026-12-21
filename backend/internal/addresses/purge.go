package addresses

import (
	"context"
	"database/sql"
)

// purgeReplay validates the input and returns a previously recorded
// purge operation for the same request key, if one exists. handled is
// false only when no prior operation exists and the purge must proceed.
func (s *Service) purgeReplay(ctx context.Context, in HMEDeleteInput) (op Operation, handled bool, err error) {
	if in.AddressID < 1 || in.ExpectedRevision < 1 || !operationKey(in.RequestKey) || !text(in.OwnerKey, 256, true) {
		return Operation{}, true, &FieldError{"archive_purge"}
	}
	existing, r, e := s.operation(ctx, in.RequestKey, "purge", in.OwnerKey)
	if e == nil {
		if r.AddressID != in.AddressID || r.AddressRevision != in.ExpectedRevision || r.ConfirmAddress != in.ConfirmAddress {
			return Operation{}, true, ErrConflict
		}
		return existing, true, nil
	}
	if e != ErrNotFound {
		return Operation{}, true, e
	}
	return Operation{}, false, nil
}

// confirmPurge tombstones the address and confirms the claimed purge
// operation in the caller's transaction, then commits it.
func (s *Service) confirmPurge(ctx context.Context, tx *sql.Tx, op Operation, addressID int64) (Operation, error) {
	if err := s.tombstone(ctx, tx, addressID); err != nil {
		return op, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE space.address_operations SET state='confirmed',updated_at=greatest(updated_at+1,$2) WHERE operation_key=$1`, op.Key, s.clock()); err != nil {
		return op, err
	}
	if err := commit(tx); err != nil {
		return op, err
	}
	op.State = "confirmed"
	return op, nil
}

// PurgeArchived is an explicit local retirement of an archived identity. It
// revokes access and hides the address while preserving domain high-water,
// unknown submissions, unacknowledged deliveries and history ownership. Shared
// content reclamation belongs to the archive owner, never this address command.
func (s *Service) PurgeArchived(ctx context.Context, in HMEDeleteInput) (Operation, error) {
	if existing, handled, err := s.purgeReplay(ctx, in); handled {
		return existing, err
	}
	a, err := s.Get(ctx, in.AddressID)
	if err != nil {
		return Operation{}, err
	}
	ctx, release, err := s.enter(ctx, a.SourceID)
	if err != nil {
		return Operation{}, err
	}
	defer release()
	tx, err := s.begin(ctx)
	if err != nil {
		return Operation{}, err
	}
	defer tx.Rollback()
	src, err := readSource(ctx, tx, a.SourceID)
	if err != nil {
		return Operation{}, err
	}
	a, err = scan(tx.QueryRowContext(ctx, `SELECT `+columns+` FROM space.private_addresses a WHERE a.id=$1 AND a.deleted_at IS NULL FOR UPDATE`, in.AddressID))
	if err != nil {
		return Operation{}, err
	}
	if a.Revision != in.ExpectedRevision || a.Address != in.ConfirmAddress {
		return Operation{}, ErrConflict
	}
	if a.Lifecycle != "archived" {
		return Operation{}, ErrIneligible
	}
	r := operationRequest{Version: 1, SourceRevision: src.Revision, PrincipalRevision: src.PrincipalRevision, SourceGeneration: src.Generation, AddressID: a.ID, AddressRevision: a.Revision, ConfirmAddress: a.Address}
	op, fresh, err := s.claim(ctx, tx, src, in.RequestKey, "purge", in.OwnerKey, &a.ID, r)
	if err != nil {
		return Operation{}, err
	}
	if !fresh {
		return op, nil
	}
	return s.confirmPurge(ctx, tx, op, a.ID)
}
func (s *Service) QueryPurge(ctx context.Context, addressID int64, key, owner string) (Operation, error) {
	if addressID < 1 || !operationKey(key) || !text(owner, 256, true) {
		return Operation{}, &FieldError{"archive_purge_query"}
	}
	op, _, err := s.operation(ctx, key, "purge", owner)
	if err != nil {
		return op, err
	}
	if op.AddressID == nil || *op.AddressID != addressID {
		return Operation{}, ErrConflict
	}
	return op, nil
}
