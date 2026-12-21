package mailview

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestCycle11NewValidationAndValidKey(t *testing.T) {
	if _, err := New(context.Background(), nil, "inst", nil, nil, Options{}); !errors.Is(err, ErrInvalid) {
		t.Errorf("nil deps err=%v", err)
	}
	for _, key := range []string{"", strings.Repeat("k", 257), "a\x00b", "a\nb", "\xff"} {
		if validKey(key) {
			t.Errorf("validKey(%q) must be false", key)
		}
	}
	if !validKey("installation-1") || !validKey(strings.Repeat("k", 256)) {
		t.Error("validKey boundary must be true")
	}
}

func TestCycle11ValidLimits(t *testing.T) {
	if !validLimits(DefaultLimits()) {
		t.Fatal("default limits must be valid")
	}
	zero := DefaultLimits()
	zero.Parts = 0
	if validLimits(zero) {
		t.Fatal("zero Parts must be invalid")
	}
	zero = DefaultLimits()
	zero.MessageBytes = 0
	if validLimits(zero) {
		t.Fatal("zero MessageBytes must be invalid")
	}
}
