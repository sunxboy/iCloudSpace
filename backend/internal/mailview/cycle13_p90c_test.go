package mailview

import "testing"

// Characterization (Cycle 13 batch C): validRef gates Consume/QueryClaim.
func TestCycle13ValidRef(t *testing.T) {
	good := SnapshotRef{
		AuthGeneration: 1, MessageID: 2, EntryID: 3, LocalUID: 4, LocalUIDValidity: 5,
		ViewKey: "vk", ViewScopeAddressID: 6, SelectedAt: 7,
		Remote: Remote{SourceGeneration: 8, Mailbox: "INBOX", UIDValidity: 9, UID: 10},
	}
	if !validRef(good) {
		t.Fatal("valid ref rejected")
	}
	metadataOnly := good
	metadataOnly.EntryID, metadataOnly.LocalUID = 0, 0
	if !validRef(metadataOnly) {
		t.Fatal("entry/uid both zero must be valid")
	}
	bad := []func(*SnapshotRef){
		func(r *SnapshotRef) { r.AuthGeneration = 0 },
		func(r *SnapshotRef) { r.MessageID = 0 },
		func(r *SnapshotRef) { r.EntryID = -1 },
		func(r *SnapshotRef) { r.LocalUID = 0 }, // entry without uid
		func(r *SnapshotRef) { r.LocalUIDValidity = 0 },
		func(r *SnapshotRef) { r.LocalUIDValidity = 1 << 32 },
		func(r *SnapshotRef) { r.ViewKey = "a\nb" },
		func(r *SnapshotRef) { r.ViewScopeAddressID = -1 },
		func(r *SnapshotRef) { r.Remote.SourceGeneration = 0 },
		func(r *SnapshotRef) { r.Remote.Mailbox = "" },
		func(r *SnapshotRef) { r.Remote.UIDValidity = 0 },
		func(r *SnapshotRef) { r.Remote.UID = 0 },
	}
	for i, mutate := range bad {
		r := good
		mutate(&r)
		if validRef(r) {
			t.Fatalf("case %d accepted: %+v", i, r)
		}
	}
}
