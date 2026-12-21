package httpapi

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
)

func proxyAuth(t *testing.T, secure bool, trusted ...string) *ManagementAuth {
	t.Helper()
	auth := &ManagementAuth{secure: secure}
	for _, prefix := range trusted {
		parsed, err := netip.ParsePrefix(prefix)
		if err != nil {
			t.Fatalf("ParsePrefix(%q): %v", prefix, err)
		}
		auth.trustedProxies = append(auth.trustedProxies, parsed)
	}
	return auth
}

func proxyRequest(remoteAddr, host string, headers map[string][]string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "http://"+host+"/", nil)
	r.RemoteAddr = remoteAddr
	r.Host = host
	for name, values := range headers {
		for _, value := range values {
			r.Header.Add(name, value)
		}
	}
	return r
}

func TestRequestSourceUntrustedPeerIgnoresForwardedHeaders(t *testing.T) {
	auth := proxyAuth(t, false, "10.0.0.0/8")
	r := proxyRequest("203.0.113.9:443", "internal.example", map[string][]string{
		"X-Forwarded-Proto": {"https"},
		"X-Forwarded-Host":  {"public.example"},
		"X-Forwarded-For":   {"198.51.100.7"},
		"X-Real-IP":         {"198.51.100.8"},
	})
	got := auth.requestSource(r)
	if got.address.String() != "203.0.113.9" || got.scheme != "http" || got.host != "internal.example" {
		t.Fatalf("requestSource = %+v, want peer address, http, request host", got)
	}
}

func TestRequestSourceTrustedProxyAppliesForwardedHeaders(t *testing.T) {
	auth := proxyAuth(t, false, "10.0.0.0/8")
	r := proxyRequest("10.0.0.2:443", "internal.example", map[string][]string{
		"X-Forwarded-Proto": {"https"},
		"X-Forwarded-Host":  {"public.example:8443"},
		// Leftmost entry is client-spoofable; the walk stops at the first
		// untrusted hop nearest the peer (198.51.100.7), never reaching it.
		"X-Forwarded-For": {"192.0.2.1, 198.51.100.7, 10.0.0.1"},
	})
	got := auth.requestSource(r)
	if got.address.String() != "198.51.100.7" || got.scheme != "https" || got.host != "public.example:8443" {
		t.Fatalf("requestSource = %+v, want first untrusted hop, https, forwarded host", got)
	}
}

func TestRequestSourceTrustedChainFullyTrustedUsesLeftmost(t *testing.T) {
	auth := proxyAuth(t, false, "10.0.0.0/8")
	r := proxyRequest("10.0.0.2:443", "internal.example", map[string][]string{
		"X-Forwarded-For": {"10.0.0.9, 10.0.0.1"},
	})
	if got := auth.requestSource(r); got.address.String() != "10.0.0.9" {
		t.Fatalf("address = %v, want leftmost fully-trusted hop 10.0.0.9", got.address)
	}
}

func TestRequestSourceMalformedChainResetsToPeer(t *testing.T) {
	auth := proxyAuth(t, false, "10.0.0.0/8")
	r := proxyRequest("10.0.0.2:443", "internal.example", map[string][]string{
		"X-Forwarded-For": {"198.51.100.7, not-an-ip"},
	})
	if got := auth.requestSource(r); got.address.String() != "10.0.0.2" {
		t.Fatalf("address = %v, want peer 10.0.0.2 after malformed hop", got.address)
	}
}

func TestRequestSourceRealIPOnlyWithoutForwardedFor(t *testing.T) {
	auth := proxyAuth(t, false, "10.0.0.0/8")
	r := proxyRequest("10.0.0.2:443", "internal.example", map[string][]string{
		"X-Real-IP": {"198.51.100.8"},
	})
	if got := auth.requestSource(r); got.address.String() != "198.51.100.8" {
		t.Fatalf("address = %v, want X-Real-IP 198.51.100.8", got.address)
	}

	r = proxyRequest("10.0.0.2:443", "internal.example", map[string][]string{
		"X-Forwarded-For": {"198.51.100.7"},
		"X-Real-IP":       {"198.51.100.8"},
	})
	if got := auth.requestSource(r); got.address.String() != "198.51.100.7" {
		t.Fatalf("address = %v, want X-Forwarded-For to win over X-Real-IP", got.address)
	}

	r = proxyRequest("10.0.0.2:443", "internal.example", map[string][]string{
		"X-Real-IP": {"bogus"},
	})
	if got := auth.requestSource(r); got.address.String() != "10.0.0.2" {
		t.Fatalf("address = %v, want peer when X-Real-IP is malformed", got.address)
	}
}

