package adminauth

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"errors"
)

// localOperatorAuthority is the operator row fenced FOR SHARE on the
// caller's transaction.
type localOperatorAuthority struct {
	epoch   int64
	enabled bool
}

// localSessionAuthority is the session row fenced FOR SHARE on the
// caller's transaction.
type localSessionAuthority struct {
	owner    int64
	epoch    int64
	expires  int64
	revoked  sql.NullInt64
	csrfHash []byte
}

// VerifyLocalMutationTx checks the current browser authority on the caller's
// transaction after its business gates. It never borrows a second connection,
// commits, changes a password, or revokes a session.
func (s *Service) VerifyLocalMutationTx(ctx context.Context, tx *sql.Tx, rawSession, rawCSRF string, expectedOperatorID int64) error {
	if s == nil || tx == nil || expectedOperatorID < 1 || !validOpaqueInput(rawSession) || !validOpaqueInput(rawCSRF) {
		return ErrUnauthenticated
	}
	operator, err := loadLocalOperatorAuthority(ctx, tx, expectedOperatorID)
	if err != nil {
		return err
	}
	session, err := loadLocalSessionAuthority(ctx, tx, rawSession)
	if err != nil {
		return err
	}
	var now int64
	if err := tx.QueryRowContext(ctx, `SELECT space.clock_ns()`).Scan(&now); err != nil {
		return err
	}
	if !localAuthorityCurrent(operator, session, expectedOperatorID, rawCSRF, now) {
		return ErrUnauthenticated
	}
	return ctx.Err()
}

func loadLocalOperatorAuthority(ctx context.Context, tx *sql.Tx, expectedOperatorID int64) (localOperatorAuthority, error) {
	var operator localOperatorAuthority
	err := tx.QueryRowContext(ctx, `SELECT session_epoch,enabled FROM space.operators WHERE id=$1 FOR SHARE`, expectedOperatorID).Scan(&operator.epoch, &operator.enabled)
	if errors.Is(err, sql.ErrNoRows) {
		return localOperatorAuthority{}, ErrUnauthenticated
	}
	if err != nil {
		return localOperatorAuthority{}, err
	}
	return operator, nil
}

func loadLocalSessionAuthority(ctx context.Context, tx *sql.Tx, rawSession string) (localSessionAuthority, error) {
	var session localSessionAuthority
	err := tx.QueryRowContext(ctx, `SELECT operator_id,session_epoch,expires_at,revoked_at,csrf_hash FROM space.operator_sessions WHERE session_hash=$1 AND hash_version=$2 FOR SHARE`, tokenHash(rawSession), SessionHashVersion).Scan(&session.owner, &session.epoch, &session.expires, &session.revoked, &session.csrfHash)
	if errors.Is(err, sql.ErrNoRows) {
		return localSessionAuthority{}, ErrUnauthenticated
	}
	if err != nil {
		return localSessionAuthority{}, err
	}
	return session, nil
}

// localAuthorityCurrent is the final authority fence: the operator is
// enabled, the session belongs to them at the current epoch, is neither
// revoked nor expired, and the CSRF token matches in constant time.
func localAuthorityCurrent(operator localOperatorAuthority, session localSessionAuthority, expectedOperatorID int64, rawCSRF string, now int64) bool {
	return operator.enabled &&
		session.owner == expectedOperatorID &&
		operator.epoch == session.epoch &&
		!session.revoked.Valid &&
		session.expires > now &&
		subtle.ConstantTimeCompare(session.csrfHash, tokenHash(rawCSRF)) == 1
}
