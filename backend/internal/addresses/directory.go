package addresses

import (
	"context"
	"database/sql"
	"strings"
)

func expectedForward(src source) (string, error) {
	forward, err := NormalizeAddress(src.Forward)
	if err != nil {
		return NormalizeAddress(src.Namespace)
	}
	return forward, nil
}

func directoryForwardSet(directory Directory, selected string) (map[string]bool, error) {
	if len(directory.ForwardAddresses) == 0 {
		return nil, ErrDirectory
	}
	forwardSet := map[string]bool{}
	for _, v := range directory.ForwardAddresses {
		n, e := NormalizeAddress(v)
		if e != nil || forwardSet[n] {
			return nil, ErrDirectory
		}
		forwardSet[n] = true
	}
	if selected != "" && !forwardSet[selected] {
		return nil, ErrDirectory
	}
	return forwardSet, nil
}

func validateDirectoryEntries(entries []RemoteAddress, forwardSet map[string]bool) ([]RemoteAddress, error) {
	ids := map[string]bool{}
	emails := map[string]bool{}
	out := make([]RemoteAddress, len(entries))
	for i, r := range entries {
		var err error
		r.Address, err = NormalizeAddress(r.Address)
		if err != nil {
			return nil, ErrDirectory
		}
		r.Forward, err = NormalizeAddress(r.Forward)
		if err != nil || !forwardSet[r.Forward] || !text(r.ID, 512, true) || !text(r.Label, 512, false) || ids[r.ID] || emails[r.Address] {
			return nil, ErrDirectory
		}
		ids[r.ID] = true
		emails[r.Address] = true
		out[i] = r
	}
	return out, nil
}

// ValidateDirectory repeats the adapter's essential identity checks at the
// domain boundary. A zero value or an empty/malformed row is never evidence of
// remote absence. A genuinely complete empty array is valid evidence.
func ValidateDirectory(directory Directory, subject, forward string) (Directory, error) {
	if !directory.Complete || !text(directory.Subject, 128, true) || directory.Subject != subject || subject == "" || directory.Entries == nil {
		return Directory{}, ErrDirectory
	}
	if _, err := NormalizeAddress(forward); err != nil {
		return Directory{}, ErrDirectory
	}
	selected := ""
	var err error
	if directory.SelectedForward != "" {
		selected, err = NormalizeAddress(directory.SelectedForward)
		if err != nil {
			return Directory{}, ErrDirectory
		}
	}
	forwardSet, err := directoryForwardSet(directory, selected)
	if err != nil {
		return Directory{}, err
	}
	entries, err := validateDirectoryEntries(directory.Entries, forwardSet)
	if err != nil {
		return Directory{}, err
	}
	out := directory
	out.Entries = entries
	out.SelectedForward = selected
	return out, nil
}

// ReconcileDirectory imports only this source's forwarding destinations and
// archives real absence atomically. Archival updates metadata only: UID values,
// grants, bundles, pending delivery, messages and file references are retained.
func (s *Service) ReconcileDirectory(ctx context.Context, sourceID, revision int64, directory Directory, ownerKey, profile string) (Reconciliation, error) {
	if sourceID < 1 || revision < 1 || !text(ownerKey, 256, true) || (profile != "api_key_only" && profile != "mailbox") {
		return Reconciliation{}, &FieldError{"reconcile"}
	}
	ctx, release, err := s.enter(ctx, sourceID)
	if err != nil {
		return Reconciliation{}, err
	}
	defer release()
	issuance, err := s.beginIssue(ctx)
	if err != nil {
		return Reconciliation{}, err
	}
	defer issuance.Close()
	tx, err := s.begin(ctx)
	if err != nil {
		return Reconciliation{}, err
	}
	defer tx.Rollback()
	src, err := readSource(ctx, tx, sourceID)
	if err != nil {
		return Reconciliation{}, err
	}
	if src.Kind == "custom" {
		return Reconciliation{}, ErrIneligible
	}
	if src.Revision != revision {
		return Reconciliation{}, ErrConflict
	}
	forward, err := expectedForward(src)
	if err != nil {
		return Reconciliation{}, ErrDirectory
	}
	directory, err = ValidateDirectory(directory, src.Subject, forward)
	if err != nil {
		return Reconciliation{}, err
	}
	out, err := s.reconcile(ctx, tx, issuance.Stage, src, directory, ownerKey, profile)
	if err != nil {
		return Reconciliation{}, err
	}
	return out, commit(tx)
}

// lockSourceAddresses locks this source's existing rows in the same ID
// order as batch grouping.
func lockSourceAddresses(ctx context.Context, tx *sql.Tx, sourceID int64) error {
	locked, err := tx.QueryContext(ctx, `SELECT id FROM space.private_addresses WHERE source_id=$1 ORDER BY id FOR UPDATE`, sourceID)
	if err != nil {
		return err
	}
	for locked.Next() {
		var id int64
		if err = locked.Scan(&id); err != nil {
			locked.Close()
			return err
		}
	}
	err = locked.Err()
	locked.Close()
	return err
}

type reconcileState struct {
	out       Reconciliation
	seenID    map[string]bool
	seenEmail map[string]bool
	occupied  int64
	now       int64
	forward   string
}

