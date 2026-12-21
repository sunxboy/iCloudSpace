package intake

import (
	"context"
	"errors"
	"io"
	"time"

	"icloudspace/internal/content"
	upstream "icloudspace/internal/provider/imap"
)

// runState carries everything one Run accumulates across its phases. It is
// the deep module behind Pipeline.Run: deleting it would spread this state
// and the phase ordering back through every step of the scan.
type runState struct {
	p      *Pipeline
	input  InputSnapshot
	s      Snapshot
	budget content.Limits
	// headerBudget is budget with a floor of HeaderBytes: the bounded Headers
	// path must establish complete ownership even when the incoming budget is
	// smaller than a valid message's header.
	headerBudget content.Limits
	lease        ReadLease
	streamRaw    func(context.Context, uint32, []uint32, func(uint32, io.Reader) error) error
	selected     upstream.Snapshot
	after        uint32
	upper        uint32
	through      uint32
	page         upstream.DiscoveryPage
	uids         []uint32
	byUID        map[uint32]upstream.Metadata
	key          string
	now          func() time.Time
	pl           plan
	result       Result
	existing     map[uint32]draft
	directory    *content.Directory
	claims       map[uint32]claim
	headers      map[uint32]upstream.Header
	rawDrafts    map[uint32]draft
	cp           checkpoint
	// prepared/checkpointStarted bracket the abandon-on-error window: a
	// prepared batch that never reaches CommitBatch is abandoned; once the
	// checkpoint starts its outcome is resolved, never abandoned.
	prepared          bool
	checkpointStarted bool
}

// beginRun validates the input, fails closed on an unresolved pending batch,
// and acquires the read lease. The returned state is non-nil whenever a lease
// was acquired, even on error, so the caller can always release it.
func (p *Pipeline) beginRun(ctx context.Context, input InputSnapshot) (*runState, error) {
	r := &runState{p: p, input: input, s: input.Snapshot}
	if err := validateInput(p, input); err != nil {
		return r, err
	}
	r.budget = p.parseLimits()
	r.headerBudget = r.budget
	r.headerBudget.MessageBytes = max(r.budget.MessageBytes, r.budget.HeaderBytes)
	if err := p.Repository.CheckPending(ctx, input.Gate, r.s.Source.ID); err != nil {
		var pending *PendingError
		if errors.As(err, &pending) {
			r.result.BatchKey = pending.BatchKey
		}
		return r, err
	}
	lease, err := p.Acquire(ctx, input.Endpoint, upstream.Scope{SourceID: r.s.Source.ID, SourceGeneration: r.s.Source.Generation, CredentialGeneration: r.s.Source.CredentialGeneration}, r.s.Mailbox)
	if err != nil {
		return r, err
	}
	r.lease = lease
	if err := r.selectStreamRaw(); err != nil {
		return r, err
	}
	r.selected = lease.Snapshot()
	if r.selected.UIDValidity == 0 || r.selected.UIDNext == 0 {
		return r, ErrInvalid
	}
	return r, nil
}

// selectStreamRaw binds the raw-streaming port to this run's message budget.
// A legacy/fake read port cannot promise a larger literal budget than the
// upstream cap, so that combination is rejected before preparing a batch or
// creating any archive identity.
func (r *runState) selectStreamRaw() error {
	r.streamRaw = r.lease.StreamRawBatch
	bounded, ok := r.lease.(interface {
		StreamRawBatchWithLimit(context.Context, uint32, []uint32, int64, func(uint32, io.Reader) error) error
	})
	if ok {
		budget := r.budget.MessageBytes
		r.streamRaw = func(ctx context.Context, uidv uint32, uids []uint32, consume func(uint32, io.Reader) error) error {
			return bounded.StreamRawBatchWithLimit(ctx, uidv, uids, budget, consume)
		}
		return nil
	}
	if r.budget.MessageBytes > upstream.MaxMessageBytes {
		return ErrInvalid
	}
	return nil
}

// execute runs the post-acquisition phases in order. Any error after the
// batch is prepared and before the checkpoint starts abandons the batch
// under a short detached deadline.
func (r *runState) execute(ctx context.Context) (err error) {
	defer func() {
		if err != nil && r.prepared && !r.checkpointStarted {
			cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
			defer cancel()
			_ = r.p.Repository.AbandonBatch(cleanup, r.input.Gate, r.key)
		}
	}()
	if err = r.discover(ctx); err != nil {
		return err
	}
	done, err := r.planBatch(ctx)
	if err != nil || done {
		return err
	}
	if err = r.planClaims(ctx); err != nil {
		return err
	}
	if err = r.prepare(ctx); err != nil {
		return err
	}
	if err = r.fetchHeaders(ctx); err != nil {
		return err
	}
	if err = r.streamClaims(ctx); err != nil {
		return err
	}
	if err = r.assemble(); err != nil {
		return err
	}
	if err = r.publish(ctx); err != nil {
		return err
	}
	return r.commit(ctx)
}

func (r *runState) prepare(ctx context.Context) error {
	if err := r.p.Repository.PrepareBatch(ctx, r.input.Gate, r.pl); err != nil {
		return err
	}
	r.prepared = true
	return nil
}

// publish revalidates the selection, then publishes every staged receipt
// before the checkpoint may reference it.
func (r *runState) publish(ctx context.Context) error {
	if err := r.lease.ValidateSelection(ctx, r.selected.UIDValidity); err != nil {
		return err
	}
	for i := range r.cp.Messages {
		d := &r.cp.Messages[i]
		if d.Receipt != nil {
			if err := r.p.Files.Publish(ctx, *d.Receipt); err != nil {
				return err
			}
			d.PublishedAt = r.now().UnixNano()
		}
	}
	return nil
}

// commit starts the checkpoint (closing the abandon window) and stamps the
// run's frontier facts onto the result, whatever the commit outcome.
func (r *runState) commit(ctx context.Context) error {
	r.checkpointStarted = true
	result, err := r.p.Repository.CommitBatch(ctx, r.input.Gate, r.cp)
	r.result = result
	r.result.BatchKey = r.key
	r.result.Through = r.through
	r.result.CapturedUpper = r.upper
	r.result.Complete = r.through == r.upper
	if len(r.s.Pending) > 0 {
		r.result.PendingAfter = r.s.Pending[len(r.s.Pending)-1].AddressID
	}
	return err
}
