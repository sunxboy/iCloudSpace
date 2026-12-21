package mailout

import (
	"context"
	"errors"
	"testing"
)

// Characterization for the Cycle 13 send.go extraction: validation fails
// closed before any storage or provider access, so an invalid request can
// never create a submission whose outcome would need resolving.
func TestCharacterizeSendValidationFailsClosed(t *testing.T) {
	ctx := context.Background()
	var nilService *Service
	if _, err := nilService.Send(ctx, Request{Key: "k1", AddressID: 1}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nil service err=%v", err)
	}
	s := &Service{} // no DB/provider: validation must reject before touching either
	for name, r := range map[string]Request{
		"zero address":     {Key: "k1", AddressID: 0},
		"negative address": {Key: "k1", AddressID: -2},
		"empty key":        {Key: "", AddressID: 1},
		"nul key":          {Key: "k\x001", AddressID: 1},
	} {
		if _, err := s.Send(ctx, r); !errors.Is(err, ErrInvalid) {
			t.Fatalf("%s err=%v", name, err)
		}
	}
}

func TestCharacterizeSameMedia(t *testing.T) {
	if !sameMedia("image/png", "IMAGE/PNG") || !sameMedia("text/plain; charset=utf-8", "text/plain") {
		t.Fatal("equivalent media types must match")
	}
	if sameMedia("image/png", "image/jpeg") || sameMedia("not a media type", "image/png") || sameMedia("image/png", "") {
		t.Fatal("different or malformed media types must not match")
	}
}
