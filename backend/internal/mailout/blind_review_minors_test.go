package mailout

// Characterization fences for the open blind-review minors in send.go:
// bootstrapBlock/bootstrapOutcome decisions, descriptorValid identity
// checks, and the deferred release order (upload/wait cancels, provider
// operation close, source gate) which must stay LIFO.

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"testing"

	"icloudspace/internal/content"
)

func outcomePtr(o Outcome) *Outcome { return &o }

func TestBootstrapBlockDecisions(t *testing.T) {
	cases := []struct {
		name     string
		selected contextRow
		wantCode string
		blocked  bool
	}{
		{"fresh reserved may bootstrap",
			contextRow{Evidence: Evidence{State: "reserved"}}, "", false},
		{"reserved query-only is historical unknown",
			contextRow{Evidence: Evidence{State: "reserved", QueryOnly: true}},
			"historical_context_unknown", true},
		{"non-reserved pending",
			contextRow{Evidence: Evidence{State: "preparing"}},
			"reference_pending", true},
		{"append unknown is historical",
			contextRow{Evidence: Evidence{State: "preparing", AppendOutcome: outcomePtr(Unknown)}},
			"historical_context_unknown", true},
		{"seed unknown is historical",
			contextRow{Evidence: Evidence{State: "preparing", SeedOutcome: outcomePtr(Unknown)}},
			"historical_context_unknown", true},
		{"settled outcomes are merely pending",
			contextRow{Evidence: Evidence{State: "preparing",
				AppendOutcome: outcomePtr(Accepted), SeedOutcome: outcomePtr(Rejected)}},
			"reference_pending", true},
		{"query-only any state is historical",
			contextRow{Evidence: Evidence{State: "failed", QueryOnly: true}},
			"historical_context_unknown", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			code, blocked := bootstrapBlock(tc.selected)
			if code != tc.wantCode || blocked != tc.blocked {
				t.Fatalf("bootstrapBlock = %q,%v want %q,%v",
					code, blocked, tc.wantCode, tc.blocked)
			}
		})
	}
}

func TestBootstrapOutcomeDecisions(t *testing.T) {
	cases := []struct {
		name     string
		selected contextRow
		wantCode string
		blocked  bool
	}{
		{"failed is rejected",
			contextRow{Evidence: Evidence{State: "failed", SeedOutcome: outcomePtr(Accepted)}},
			"bootstrap_rejected", true},
		{"no seed outcome is unknown",
			contextRow{Evidence: Evidence{State: "reserved"}},
			"bootstrap_unknown", true},
		{"seed outcome present proceeds",
			contextRow{Evidence: Evidence{State: "reserved", SeedOutcome: outcomePtr(Accepted)}},
			"", false},
		{"seed unknown still proceeds to wait",
			contextRow{Evidence: Evidence{State: "reserved", SeedOutcome: outcomePtr(Unknown)}},
			"", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			code, blocked := bootstrapOutcome(tc.selected)
			if code != tc.wantCode || blocked != tc.blocked {
				t.Fatalf("bootstrapOutcome = %q,%v want %q,%v",
					code, blocked, tc.wantCode, tc.blocked)
			}
		})
	}
}

