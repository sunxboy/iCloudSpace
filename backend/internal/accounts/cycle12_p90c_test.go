package accounts

import "testing"

// Characterization (Cycle 12 Task C): patch application semantics.
func TestCycle12P90CApplyPatch(t *testing.T) {
	input := CreateInput{Kind: AppleDirect, DisplayName: "old", Enabled: true,
		Apple: &PrincipalInput{AppleID: "a@example.com", Region: "global"}}
	kind := Custom
	name := "new"
	enabled := false
	applyPatch(&input, Patch{Kind: &kind, DisplayName: &name, Enabled: &enabled})
	if input.Kind != Custom || input.DisplayName != "new" || input.Enabled || input.Apple != nil {
		t.Fatalf("patched input = %+v apple=%+v", input, input.Apple)
	}
	// A principal patch copies the value, it does not alias the caller's.
	principal := PrincipalInput{AppleID: "b@example.com", Region: "china"}
	applyPatch(&input, Patch{Apple: &principal})
	principal.AppleID = "mutated@example.com"
	if input.Apple == nil || input.Apple.AppleID != "b@example.com" {
		t.Fatalf("principal aliasing: %+v", input.Apple)
	}
	// Nil fields leave values untouched.
	applyPatch(&input, Patch{})
	if input.DisplayName != "new" || input.Apple.Region != "china" {
		t.Fatalf("empty patch changed input: %+v", input)
	}
}

func TestCycle12P90CSamePrincipal(t *testing.T) {
	if !samePrincipal(nil, nil) {
		t.Fatal("both nil must match")
	}
	if samePrincipal(&ApplePrincipal{AppleID: "a", Region: "g"}, nil) ||
		samePrincipal(nil, &PrincipalInput{AppleID: "a", Region: "g"}) {
		t.Fatal("nil vs present must differ")
	}
	if !samePrincipal(&ApplePrincipal{AppleID: "a", Region: "g", Revision: 9},
		&PrincipalInput{AppleID: "a", Region: "g"}) {
		t.Fatal("revision must not affect principal identity")
	}
	if samePrincipal(&ApplePrincipal{AppleID: "a", Region: "g"},
		&PrincipalInput{AppleID: "a", Region: "c"}) {
		t.Fatal("region change must differ")
	}
}

func TestCycle12P90CPatchChangeKindAndNextMetadata(t *testing.T) {
	previous := Metadata{Kind: AppleDirect, DisplayName: "old", AddressNamespace: "ns",
		Endpoint:      Endpoint{Host: "imap.example.com", Port: 993, Username: "u"},
		AddressSuffix: "@icloud.com", Enabled: true, Revision: 3,
		SourceGeneration: 2, CredentialGeneration: 4, UpdatedAt: 100,
		Apple: &ApplePrincipal{AppleID: "a@example.com", Region: "global", Revision: 1}}
	credentials := Credentials{Version: 1, IMAPPassword: "pw"}
	base := CreateInput{Kind: AppleDirect, DisplayName: "old", AddressNamespace: "ns",
		Endpoint: previous.Endpoint, AddressSuffix: "@icloud.com", Enabled: true,
		Credentials: credentials, Apple: &PrincipalInput{AppleID: "a@example.com", Region: "global"}}
	if p, i, s, c := patchChangeKind(previous, base, credentials); p || i || s || c {
		t.Fatalf("unchanged patch classified p=%v i=%v s=%v c=%v", p, i, s, c)
	}
	endpointOnly := base
	endpointOnly.Endpoint.Port = 143
	if p, i, s, c := patchChangeKind(previous, endpointOnly, credentials); p || i || !s || c {
		t.Fatalf("endpoint-only p=%v i=%v s=%v c=%v", p, i, s, c)
	}
	identity := base
	identity.AddressSuffix = "@me.com"
	if p, i, s, c := patchChangeKind(previous, identity, credentials); p || !i || !s || c {
		t.Fatalf("identity p=%v i=%v s=%v c=%v", p, i, s, c)
	}
	principal := base
	principal.Apple = &PrincipalInput{AppleID: "b@example.com", Region: "global"}
	if p, i, s, c := patchChangeKind(previous, principal, credentials); !p || !i || !s || c {
		t.Fatalf("principal p=%v i=%v s=%v c=%v", p, i, s, c)
	}
	rotated := base
	rotated.Credentials = Credentials{Version: 1, IMAPPassword: "new"}
	if p, i, s, c := patchChangeKind(previous, rotated, credentials); p || i || s || !c {
		t.Fatalf("credential p=%v i=%v s=%v c=%v", p, i, s, c)
	}

	service := &Service{clock: func() int64 { return 200 }}
	next, err := service.nextPatchMetadata(previous, base, false, false)
	if err != nil || next.Revision != 4 || next.SourceGeneration != 2 || next.CredentialGeneration != 4 {
		t.Fatalf("display-only next = %+v err=%v", next, err)
	}
	next, err = service.nextPatchMetadata(previous, endpointOnly, true, true)
	if err != nil || next.Revision != 4 || next.SourceGeneration != 3 || next.CredentialGeneration != 5 ||
		next.Endpoint.Port != 143 {
		t.Fatalf("source+credential next = %+v err=%v", next, err)
	}
	if next.UpdatedAt <= previous.UpdatedAt {
		t.Fatalf("UpdatedAt must advance: %d", next.UpdatedAt)
	}
}
