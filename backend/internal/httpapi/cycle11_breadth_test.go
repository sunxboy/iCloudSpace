package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"icloudspace/internal/accounts"
	"icloudspace/internal/addresses"
	"icloudspace/internal/provider/apple"
	"icloudspace/internal/providersession"
)

func TestCycle11ParseAccountQuery(t *testing.T) {
	req := httptest.NewRequest("GET", "/?query=Foo&kind=apple&enabled=true&page=2&page_size=50", nil)
	f, page, size, err := parseAccountQuery(req)
	if err != nil || f.Query != "Foo" || string(f.Kind) != "apple" || f.Enabled == nil || !*f.Enabled || page != 2 || size != 50 {
		t.Fatalf("valid: %+v %d %d %v", f, page, size, err)
	}
	f, page, size, err = parseAccountQuery(httptest.NewRequest("GET", "/", nil))
	if err != nil || page != 1 || size != accounts.DefaultLimit || f.Enabled != nil {
		t.Fatalf("defaults: %+v %d %d %v", f, page, size, err)
	}
	for _, u := range []string{"/?bogus=1", "/?page=1&page=2", "/?enabled=yes", "/?page=0", "/?page=x", "/?page_size=0", "/?page_size=1001", "/?page_size=-1"} {
		if _, _, _, err := parseAccountQuery(httptest.NewRequest("GET", u, nil)); !errors.Is(err, accounts.ErrInvalid) {
			t.Errorf("%s err=%v want ErrInvalid", u, err)
		}
	}
}

func TestCycle11ParseAddressQuery(t *testing.T) {
	req := httptest.NewRequest("GET", "/?source_id=3&group_id=4&ungrouped=true&enabled=false&has_mail=true&query=q&archive=archived&page=3&page_size=10", nil)
	f, page, size, err := parseAddressQuery(req)
	if err != nil || *f.SourceID != 3 || *f.GroupID != 4 || !f.Ungrouped || *f.Enabled || !*f.HasMail || f.Query != "q" || f.Archive != "archived" || page != 3 || size != 10 {
		t.Fatalf("valid: %+v %d %d %v", f, page, size, err)
	}
	for _, u := range []string{"/?bogus=1", "/?page=1&page=2", "/?enabled=1", "/?page=0", "/?page_size=99999", "/?source_id=0", "/?group_id=-2"} {
		if _, _, _, err := parseAddressQuery(httptest.NewRequest("GET", u, nil)); err == nil {
			t.Errorf("%s want error", u)
		}
	}
}

func TestCycle11CompatibilityOTPFlagsAndQuery(t *testing.T) {
	out, invalid := compatibilityOTPFlags(url.Values{"latest_only": {"true"}, "otp_only": {"true"}}, false)
	if invalid != "" || !out.latest || !out.explicitLatest || !out.codeOnly || out.rawFormat != "iframe" {
		t.Fatalf("flags %+v %q", out, invalid)
	}
	out, invalid = compatibilityOTPFlags(url.Values{"raw_mail": {"true"}, "raw_format": {"html"}}, true)
	if invalid != "" || !out.raw || out.rawFormat != "html" || !out.latest {
		t.Fatalf("raw flags %+v %q", out, invalid)
	}
	for _, v := range []url.Values{
		{"latest_only": {"maybe"}},
		{"raw_mail": {"true"}, "otp_only": {"true"}, "latest_only": {"true"}},
		{"otp_only": {"true"}},
		{"raw_format": {"html"}},
		{"raw_mail": {"true"}, "raw_format": {"xml"}},
		{"raw_mail": {"true"}, "raw_format": {"html", "iframe"}},
	} {
		if _, invalid := compatibilityOTPFlags(v, false); invalid == "" {
			t.Errorf("%v want invalid", v)
		}
	}
	if _, err := compatibilityOTPQuery(httptest.NewRequest("GET", "/?bogus=1", nil)); err == nil {
		t.Error("unknown query field must fail")
	}
	r := httptest.NewRequest("GET", "/?token=abc", nil)
	r.Header.Set("Authorization", "Bearer x")
	if _, err := compatibilityOTPQuery(r); err == nil {
		t.Error("mixed auth must fail")
	}
	if _, err := compatibilityOTPQuery(httptest.NewRequest("GET", "/?raw_format=a&raw_format=b", nil)); err != nil {
		t.Errorf("raw_format repetition is deferred to flags: %v", err)
	}
	if key, ok := compatibilityBearer(httptest.NewRequest("GET", "/", nil), false); ok || key != "" {
		t.Error("missing bearer")
	}
	r = httptest.NewRequest("GET", "/", nil)
	r.Header.Set("Authorization", "bearer abc")
	if key, ok := compatibilityBearer(r, false); !ok || key != "abc" {
		t.Errorf("bearer %q %v", key, ok)
	}
	r.Header.Set("Authorization", "Bearer a b")
	if _, ok := compatibilityBearer(r, false); ok {
		t.Error("space in key must fail")
	}
}