// importDirectoryEntry handles a remote entry with no live local row. A
// directory refresh has no authority to undo a local purge, and an
// unknown creation already owns its exact candidate: neither may be
// issued a second bundle under a different label, group or owner.
func (s *Service) importDirectoryEntry(ctx context.Context, tx *sql.Tx, issue Issuer, src source, r RemoteAddress, ownerKey, profile string, state *reconcileState) error {
	var tombstone bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM space.private_addresses WHERE source_id=$1 AND normalized_email=$2 AND deleted_at IS NOT NULL)`, src.ID, r.Address).Scan(&tombstone); err != nil {
		return err
	}
	if tombstone {
		state.out.Conflicts++
		return nil
	}
	var pending bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM space.address_operations WHERE source_id=$1 AND kind='create' AND candidate_email=$2 AND state NOT IN ('confirmed','failed'))`, src.ID, r.Address).Scan(&pending); err != nil {
		return err
	}
	if pending {
		state.out.Pending++
		return nil
	}
	enabled := r.Active && (s.LocalAppleCapacity == 0 || state.occupied < s.LocalAppleCapacity)
	if _, err := s.insert(ctx, tx, issue, src, CreateInput{Address: r.Address, Label: strings.TrimSpace(r.Label), Enabled: enabled, CredentialProfile: profile, OwnerKey: ownerKey}, "apple", &r); err != nil {
		return err
	}
	state.out.Imported++
	if enabled {
		state.occupied++
	}
	return nil
}

func (s *Service) reconcileEntry(ctx context.Context, tx *sql.Tx, issue Issuer, src source, r RemoteAddress, ownerKey, profile string, state *reconcileState) error {
	state.seenID[r.ID] = true
	state.seenEmail[r.Address] = true
	if r.Active {
		state.out.Active++
	} else {
		state.out.Inactive++
	}
	if r.Forward != state.forward {
		state.out.SkippedForward++
		return nil
	}
	a, err := scan(tx.QueryRowContext(ctx, `SELECT `+columns+` FROM space.private_addresses a WHERE a.normalized_email=$1 AND a.deleted_at IS NULL`, r.Address))
	if err == ErrNotFound {
		return s.importDirectoryEntry(ctx, tx, issue, src, r, ownerKey, profile, state)
	}
	if err != nil {
		return err
	}
	if a.SourceID != src.ID || a.Kind != "apple" || a.DeletedAt != nil || a.ProviderID != nil && *a.ProviderID != r.ID || a.ProviderOwner != nil && *a.ProviderOwner != src.Subject {
		state.out.Conflicts++
		return nil
	}
	// Reappearance removes the archival notice but never restores enabled.
	rediscovered := a.Lifecycle == "archived"
	if _, err = tx.ExecContext(ctx, `UPDATE space.private_addresses SET provider_address_id=$2,provider_owner=$3,provider_active=$4,forwarding_email=$5,lifecycle=CASE WHEN lifecycle='archived' THEN 'confirmed' ELSE lifecycle END,archived_at=NULL,archive_reason=NULL,enabled=CASE WHEN lifecycle='archived' THEN false ELSE enabled END,revision=revision+1,updated_at=greatest(updated_at+1,$6) WHERE id=$1`, a.ID, r.ID, src.Subject, r.Active, r.Forward, state.now); err != nil {
		return err
	}
	state.out.Existing++
	if rediscovered {
		state.out.Rediscovered++
	}
	return nil
}

// archiveMissingAddresses archives local apple addresses absent from the
// complete directory. Metadata only; retained history stays readable.
func archiveMissingAddresses(ctx context.Context, tx *sql.Tx, src source, state *reconcileState) error {
	rows, err := tx.QueryContext(ctx, metadataQuery(` FROM space.private_addresses a WHERE a.source_id=$1 AND a.kind='apple' AND a.lifecycle NOT IN ('pending','deletion_pending') AND a.deleted_at IS NULL`), src.ID)
	if err != nil {
		return err
	}
	missing := []int64{}
	for rows.Next() {
		a, e := scan(rows)
		if e != nil {
			rows.Close()
			return e
		}
		present := state.seenEmail[strings.ToLower(a.Address)]
		if a.ProviderID != nil {
			present = present || state.seenID[*a.ProviderID]
		}
		if !present && a.Lifecycle != "archived" {
			missing = append(missing, a.ID)
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	for _, id := range missing {
		if _, err = tx.ExecContext(ctx, `UPDATE space.private_addresses SET lifecycle='archived',enabled=false,archived_at=coalesce(archived_at,$2),archive_reason='remote_missing',provider_active=false,revision=revision+1,updated_at=greatest(updated_at+1,$2) WHERE id=$1`, id, state.now); err != nil {
			return err
		}
		state.out.Archived++
	}
	return nil
}

func (s *Service) reconcile(ctx context.Context, tx *sql.Tx, issue Issuer, src source, directory Directory, ownerKey, profile string) (Reconciliation, error) {
	forward, err := expectedForward(src)
	if err != nil {
		return Reconciliation{}, ErrDirectory
	}
	state := &reconcileState{
		seenID: map[string]bool{}, seenEmail: map[string]bool{},
		now: s.clock(), forward: forward,
	}
	if err = lockSourceAddresses(ctx, tx, src.ID); err != nil {
		return Reconciliation{}, err
	}
	state.occupied, err = occupiedCapacity(ctx, tx, src.ID, "")
	if err != nil {
		return Reconciliation{}, err
	}
	for _, r := range directory.Entries {
		if err = s.reconcileEntry(ctx, tx, issue, src, r, ownerKey, profile, state); err != nil {
			return Reconciliation{}, err
		}
	}
	if err = archiveMissingAddresses(ctx, tx, src, state); err != nil {
		return Reconciliation{}, err
	}
	return state.out, nil
}
