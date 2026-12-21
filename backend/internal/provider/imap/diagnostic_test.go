package imap

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"testing"

	protocol "github.com/emersion/go-imap/v2"
)

// Characterization of diagnostic classification (Cycle 8), beyond the
// basic table in pool_test.go. Server/network text must never leak.

type timeoutNetError struct{}

func (timeoutNetError) Error() string   { return "i/o timeout with secret host" }
func (timeoutNetError) Timeout() bool   { return true }
func (timeoutNetError) Temporary() bool { return true }

func TestDiagnosticTransportClassification(t *testing.T) {
	cases := []struct {
		name  string
		stage string
		err   error
		kind  ErrorKind
	}{
		{"dns", "connect", &net.DNSError{Err: "no such host secret", Name: "imap.secret.example", IsNotFound: true}, KindDNS},
		{"net timeout", "fetch", timeoutNetError{}, KindTimeout},
		{"eof", "fetch", io.EOF, KindConnect},
		{"wrapped eof", "fetch", fmt.Errorf("read: %w", io.EOF), KindConnect},
		{"closed", "fetch", net.ErrClosed, KindConnect},
		{"wrapped canceled", "fetch", fmt.Errorf("op: %w", context.Canceled), KindCanceled},
		{"wrapped deadline", "fetch", fmt.Errorf("op: %w", context.DeadlineExceeded), KindTimeout},
		{"incomplete", "fetch", ErrIncomplete, KindProtocol},
		{"too large", "fetch", ErrTooLarge, KindProtocol},
		{"not found", "fetch", ErrNotFound, KindProtocol},
		{"missing uids", "fetch", &MissingError{UIDs: []uint32{9}}, KindProtocol},
		{"duplicate uid", "fetch", ErrDuplicateUID, KindProtocol},
		{"unknown stage", "examine", errors.New("boom"), KindCommand},
	}
	for _, tc := range cases {
		err := diagnostic(tc.stage, tc.err)
		var typed *Error
		if !errors.As(err, &typed) || typed.Kind != tc.kind || typed.Stage != tc.stage {
			t.Fatalf("%s: diagnostic = %v, want kind %s stage %s", tc.name, err, tc.kind, tc.stage)
		}
		if strings.Contains(err.Error(), "secret") {
			t.Fatalf("%s: diagnostic leaked underlying text: %q", tc.name, err.Error())
		}
	}
}

func TestDiagnosticCausePreservation(t *testing.T) {
	// Context and sentinel causes stay unwrappable; generic causes do not.
	if !errors.Is(diagnostic("fetch", context.Canceled), context.Canceled) {
		t.Fatal("canceled cause lost")
	}
	if !errors.Is(diagnostic("fetch", context.DeadlineExceeded), context.DeadlineExceeded) {
		t.Fatal("deadline cause lost")
	}
	if !errors.Is(diagnostic("fetch", ErrGenerationChanged), ErrGenerationChanged) {
		t.Fatal("generation-changed cause lost")
	}
	if !errors.Is(diagnostic("fetch", &MissingError{UIDs: []uint32{1}}), ErrNotFound) {
		t.Fatal("missing cause lost")
	}
	generic := diagnostic("fetch", errors.New("raw server secret"))
	var typed *Error
	if !errors.As(generic, &typed) || typed.Unwrap() != nil {
		t.Fatalf("generic diagnostic must not unwrap to raw cause: %v", generic)
	}
	// Canceled wins over the stage-based classification.
	err := diagnostic("login", context.Canceled)
	if !errors.As(err, &typed) || typed.Kind != KindCanceled {
		t.Fatalf("canceled at login = %v, want canceled not auth", err)
	}
}

func TestDiagnosticProtocolCodeAllowlist(t *testing.T) {
	known := &protocol.Error{Code: protocol.ResponseCodeAuthenticationFailed, Text: "bad password secret"}
	err := diagnostic("login", known)
	var typed *Error
	if !errors.As(err, &typed) {
		t.Fatalf("diagnostic = %v, want *Error", err)
	}
	if typed.Code != string(protocol.ResponseCodeAuthenticationFailed) {
		t.Fatalf("code = %q, want allowlisted protocol code", typed.Code)
	}
	if typed.Kind != KindAuth {
		t.Fatalf("kind = %s, want auth for login stage", typed.Kind)
	}
	if strings.Contains(err.Error(), "secret") {
		t.Fatalf("diagnostic leaked server text: %q", err.Error())
	}
	// Non-allowlisted response codes are dropped, not passed through.
	unknown := &protocol.Error{Code: protocol.ResponseCodeAlert, Text: "alert secret"}
	err = diagnostic("fetch", unknown)
	if !errors.As(err, &typed) || typed.Code != "" {
		t.Fatalf("unknown code diagnostic = %+v, want empty code", typed)
	}
	// Wrapped protocol errors still surface their allowlisted code.
	wrapped := fmt.Errorf("login failed: %w", &protocol.Error{Code: protocol.ResponseCodeLimit, Text: "slow down"})
	err = diagnostic("login", wrapped)
	if !errors.As(err, &typed) || typed.Code != string(protocol.ResponseCodeLimit) {
		t.Fatalf("wrapped protocol diagnostic = %+v", typed)
	}
}
