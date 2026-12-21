package intake

import (
	"context"
	"strconv"

	"icloudspace/internal/blobstore"
	"icloudspace/internal/content"
	upstream "icloudspace/internal/provider/imap"
)

// planClaims loads existing drafts for the segment and claims an archive
// identity for every message that still needs its raw original fetched.
func (r *runState) planClaims(ctx context.Context) error {
	existing, err := r.p.Repository.loadExisting(ctx, r.s, r.selected.UIDValidity, r.uids)
	if err != nil {
		return err
	}
	r.existing = existing
	generation, err := r.p.Repository.nextGenerations(ctx, r.s.Source.ID, existingObjectKeys(r.uids, existing))
	if err != nil {
		return err
	}
	for _, uid := range r.uids {
		c, ok, err := r.claimFor(uid, generation)
		if err != nil {
			return err
		}
		if ok {
			r.pl.Claims = append(r.pl.Claims, c)
		}
	}
	return nil
}

// existingObjectKeys lists archive objects that exist but are not yet
// available, so their next generations can be allocated.
func existingObjectKeys(uids []uint32, existing map[uint32]draft) []string {
	var keys []string
	for _, uid := range uids {
		d := existing[uid]
		if d.ObjectKey != "" && d.ObjectState != "available" {
			keys = append(keys, d.ObjectKey)
		}
	}
	return keys
}

// claimFor decides whether one UID needs a raw fetch and, if so, under which
// archive identity. Already-available originals and settled over-budget
// drafts are not re-claimed; a re-claim must advance the object generation.
func (r *runState) claimFor(uid uint32, generation map[string]int64) (claim, bool, error) {
	m, ok := r.byUID[uid]
	if !ok || m.Size > r.budget.MessageBytes {
		return claim{}, false, nil
	}
	d := r.existing[uid]
	if d.ExistingID != 0 && (d.ObjectState == "available" || d.ObjectKey == "" && d.State == "over_budget") {
		return claim{}, false, nil
	}
	object := d.ObjectKey
	if object == "" {
		var err error
		object, err = token()
		if err != nil {
			return claim{}, false, err
		}
	}
	next := int64(1)
	if d.ObjectKey != "" {
		next = generation[object]
		if next <= d.ObjectGeneration {
			return claim{}, false, ErrStale
		}
	}
	return claim{UID: uid, Identity: blobstore.Identity{ObjectKey: object, OwnerKey: r.key, Generation: next}, PreviousGeneration: d.ObjectGeneration}, true, nil
}

// fetchHeaders builds the attribution directory and claim index, then fetches
// bounded headers for messages whose ownership evidence is not yet complete.
func (r *runState) fetchHeaders(ctx context.Context) error {
	r.directory = buildDirectory(r.s.Aliases)
	r.claims = make(map[uint32]claim, len(r.pl.Claims))
	for _, c := range r.pl.Claims {
		r.claims[c.UID] = c
	}
	r.headers = make(map[uint32]upstream.Header)
	headerUIDs := r.headerCandidates()
	if len(headerUIDs) == 0 {
		return nil
	}
	hs, err := r.lease.Headers(ctx, r.selected.UIDValidity, headerUIDs)
	if err != nil {
		return err
	}
	for _, h := range hs {
		r.headers[h.UID] = h
	}
	return nil
}

func buildDirectory(aliases []Alias) *content.Directory {
	directoryAliases := make([]content.Alias, 0, len(aliases))
	for _, a := range aliases {
		directoryAliases = append(directoryAliases, content.Alias{ID: strconv.FormatInt(a.ID, 10), Address: a.Email, Enabled: a.Enabled && !a.Deleted && a.Lifecycle == "confirmed"})
	}
	return content.NewDirectory(directoryAliases)
}

// headerCandidates are oversized new messages (header-only interpretation)
// and existing drafts with incomplete headers that are not being re-fetched.
func (r *runState) headerCandidates() []uint32 {
	var headerUIDs []uint32
	for _, uid := range r.uids {
		if m, ok := r.byUID[uid]; ok && (m.Size > r.budget.MessageBytes && r.existing[uid].ExistingID == 0 || r.existing[uid].ExistingID != 0 && !r.existing[uid].HeaderComplete && r.claims[uid].UID == 0) {
			headerUIDs = append(headerUIDs, uid)
		}
	}
	return headerUIDs
}
