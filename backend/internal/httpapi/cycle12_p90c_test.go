package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"icloudspace/internal/addressauth"
	"icloudspace/internal/addresses"
)

// Characterization (Cycle 12 Task C): export error mapping carries fixed
// codes only, never the underlying error text.
func TestCycle12P90CCredentialExportFailMapping(t *testing.T) {
	exports := &ManagementCredentialExports{}
	cases := []struct {
		err    error
		status int
		code   string
	}{
		{addressauth.ErrInvalid, 400, "CREDENTIAL_EXPORT_INPUT_INVALID"},
		{addresses.ErrInvalid, 400, "CREDENTIAL_EXPORT_INPUT_INVALID"},
		{addresses.ErrIneligible, 409, "CREDENTIAL_EXPORT_SELECTION_INELIGIBLE"},
		{addresses.ErrNotFound, 409, "CREDENTIAL_EXPORT_SELECTION_INELIGIBLE"},
		{addressauth.ErrUnavailable, 409, "CREDENTIAL_MATERIAL_UNAVAILABLE"},
		{addressauth.ErrCredentials, 409, "CREDENTIAL_MATERIAL_UNAVAILABLE"},
		{errors.New("secret-material-marker"), 500, ""},
	}
	for _, tc := range cases {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "/", nil)
		exports.fail(recorder, request, tc.err)
		if recorder.Code != tc.status {
			t.Errorf("err %v status = %d, want %d", tc.err, recorder.Code, tc.status)
		}
		if tc.code != "" && !strings.Contains(recorder.Body.String(), tc.code) {
			t.Errorf("err %v body = %s, want code %s", tc.err, recorder.Body.String(), tc.code)
		}
		if strings.Contains(recorder.Body.String(), "secret-material-marker") {
			t.Errorf("error text leaked into response: %s", recorder.Body.String())
		}
	}
	if _, err := NewManagementCredentialExports(nil, nil, nil); err == nil {
		t.Fatal("nil owners must be rejected")
	}
}

func TestCycle12P90CParseCredentialExportSelection(t *testing.T) {
	// Selection mode.
	filter, ids, mode, err := parseCredentialExportSelection(credentialExportInput{
		Kind: "api_key", Format: "jsonl", SelectedIDs: []string{"1", "42"}})
	if err != nil || filter != nil || mode != "selection" || len(ids) != 2 || ids[0] != 1 || ids[1] != 42 {
		t.Fatalf("selection = %v %v %q %v", filter, ids, mode, err)
	}
	// Filter mode.
	filter, ids, mode, err = parseCredentialExportSelection(credentialExportInput{
		Kind: "mailbox", Format: "csv", Filter: &addressFilterInput{Query: "x"}})
	if err != nil || filter == nil || filter.Query != "x" || ids != nil || mode != "filter" {
		t.Fatalf("filter = %+v %v %q %v", filter, ids, mode, err)
	}
	invalid := []struct {
		input credentialExportInput
		want  error
	}{
		{credentialExportInput{Kind: "other", Format: "jsonl", SelectedIDs: []string{"1"}}, addressauth.ErrInvalid},
		{credentialExportInput{Kind: "api_key", Format: "xml", SelectedIDs: []string{"1"}}, addressauth.ErrInvalid},
		{credentialExportInput{Kind: "api_key", Format: "jsonl"}, addressauth.ErrInvalid},
		{credentialExportInput{Kind: "api_key", Format: "jsonl", Filter: &addressFilterInput{}, SelectedIDs: []string{"1"}}, addressauth.ErrInvalid},
		{credentialExportInput{Kind: "api_key", Format: "jsonl", SelectedIDs: []string{}}, addresses.ErrInvalid},
		{credentialExportInput{Kind: "api_key", Format: "jsonl", SelectedIDs: []string{"0"}}, addresses.ErrInvalid},
		{credentialExportInput{Kind: "api_key", Format: "jsonl", SelectedIDs: []string{"01"}}, addresses.ErrInvalid},
		{credentialExportInput{Kind: "api_key", Format: "jsonl", SelectedIDs: []string{"1", "x"}}, addresses.ErrInvalid},
	}
	for _, tc := range invalid {
		if _, _, _, err := parseCredentialExportSelection(tc.input); !errors.Is(err, tc.want) {
			t.Errorf("input %+v err = %v, want %v", tc.input, err, tc.want)
		}
	}
	badSource := "x"
	if _, _, _, err := parseCredentialExportSelection(credentialExportInput{
		Kind: "api_key", Format: "jsonl", Filter: &addressFilterInput{SourceID: &badSource}}); !errors.Is(err, addresses.ErrInvalid) {
		t.Errorf("bad filter source err = %v", err)
	}
}

func TestCycle12P90CCredentialExportStreamAndReason(t *testing.T) {
	recorder := httptest.NewRecorder()
	stream := &credentialExportStream{w: recorder, format: "jsonl"}
	if stream.started {
		t.Fatal("stream must start lazily")
	}
	count := "1"
	if err := stream.write(credentialExportRecord{Type: "complete", Version: 1, Kind: "api_key", Count: &count}); err != nil {
		t.Fatal(err)
	}
	if !stream.started || recorder.Header().Get("Cache-Control") != "no-store" ||
		recorder.Header().Get("X-Space-Credential-Export") != "1" ||
		!strings.Contains(recorder.Body.String(), `"type":"complete"`) {
		t.Fatalf("jsonl stream headers=%v body=%s", recorder.Header(), recorder.Body.String())
	}
	csvRecorder := httptest.NewRecorder()
	csvStream := &credentialExportStream{w: csvRecorder, format: "csv"}
	if err := csvStream.write(credentialExportRecord{Type: "complete", Version: 1, Kind: "mailbox", Count: &count}); err != nil {
		t.Fatal(err)
	}
	body := csvRecorder.Body.String()
	if !strings.HasPrefix(body, "credential_record_json") || !strings.Contains(body, "complete") ||
		csvRecorder.Header().Get("Content-Type") != "text/csv; charset=utf-8" {
		t.Fatalf("csv stream body=%q headers=%v", body, csvRecorder.Header())
	}
	if got := credentialExportFailureReason(true, context.Canceled); got != "stream_write_failed" {
		t.Errorf("write failure reason = %q", got)
	}
	if got := credentialExportFailureReason(false, context.DeadlineExceeded); got != "cancelled" {
		t.Errorf("cancelled reason = %q", got)
	}
	if got := credentialExportFailureReason(false, errors.New("x")); got != "material_unavailable" {
		t.Errorf("default reason = %q", got)
	}
}
