package apple

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptrace"
	"strings"
	"testing"
)

// routeTransport is a hermetic RoundTripper: no network, one scripted reply.
type routeTransport struct {
	status  int
	body    string
	err     error
	sent    bool // simulate headers reaching the wire before err
	calls   int
	method  string
	path    string
	payload map[string]string
}

func (t *routeTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	t.calls++
	t.method = request.Method
	t.path = request.URL.Path
	if request.Body != nil {
		raw, _ := io.ReadAll(request.Body)
		_ = json.Unmarshal(raw, &t.payload)
	}
	if t.sent {
		if trace := httptrace.ContextClientTrace(request.Context()); trace != nil && trace.WroteHeaders != nil {
			trace.WroteHeaders()
		}
	}
	if t.err != nil {
		return nil, t.err
	}
	header := make(http.Header)
	header.Set("Content-Type", "application/json")
	return &http.Response{
		StatusCode: t.status,
		Header:     header,
		Body:       io.NopCloser(strings.NewReader(t.body)),
		Request:    request,
	}, nil
}

func routeClientForTest(transport http.RoundTripper) *Client {
	jar, _ := cookiejar.New(nil)
	gate := make(chan struct{}, 1)
	gate <- struct{}{}
	return &Client{
		gate: gate,
		document: SessionDocument{
			Principal: Principal{Region: Global, DSID: "12345"},
			Browser:   Browser{ClientID: "client-1"},
			Services:  Services{PremiumMail: "https://p01-premiummailsettings.icloud.com"},
		},
		http:          &http.Client{Transport: transport},
		jar:           jar,
		cookies:       make(map[string]Cookie),
		responseBytes: 1 << 20,
	}
}

const relayForTest = "relay-token@example.com"

func TestMailResolveRouteAccepted(t *testing.T) {
	transport := &routeTransport{status: 200, body: `{"success":true,"result":{"hme":{"hme":"alias@icloud.com","forwardToEmail":"owner@example.com","recipientMailId":"rcpt-1","replyToAddress":"relay@icloud.com","isActive":true}}}`}
	route, receipt, err := routeClientForTest(transport).MailResolveRoute(context.Background(), relayForTest)
	if err != nil {
		t.Fatal(err)
	}
	if receipt.Outcome != "accepted" || !receipt.Matched {
		t.Fatalf("receipt = %+v", receipt)
	}
	if route.Alias != "alias@icloud.com" || route.Forward != "owner@example.com" ||
		route.Recipient != "rcpt-1" || route.Relay != "relay@icloud.com" ||
		route.Active == nil || !*route.Active {
		t.Fatalf("route = %+v", route)
	}
	// Exactly one POST to fetchOrRegister carrying the exact relay: this is a
	// mutation and is never replayed.
	if transport.calls != 1 || transport.method != http.MethodPost ||
		transport.path != "/v1/hme/mail/fetchOrRegister" ||
		transport.payload["recipientEmailId"] != relayForTest {
		t.Fatalf("request = calls %d %s %s %v", transport.calls, transport.method, transport.path, transport.payload)
	}
}

func TestMailResolveRouteInvalidRelayNeverSent(t *testing.T) {
	for _, relay := range []string{"", "bad\rrelay", "bad\nrelay", "bad\x01relay", strings.Repeat("r", 2049)} {
		transport := &routeTransport{status: 200, body: `{}`}
		_, receipt, err := routeClientForTest(transport).MailResolveRoute(context.Background(), relay)
		failure, ok := err.(*Error)
		if !ok || failure.Kind != Invalid || receipt.Outcome != "not_sent" || !receipt.Matched || transport.calls != 0 {
			t.Errorf("relay %q: receipt %+v err %v calls %d", relay, receipt, err, transport.calls)
		}
	}
}

func TestMailResolveRouteRejectedStatuses(t *testing.T) {
	for _, tc := range []struct {
		status int
		kind   ErrorKind
	}{
		{401, AuthenticationRequired}, {403, AuthenticationRequired},
		{421, AuthenticationRequired}, {450, AuthenticationRequired},
		{429, RateLimited},
	} {
		transport := &routeTransport{status: tc.status, body: `{"success":false,"error":{"errorCode":"X"}}`}
		_, receipt, err := routeClientForTest(transport).MailResolveRoute(context.Background(), relayForTest)
		failure, ok := err.(*Error)
		if !ok || failure.Kind != tc.kind || failure.Status != tc.status || failure.Unknown ||
			receipt.Outcome != "rejected" || !receipt.Matched || transport.calls != 1 {
			t.Errorf("status %d: receipt %+v err %v calls %d", tc.status, receipt, err, transport.calls)
		}
	}
}

