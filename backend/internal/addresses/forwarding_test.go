package addresses

// Characterization tests for the forwarding preflight, written before the
// Cycle 8 helper extraction. Hermetic: a fake Provider, and a denied local
// mutation check makes Service.begin fail before any DB access, so paths
// that would proceed to persistence stop at that sentinel instead.

import (
	"context"
	"errors"
	"testing"

	"icloudspace/internal/sourceguard"
)

var errMutationDenied = errors.New("test: local mutation denied")

func deniedMutationCtx() context.Context {
	return sourceguard.WithLocalMutationCheck(context.Background(), func(context.Context) error {
		return errMutationDenied
	})
}

type forwardingFakeProvider struct {
	directory Directory
	err       error
}

func (p *forwardingFakeProvider) Directory(context.Context) (Directory, error) {
	return p.directory, p.err
}
func (p *forwardingFakeProvider) Generate(context.Context) (Candidate, error) {
	return Candidate{}, ErrProvider
}
func (p *forwardingFakeProvider) Reserve(context.Context, Candidate, string, string) error {
	return ErrProvider
}
func (p *forwardingFakeProvider) Deactivate(context.Context, string) error { return ErrProvider }
func (p *forwardingFakeProvider) Delete(context.Context, string) error     { return ErrProvider }

type forwardingFakeInitializer struct {
	forwardingFakeProvider
	initialized []string
}

func (p *forwardingFakeInitializer) InitializeForwarding(_ context.Context, forward string) error {
	p.initialized = append(p.initialized, forward)
	return nil
}

func forwardingSource() source {
	return source{ID: 1, Forward: "dest@example.com", Namespace: "ns@example.com",
		Subject: "subject-1", Enabled: true, Revision: 1, PrincipalRevision: 1, Generation: 1}
}

func forwardingDirectory(selected string, forwards []string, entries []RemoteAddress) Directory {
	if entries == nil {
		entries = []RemoteAddress{}
	}
	return Directory{Complete: true, Subject: "subject-1", SelectedForward: selected,
		ForwardAddresses: forwards, Entries: entries}
}

func TestCreationPreflightRejectsBeforePersistence(t *testing.T) {
	providerErr := errors.New("provider down")
	entry := RemoteAddress{ID: "r1", Address: "alias@example.com", Forward: "dest@example.com", Active: true}
	cases := []struct {
		name     string
		provider Provider
		want     error
	}{
		{"provider directory error", &forwardingFakeProvider{err: providerErr}, providerErr},
		{"incomplete directory", &forwardingFakeProvider{directory: Directory{Subject: "subject-1"}}, ErrDirectory},
		{"other forward selected", &forwardingFakeProvider{directory: forwardingDirectory(
			"other@example.com", []string{"other@example.com", "dest@example.com"}, nil)}, ErrDirectory},
		{"remote alias exists", &forwardingFakeProvider{directory: forwardingDirectory(
			"", []string{"dest@example.com"}, []RemoteAddress{entry})}, ErrDirectory},
		{"expected not offered, no initializer", &forwardingFakeProvider{directory: forwardingDirectory(
			"", []string{"other@example.com"}, nil)}, ErrDirectory},
		{"expected not offered, with initializer", &forwardingFakeInitializer{forwardingFakeProvider: forwardingFakeProvider{
			directory: forwardingDirectory("", []string{"other@example.com"}, nil)}}, ErrDirectory},
		{"expected offered but no initializer", &forwardingFakeProvider{directory: forwardingDirectory(
			"", []string{"other@example.com", "dest@example.com"}, nil)}, ErrDirectory},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := &Service{}
			op := Operation{State: "reserved"}
			err := s.creationPreflight(deniedMutationCtx(), &op, forwardingSource(), tc.provider)
			if !errors.Is(err, tc.want) {
				t.Fatalf("creationPreflight err = %v, want %v", err, tc.want)
			}
			if init, ok := tc.provider.(*forwardingFakeInitializer); ok && len(init.initialized) != 0 {
				t.Fatalf("initializer called with %v on a rejected preflight", init.initialized)
			}
		})
	}
}

