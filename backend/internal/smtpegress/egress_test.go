package smtpegress

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Characterization of New/ServeHTTP (Cycle 9): hermetic, fake dial only.

// Low-entropy placeholder: a sequential-hex fixture trips gitleaks'
// generic-api-key rule (same false-positive class as Cycle 5).
const testToken = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

func writeToken(t *testing.T, content string, perm os.FileMode) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(path, []byte(content), perm); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, perm); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestNewTokenFileValidation(t *testing.T) {
	if _, err := New(Config{TokenFile: filepath.Join(t.TempDir(), "missing")}); !errors.Is(err, ErrConfiguration) {
		t.Fatalf("missing file err=%v", err)
	}
	if _, err := New(Config{TokenFile: t.TempDir()}); !errors.Is(err, ErrConfiguration) {
		t.Fatalf("directory err=%v", err)
	}
	cases := map[string]struct {
		content string
		perm    os.FileMode
	}{
		"group readable": {testToken, 0640},
		"world readable": {testToken, 0604},
		"too short":      {"short", 0600},
		"too long":       {strings.Repeat("a", 129), 0600},
		"oversize file":  {strings.Repeat("a", 300), 0600},
		"colon":          {testToken[:31] + ":", 0600},
		"inner space":    {testToken[:16] + " " + testToken[16:], 0600},
	}
	for name, tc := range cases {
		if _, err := New(Config{TokenFile: writeToken(t, tc.content, tc.perm)}); !errors.Is(err, ErrConfiguration) {
			t.Fatalf("%s err=%v, want ErrConfiguration", name, err)
		}
	}
	h, err := New(Config{TokenFile: writeToken(t, "  "+testToken+"\n", 0600)})
	if err != nil {
		t.Fatalf("valid token rejected: %v", err)
	}
	if h.token != sha256.Sum256([]byte(testToken)) {
		t.Fatal("stored token is not the hash of the trimmed token")
	}
	if cap(h.slots) != 16 {
		t.Fatalf("slots cap=%d, want 16", cap(h.slots))
	}
}

func TestNewInterfaceRequiresUsableControlAndDNS(t *testing.T) {
	path := writeToken(t, testToken, 0600)
	// On non-darwin interfaceControl always fails; on darwin a bogus
	// interface name fails. Either way configuration is rejected.
	if _, err := New(Config{TokenFile: path, Interface: "no-such-iface-xyz", DNS: "1.1.1.1:53"}); !errors.Is(err, ErrConfiguration) {
		t.Fatalf("bogus interface err=%v, want ErrConfiguration", err)
	}
}

func testHandler(dial func(context.Context, string, string) (net.Conn, error)) *Handler {
	return &Handler{token: sha256.Sum256([]byte(testToken)), dial: dial, slots: make(chan struct{}, 16)}
}

func connectRequest(user, password string) *http.Request {
	r := httptest.NewRequest(http.MethodConnect, "http://"+Target, nil)
	r.Host = Target
	r.URL.Host = Target
	r.URL.Path = ""
	if user != "" {
		cred := base64.StdEncoding.EncodeToString([]byte(user + ":" + password))
		r.Header.Set("Proxy-Authorization", "Basic "+cred)
	}
	return r
}

func TestServeHTTPAuthentication(t *testing.T) {
	dialed := false
	h := testHandler(func(context.Context, string, string) (net.Conn, error) {
		dialed = true
		return nil, errors.New("must not dial")
	})
	for name, r := range map[string]*http.Request{
		"no auth":        connectRequest("", ""),
		"wrong user":     connectRequest("other", testToken),
		"wrong password": connectRequest("smtp", strings.Repeat("x", 32)),
		"empty password": connectRequest("smtp", ""),
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusProxyAuthRequired {
			t.Fatalf("%s code=%d, want 407", name, w.Code)
		}
		if got := w.Header().Get("Proxy-Authenticate"); got != `Basic realm="iCloudSpace SMTP"` {
			t.Fatalf("%s Proxy-Authenticate=%q", name, got)
		}
	}
	// Credentials in the ordinary Authorization header are not accepted:
	// only Proxy-Authorization is consulted.
	r := connectRequest("", "")
	r.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte("smtp:"+testToken)))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusProxyAuthRequired {
		t.Fatalf("Authorization-header code=%d, want 407", w.Code)
	}
	if dialed {
		t.Fatal("dial attempted for unauthenticated request")
	}
}

