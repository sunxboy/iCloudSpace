package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"icloudspace/internal/addresses"
	"icloudspace/internal/externalregistration"
)

// Characterization tests for the external-registration body parser and
// error mapping (Cycle 12 breadth, written before extracting the field
// decoder and failure table from external_registration.go).
func TestExternalRegistrationBody(t *testing.T) {
	cases := []struct {
		name  string
		body  string
		query bool
		ok    bool
	}{
		{"register", `{"source_id":"7","operation_key":"op-1","address":"a@icloud.com"}`, false, true},
		{"query", `{"source_id":"7","operation_key":"op-1"}`, true, true},
		{"query rejects address", `{"source_id":"7","operation_key":"op-1","address":"a@icloud.com"}`, true, false},
		{"register requires address", `{"source_id":"7","operation_key":"op-1"}`, false, false},
		{"duplicate field", `{"source_id":"7","source_id":"8","operation_key":"op-1"}`, true, false},
		{"unknown field", `{"source_id":"7","operation_key":"op-1","extra":"x"}`, true, false},
		{"non-string value", `{"source_id":7,"operation_key":"op-1"}`, true, false},
		{"trailing value", `{"source_id":"7","operation_key":"op-1"} {}`, true, false},
		{"not an object", `["source_id"]`, true, false},
	}
	for _, tc := range cases {
		request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(tc.body))
		request.Header.Set("Content-Type", "application/json")
		fields, ok := externalRegistrationBody(httptest.NewRecorder(), request, tc.query)
		if ok != tc.ok {
			t.Fatalf("%s: ok = %v, want %v (fields %v)", tc.name, ok, tc.ok, fields)
		}
		if ok && fields["source_id"] != "7" {
			t.Fatalf("%s: fields = %v", tc.name, fields)
		}
	}
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"source_id":"7","operation_key":"op-1"}`))
	request.Header.Set("Content-Type", "text/plain")
	if _, ok := externalRegistrationBody(httptest.NewRecorder(), request, true); ok {
		t.Fatal("non-JSON media type must be rejected")
	}
}

func TestExternalRegistrationFailMapping(t *testing.T) {
	cases := []struct {
		err    error
		status int
		code   string
	}{
		{externalregistration.ErrUnauthorized, 401, "EXTERNAL_REGISTRATION_UNAUTHORIZED"},
		{externalregistration.ErrInvalid, 400, "EXTERNAL_REGISTRATION_INPUT_INVALID"},
		{addresses.ErrNotFound, 404, "EXTERNAL_REGISTRATION_NOT_FOUND"},
		{externalregistration.ErrUnknown, 503, "EXTERNAL_REGISTRATION_UNKNOWN"},
		{externalregistration.ErrReadOnly, 503, "EXTERNAL_REGISTRATION_READ_ONLY"},
		{addresses.ErrCapacity, 409, "EXTERNAL_REGISTRATION_CAPACITY"},
		{externalregistration.ErrQueryOnly, 409, "EXTERNAL_REGISTRATION_QUERY_ONLY"},
		{addresses.ErrConflict, 409, "EXTERNAL_REGISTRATION_CONFLICT"},
		{errors.New("boom"), 500, "EXTERNAL_REGISTRATION_FAILED"},
	}
	api := &ExternalRegistration{}
	for _, tc := range cases {
		recorder := httptest.NewRecorder()
		api.fail(recorder, tc.err, "7", "op-1")
		if recorder.Code != tc.status {
			t.Fatalf("%v: status = %d, want %d", tc.err, recorder.Code, tc.status)
		}
		var payload struct {
			Error Problem `json:"error"`
		}
		if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
			t.Fatal(err)
		}
		if payload.Error.Code != tc.code || payload.Error.SubmissionKey != "op-1" {
			t.Fatalf("%v: problem = %+v, want code %s", tc.err, payload.Error, tc.code)
		}
		if tc.code == "EXTERNAL_REGISTRATION_UNKNOWN" && payload.Error.Outcome != Unknown {
			t.Fatalf("unknown outcome = %q, want %q", payload.Error.Outcome, Unknown)
		}
	}
}
