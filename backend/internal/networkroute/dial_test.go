package networkroute

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"io"
	"net"
	"net/url"
	"strings"
	"testing"
	"time"
)

func mustRoute(t *testing.T, raw string) *url.URL {
	t.Helper()
	route, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return route
}

func TestNewValidation(t *testing.T) {
	valid := []struct {
		name    string
		route   *url.URL
		options Options
	}{
		{"direct default timeout", nil, Options{}},
		{"direct explicit timeout", nil, Options{Timeout: time.Second}},
		{"http proxy", mustRoute(t, "http://127.0.0.1:8080"), Options{}},
		{"https proxy", mustRoute(t, "https://proxy.example"), Options{}},
		{"socks5 proxy", mustRoute(t, "socks5://127.0.0.1:1080"), Options{}},
		{"socks5h proxy", mustRoute(t, "socks5h://user:pass@127.0.0.1:1080"), Options{}},
		{"proxy tls floor raised", nil, Options{ProxyTLS: &tls.Config{MinVersion: tls.VersionTLS10}}},
	}
	for _, tc := range valid {
		dialer, err := New(tc.route, tc.options)
		if err != nil || dialer == nil {
			t.Errorf("New(%s) = %v, %v; want dialer", tc.name, dialer, err)
			continue
		}
		if tc.options.Timeout == 0 && dialer.timeout != 10*time.Second {
			t.Errorf("New(%s) timeout = %v, want default 10s", tc.name, dialer.timeout)
		}
		if dialer.tls.MinVersion < tls.VersionTLS12 {
			t.Errorf("New(%s) TLS floor = %x, want at least TLS 1.2", tc.name, dialer.tls.MinVersion)
		}
	}
	invalid := []struct {
		name    string
		route   *url.URL
		options Options
	}{
		{"timeout too small", nil, Options{Timeout: time.Microsecond}},
		{"timeout too large", nil, Options{Timeout: 2 * time.Minute}},
		{"insecure proxy tls", nil, Options{ProxyTLS: &tls.Config{InsecureSkipVerify: true}}},
		{"unsupported scheme", mustRoute(t, "ftp://127.0.0.1:21"), Options{}},
		{"missing host", mustRoute(t, "http:///path"), Options{}},
		{"path present", mustRoute(t, "http://127.0.0.1:8080/path"), Options{}},
		{"query present", mustRoute(t, "http://127.0.0.1:8080/?x=1"), Options{}},
		{"fragment present", mustRoute(t, "http://127.0.0.1:8080/#frag"), Options{}},
	}
	for _, tc := range invalid {
		if dialer, err := New(tc.route, tc.options); !errors.Is(err, ErrConfiguration) || dialer != nil {
			t.Errorf("New(%s) = %v, %v; want nil, ErrConfiguration", tc.name, dialer, err)
		}
	}
	// The route is copied: mutating the caller's URL must not reroute.
	route := mustRoute(t, "http://127.0.0.1:8080")
	dialer, err := New(route, Options{})
	if err != nil {
		t.Fatal(err)
	}
	route.Host = "127.0.0.1:9999"
	if dialer.route.Host != "127.0.0.1:8080" {
		t.Fatalf("dialer route host = %q, want copied 127.0.0.1:8080", dialer.route.Host)
	}
}

func TestDialContextRejectsInvalidTargets(t *testing.T) {
	dialer, err := New(nil, Options{Timeout: time.Second})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	for _, tc := range []struct{ network, target string }{
		{"udp", "127.0.0.1:993"},
		{"", "127.0.0.1:993"},
		{"tcp", "no-port"},
		{"tcp", ":993"},
		{"tcp", "127.0.0.1:0"},
		{"tcp", "127.0.0.1:notaport"},
		{"tcp", "127.0.0.1:70000"},
		{"tcp", "host\r\ninjected:993"},
		{"tcp", strings.Repeat("a", 1025) + ":993"},
	} {
		if conn, err := dialer.DialContext(ctx, tc.network, tc.target); !errors.Is(err, ErrConfiguration) || conn != nil {
			t.Errorf("DialContext(%q, %q) = %v, %v; want nil, ErrConfiguration", tc.network, tc.target, conn, err)
		}
	}
	var nilDialer *Dialer
	if _, err := nilDialer.DialContext(ctx, "tcp", "127.0.0.1:993"); !errors.Is(err, ErrConfiguration) {
		t.Fatalf("nil Dialer error = %v, want ErrConfiguration", err)
	}
}

// echoServer accepts one connection, echoes everything back, and reports the
// first line it received.
func echoServer(t *testing.T) (addr string, firstLine chan string) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	firstLine = make(chan string, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		reader := bufio.NewReader(conn)
		line, _ := reader.ReadString('\n')
		firstLine <- line
		io.WriteString(conn, line)
		io.Copy(conn, reader)
	}()
	return listener.Addr().String(), firstLine
}

