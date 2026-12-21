package healthprobe_test

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"icloudspace/internal/healthprobe"
)

func serve(t *testing.T, handler http.HandlerFunc) string {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	return strings.TrimPrefix(srv.URL, "http://")
}

func TestProbeAcceptsOKHealthz(t *testing.T) {
	var method, path string
	addr := serve(t, func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		w.Write([]byte(`{"status":"ok"}`))
	})
	if !healthprobe.Probe(context.Background(), addr) {
		t.Fatal("healthy loopback listener rejected")
	}
	if method != http.MethodGet || path != "/healthz" {
		t.Fatalf("probe requested %s %s", method, path)
	}
	// localhost (any case) naming the same listener is also accepted.
	_, port, _ := net.SplitHostPort(addr)
	if !healthprobe.Probe(context.Background(), "LOCALHOST:"+port) {
		t.Fatal("localhost address rejected")
	}
}

func TestProbeRejectsUnhealthyResponses(t *testing.T) {
	cases := []struct {
		name    string
		handler http.HandlerFunc
	}{
		{"wrong status field", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte(`{"status":"starting"}`)) }},
		{"missing status field", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte(`{}`)) }},
		{"non-200", func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusServiceUnavailable)
			w.Write([]byte(`{"status":"ok"}`))
		}},
		{"redirect not followed", func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "/healthz", http.StatusFound)
		}},
		{"invalid json", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte(`ok`)) }},
		{"trailing data", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte(`{"status":"ok"}extra`)) }},
		{"oversized body", func(w http.ResponseWriter, _ *http.Request) {
			w.Write([]byte(`{"status":"ok","pad":"` + strings.Repeat("x", 1100) + `"}`))
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if healthprobe.Probe(context.Background(), serve(t, tc.handler)) {
				t.Fatal("unhealthy response accepted")
			}
		})
	}
}

func TestProbeRejectsNonLoopbackAndMalformedAddresses(t *testing.T) {
	for _, addr := range []string{
		"", "127.0.0.1", "127.0.0.1:", "127.0.0.1:0", "127.0.0.1:65536",
		"127.0.0.1:http", "192.0.2.1:8080", "0.0.0.0:8080", "[::]:8080",
		"example.com:8080", "localhost:0", "127.0.0.1:8080:extra",
	} {
		if healthprobe.Probe(context.Background(), addr) {
			t.Fatalf("address %q accepted", addr)
		}
	}
}

func TestProbeClosedPortAndCancelledContext(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close()
	if healthprobe.Probe(context.Background(), addr) {
		t.Fatal("closed port reported healthy")
	}
	healthy := serve(t, func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte(`{"status":"ok"}`)) })
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if healthprobe.Probe(ctx, healthy) {
		t.Fatal("cancelled context reported healthy")
	}
}

func TestProbeIPv6Loopback(t *testing.T) {
	ln, err := net.Listen("tcp", "[::1]:0")
	if err != nil {
		t.Skipf("IPv6 loopback unavailable: %v", err)
	}
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Write([]byte(`{"status":"ok"}`))
	})}
	go srv.Serve(ln)
	defer srv.Close()
	if !healthprobe.Probe(context.Background(), ln.Addr().String()) {
		t.Fatal("IPv6 loopback listener rejected")
	}
}
