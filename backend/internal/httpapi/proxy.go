package httpapi

import (
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
)

type requestSource struct {
	address netip.Addr
	scheme  string
	host    string
}

func (a *ManagementAuth) trusted(address netip.Addr) bool {
	for _, prefix := range a.trustedProxies {
		if prefix.Contains(address) {
			return true
		}
	}
	return false
}

func (a *ManagementAuth) requestSource(r *http.Request) requestSource {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	address, _ := netip.ParseAddr(host)
	address = address.Unmap()
	result := requestSource{address: address, scheme: "http", host: r.Host}
	if r.TLS != nil {
		result.scheme = "https"
	}
	if !a.trusted(address) {
		return result
	}
	if forwarded, ok := oneHeader(r, "X-Forwarded-Proto"); ok && (forwarded == "http" || forwarded == "https") {
		result.scheme = forwarded
	}
	if forwarded, ok := oneHeader(r, "X-Forwarded-Host"); ok && validAuthority(forwarded) {
		result.host = forwarded
	}
	result.address = a.forwardedAddress(r, address)
	return result
}

// forwardedAddress resolves the client address behind a trusted proxy peer.
// X-Real-IP applies only when no X-Forwarded-For header is present at all;
// otherwise the chain is walked from the nearest hop, starting at the real
// peer, so a client-provided leftmost value never overrides the first
// untrusted hop. A malformed hop resets the result to the peer.
func (a *ManagementAuth) forwardedAddress(r *http.Request, peer netip.Addr) netip.Addr {
	address := peer
	forwarded, ok := oneHeader(r, "X-Forwarded-For")
	if len(r.Header.Values("X-Forwarded-For")) == 0 {
		if value, present := oneHeader(r, "X-Real-IP"); present {
			if realIP, err := netip.ParseAddr(value); err == nil {
				address = realIP.Unmap()
			}
		}
		return address
	}
	if ok && len(forwarded) <= 4096 {
		chain := strings.Split(forwarded, ",")
		for i := len(chain) - 1; i >= 0 && a.trusted(address); i-- {
			next, err := netip.ParseAddr(strings.TrimSpace(chain[i]))
			if err != nil {
				return peer
			}
			address = next.Unmap()
		}
	}
	return address
}

func oneHeader(r *http.Request, name string) (string, bool) {
	values := r.Header.Values(name)
	if len(values) != 1 || values[0] == "" {
		return "", false
	}
	return values[0], true
}

func validAuthority(value string) bool {
	u, err := url.Parse("https://" + value)
	if err != nil || u.Host != value || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || strings.ContainsAny(value, " ,\\\t\r\n") {
		return false
	}
	if port := u.Port(); port != "" {
		number, err := strconv.ParseUint(port, 10, 16)
		return err == nil && number != 0
	}
	return true
}

func (a *ManagementAuth) clientAddress(r *http.Request) string {
	peer := a.requestSource(r)
	if peer.address.IsValid() {
		return peer.address.String()
	}
	return "unknown"
}

func (a *ManagementAuth) cookieSecure(r *http.Request) bool {
	return a.secure || a.requestSource(r).scheme == "https"
}