func TestDirectDialEchoes(t *testing.T) {
	addr, _ := echoServer(t)
	dialer, err := New(nil, Options{Timeout: 5 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := dialer.DialContext(context.Background(), "tcp", addr)
	if err != nil {
		t.Fatalf("DialContext(direct): %v", err)
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(5 * time.Second))
	if _, err := io.WriteString(conn, "ping\n"); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 5)
	if _, err := io.ReadFull(conn, buf); err != nil || string(buf) != "ping\n" {
		t.Fatalf("echo = %q, %v", buf, err)
	}
}

// fakeConnectProxy records the CONNECT request, then either refuses with the
// given status or accepts, sends greeting bytes in the same flush as the
// response headers, and echoes the tunnel.
func fakeConnectProxy(t *testing.T, status string) (addr string, request chan string) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	request = make(chan string, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		conn.SetDeadline(time.Now().Add(10 * time.Second))
		reader := bufio.NewReader(conn)
		var head strings.Builder
		for {
			line, err := reader.ReadString('\n')
			head.WriteString(line)
			if err != nil || line == "\r\n" {
				break
			}
		}
		request <- head.String()
		if status != "200 OK" {
			io.WriteString(conn, "HTTP/1.1 "+status+"\r\nContent-Length: 0\r\n\r\n")
			return
		}
		io.WriteString(conn, "HTTP/1.1 200 OK\r\n\r\nHELLO")
		io.Copy(conn, reader)
	}()
	return listener.Addr().String(), request
}

func TestHTTPConnectProxyTunnel(t *testing.T) {
	proxyAddr, request := fakeConnectProxy(t, "200 OK")
	route := mustRoute(t, "http://user:secret@"+proxyAddr)
	dialer, err := New(route, Options{Timeout: 5 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := dialer.DialContext(context.Background(), "tcp", "imap.example.com:993")
	if err != nil {
		t.Fatalf("DialContext(proxy): %v", err)
	}
	defer conn.Close()
	head := <-request
	if !strings.HasPrefix(head, "CONNECT imap.example.com:993 ") {
		t.Fatalf("proxy request line = %q", strings.SplitN(head, "\r\n", 2)[0])
	}
	wantAuth := "Proxy-Authorization: Basic " + base64.StdEncoding.EncodeToString([]byte("user:secret"))
	if !strings.Contains(head, wantAuth) {
		t.Fatalf("proxy request missing %q:\n%s", wantAuth, head)
	}
	conn.SetDeadline(time.Now().Add(5 * time.Second))
	// Bytes the proxy sent with the response headers stay readable (buffered).
	greeting := make([]byte, 5)
	if _, err := io.ReadFull(conn, greeting); err != nil || string(greeting) != "HELLO" {
		t.Fatalf("greeting = %q, %v", greeting, err)
	}
	if _, err := io.WriteString(conn, "ping\n"); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 5)
	if _, err := io.ReadFull(conn, buf); err != nil || string(buf) != "ping\n" {
		t.Fatalf("tunnel echo = %q, %v", buf, err)
	}
}

func TestHTTPConnectProxyRefusedAndUnreachable(t *testing.T) {
	proxyAddr, _ := fakeConnectProxy(t, "403 Forbidden")
	dialer, err := New(mustRoute(t, "http://"+proxyAddr), Options{Timeout: 5 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	_, err = dialer.DialContext(context.Background(), "tcp", "imap.example.com:993")
	var routeErr *Error
	if !errors.As(err, &routeErr) || routeErr.Stage != "proxy_refused" || routeErr.Status != 403 {
		t.Fatalf("refused error = %v, want proxy_refused/403", err)
	}

	// A proxy port with nothing listening fails at proxy_connect with a cause.
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	deadAddr := listener.Addr().String()
	listener.Close()
	dialer, err = New(mustRoute(t, "http://"+deadAddr), Options{Timeout: 5 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	_, err = dialer.DialContext(context.Background(), "tcp", "imap.example.com:993")
	if !errors.As(err, &routeErr) || routeErr.Stage != "proxy_connect" || routeErr.Unwrap() == nil {
		t.Fatalf("unreachable error = %v, want proxy_connect with cause", err)
	}
	if routeErr.Error() != "networkroute: proxy_connect failed" {
		t.Fatalf("Error() = %q", routeErr.Error())
	}
}

type timeoutError struct{}

func (timeoutError) Error() string   { return "i/o timeout" }
func (timeoutError) Timeout() bool   { return true }
func (timeoutError) Temporary() bool { return true }

func TestHeaderReaderBudgetAndContextCause(t *testing.T) {
	reader := &headerReader{Reader: strings.NewReader("0123456789"), remaining: 4}
	buf := make([]byte, 16)
	n, err := reader.Read(buf)
	if err != nil || n != 4 || string(buf[:n]) != "0123" {
		t.Fatalf("budgeted read = %d %q, %v", n, buf[:n], err)
	}
	if _, err := reader.Read(buf); err == nil {
		t.Fatal("read past header budget succeeded, want error")
	}
	// Once the tunnel is established the budget no longer applies.
	reader.tunnel = true
	n, err = reader.Read(buf)
	if err != nil || n != 6 || string(buf[:n]) != "456789" {
		t.Fatalf("tunnel read = %d %q, %v", n, buf[:n], err)
	}

	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if got := contextCause(cancelled, errors.New("x")); !errors.Is(got, context.Canceled) {
		t.Fatalf("contextCause(cancelled) = %v", got)
	}
	if got := contextCause(context.Background(), timeoutError{}); !errors.Is(got, context.DeadlineExceeded) {
		t.Fatalf("contextCause(timeout) = %v", got)
	}
	if got := contextCause(context.Background(), errors.New("x")); got != nil {
		t.Fatalf("contextCause(generic) = %v, want nil", got)
	}
}
