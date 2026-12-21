package apple

import (
	"net/http"
	"testing"
)

func TestCycle11Diagnose(t *testing.T) {
	ok := []exchangeResult{
		{status: 200, header: http.Header{}, body: []byte(`{"success":true}`)},
		{status: 204, header: http.Header{}, body: []byte(`{}`)},
		{status: 200, header: http.Header{}, body: []byte(`{"error":null}`)},
		{status: 200, header: http.Header{}, body: []byte(`{"error":false}`)},
	}
	for _, r := range ok {
		if err := diagnose("op", r, true); err != nil {
			t.Errorf("diagnose(%d %s)=%v want nil", r.status, r.body, err)
		}
	}
	cases := []struct {
		r       exchangeResult
		mut     bool
		kind    ErrorKind
		unknown bool
	}{
		{exchangeResult{status: 200, header: http.Header{}, body: []byte(`{"success":false}`)}, false, AppleRejected, false},
		{exchangeResult{status: 200, header: http.Header{}, body: []byte(`{"serviceErrors":[{}]}`)}, false, AppleRejected, false},
		{exchangeResult{status: 200, header: http.Header{}, body: []byte(`{"errorMessage":"x"}`)}, false, AppleRejected, false},
		{exchangeResult{status: 200, header: http.Header{}, body: []byte(`{"error":"boom"}`)}, false, AppleRejected, false},
		{exchangeResult{status: 401, header: http.Header{}, body: []byte(`{}`)}, true, AuthenticationRequired, false},
		{exchangeResult{status: 450, header: http.Header{}, body: []byte(`{}`)}, false, AuthenticationRequired, false},
		{exchangeResult{status: 429, header: http.Header{}, body: []byte(`{}`)}, false, RateLimited, false},
		{exchangeResult{status: 503, header: http.Header{}, body: []byte(`{}`)}, true, AppleRejected, true},
		{exchangeResult{status: 503, header: http.Header{}, body: []byte(`{}`)}, false, AppleRejected, false},
		{exchangeResult{status: 500, header: http.Header{}, body: []byte(`{}`)}, true, AppleRejected, true},
	}
	for _, c := range cases {
		err := diagnose("op", c.r, c.mut)
		f, isErr := err.(*Error)
		if !isErr || f.Kind != c.kind || f.Unknown != c.unknown || f.Status != c.r.status || f.Operation != "op" {
			t.Errorf("diagnose(%d mut=%v)=%#v want kind=%s unknown=%v", c.r.status, c.mut, err, c.kind, c.unknown)
		}
	}
}
