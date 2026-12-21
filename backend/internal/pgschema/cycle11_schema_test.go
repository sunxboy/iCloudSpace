package pgschema

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestCycle11ReadinessAndDigest(t *testing.T) {
	if err := (Inspection{State: Ready, ServerVersion: 170000}).readinessError(); err != nil {
		t.Errorf("ready err=%v", err)
	}
	cases := []struct {
		in   Inspection
		want error
	}{
		{Inspection{State: Empty, ServerVersion: 160000, Reason: "r"}, ErrUninitialized},
		{Inspection{State: Foreign, ServerVersion: 170000, Reason: "r"}, ErrForeign},
		{Inspection{State: Partial, ServerVersion: 170000, Reason: "r"}, ErrPartial},
		{Inspection{State: Incompatible, ServerVersion: 170000, Reason: "r"}, ErrIncompatible},
		{Inspection{State: UpgradeRequired, ServerVersion: 170000, Reason: "r"}, ErrIncompatible},
		{Inspection{State: Empty, ServerVersion: 150000, Reason: "r"}, ErrUnsupportedPG},
		{Inspection{State: Empty, ServerVersion: 180000, Reason: "r"}, ErrUnsupportedPG},
	}
	for _, c := range cases {
		if err := c.in.readinessError(); !errors.Is(err, c.want) {
			t.Errorf("%+v err=%v want %v", c.in, err, c.want)
		}
	}
	if !isDigest(strings.Repeat("a1", 32)) || isDigest(strings.Repeat("A1", 32)) || isDigest("abc") || isDigest(strings.Repeat("g", 64)) {
		t.Error("isDigest semantics changed")
	}
	if _, err := InitializeAtomic(context.Background(), nil, nil); err == nil {
		t.Error("nil db must fail")
	}
	if err := ValidateLedger(nil); !errors.Is(err, ErrUninitialized) {
		t.Errorf("empty ledger err=%v", err)
	}
}
