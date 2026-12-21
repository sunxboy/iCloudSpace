package addresses

import "testing"

// Characterization (Cycle 13 batch C): ValidateDirectory identity checks
// and operation input gates that CreateHME/DeleteHME rely on.
func TestCycle13ValidateDirectory(t *testing.T) {
	good := Directory{
		Subject: "subj", Complete: true, SelectedForward: "Fwd@Example.com",
		ForwardAddresses: []string{"fwd@example.com", "other@example.com"},
		Entries: []RemoteAddress{
			{ID: "r1", Address: "A@iCloud.com", Forward: "fwd@example.com", Active: true, Label: "x"},
			{ID: "r2", Address: "b@icloud.com", Forward: "other@example.com"},
		},
	}
	out, err := ValidateDirectory(good, "subj", "fwd@example.com")
	if err != nil {
		t.Fatal(err)
	}
	if out.SelectedForward != "fwd@example.com" || out.Entries[0].Address != "a@icloud.com" {
		t.Fatalf("normalization lost: %+v", out)
	}
	// A genuinely complete empty array is valid evidence of absence.
	empty := good
	empty.Entries = []RemoteAddress{}
	if _, err := ValidateDirectory(empty, "subj", "fwd@example.com"); err != nil {
		t.Fatal(err)
	}
	bad := []func(*Directory){
		func(d *Directory) { d.Complete = false },
		func(d *Directory) { d.Subject = "other" },
		func(d *Directory) { d.Entries = nil },
		func(d *Directory) { d.ForwardAddresses = nil },
		func(d *Directory) { d.ForwardAddresses = []string{"fwd@example.com", "FWD@example.com"} },
		func(d *Directory) { d.SelectedForward = "missing@example.com" },
		func(d *Directory) { d.Entries[1].ID = "r1" },
		func(d *Directory) { d.Entries[1].Address = "a@icloud.com" },
		func(d *Directory) { d.Entries[0].Forward = "missing@example.com" },
		func(d *Directory) { d.Entries[0].ID = "" },
		func(d *Directory) { d.Entries[0].Address = "not-an-address" },
	}
	for i, mutate := range bad {
		d := good
		d.Entries = append([]RemoteAddress(nil), good.Entries...)
		d.ForwardAddresses = append([]string(nil), good.ForwardAddresses...)
		mutate(&d)
		if _, err := ValidateDirectory(d, "subj", "fwd@example.com"); err != ErrDirectory {
			t.Fatalf("case %d: err=%v want ErrDirectory", i, err)
		}
	}
	if _, err := ValidateDirectory(good, "", "fwd@example.com"); err != ErrDirectory {
		t.Fatalf("empty subject: %v", err)
	}
	if _, err := ValidateDirectory(good, "subj", "bad"); err != ErrDirectory {
		t.Fatalf("bad forward: %v", err)
	}
}

func TestCycle13OperationGates(t *testing.T) {
	if !operationKey("a_B-9") || operationKey("") || operationKey("has space") || operationKey("dot.key") {
		t.Fatal("operationKey charset")
	}
	in := HMECreateInput{SourceID: 1, RequestKey: "k1", ExpectedRevision: 2, Label: "x", OwnerKey: "owner", CredentialProfile: "mailbox"}
	if !validHMEInput(in) {
		t.Fatal("valid input rejected")
	}
	for _, mutate := range []func(*HMECreateInput){
		func(v *HMECreateInput) { v.SourceID = 0 },
		func(v *HMECreateInput) { v.RequestKey = "bad key" },
		func(v *HMECreateInput) { v.ExpectedRevision = 0 },
		func(v *HMECreateInput) { v.OwnerKey = "" },
		func(v *HMECreateInput) { v.CredentialProfile = "other" },
	} {
		v := in
		mutate(&v)
		if validHMEInput(v) {
			t.Fatalf("invalid input accepted: %+v", v)
		}
	}
	src := source{Revision: 3, PrincipalRevision: 4, Generation: 5, Subject: "subj"}
	r := operationRequest{SourceRevision: 3, PrincipalRevision: 4, SourceGeneration: 5}
	if !sameSource(src, r) {
		t.Fatal("sameSource equal rejected")
	}
	r.SourceGeneration = 6
	if sameSource(src, r) {
		t.Fatal("sameSource generation drift accepted")
	}
	src.Subject = ""
	r.SourceGeneration = 5
	if sameSource(src, r) {
		t.Fatal("sameSource empty subject accepted")
	}
}
