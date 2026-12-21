package intake

import (
	"context"
	"sync/atomic"
	"time"

	"icloudspace/internal/blobstore"
	"icloudspace/internal/content"
	upstream "icloudspace/internal/provider/imap"
	"icloudspace/internal/sourceguard"
)

type Pipeline struct {
	Registry   *sourceguard.Registry
	Repository *Repository
	Files      *blobstore.Store
	Acquire    Acquire
	Now        func() time.Time
	budgets    atomic.Pointer[content.Limits]
}

const (
	DefaultIncomingMessageBytes int64 = 100 << 20
	DefaultBodyBytes            int64 = 512 << 10
)

// ConfigureLimits supplies use-case budgets, independently of historical raw
// reads. A Run captures one immutable pair, including if configuration changes
// while that run is streaming. The composition root normally calls this once.
func (p *Pipeline) ConfigureLimits(incomingMessageBytes, bodyBytes int64) error {
	if p == nil || incomingMessageBytes <= 0 || bodyBytes <= 0 {
		return ErrInvalid
	}
	budget := limits()
	budget.MessageBytes, budget.BodyBytes = incomingMessageBytes, bodyBytes
	p.budgets.Store(&budget)
	return nil
}

func (p *Pipeline) parseLimits() content.Limits {
	if p != nil {
		if budget := p.budgets.Load(); budget != nil {
			return *budget
		}
	}
	return limits()
}

func New(registry *sourceguard.Registry, repository *Repository, files *blobstore.Store, pool *upstream.Pool) *Pipeline {
	return &Pipeline{Registry: registry, Repository: repository, Files: files, Now: time.Now,
		Acquire: func(ctx context.Context, e upstream.Endpoint, s upstream.Scope, m string) (ReadLease, error) {
			return pool.Acquire(ctx, e, s, m)
		}}
}

func limits() content.Limits {
	return content.Limits{MessageBytes: DefaultIncomingMessageBytes, HeaderBytes: upstream.MaxHeaderBytes, BodyBytes: DefaultBodyBytes,
		AttachmentBytes: 10 << 20, Parts: 128, Depth: 16, Addresses: 256, Attachments: 32}
}

// Run executes one bounded scan as a sequence of phases over a runState
// (see run.go): begin (validate, pending check, acquire), discover and plan,
// claim, prepare, fetch headers, stream raw originals, assemble drafts,
// publish receipts, and commit the checkpoint. Phase order and error
// behaviour are the contract; each phase owns one step of it.
func (p *Pipeline) Run(ctx context.Context, input InputSnapshot) (Result, error) {
	r, err := p.beginRun(ctx, input)
	if r != nil && r.lease != nil {
		defer r.lease.Release()
	}
	if err != nil {
		return r.result, err
	}
	err = r.execute(ctx)
	return r.result, err
}

func validateInput(p *Pipeline, input InputSnapshot) error {
	s := input.Snapshot
	if p == nil || p.Registry == nil || p.Repository == nil || p.Files == nil || p.Acquire == nil || !input.Gate.ValidFor(p.Registry, s.Source.ID) || !s.Source.Enabled || s.Mailbox == "" || len(s.Pending) > MaxSegment {
		return ErrInvalid
	}
	if input.Endpoint.Host != s.Source.Host || input.Endpoint.Port != s.Source.Port || input.Endpoint.Username != s.Source.Username {
		return ErrInvalid
	}
	return nil
}