func TestCycle11CompatibleTokenValidation(t *testing.T) {
	a := &OAuthToken{}
	cases := []struct {
		method, target, ctype, body string
		status                      int
		code                        string
	}{
		{"GET", "/", "application/x-www-form-urlencoded", "", 405, "invalid_request"},
		{"POST", "/?x=1", "application/x-www-form-urlencoded", "client_id=a&refresh_token=b&grant_type=refresh_token", 400, "invalid_request"},
		{"POST", "/", "text/plain", "client_id=a", 400, "invalid_request"},
		{"POST", "/", "application/x-www-form-urlencoded", "client_id=a&client_id=b&refresh_token=c&grant_type=refresh_token", 400, "invalid_request"},
		{"POST", "/", "application/x-www-form-urlencoded", "client_id=a&refresh_token=b&grant_type=other", 400, "invalid_request"},
		{"POST", "/", "application/x-www-form-urlencoded", "client_id=a&refresh_token=b&grant_type=refresh_token&scope=x", 400, "invalid_request"},
		{"POST", "/", "application/x-www-form-urlencoded", "client_id=%20&refresh_token=b&grant_type=refresh_token", 401, "invalid_client"},
		{"POST", "/", "application/x-www-form-urlencoded", "client_id=a&refresh_token=%20b&grant_type=refresh_token", 401, "invalid_client"},
		{"POST", "/", "application/x-www-form-urlencoded", "client_id=a+b&refresh_token=c&grant_type=refresh_token", 401, "invalid_client"},
	}
	for _, c := range cases {
		r := httptest.NewRequest(c.method, c.target, strings.NewReader(c.body))
		r.Header.Set("Content-Type", c.ctype)
		w := httptest.NewRecorder()
		a.compatibleToken(w, r)
		if w.Code != c.status || !strings.Contains(w.Body.String(), `"`+c.code+`"`) {
			t.Errorf("%s %s body=%q => %d %s", c.method, c.target, c.body, w.Code, w.Body.String())
		}
	}
}

func TestCycle11ManagementUIServeHTTP(t *testing.T) {
	ui := &ManagementUI{entry: "/admin", index: []byte("<html>index</html>")}
	cases := []struct {
		method, path string
		status       int
		contains     string
	}{
		{"GET", "/other", 404, ""},
		{"GET", "/admin/api/x", 404, "ENDPOINT_NOT_FOUND"},
		{"POST", "/admin", 405, "Method not allowed"},
		{"GET", "/admin", 200, "index"},
		{"GET", "/admin/index.html", 200, "index"},
	}
	for _, c := range cases {
		w := httptest.NewRecorder()
		ui.ServeHTTP(w, httptest.NewRequest(c.method, c.path, nil))
		if w.Code != c.status || (c.contains != "" && !strings.Contains(w.Body.String(), c.contains)) {
			t.Errorf("%s %s => %d %s", c.method, c.path, w.Code, w.Body.String())
		}
	}
	w := httptest.NewRecorder()
	ui.ServeHTTP(w, httptest.NewRequest("GET", "/admin", nil))
	if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("headers %v", w.Header())
	}
	if _, err := NewManagementUIWithRecovery("/nonexistent", "bad entry!", "", ""); !errors.Is(err, ErrUI) {
		t.Errorf("invalid entry err=%v", err)
	}
	if _, err := NewManagementUIWithRecovery("/nonexistent", "/admin", "/admin", ""); !errors.Is(err, ErrUI) {
		t.Errorf("previous==entry err=%v", err)
	}
}

