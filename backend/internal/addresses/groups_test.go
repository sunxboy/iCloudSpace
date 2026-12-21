package addresses

// Characterization tests for group naming and Move selection validation,
// written before the Cycle 8 helper extraction. Hermetic: validation runs
// before persistence, and a denied local mutation check (see
// forwarding_test.go) marks the persistence boundary for valid inputs.

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestGroupName(t *testing.T) {
	name, normalized, err := groupName("  Ｆｏｏ Bar ")
	if err != nil || name != "Ｆｏｏ Bar" || normalized != "foo bar" {
		t.Fatalf("groupName = %q, %q, %v", name, normalized, err)
	}
	if _, normalized, err := groupName("Straße"); err != nil || normalized != "strasse" {
		t.Fatalf("groupName fold = %q, %v", normalized, err)
	}
	for _, bad := range []string{"", "   ", strings.Repeat("a", 129), "a\nb", "\xff"} {
		if _, _, err := groupName(bad); err == nil {
			t.Errorf("groupName(%q) accepted", bad)
		} else {
			var fe *FieldError
			if !errors.As(err, &fe) || fe.Field != "name" {
				t.Errorf("groupName(%q) err = %v, want name FieldError", bad, err)
			}
		}
	}
	if _, _, err := groupName(strings.Repeat("a", 128)); err != nil {
		t.Fatalf("128-byte name rejected: %v", err)
	}
}

func TestMoveSelectionValidation(t *testing.T) {
	s := &Service{}
	zero := int64(0)
	negative := int64(-3)
	tooMany := make([]Selection, MaximumLimit+1)
	for i := range tooMany {
		tooMany[i] = Selection{ID: int64(i + 1), ExpectedRevision: 1}
	}
	cases := []struct {
		name      string
		selection []Selection
		groupID   *int64
	}{
		{"empty", nil, nil},
		{"too many", tooMany, nil},
		{"zero group", []Selection{{ID: 1, ExpectedRevision: 1}}, &zero},
		{"negative group", []Selection{{ID: 1, ExpectedRevision: 1}}, &negative},
		{"zero id", []Selection{{ID: 0, ExpectedRevision: 1}}, nil},
		{"negative id", []Selection{{ID: -1, ExpectedRevision: 1}}, nil},
		{"zero revision", []Selection{{ID: 1, ExpectedRevision: 0}}, nil},
		{"adjacent duplicate", []Selection{{ID: 1, ExpectedRevision: 1}, {ID: 1, ExpectedRevision: 2}}, nil},
		{"duplicate after sorting", []Selection{{ID: 2, ExpectedRevision: 1}, {ID: 1, ExpectedRevision: 1}, {ID: 2, ExpectedRevision: 1}}, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			out, err := s.Move(context.Background(), tc.selection, tc.groupID)
			var fe *FieldError
			if out != nil || !errors.As(err, &fe) || fe.Field != "selection" {
				t.Fatalf("Move = %v, %v; want nil, selection FieldError", out, err)
			}
		})
	}
	// A valid selection passes validation and reaches persistence; the
	// caller's slice order is not disturbed by the internal sort.
	selection := []Selection{{ID: 3, ExpectedRevision: 1}, {ID: 1, ExpectedRevision: 2}}
	groupID := int64(7)
	if _, err := s.Move(deniedMutationCtx(), selection, &groupID); !errors.Is(err, errMutationDenied) {
		t.Fatalf("valid Move err = %v, want persistence boundary", err)
	}
	if selection[0].ID != 3 || selection[1].ID != 1 {
		t.Fatalf("caller selection reordered: %v", selection)
	}
	if _, err := s.Move(deniedMutationCtx(), []Selection{{ID: 1, ExpectedRevision: 1}}, nil); !errors.Is(err, errMutationDenied) {
		t.Fatalf("ungrouped Move err = %v, want persistence boundary", err)
	}
}

func TestGroupMutationsValidateBeforePersistence(t *testing.T) {
	s := &Service{}
	var fe *FieldError
	if _, err := s.CreateGroup(deniedMutationCtx(), "  "); !errors.As(err, &fe) || fe.Field != "name" {
		t.Fatalf("CreateGroup bad name err = %v", err)
	}
	if _, err := s.CreateGroup(deniedMutationCtx(), "Family"); !errors.Is(err, errMutationDenied) {
		t.Fatalf("CreateGroup valid err = %v, want persistence boundary", err)
	}
	for _, tc := range []struct{ id, revision int64 }{{0, 1}, {1, 0}, {-1, -1}} {
		if _, err := s.RenameGroup(deniedMutationCtx(), tc.id, tc.revision, "Family"); !errors.As(err, &fe) || fe.Field != "revision" {
			t.Fatalf("RenameGroup(%d,%d) err = %v", tc.id, tc.revision, err)
		}
		if err := s.DeleteGroup(deniedMutationCtx(), tc.id, tc.revision); !errors.As(err, &fe) || fe.Field != "revision" {
			t.Fatalf("DeleteGroup(%d,%d) err = %v", tc.id, tc.revision, err)
		}
	}
	if _, err := s.RenameGroup(deniedMutationCtx(), 1, 1, ""); !errors.As(err, &fe) || fe.Field != "name" {
		t.Fatalf("RenameGroup bad name err = %v", err)
	}
	if _, err := s.RenameGroup(deniedMutationCtx(), 1, 1, "Family"); !errors.Is(err, errMutationDenied) {
		t.Fatalf("RenameGroup valid err = %v, want persistence boundary", err)
	}
	if err := s.DeleteGroup(deniedMutationCtx(), 1, 1); !errors.Is(err, errMutationDenied) {
		t.Fatalf("DeleteGroup valid err = %v, want persistence boundary", err)
	}
	if err := lockGroup(context.Background(), nil, nil); err != nil {
		t.Fatalf("lockGroup nil = %v", err)
	}
	zero := int64(0)
	if err := lockGroup(context.Background(), nil, &zero); !errors.As(err, &fe) || fe.Field != "group_id" {
		t.Fatalf("lockGroup zero err = %v", err)
	}
}