func TestDescriptorValidIdentityChecks(t *testing.T) {
	file := content.DraftAttachment{Filename: "a.png", MediaType: "image/png",
		Bytes: []byte("png-bytes")}
	expected := sha256.Sum256(file.Bytes)
	valid := Uploaded{ID: "upload-1", Filename: "a.png", MediaType: "image/png",
		ByteSize: int64(len(file.Bytes)), SHA256: expected}
	measured := func(size int64) *measuredReader { return &measuredReader{size: size} }
	full := int64(len(file.Bytes))

	if !descriptorValid(valid, file, measured(full), expected[:], expected, map[string]bool{}) {
		t.Fatal("valid descriptor rejected")
	}
	// Media type parameters and case do not change identity.
	mediaVariant := valid
	mediaVariant.MediaType = "IMAGE/PNG; name=a.png"
	if !descriptorValid(mediaVariant, file, measured(full), expected[:], expected, map[string]bool{}) {
		t.Fatal("media parameter/case variant rejected")
	}

	otherHash := sha256.Sum256([]byte("other"))
	cases := []struct {
		name     string
		uploaded Uploaded
		size     int64
		actual   []byte
		ids      map[string]bool
	}{
		{"short measured stream", valid, full - 1, expected[:], nil},
		{"long measured stream", valid, full + 1, expected[:], nil},
		{"measured hash mismatch", valid, full, otherHash[:], nil},
		{"descriptor size mismatch", func() Uploaded { u := valid; u.ByteSize++; return u }(),
			full, expected[:], nil},
		{"descriptor hash mismatch", func() Uploaded { u := valid; u.SHA256 = otherHash; return u }(),
			full, expected[:], nil},
		{"filename mismatch", func() Uploaded { u := valid; u.Filename = "b.png"; return u }(),
			full, expected[:], nil},
		{"media mismatch", func() Uploaded { u := valid; u.MediaType = "image/jpeg"; return u }(),
			full, expected[:], nil},
		{"media malformed", func() Uploaded { u := valid; u.MediaType = "not a media type"; return u }(),
			full, expected[:], nil},
		{"empty upload id", func() Uploaded { u := valid; u.ID = ""; return u }(),
			full, expected[:], nil},
		{"control upload id", func() Uploaded { u := valid; u.ID = "up\x00load"; return u }(),
			full, expected[:], nil},
		{"duplicate upload id", valid, full, expected[:], map[string]bool{"upload-1": true}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ids := tc.ids
			if ids == nil {
				ids = map[string]bool{}
			}
			if descriptorValid(tc.uploaded, file, measured(tc.size), tc.actual, expected, ids) {
				t.Fatalf("descriptorValid accepted %s", tc.name)
			}
		})
	}
}

type releaseFakeOperation struct {
	order    *[]string
	closes   int
	closeErr error
}

func (o *releaseFakeOperation) ValidateRoute(context.Context, string) (Route, error) {
	return Route{}, nil
}
func (o *releaseFakeOperation) ResolveRoute(context.Context, Route, Reference) (RouteReceipt, error) {
	return RouteReceipt{}, nil
}
func (o *releaseFakeOperation) ReadReference(context.Context, Route, Evidence) (Reference, bool, error) {
	return Reference{}, false, nil
}
func (o *releaseFakeOperation) FindCandidate(context.Context, Route, Evidence) (Candidate, bool, error) {
	return Candidate{}, false, nil
}
func (o *releaseFakeOperation) AppendDraft(context.Context, Route, BootstrapPlan) (AppendReceipt, error) {
	return AppendReceipt{}, nil
}
func (o *releaseFakeOperation) SubmitSeed(context.Context, Route, Candidate, BootstrapPlan) (RPCReceipt, error) {
	return RPCReceipt{}, nil
}
func (o *releaseFakeOperation) Upload(context.Context, Route, Reference, Upload) (Uploaded, error) {
	return Uploaded{}, nil
}
func (o *releaseFakeOperation) Submit(context.Context, Submission) (RPCReceipt, error) {
	return RPCReceipt{}, nil
}
func (o *releaseFakeOperation) Close() error {
	o.closes++
	*o.order = append(*o.order, "operation")
	return o.closeErr
}

func TestSendReleaseOrderIsLIFO(t *testing.T) {
	var order []string
	record := func(name string) func() {
		return func() { order = append(order, name) }
	}
	op := &releaseFakeOperation{order: &order}
	st := &sendState{
		op:           op,
		uploadCancel: record("upload-cancel"),
		waitCancel:   record("wait-cancel"),
		closeGate:    record("gate"),
	}
	st.release()
	want := "[upload-cancel wait-cancel operation gate]"
	if fmt.Sprint(order) != want {
		t.Fatalf("release order = %v, want %s", order, want)
	}
	// The provider operation closes exactly once even if release runs
	// again (done() may already have closed it).
	st.release()
	if op.closes != 1 {
		t.Fatalf("operation closes = %d, want 1", op.closes)
	}
}

func TestSendReleaseToleratesUnacquiredResources(t *testing.T) {
	(&sendState{}).release() // nothing acquired yet: must not panic

	var order []string
	op := &releaseFakeOperation{order: &order, closeErr: errors.New("persist failed")}
	st := &sendState{op: op, closeGate: func() { order = append(order, "gate") }}
	st.release() // close error is swallowed by release; gate still released
	if fmt.Sprint(order) != "[operation gate]" {
		t.Fatalf("release order = %v, want [operation gate]", order)
	}
}
