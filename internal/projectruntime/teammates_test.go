package projectruntime

import (
	"errors"
	"slices"
	"testing"
)

func TestStoreConformance_Teammates(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		new  func(*testing.T) Store
	}{
		{"memory", func(*testing.T) Store { return NewMemoryStore() }},
		{"sqlite", newSQLiteTestStore},
		{"postgres", newPostgresTestStore},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			store := tc.new(t)
			t.Run("directory and membership", func(t *testing.T) { testRosterLifecycle(t, store) })
			t.Run("preset binding", func(t *testing.T) { testTeammatePreset(t, store) })
			t.Run("concurrent add and delete", func(t *testing.T) { testRosterDeletionRace(t, store) })
			t.Run("pending removal", func(t *testing.T) { testRosterRemoval(t, store) })
			t.Run("concurrent removal and role change", func(t *testing.T) { testRosterRemovalRace(t, store) })
			if sqlStore, ok := store.(*SQLiteStore); ok {
				t.Run("migration and reopen", func(t *testing.T) { testRosterMigration(t, sqlStore) })
				t.Run("preset migration and reopen", func(t *testing.T) { testTeammatePresetMigration(t, sqlStore) })
			}
		})
	}
}

func testTeammatePreset(t *testing.T, s Store) {
	ctx := t.Context()
	first, err := s.CreateTeammate(ctx, Teammate{ID: "writer", Name: "Writer", AgentPresetID: " draft "})
	if err != nil || first.AgentPresetID != "draft" {
		t.Fatalf("create with preset: %+v, %v", first, err)
	}
	member, err := s.UpsertRosterMember(ctx, RosterMember{ProjectID: "docs", TeammateID: first.ID, RoleID: "author"})
	if err != nil {
		t.Fatal(err)
	}
	renamed, err := s.UpdateTeammate(ctx, Teammate{ID: first.ID, Name: "Editor"})
	if err != nil || renamed.Name != "Editor" || renamed.AgentPresetID != "draft" {
		t.Fatalf("edit without preset: %+v, %v", renamed, err)
	}
	changed := renamed
	changed.AgentPresetID = " review "
	changed, err = s.UpdateTeammateWithPreset(ctx, changed)
	if err != nil || changed.AgentPresetID != "review" || !changed.CreatedAt.Equal(first.CreatedAt) {
		t.Fatalf("change preset: %+v, %v", changed, err)
	}
	// A stale directory update must not restore the old binding.
	renamed.Description = "Proofreading"
	saved, err := s.UpdateTeammate(ctx, renamed)
	if err != nil || saved.Description != renamed.Description || saved.AgentPresetID != "review" {
		t.Fatalf("stale edit: %+v, %v", saved, err)
	}
	if items, err := s.ListTeammates(ctx); err != nil || !slices.Contains(items, saved) {
		t.Fatalf("list after edit: %+v, %v", items, err)
	}
	saved.AgentPresetID = ""
	cleared, err := s.UpdateTeammateWithPreset(ctx, saved)
	if err != nil || cleared.AgentPresetID != "" {
		t.Fatalf("clear preset: %+v, %v", cleared, err)
	}
	if got, ok, err := s.GetTeammate(ctx, first.ID); err != nil || !ok || got != cleared {
		t.Fatalf("read after clear: %+v, %v, %v", got, ok, err)
	}
	if members, err := s.ListRoster(ctx, member.ProjectID); err != nil || !slices.Equal(members, []RosterMember{member}) {
		t.Fatalf("preset edits changed membership: %+v, %v", members, err)
	}
}

