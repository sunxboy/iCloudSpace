package addressauth

import (
	"context"
	"database/sql"
	"errors"
)

// PendingBundle is an explicit read of an already-issued current tuple. It
// never supplements a key, acknowledges its delivery, enables an address or
// changes a provider operation. Superseded deliveries retain their original
// API key through Pending, but cannot borrow the current generation's bundle.
func (s *RevealScope) PendingBundle(ctx context.Context, source int64, delivery, owner string) (Bundle, error) {
	if s == nil || source < 1 || !validKey(delivery) || !validKey(owner) {
		return Bundle{}, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return Bundle{}, ErrInvalid
	}
	a := s.a
	tx, e := a.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if e != nil {
		return Bundle{}, storageError(ctx)
	}
	defer tx.Rollback()
	addressID, generation, encoded, e := pendingRevealRow(ctx, tx, source, delivery, owner)
	if e != nil {
		return Bundle{}, e
	}
	snapshot, e := readScope(ctx, tx, addressID, a.clock(), false)
	if e != nil {
		return Bundle{}, e
	}
	address, ok := currentPendingAddress(snapshot, source, generation)
	if !ok {
		return Bundle{}, ErrUnavailable
	}
	bundle, e := a.openPendingBundle(ctx, tx, address, addressID, generation, encoded)
	if e != nil {
		return Bundle{}, e
	}
	if tx.Commit() != nil {
		return Bundle{}, storageError(ctx)
	}
	return bundle, nil
}

// pendingRevealRow loads the already-issued pending delivery for this
// exact source/delivery/owner tuple. Absence is unavailable, never a
// reason to issue or supplement a key.
func pendingRevealRow(ctx context.Context, tx *sql.Tx, source int64, delivery, owner string) (addressID, generation int64, encoded []byte, err error) {
	e := tx.QueryRowContext(ctx, `SELECT address_id,auth_generation,secret_envelope FROM space.pending_reveals WHERE source_id=$1 AND delivery_key=$2 AND owner_key=$3`, source, delivery, owner).Scan(&addressID, &generation, &encoded)
	if errors.Is(e, sql.ErrNoRows) {
		return 0, 0, nil, ErrUnavailable
	}
	if e != nil {
		return 0, 0, nil, storageError(ctx)
	}
	return addressID, generation, encoded, nil
}

// currentPendingAddress fences the snapshot to the single current
// mailbox address of the pending tuple's source and generation.
func currentPendingAddress(snapshot scopeSnapshot, source, generation int64) (scopeAddress, bool) {
	if len(snapshot.Addresses) != 1 {
		return scopeAddress{}, false
	}
	address := snapshot.Addresses[0]
	if address.SourceID != source || address.Generation != generation || address.Deleted.Valid || !address.Mailbox {
		return scopeAddress{}, false
	}
	return address, true
}

// openPendingBundle opens the pending secret and the current bundle and
// requires them to carry the same API key: a superseded delivery cannot
// borrow the current generation's bundle.
func (a *Authority) openPendingBundle(ctx context.Context, tx *sql.Tx, address scopeAddress, addressID, generation int64, encoded []byte) (Bundle, error) {
	pending, e := OpenPending(a.box, Owner{InstallationID: a.installationID, AddressID: addressID, Generation: generation}, encoded)
	if e != nil {
		return Bundle{}, e
	}
	bundle, e := a.readBundleMaterial(ctx, tx, address)
	if e != nil {
		return Bundle{}, e
	}
	if !equalBytes([]byte(bundle.API.Key), []byte(pending.APIKey)) {
		return Bundle{}, ErrUnavailable
	}
	return bundle, nil
}
