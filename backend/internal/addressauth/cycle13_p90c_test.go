package addressauth

import (
	"context"
	"testing"
)

// Characterization (Cycle 13 batch C): Refresh input gates run before
// any storage access, in secret -> selector -> purpose order.
func TestCycle13RefreshInputGates(t *testing.T) {
	ctx := context.Background()
	var nilAuthority *Authority
	if _, err := nilAuthority.Refresh(ctx, RefreshRequest{ClientID: "c", RefreshToken: "r"}); err != ErrUnauthenticated {
		t.Fatalf("nil authority: %v", err)
	}
	a := &Authority{}
	if _, err := a.Refresh(ctx, RefreshRequest{ClientID: "", RefreshToken: "r"}); err != ErrUnauthenticated {
		t.Fatalf("empty client: %v", err)
	}
	if _, err := a.Refresh(ctx, RefreshRequest{ClientID: "c", RefreshToken: "bad\nsecret"}); err != ErrUnauthenticated {
		t.Fatalf("control char secret: %v", err)
	}
	if _, err := a.Refresh(ctx, RefreshRequest{ClientID: "c", RefreshToken: "r", Selector: Selector{AddressID: -1}}); err != ErrUnauthenticated {
		t.Fatalf("bad selector: %v", err)
	}
	if _, err := a.Refresh(ctx, RefreshRequest{ClientID: "c", RefreshToken: "r", Purposes: []Purpose{"bogus"}}); err != ErrInvalid {
		t.Fatalf("bad purpose: %v", err)
	}
}
