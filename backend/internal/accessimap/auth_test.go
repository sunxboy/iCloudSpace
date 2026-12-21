package accessimap

// Characterization tests for parseXOAUTH2 and the SASL exchange, written
// before the Cycle 8 helper extraction. Hermetic: pure parsing, no network.

import (
	"errors"
	"strings"
	"testing"

	"github.com/emersion/go-imap/v2/imapserver"
)

func xoauth2Response(fields ...string) []byte {
	return []byte(strings.Join(fields, "\x01") + "\x01\x01")
}

func TestParseXOAUTH2Accepts(t *testing.T) {
	cases := []struct {
		name        string
		response    []byte
		user, token string
	}{
		{"user and bearer", xoauth2Response("user=alice@example.com", "auth=Bearer tok-123"), "alice@example.com", "tok-123"},
		{"auth first", xoauth2Response("auth=Bearer tok-123", "user=alice@example.com"), "alice@example.com", "tok-123"},
		{"host and port hints ignored", xoauth2Response("user=alice@example.com", "host=imap.example.com", "port=993", "auth=Bearer tok-123"), "alice@example.com", "tok-123"},
		{"token may contain equals", xoauth2Response("user=alice", "auth=Bearer abc=def=="), "alice", "abc=def=="},
		{"user at length limit", xoauth2Response("user="+strings.Repeat("a", 320), "auth=Bearer t"), strings.Repeat("a", 320), "t"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			user, token, err := parseXOAUTH2(tc.response)
			if err != nil || user != tc.user || token != tc.token {
				t.Fatalf("parseXOAUTH2 = %q, %q, %v; want %q, %q, nil", user, token, err, tc.user, tc.token)
			}
		})
	}
}

func TestParseXOAUTH2Rejects(t *testing.T) {
	cases := []struct {
		name     string
		response []byte
	}{
		{"empty", nil},
		{"no terminator", []byte("user=alice\x01auth=Bearer t")},
		{"single terminator byte", []byte("user=alice\x01auth=Bearer t\x01")},
		{"invalid utf8", []byte("user=\xff\x01auth=Bearer t\x01\x01")},
		{"oversized", xoauth2Response("user=alice", "auth=Bearer "+strings.Repeat("t", 8192))},
		{"duplicate user", xoauth2Response("user=alice", "user=bob", "auth=Bearer t")},
		{"duplicate host", xoauth2Response("user=alice", "host=a", "host=b", "auth=Bearer t")},
		{"unknown key", xoauth2Response("user=alice", "scope=mail", "auth=Bearer t")},
		{"capitalised key", xoauth2Response("User=alice", "auth=Bearer t")},
		{"field without equals", xoauth2Response("user=alice", "auth", "auth=Bearer t")},
		{"empty field", xoauth2Response("user=alice", "", "auth=Bearer t")},
		{"control byte in value", xoauth2Response("user=al\x7fice", "auth=Bearer t")},
		{"newline in value", xoauth2Response("user=alice", "auth=Bearer t\n")},
		{"auth without bearer prefix", xoauth2Response("user=alice", "auth=Basic abc")},
		{"bearer with empty token", xoauth2Response("user=alice", "auth=Bearer ")},
		{"token with space", xoauth2Response("user=alice", "auth=Bearer a b")},
		{"token with tab", xoauth2Response("user=alice", "auth=Bearer a\tb")},
		{"missing user", xoauth2Response("auth=Bearer t")},
		{"empty user", xoauth2Response("user=", "auth=Bearer t")},
		{"user over length limit", xoauth2Response("user="+strings.Repeat("a", 321), "auth=Bearer t")},
		{"missing auth", xoauth2Response("user=alice")},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			user, token, err := parseXOAUTH2(tc.response)
			if !errors.Is(err, imapserver.ErrAuthFailed) || user != "" || token != "" {
				t.Fatalf("parseXOAUTH2 = %q, %q, %v; want empty, empty, ErrAuthFailed", user, token, err)
			}
		})
	}
}

func TestXOAUTH2ExchangeChallengeThenAccept(t *testing.T) {
	var gotUser, gotToken string
	server := newXOAUTH2Server(func(user, token string) error {
		gotUser, gotToken = user, token
		return nil
	})
	challenge, done, err := server.Next(nil)
	if err != nil || done || len(challenge) != 0 {
		t.Fatalf("initial Next = %q, %v, %v; want empty challenge, not done, nil", challenge, done, err)
	}
	_, done, err = server.Next(xoauth2Response("user=alice@example.com", "auth=Bearer tok-123"))
	if err != nil || !done {
		t.Fatalf("response Next done=%v err=%v; want done, nil", done, err)
	}
	if gotUser != "alice@example.com" || gotToken != "tok-123" {
		t.Fatalf("accept got %q/%q", gotUser, gotToken)
	}
	if _, _, err = server.Next(xoauth2Response("user=alice@example.com", "auth=Bearer tok-123")); !errors.Is(err, imapserver.ErrAuthFailed) {
		t.Fatalf("Next after finish err=%v; want ErrAuthFailed", err)
	}
}

func TestXOAUTH2ExchangeDirectResponseAndFailures(t *testing.T) {
	acceptErr := errors.New("authority denied")
	called := false
	server := newXOAUTH2Server(func(string, string) error { called = true; return acceptErr })
	if _, done, err := server.Next(xoauth2Response("user=alice", "auth=Bearer t")); done || !errors.Is(err, acceptErr) || !called {
		t.Fatalf("direct Next done=%v err=%v called=%v; want accept error", done, err, called)
	}

	called = false
	server = newXOAUTH2Server(func(string, string) error { called = true; return nil })
	if _, _, err := server.Next([]byte("garbage")); !errors.Is(err, imapserver.ErrAuthFailed) || called {
		t.Fatalf("invalid Next err=%v called=%v; want ErrAuthFailed, accept not called", err, called)
	}
	// A nil response after the challenge is a parse failure, not a re-challenge.
	server = newXOAUTH2Server(func(string, string) error { return nil })
	if _, _, err := server.Next(nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err := server.Next(nil); !errors.Is(err, imapserver.ErrAuthFailed) {
		t.Fatalf("second nil Next err=%v; want ErrAuthFailed", err)
	}
}
