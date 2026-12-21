package intake

import (
	"context"
	"time"

	upstream "icloudspace/internal/provider/imap"
)

// discover resolves the scan window, discovers candidate UIDs, and trims the
// segment to the raw-byte target.
func (r *runState) discover(ctx context.Context) error {
	if err := r.resolveWindow(); err != nil {
		return err
	}
	page, err := r.lease.Discover(ctx, upstream.Discovery{UIDValidity: r.selected.UIDValidity, After: r.after, Through: r.upper, Limit: upstream.MaxCandidates})
	if err != nil {
		return err
	}
	r.page = page
	r.uids = page.UIDs[:min(len(page.UIDs), MaxSegment)]
	r.byUID = make(map[uint32]upstream.Metadata)
	if len(r.uids) > 0 {
		metadata, err := r.lease.Metadata(ctx, r.selected.UIDValidity, r.uids)
		if err != nil {
			return err
		}
		for _, m := range metadata {
			r.byUID[m.UID] = m
		}
	}
	r.uids = trimToByteBudget(r.uids, r.byUID, r.budget.MessageBytes)
	if err := validateInternalDates(r.uids, r.byUID); err != nil {
		return err
	}
	r.through = scannedThrough(r.page, r.uids)
	return nil
}

// trimToByteBudget keeps a prefix of uids whose raw sizes fit the segment
// target. A single large message may exceed the target; oversized
// metadata-only messages do not consume a raw-byte allowance.
func trimToByteBudget(uids []uint32, byUID map[uint32]upstream.Metadata, messageBytes int64) []uint32 {
	var rawBytes int64
	take := len(uids)
	for i, uid := range uids {
		m, ok := byUID[uid]
		if !ok || m.Size > messageBytes {
			continue
		}
		if rawBytes > 0 && m.Size > TargetBytes-rawBytes {
			take = i
			break
		}
		rawBytes += m.Size
	}
	return uids[:take]
}

func validateInternalDates(uids []uint32, byUID map[uint32]upstream.Metadata) error {
	for _, uid := range uids {
		if m, ok := byUID[uid]; ok {
			if _, err := requiredInstant(m.InternalDate); err != nil {
				return err
			}
		}
	}
	return nil
}

// scannedThrough is the frontier this segment covers: the page's scanned
// frontier, or just before the first UID trimmed from the segment.
func scannedThrough(page upstream.DiscoveryPage, uids []uint32) uint32 {
	if len(uids) < len(page.UIDs) {
		return page.UIDs[len(uids)] - 1
	}
	return page.ScannedThrough
}

// resolveWindow computes the (after, upper] scan window from the selected
// mailbox, any captured frontier, the cursor, and any backfill.
func (r *runState) resolveWindow() error {
	r.upper = r.selected.UIDNext - 1
	if err := r.applyCapturedUpper(); err != nil {
		return err
	}
	if err := r.applyObservedUpper(); err != nil {
		return err
	}
	r.after = r.initialAfter()
	if err := r.applyBackfill(); err != nil {
		return err
	}
	if r.after > r.upper {
		return ErrStale
	}
	return nil
}

func (r *runState) applyCapturedUpper() error {
	if r.input.CapturedUpper == 0 {
		return nil
	}
	if r.input.CapturedUpper > r.upper {
		return ErrStale
	}
	r.upper = r.input.CapturedUpper
	return nil
}

// applyObservedUpper reuses an unfinished cursor's observed frontier; a
// supplied captured frontier must agree with that continuation.
func (r *runState) applyObservedUpper() error {
	s := r.s
	if s.Backfill != nil || !s.Cursor.Exists || s.Cursor.UIDValidity != r.selected.UIDValidity || s.Cursor.Observed <= s.Cursor.Committed {
		return nil
	}
	if s.Cursor.Observed > r.selected.UIDNext-1 || r.input.CapturedUpper != 0 && r.input.CapturedUpper != s.Cursor.Observed {
		return ErrStale
	}
	r.upper = s.Cursor.Observed
	return nil
}

// initialAfter starts after the committed cursor, or at the recent window
// when there is no usable cursor for this UIDVALIDITY epoch.
func (r *runState) initialAfter() uint32 {
	if r.s.Cursor.Exists && r.s.Cursor.UIDValidity == r.selected.UIDValidity {
		return r.s.Cursor.Committed
	}
	if r.upper > RecentWindow {
		return r.upper - RecentWindow
	}
	return 0
}

func (r *runState) applyBackfill() error {
	b := r.s.Backfill
	if b == nil {
		return nil
	}
	if b.UIDValidity != r.selected.UIDValidity || b.Upper > r.upper || (b.State != "pending" && b.State != "scanning") {
		return ErrStale
	}
	r.after, r.upper = b.Committed, b.Upper
	return nil
}

// planBatch mints the batch identity, records frontier facts on the result,
// refreshes pending invalidations, and reports whether the run is a no-op
// (nothing new, nothing invalidated) that needs no batch at all.
func (r *runState) planBatch(ctx context.Context) (bool, error) {
	key, err := token()
	if err != nil {
		return false, err
	}
	r.key = key
	r.now = time.Now
	if r.p.Now != nil {
		r.now = r.p.Now
	}
	r.pl = plan{BatchKey: key, Snapshot: r.s, UIDValidity: r.selected.UIDValidity, Upper: r.upper, After: r.after, Through: r.through, UIDs: r.uids, CreatedAt: r.now().UnixNano()}
	r.result.BatchKey = key
	r.result.Through = r.through
	r.result.CapturedUpper = r.upper
	r.result.Complete = r.through == r.upper
	r.pl.Invalidations, err = refreshPending(ctx, r.lease, r.s, r.selected.UIDValidity)
	if err != nil {
		return false, err
	}
	if r.isNoop() {
		r.result.BatchKey = ""
		if len(r.s.Pending) > 0 {
			r.result.PendingAfter = r.s.Pending[len(r.s.Pending)-1].AddressID
		}
		return true, nil
	}
	return false, nil
}

func (r *runState) isNoop() bool {
	s := r.s
	return s.Backfill == nil && s.Cursor.Exists && s.Cursor.UIDValidity == r.selected.UIDValidity && r.through == s.Cursor.Committed && len(r.uids) == 0 && len(r.pl.Invalidations) == 0
}