// Paths that pass the directory checks next verify the source is current in
// persistence; the denied mutation check stands in for that boundary.
func TestCreationPreflightProceedsToSourceCheck(t *testing.T) {
	cases := []struct {
		name     string
		provider Provider
	}{
		{"expected already selected", &forwardingFakeProvider{directory: forwardingDirectory(
			"dest@example.com", []string{"dest@example.com"}, nil)}},
		{"expected offered, initializer present", &forwardingFakeInitializer{forwardingFakeProvider: forwardingFakeProvider{
			directory: forwardingDirectory("", []string{"other@example.com", "DEST@example.com"}, nil)}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := &Service{}
			op := Operation{State: "reserved"}
			err := s.creationPreflight(deniedMutationCtx(), &op, forwardingSource(), tc.provider)
			if !errors.Is(err, errMutationDenied) {
				t.Fatalf("creationPreflight err = %v, want persistence boundary %v", err, errMutationDenied)
			}
			if init, ok := tc.provider.(*forwardingFakeInitializer); ok && len(init.initialized) != 0 {
				t.Fatalf("initializer called before source check: %v", init.initialized)
			}
		})
	}
}

type forwardingFakeCreationOp struct {
	forwardingFakeProvider
	closed bool
}

func (o *forwardingFakeCreationOp) Close() error { o.closed = true; return nil }

type forwardingFakeOpener struct {
	forwardingFakeProvider
	op  CreationOperation
	err error
}

func (o *forwardingFakeOpener) OpenCreation(context.Context) (CreationOperation, error) {
	return o.op, o.err
}

func TestOpenCreation(t *testing.T) {
	plain := &forwardingFakeProvider{}
	got, closeFn, err := openCreation(context.Background(), plain)
	if err != nil || got != Provider(plain) || closeFn() != nil {
		t.Fatalf("plain openCreation = %v, %v", got, err)
	}
	op := &forwardingFakeCreationOp{}
	got, closeFn, err = openCreation(context.Background(), &forwardingFakeOpener{op: op})
	if err != nil || got != Provider(op) {
		t.Fatalf("opener openCreation = %v, %v", got, err)
	}
	if err := closeFn(); err != nil || !op.closed {
		t.Fatalf("close = %v closed=%v", err, op.closed)
	}
	openErr := errors.New("open failed")
	if _, _, err := openCreation(context.Background(), &forwardingFakeOpener{err: openErr}); !errors.Is(err, openErr) {
		t.Fatalf("opener error = %v", err)
	}
	if _, _, err := openCreation(context.Background(), &forwardingFakeOpener{}); !errors.Is(err, ErrProvider) {
		t.Fatalf("nil operation err = %v, want ErrProvider", err)
	}
}

func TestFailedPreflight(t *testing.T) {
	s := &Service{}
	cause := errors.New("boom")
	// Non-reserved or already-unknown operations are returned untouched.
	for _, op := range []Operation{
		{State: "failed"},
		{State: "reserved", ErrorCode: forwardingUnknown},
	} {
		got, err := s.failedPreflight(deniedMutationCtx(), op, cause)
		if got != op || !errors.Is(err, cause) || errors.Is(err, errMutationDenied) {
			t.Fatalf("failedPreflight(%+v) = %+v, %v", op, got, err)
		}
	}
	// A reserved operation tries to record the failure; the persistence
	// boundary error is joined with the original cause.
	got, err := s.failedPreflight(deniedMutationCtx(), Operation{State: "reserved"}, cause)
	if got.State != "reserved" || !errors.Is(err, cause) || !errors.Is(err, errMutationDenied) {
		t.Fatalf("failedPreflight reserved = %+v, %v", got, err)
	}
}