func TestCycle11SynchronizationEventsQueryValidation(t *testing.T) {
	a := &ManagementSynchronization{}
	for _, u := range []string{"/?bogus=1", "/?after_sequence=01", "/?after_sequence=-1", "/?round_id=bad%20id", "/?after_sequence=1&after_sequence=2"} {
		w := httptest.NewRecorder()
		a.events(w, httptest.NewRequest("GET", u, nil))
		if w.Code != 400 || !strings.Contains(w.Body.String(), "SYNCHRONIZATION_INPUT_INVALID") {
			t.Errorf("%s => %d %s", u, w.Code, w.Body.String())
		}
	}
}

func TestCycle11HMEResult(t *testing.T) {
	a := &ManagementHME{}
	run := func(op addresses.Operation, err error) (int, string) {
		w := httptest.NewRecorder()
		a.result(w, httptest.NewRequest("POST", "/", nil), op, err)
		return w.Code, w.Body.String()
	}
	if code, body := run(addresses.Operation{Key: "k1", State: "confirmed"}, nil); code != 200 || strings.Contains(body, "HME_OPERATION") {
		t.Errorf("confirmed %d %s", code, body)
	}
	if code, body := run(addresses.Operation{Key: "k1", State: "pending"}, nil); code != 202 {
		t.Errorf("pending %d %s", code, body)
	}
	if code, body := run(addresses.Operation{Key: "k1", State: "failed", ErrorCode: "source_changed"}, providersession.ErrLoginRequired); code != 200 || !strings.Contains(body, "HME_LOGIN_REQUIRED") || !strings.Contains(body, `"outcome":"not_sent"`) {
		t.Errorf("login-required %d %s", code, body)
	}
	if code, body := run(addresses.Operation{Key: "k1", State: "failed", ErrorCode: "forwarding_initialized_retry_explicit"}, addresses.ErrReadOnly); code != 200 || !strings.Contains(body, "INSTALLATION_READ_ONLY") {
		t.Errorf("read-only %d %s", code, body)
	}
	if code, body := run(addresses.Operation{Key: "k1", State: "failed", ErrorCode: "other"}, &apple.Error{Kind: apple.RateLimited, Code: "X", Status: 429, Unknown: true}); code != 200 || !strings.Contains(body, "HME_OPERATION_REJECTED") || !strings.Contains(body, "provider_failure") {
		t.Errorf("rejected %d %s", code, body)
	}
	if code, body := run(addresses.Operation{Key: "k1", State: "pending", ErrorCode: "forwarding_initialization_unknown"}, nil); code != 202 || !strings.Contains(body, "HME_OPERATION_UNSETTLED") || !strings.Contains(body, `"outcome":"unknown"`) {
		t.Errorf("unsettled %d %s", code, body)
	}
	if code, _ := run(addresses.Operation{}, nil); code == 200 || code == 202 {
		t.Errorf("empty key must go through error writer, got %d", code)
	}
}

func TestCycle11PublicOpenAPIShape(t *testing.T) {
	spec := publicOpenAPI()
	raw, err := json.Marshal(spec)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(raw)
	if got := hex.EncodeToString(sum[:]); got != "fa8976be40f924b9d4c1c6f842e7e0e5ea818b10884bbc7d29952887fccfaa08" {
		t.Fatalf("publicOpenAPI sha256=%s bytes=%d, want pinned pre-refactor document", got, len(raw))
	}
	paths, ok := spec["paths"].(openObject)
	if !ok || len(paths) < 20 {
		t.Fatalf("paths %T %d", spec["paths"], len(paths))
	}
	for _, p := range []string{"/healthz", "/docs", "/openapi.json", "/api/v1/otp", "/api/v1/mail/latest", "/api/v1/mail/recent", "/api/v1/mail/recent/"} {
		if _, ok := paths[p]; !ok {
			t.Errorf("missing path %s", p)
		}
	}
	if spec["openapi"] != "3.1.1" {
		t.Errorf("openapi=%v", spec["openapi"])
	}
	// Deterministic across calls (map marshal sorts keys).
	raw2, _ := json.Marshal(publicOpenAPI())
	if string(raw) != string(raw2) {
		t.Error("publicOpenAPI not deterministic")
	}
}
