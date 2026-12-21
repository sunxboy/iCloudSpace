package addressauth

import (
	"context"
	"errors"
	"testing"
)

// Characterization (Cycle 12 Task C): modern grant mapping and request fence.
func TestCycle12P90CModernGrants(t *testing.T) {
	var bundle Bundle
	bundle.API.Key = "api"
	bundle.IMAP.Password = "imap"
	bundle.OAuth.ClientID = "client"
	bundle.OAuth.RefreshToken = "refresh"
	want := []secretGrant{
		{"mail_read", "api_key", "api"},
		{"mail_consume", "api_key", "api"},
		{"raw_read", "api_key", "api"},
		{"imap_login", "imap_password", "imap"},
		{"oauth_client", "client_id", "client"},
		{"oauth_refresh", "refresh_token", "refresh"},
	}
	got := modernGrants(bundle)
	if len(got) != len(want) {
		t.Fatalf("grants = %+v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("grant %d = %+v, want %+v", i, got[i], want[i])
		}
	}
}

func TestCycle12P90CEnsurePendingInvalid(t *testing.T) {
	var authority *Authority
	if _, err := authority.EnsurePendingBundle(context.Background(),
		EnsurePendingRequest{AddressID: 1, Generation: 1, DeliveryKey: "d", OwnerKey: "o"}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil authority err = %v", err)
	}
	authority = &Authority{}
	for _, request := range []EnsurePendingRequest{
		{AddressID: 0, Generation: 1, DeliveryKey: "d", OwnerKey: "o"},
		{AddressID: 1, Generation: 0, DeliveryKey: "d", OwnerKey: "o"},
		{AddressID: 1, Generation: 1, DeliveryKey: "", OwnerKey: "o"},
		{AddressID: 1, Generation: 1, DeliveryKey: "d", OwnerKey: "bad\nkey"},
	} {
		if _, err := authority.EnsurePendingBundle(context.Background(), request); !errors.Is(err, ErrInvalid) {
			t.Errorf("request %+v err = %v, want ErrInvalid", request, err)
		}
	}
}

func TestCycle12P90CPendingAPIKeyMatches(t *testing.T) {
	hash := Hash("api-key")
	other := Hash("other-key")
	grant := func(kind string, h [32]byte) grantFact {
		return grantFact{Kind: kind, Hash: h[:]}
	}
	cases := []struct {
		name   string
		grants []grantFact
		want   bool
	}{
		{"no grants", nil, false},
		{"only other kinds", []grantFact{grant("imap_password", hash)}, false},
		{"one match", []grantFact{grant("api_key", hash)}, true},
		{"match plus other kind", []grantFact{grant("api_key", hash), grant("imap_password", other)}, true},
		{"one mismatch", []grantFact{grant("api_key", other)}, false},
		{"match then mismatch", []grantFact{grant("api_key", hash), grant("api_key", other)}, false},
		{"short hash", []grantFact{{Kind: "api_key", Hash: []byte{1, 2, 3}}}, false},
	}
	for _, tc := range cases {
		if got := pendingAPIKeyMatches(tc.grants, "api-key"); got != tc.want {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}
