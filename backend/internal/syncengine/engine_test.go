package syncengine

import (
	"context"
	"errors"
	"testing"

	"icloudspace/internal/intake"
	"icloudspace/internal/provider/apple"
	upstream "icloudspace/internal/provider/imap"
	"icloudspace/internal/providersession"
	"icloudspace/internal/rounds"
)

// Characterization tests extending TestProviderFailureClassification
// (Cycle 12 breadth, written before splitting providerFailure and
// extracting current() predicates in engine.go).
func TestProviderFailureTypedErrors(t *testing.T) {
	cases := []struct {
		err       error
		code      string
		retryable bool
		uncertain bool
	}{
		{intake.ErrSourceChanged, "mail_source_bytes_changed", false, false},
		{&apple.Error{Kind: apple.DNS}, "mail_dns", true, false},
		{&apple.Error{Kind: apple.RateLimited, Unknown: true}, "mail_rate_limited", true, true},
		{&upstream.Error{Kind: upstream.KindConnect}, "mail_connect", true, false},
		{&providersession.PersistenceError{Provider: errors.New("p"), Persistence: errors.New("db")},
			"mail_session_unknown", false, true},
		{intake.ErrUnknown, "mail_failed", false, true},
		{errors.New("boom"), "mail_failed", false, false},
	}
	for _, tc := range cases {
		result, err := providerFailure(tc.err, "mail")
		if !errors.Is(err, tc.err) {
			t.Fatalf("%v: returned err %v", tc.err, err)
		}
		if result.Problem.Code != tc.code || result.Problem.Retryable != tc.retryable ||
			result.Problem.Uncertain != tc.uncertain {
			t.Fatalf("%v: problem = %+v, want code %s retryable %v uncertain %v",
				tc.err, result.Problem, tc.code, tc.retryable, tc.uncertain)
		}
	}
}

func TestStepRejectsNilExecutor(t *testing.T) {
	var executor *Executor
	result, err := executor.Step(context.Background(), rounds.StepInput{RoundID: "r1", Phase: rounds.Mail})
	if !errors.Is(err, ErrInvalid) || result.Problem.Code != "invalid_step" {
		t.Fatalf("Step = %+v, %v; want invalid_step", result, err)
	}
}