func TestServeHTTPDestinationAllowlist(t *testing.T) {
	dialed := false
	h := testHandler(func(context.Context, string, string) (net.Conn, error) {
		dialed = true
		return nil, errors.New("must not dial")
	})
	mutate := map[string]func(*http.Request){
		"GET method":      func(r *http.Request) { r.Method = http.MethodGet },
		"wrong host":      func(r *http.Request) { r.Host = "evil.example:587" },
		"wrong url host":  func(r *http.Request) { r.URL.Host = "evil.example:587" },
		"path":            func(r *http.Request) { r.URL.Path = "/x" },
		"query":           func(r *http.Request) { r.URL.RawQuery = "x=1" },
		"content length":  func(r *http.Request) { r.ContentLength = 3 },
		"transfer coding": func(r *http.Request) { r.TransferEncoding = []string{"chunked"} },
	}
	for name, fn := range mutate {
		r := connectRequest("smtp", testToken)
		fn(r)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != http.StatusForbidden {
			t.Fatalf("%s code=%d, want 403", name, w.Code)
		}
	}
	if dialed {
		t.Fatal("dial attempted for disallowed destination")
	}
}

func TestServeHTTPBusyAndDialFailureAndNoHijack(t *testing.T) {
	h := testHandler(func(context.Context, string, string) (net.Conn, error) {
		return nil, errors.New("connection refused")
	})
	for i := 0; i < cap(h.slots); i++ {
		h.slots <- struct{}{}
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, connectRequest("smtp", testToken))
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("busy code=%d, want 503", w.Code)
	}
	for i := 0; i < cap(h.slots); i++ {
		<-h.slots
	}
	w = httptest.NewRecorder()
	h.ServeHTTP(w, connectRequest("smtp", testToken))
	if w.Code != http.StatusBadGateway {
		t.Fatalf("dial failure code=%d, want 502", w.Code)
	}
	if len(h.slots) != 0 {
		t.Fatal("slot not released after dial failure")
	}

	// Dial succeeds but the ResponseWriter cannot hijack (recorder).
	local, remote := net.Pipe()
	defer local.Close()
	h.dial = func(_ context.Context, network, addr string) (net.Conn, error) {
		if network != "tcp4" || addr != Target {
			t.Errorf("dial %s %s, want tcp4 %s", network, addr, Target)
		}
		return remote, nil
	}
	w = httptest.NewRecorder()
	h.ServeHTTP(w, connectRequest("smtp", testToken))
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("no-hijack code=%d, want 500", w.Code)
	}
	if len(h.slots) != 0 {
		t.Fatal("slot not released after hijack failure")
	}
}

func TestServeHTTPTunnelsBytesBothWays(t *testing.T) {
	serverEnd, clientEnd := net.Pipe()
	h := testHandler(func(context.Context, string, string) (net.Conn, error) { return serverEnd, nil })
	srv := httptest.NewServer(h)
	defer srv.Close()

	// Fake SMTP peer: greet, then echo one line back upper-cased marker.
	go func() {
		defer clientEnd.Close()
		_, _ = io.WriteString(clientEnd, "220 fake\r\n")
		line, err := bufio.NewReader(clientEnd).ReadString('\n')
		if err == nil {
			_, _ = io.WriteString(clientEnd, "250 "+line)
		}
	}()

	conn, err := net.DialTimeout("tcp", strings.TrimPrefix(srv.URL, "http://"), 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
	cred := base64.StdEncoding.EncodeToString([]byte("smtp:" + testToken))
	_, err = io.WriteString(conn, "CONNECT "+Target+" HTTP/1.1\r\nHost: "+Target+"\r\nProxy-Authorization: Basic "+cred+"\r\n\r\n")
	if err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(conn)
	status, err := br.ReadString('\n')
	if err != nil || !strings.Contains(status, "200 Connection Established") {
		t.Fatalf("status=%q err=%v", status, err)
	}
	if blank, err := br.ReadString('\n'); err != nil || blank != "\r\n" {
		t.Fatalf("blank=%q err=%v", blank, err)
	}
	if greet, err := br.ReadString('\n'); err != nil || greet != "220 fake\r\n" {
		t.Fatalf("greeting=%q err=%v", greet, err)
	}
	if _, err := io.WriteString(conn, "EHLO x\r\n"); err != nil {
		t.Fatal(err)
	}
	if reply, err := br.ReadString('\n'); err != nil || reply != "250 EHLO x\r\n" {
		t.Fatalf("reply=%q err=%v", reply, err)
	}
}