func testTeammatePresetMigration(t *testing.T, s *SQLiteStore) {
	ctx := t.Context()
	legacy, err := s.CreateTeammate(ctx, Teammate{ID: "legacy", Name: "Legacy", Description: "Existing teammate"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.client.DB().ExecContext(ctx, "ALTER TABLE "+s.teammatesTable+" DROP COLUMN agent_preset_id"); err != nil {
		t.Fatal(err)
	}
	reopen := func(want Teammate) {
		t.Helper()
		store, err := newSQLStore(ctx, s.client)
		if err != nil {
			t.Fatal(err)
		}
		if got, ok, err := store.GetTeammate(ctx, want.ID); err != nil || !ok || got != want {
			t.Fatalf("teammate after reopen: %+v, %v, %v; want %+v", got, ok, err, want)
		}
	}
	reopen(legacy)
	legacy.AgentPresetID = "review"
	bound, err := s.UpdateTeammateWithPreset(ctx, legacy)
	if err != nil || bound.AgentPresetID != legacy.AgentPresetID {
		t.Fatalf("bind after migration: %+v, %v", bound, err)
	}
	reopen(bound)
}

func testRosterLifecycle(t *testing.T, s Store) {
	t.Helper()
	ctx := t.Context()
	assertRoster := func(project string, want ...RosterMember) {
		t.Helper()
		got, err := s.ListRoster(ctx, project)
		if err != nil || !slices.Equal(got, want) {
			t.Fatalf("ListRoster(%q) = %+v, %v; want %+v", project, got, err, want)
		}
	}
	add := func(project, id, role string) RosterMember {
		t.Helper()
		m, err := s.UpsertRosterMember(ctx, RosterMember{ProjectID: project, TeammateID: id, RoleID: role})
		if err != nil || m.ProjectID != project || m.TeammateID != id || m.RoleID != role || m.UpdatedAt.IsZero() || m.MembershipRevision == "" {
			t.Fatalf("UpsertRosterMember = %+v, %v", m, err)
		}
		return m
	}

	if _, err := s.CreateTeammate(ctx, Teammate{ID: "one", Name: " "}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("blank name: %v", err)
	}
	if _, err := s.UpsertRosterMember(ctx, RosterMember{TeammateID: "one"}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("missing project ID: %v", err)
	}
	if _, err := s.UpsertRosterMember(ctx, RosterMember{TeammateID: "one", ProjectID: "alpha"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing teammate: %v", err)
	}
	first, err := s.CreateTeammate(ctx, Teammate{ID: "one", Name: " Iris ", Description: " Review "})
	if err != nil || first.Name != "Iris" || first.Description != "Review" || first.CreatedAt.IsZero() || !first.CreatedAt.Equal(first.UpdatedAt) {
		t.Fatalf("CreateTeammate = %+v, %v", first, err)
	}
	if _, err := s.CreateTeammate(ctx, Teammate{ID: first.ID, Name: "Overwrite"}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("duplicate ID: %v", err)
	}
	second, err := s.CreateTeammate(ctx, Teammate{ID: "two", Name: "Ada"})
	if err != nil {
		t.Fatal(err)
	}
	original := add("alpha", first.ID, "")
	one := add("alpha", first.ID, "qa")
	if one.MembershipRevision == original.MembershipRevision {
		t.Fatal("role change preserved stale membership revision")
	}
	unchanged := add("alpha", first.ID, "qa")
	if unchanged.MembershipRevision != one.MembershipRevision {
		t.Fatal("no-op role update invalidated membership")
	}
	two := add("alpha", second.ID, "dev")
	other := add("beta", first.ID, "qa")
	assertRoster("alpha", unchanged, two)
	assertRoster("beta", other)
	if err := s.DeleteTeammate(ctx, first.ID); !errors.Is(err, ErrTeammateInUse) {
		t.Fatalf("delete active teammate: %v", err)
	}
	renamed, err := s.UpdateTeammate(ctx, Teammate{ID: first.ID, Name: "Ivy"})
	if err != nil || renamed.Name != "Ivy" || renamed.Description != "" || !renamed.CreatedAt.Equal(first.CreatedAt) || renamed.UpdatedAt.Before(first.UpdatedAt) {
		t.Fatalf("UpdateTeammate = %+v, %v", renamed, err)
	}
	if _, ok, err := s.GetTeammate(ctx, "missing"); err != nil || ok {
		t.Fatalf("GetTeammate(missing): found=%v err=%v", ok, err)
	}
	if got, ok, err := s.GetTeammate(ctx, first.ID); err != nil || !ok || got != renamed {
		t.Fatalf("GetTeammate = %+v, %v, %v; want %+v", got, ok, err, renamed)
	}
	all, err := s.ListTeammates(ctx)
	if err != nil || !slices.Equal(all, []Teammate{second, renamed}) {
		t.Fatalf("ListTeammates = %+v, %v", all, err)
	}
	assertRoster("alpha", unchanged, two)
	// The role may never have had Hecate launch defaults.
	if err := s.DeleteRoleDefaults(ctx, "alpha", "qa"); err != nil {
		t.Fatal(err)
	}
	members, err := s.ListRoster(ctx, "alpha")
	if err != nil || len(members) != 2 || members[0].RoleID != "" || members[0].TeammateID != first.ID || members[1] != two {
		t.Fatalf("role deletion affected wrong members: %+v, %v", members, err)
	}
	if revision := members[0].MembershipRevision; revision == "" || revision == one.MembershipRevision || revision == original.MembershipRevision {
		t.Fatalf("role deletion did not invalidate prior revisions: %+v", members[0])
	}
	assertRoster("beta", other)
	if count, err := s.DeleteProject(ctx, "alpha"); err != nil || count != 2 {
		t.Fatalf("DeleteProject = %d, %v", count, err)
	}
	assertRoster("alpha")
	assertRoster("beta", other)
	if err := s.DeleteTeammate(ctx, first.ID); !errors.Is(err, ErrTeammateInUse) {
		t.Fatalf("delete teammate still on beta: %v", err)
	}
	if err := s.DeleteRosterMember(ctx, "beta", first.ID); err != nil {
		t.Fatal(err)
	}
	rejoined, err := s.UpsertRosterMember(ctx, other)
	if err != nil || rejoined.MembershipRevision == "" || rejoined.MembershipRevision == other.MembershipRevision {
		t.Fatalf("re-adding the same teammate must invalidate the old selection: %+v, %v", rejoined, err)
	}
	if err := s.DeleteRosterMember(ctx, "beta", first.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteRosterMember(ctx, "beta", first.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("remove missing member: %v", err)
	}
	if err := s.DeleteTeammate(ctx, first.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpdateTeammate(ctx, first); !errors.Is(err, ErrNotFound) {
		t.Fatalf("update deleted teammate: %v", err)
	}
	if err := s.DeleteTeammate(ctx, first.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("delete missing teammate: %v", err)
	}
	add("beta", second.ID, "")
	if count, err := s.Clear(ctx); err != nil || count != 2 {
		t.Fatalf("Clear = %d, %v", count, err)
	}
	assertRoster("beta")
	if got, err := s.ListTeammates(ctx); err != nil || len(got) != 0 {
		t.Fatalf("ListTeammates after Clear = %+v, %v", got, err)
	}
}

func testRosterRemoval(t *testing.T, s Store) {
	t.Helper()
	ctx := t.Context()
	if _, err := s.CreateTeammate(ctx, Teammate{ID: "reviewer", Name: "Reviewer"}); err != nil {
		t.Fatal(err)
	}
	member := RosterMember{ProjectID: "review", TeammateID: "reviewer", RoleID: "qa"}
	runs := []RosterRunRef{{TaskID: "task-1", RunID: "run-1"}, {TaskID: "task-2", RunID: "run-2"}}
	finish := &RosterRemoval{Mode: RosterRemovalFinish, Runs: slices.Clone(runs)}
	injected := member
	injected.Removal = finish
	if _, err := s.UpsertRosterMember(ctx, injected); !errors.Is(err, ErrRosterChanged) {
		t.Fatalf("upsert with removal: %v", err)
	}
	original, err := s.UpsertRosterMember(ctx, member)
	if err != nil {
		t.Fatal(err)
	}
	cas := func(from RosterMember, next *RosterRemoval, want error) {
		t.Helper()
		if err := s.CompareAndSetRosterRemoval(ctx, from, next); !errors.Is(err, want) {
			t.Fatalf("removal %+v -> %+v: %v, want %v", from.Removal, next, err, want)
		}
	}
	pending := func(mode string) RosterMember {
		t.Helper()
		members, err := s.ListRoster(ctx, member.ProjectID)
		if err != nil || len(members) != 1 {
			t.Fatalf("pending roster: %+v, %v", members, err)
		}
		got := members[0]
		if got.MembershipRevision != original.MembershipRevision || got.RoleID != original.RoleID ||
			got.Removal == nil || got.Removal.Mode != mode || !slices.Equal(got.Removal.Runs, runs) {
			t.Fatalf("membership %+v, removal %+v; want original membership with %s %v", got, got.Removal, mode, runs)
		}
		return got
	}

	for _, invalid := range []*RosterRemoval{
		{Mode: "other", Runs: runs},
		{Mode: RosterRemovalFinish},
		{Mode: RosterRemovalFinish, Runs: []RosterRunRef{{TaskID: " ", RunID: "run"}}},
		{Mode: RosterRemovalFinish, Runs: []RosterRunRef{{TaskID: "task", RunID: " "}}},
		{Mode: RosterRemovalStop, Runs: []RosterRunRef{{TaskID: "a", RunID: "same"}, {TaskID: "b", RunID: "same"}}},
	} {
		cas(original, invalid, ErrInvalid)
	}
	cas(original, finish, nil)
	finish.Runs[0].RunID = "changed"
	finish.Mode = RosterRemovalStop
	stale := pending(RosterRemovalFinish)
	stale.Removal.Runs[0].TaskID = "changed"
	cas(stale, nil, ErrRosterChanged)
	cas(original, nil, ErrRosterChanged)
	if err := s.DeleteTeammate(ctx, member.TeammateID); !errors.Is(err, ErrTeammateInUse) {
		t.Fatalf("delete departing teammate: %v", err)
	}
	for _, role := range []string{"qa", "dev"} {
		if _, err := s.UpsertRosterMember(ctx, RosterMember{ProjectID: member.ProjectID, TeammateID: member.TeammateID, RoleID: role}); !errors.Is(err, ErrRosterChanged) {
			t.Fatalf("upsert with role %q while departing: %v", role, err)
		}
	}
	if _, err := s.UpsertRoleDefaults(ctx, RoleDefaults{ProjectID: member.ProjectID, RoleID: member.RoleID}); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteRoleDefaults(ctx, member.ProjectID, member.RoleID); err != nil {
		t.Fatal(err)
	}
	leaving := pending(RosterRemovalFinish)
	stop := &RosterRemoval{Mode: RosterRemovalStop, Runs: runs}
	retargeted := stop.clone()
	retargeted.Runs[0].TaskID = "other"
	cas(leaving, retargeted, ErrRosterChanged)
	cas(leaving, stop, nil)
	cas(leaving, nil, ErrRosterChanged)
	stopping := pending(RosterRemovalStop)
	cas(stopping, leaving.Removal, ErrRosterChanged)
	cas(stopping, nil, nil)
	cas(stopping, nil, ErrRosterChanged)
	rejoined, err := s.UpsertRosterMember(ctx, member)
	if err != nil || rejoined.Removal != nil || rejoined.MembershipRevision == original.MembershipRevision {
		t.Fatalf("rejoin: %+v, %v", rejoined, err)
	}
	cas(original, stop, ErrRosterChanged)
	cas(rejoined, nil, nil)
}

func testRosterRemovalRace(t *testing.T, s Store) {
	t.Helper()
	ctx := t.Context()
	if _, err := s.CreateTeammate(ctx, Teammate{ID: "changing", Name: "Reviewer"}); err != nil {
		t.Fatal(err)
	}
	for range 10 {
		member, err := s.UpsertRosterMember(ctx, RosterMember{ProjectID: "review", TeammateID: "changing", RoleID: "qa"})
		if err != nil {
			t.Fatal(err)
		}
		updated := member
		updated.RoleID = "dev"
		removed := make(chan error, 1)
		go func() {
			removed <- s.CompareAndSetRosterRemoval(ctx, member, &RosterRemoval{
				Mode: RosterRemovalFinish, Runs: []RosterRunRef{{TaskID: "task", RunID: "run"}},
			})
		}()
		_, updateErr := s.UpsertRosterMember(ctx, updated)
		removeErr := <-removed
		if !(updateErr == nil && errors.Is(removeErr, ErrRosterChanged) || errors.Is(updateErr, ErrRosterChanged) && removeErr == nil) {
			t.Fatalf("concurrent update = %v, removal = %v; expected exactly one winner", updateErr, removeErr)
		}
		if err := s.DeleteRosterMember(ctx, member.ProjectID, member.TeammateID); err != nil {
			t.Fatal(err)
		}
	}
}

func testRosterMigration(t *testing.T, s *SQLiteStore) {
	ctx := t.Context()
	for _, id := range []string{"a", "b"} {
		if _, err := s.CreateTeammate(ctx, Teammate{ID: id, Name: "Reviewer"}); err != nil {
			t.Fatal(err)
		}
		if _, err := s.UpsertRosterMember(ctx, RosterMember{TeammateID: id, ProjectID: "alpha", RoleID: "qa"}); err != nil {
			t.Fatal(err)
		}
	}
	// Recreate the preceding roster schema with real timestamps and links.
	if _, err := s.client.DB().ExecContext(ctx, "ALTER TABLE "+s.rosterTable+" DROP COLUMN membership_revision"); err != nil {
		t.Fatal(err)
	}
	reopen := func() []RosterMember {
		t.Helper()
		store, err := newSQLStore(ctx, s.client)
		if err != nil {
			t.Fatal(err)
		}
		members, err := store.ListRoster(ctx, "alpha")
		if err != nil || len(members) != 2 || members[0].RoleID != "qa" || members[1].RoleID != "qa" {
			t.Fatalf("roster after reopen: %+v, %v", members, err)
		}
		return members
	}
	members := reopen()
	if a, b := members[0].MembershipRevision, members[1].MembershipRevision; a == "" || b == "" || a == b {
		t.Fatalf("expected distinct backfilled revisions: %+v", members)
	}
	if _, err := s.client.DB().ExecContext(ctx, "ALTER TABLE "+s.rosterTable+" DROP COLUMN removal"); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(members, reopen()) {
		t.Fatal("adding removal changed existing memberships")
	}
	next := &RosterRemoval{Mode: RosterRemovalStop, Runs: []RosterRunRef{
		{TaskID: "task-1", RunID: "one"}, {TaskID: "task-2", RunID: "two"},
	}}
	if err := s.CompareAndSetRosterRemoval(ctx, members[0], next); err != nil {
		t.Fatal(err)
	}
	got := reopen()
	if got[0].MembershipRevision != members[0].MembershipRevision || !got[0].Removal.equal(next) || got[1] != members[1] {
		t.Fatalf("roster after pending removal and reopen: %+v, removal %+v", got, got[0].Removal)
	}
	if err := s.CompareAndSetRosterRemoval(ctx, got[0], nil); err != nil {
		t.Fatalf("finalize after reopen: %v", err)
	}
}

func testRosterDeletionRace(t *testing.T, s Store) {
	t.Helper()
	ctx := t.Context()
	for range 10 {
		teammate, err := s.CreateTeammate(ctx, Teammate{ID: "racing", Name: "Ada"})
		if err != nil {
			t.Fatal(err)
		}
		start := make(chan struct{})
		deleted := make(chan error, 1)
		go func() {
			<-start
			deleted <- s.DeleteTeammate(ctx, teammate.ID)
		}()
		close(start)
		_, addErr := s.UpsertRosterMember(ctx, RosterMember{ProjectID: "project", TeammateID: teammate.ID})
		deleteErr := <-deleted
		if !(addErr == nil && errors.Is(deleteErr, ErrTeammateInUse) || errors.Is(addErr, ErrNotFound) && deleteErr == nil) {
			t.Fatalf("concurrent add = %v, delete = %v; expected exactly one winner", addErr, deleteErr)
		}
		if _, err := s.Clear(ctx); err != nil {
			t.Fatal(err)
		}
	}
}