func TestRequestSourceRejectsAmbiguousOrInvalidForwardedValues(t *testing.T) {
	auth := proxyAuth(t, false, "10.0.0.0/8")
	cases := []struct {
		name    string
		headers map[string][]string
	}{
		{"duplicate proto", map[string][]string{"X-Forwarded-Proto": {"https", "https"}}},
		{"unknown proto", map[string][]string{"X-Forwarded-Proto": {"gopher"}}},
		{"duplicate host", map[string][]string{"X-Forwarded-Host": {"a.example", "b.example"}}},
		{"host with path", map[string][]string{"X-Forwarded-Host": {"a.example/path"}}},
		{"host with zero port", map[string][]string{"X-Forwarded-Host": {"a.example:0"}}},
		{"host with space", map[string][]string{"X-Forwarded-Host": {"a example"}}},
		{"duplicate forwarded-for", map[string][]string{"X-Forwarded-For": {"198.51.100.7", "198.51.100.8"}}},
		{"oversized forwarded-for", map[string][]string{"X-Forwarded-For": {strings.Repeat("1", 4097)}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := auth.requestSource(proxyRequest("10.0.0.2:443", "internal.example", tc.headers))
			if got.address.String() != "10.0.0.2" || got.scheme != "http" || got.host != "internal.example" {
				t.Fatalf("requestSource = %+v, want unchanged peer source", got)
			}
		})
	}
}

func TestRequestSourceTLSPeerAndIPv4MappedAddress(t *testing.T) {
	auth := proxyAuth(t, false)
	r := proxyRequest("[::ffff:203.0.113.9]:443", "internal.example", nil)
	r.TLS = &tls.ConnectionState{}
	got := auth.requestSource(r)
	if got.address.String() != "203.0.113.9" || got.scheme != "https" {
		t.Fatalf("requestSource = %+v, want unmapped IPv4 address and https", got)
	}
}

func TestClientAddressAndCookieSecure(t *testing.T) {
	auth := proxyAuth(t, false)
	if got := auth.clientAddress(proxyRequest("203.0.113.9:443", "h.example", nil)); got != "203.0.113.9" {
		t.Fatalf("clientAddress = %q, want 203.0.113.9", got)
	}
	if got := auth.clientAddress(proxyRequest("not-an-address", "h.example", nil)); got != "unknown" {
		t.Fatalf("clientAddress = %q, want unknown", got)
	}
	plain := proxyRequest("203.0.113.9:443", "h.example", nil)
	if auth.cookieSecure(plain) {
		t.Fatal("cookieSecure = true for plain http without secure flag")
	}
	if !proxyAuth(t, true).cookieSecure(plain) {
		t.Fatal("cookieSecure = false despite secure flag")
	}
	secure := proxyRequest("203.0.113.9:443", "h.example", nil)
	secure.TLS = &tls.ConnectionState{}
	if !auth.cookieSecure(secure) {
		t.Fatal("cookieSecure = false for TLS request")
	}
}

func TestValidAuthority(t *testing.T) {
	for _, value := range []string{"example.com", "example.com:8443", "[::1]:8443", "localhost"} {
		if !validAuthority(value) {
			t.Errorf("validAuthority(%q) = false, want true", value)
		}
	}
	for _, value := range []string{"", "example.com:0", "example.com:99999", "user@example.com", "example.com?x=1", "example.com#frag", "exa mple.com", "example.com\\path"} {
		if validAuthority(value) {
			t.Errorf("validAuthority(%q) = true, want false", value)
		}
	}
}