// The tri-state contract: only a definitive rejection may be treated as
// rejected; anything ambiguous stays unknown (never auto-retry).
func TestMailResolveRouteDecodeFailureTriState(t *testing.T) {
	for _, tc := range []struct {
		name        string
		status      int
		body        string
		wantOutcome string
		wantMatched bool
	}{
		{"definitive apple rejection", 200, `{"success":false,"error":{"errorCode":"BAD"}}`, "rejected", true},
		{"client error malformed", 400, `not json`, "rejected", true},
		{"server error ambiguous", 500, `{"success":true,"result":{}}`, "unknown", true},
		{"missing hme in result", 200, `{"success":true,"result":{}}`, "unknown", false},
		{"hme wrong type", 200, `{"success":true,"result":{"hme":"x"}}`, "unknown", false},
		{"malformed success body", 200, `not json`, "unknown", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			transport := &routeTransport{status: tc.status, body: tc.body}
			_, receipt, err := routeClientForTest(transport).MailResolveRoute(context.Background(), relayForTest)
			if err == nil {
				t.Fatal("accepted")
			}
			if receipt.Outcome != tc.wantOutcome || receipt.Matched != tc.wantMatched {
				t.Fatalf("receipt = %+v, want outcome %s matched %v", receipt, tc.wantOutcome, tc.wantMatched)
			}
			if transport.calls != 1 {
				t.Fatalf("calls = %d, want exactly 1 (no retry)", transport.calls)
			}
		})
	}
}

func TestMailResolveRouteTransportFailureTriState(t *testing.T) {
	// Failure before anything was written: provably not sent.
	transport := &routeTransport{err: errors.New("dial failed")}
	_, receipt, err := routeClientForTest(transport).MailResolveRoute(context.Background(), relayForTest)
	if err == nil || receipt.Outcome != "not_sent" || !receipt.Matched {
		t.Fatalf("pre-send failure: receipt %+v err %v", receipt, err)
	}
	// Failure after headers were written: outcome unknown, unmatched.
	transport = &routeTransport{err: errors.New("connection reset"), sent: true}
	_, receipt, err = routeClientForTest(transport).MailResolveRoute(context.Background(), relayForTest)
	failure, ok := err.(*Error)
	if !ok || !failure.Unknown || receipt.Outcome != "unknown" || receipt.Matched {
		t.Fatalf("post-send failure: receipt %+v err %v", receipt, err)
	}
	if transport.calls != 1 {
		t.Fatalf("calls = %d, want exactly 1 (unknown never auto-retried)", transport.calls)
	}
	// A redirect on a mutation is likewise unknown, never followed/replayed.
	transport = &routeTransport{status: 302, body: `{}`}
	_, receipt, err = routeClientForTest(transport).MailResolveRoute(context.Background(), relayForTest)
	if err == nil || receipt.Outcome != "unknown" || receipt.Matched || transport.calls != 1 {
		t.Fatalf("redirect: receipt %+v err %v calls %d", receipt, err, transport.calls)
	}
}

func TestMailResolveRoutePreconditions(t *testing.T) {
	// Cancelled while waiting for the gate: not sent.
	client := routeClientForTest(&routeTransport{})
	<-client.gate // hold the gate so lock must wait
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, receipt, err := client.MailResolveRoute(ctx, relayForTest)
	failure, ok := err.(*Error)
	if !ok || failure.Kind != Canceled || receipt.Outcome != "not_sent" || !receipt.Matched {
		t.Fatalf("cancelled lock: receipt %+v err %v", receipt, err)
	}
	// Unauthenticated document (no DSID): rejected before any request.
	client = routeClientForTest(&routeTransport{status: 200, body: `{}`})
	client.document.Principal.DSID = ""
	_, receipt, err = client.MailResolveRoute(context.Background(), relayForTest)
	failure, ok = err.(*Error)
	if !ok || failure.Kind != AuthenticationRequired || receipt.Outcome != "not_sent" || !receipt.Matched {
		t.Fatalf("no DSID: receipt %+v err %v", receipt, err)
	}
}

func TestIsUnknown(t *testing.T) {
	if isUnknown(nil) || isUnknown(errors.New("x")) || isUnknown(&Error{}) {
		t.Fatal("non-unknown error classified unknown")
	}
	if !isUnknown(&Error{Unknown: true}) {
		t.Fatal("unknown error not classified unknown")
	}
}
