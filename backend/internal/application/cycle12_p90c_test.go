package application

import (
	"testing"

	"icloudspace/internal/accounts"
	"icloudspace/internal/provider/applemail"
)

// Characterization (Cycle 12 Task C): closing an unbuilt assembly is safe.
func TestCycle12P90CAssemblyCloseEmpty(t *testing.T) {
	var app *Assembly
	if err := app.Close(); err != nil {
		t.Fatalf("nil assembly Close = %v", err)
	}
	if err := (&Assembly{}).Close(); err != nil {
		t.Fatalf("empty assembly Close = %v", err)
	}
}

func TestCycle12P90CDraftAccountEligible(t *testing.T) {
	dsid := "12345"
	mailbox := applemail.AppleMailbox{SourceID: 1, PrincipalRevision: 2, AppleID: "Owner@Example.com", DSID: "12345"}
	account := accounts.Revealed{Source: accounts.Metadata{Kind: accounts.AppleDirect,
		Apple: &accounts.ApplePrincipal{AppleID: "owner@example.com", Revision: 2, DSID: &dsid}}}
	if !draftAccountEligible(account, mailbox) {
		t.Fatal("exact principal (case-insensitive Apple ID) must be eligible")
	}
	mutations := []func(*accounts.Revealed){
		func(a *accounts.Revealed) { a.Source.Kind = accounts.Custom },
		func(a *accounts.Revealed) { a.Source.Apple = nil },
		func(a *accounts.Revealed) { a.Source.Apple.Revision = 3 },
		func(a *accounts.Revealed) { a.Source.Apple.AppleID = "other@example.com" },
		func(a *accounts.Revealed) { a.Source.Apple.DSID = nil },
		func(a *accounts.Revealed) { other := "999"; a.Source.Apple.DSID = &other },
	}
	for i, mutate := range mutations {
		changed := account
		principal := *account.Source.Apple
		changed.Source.Apple = &principal
		mutate(&changed)
		if draftAccountEligible(changed, mailbox) {
			t.Errorf("mutation %d must be ineligible", i)
		}
	}
}
