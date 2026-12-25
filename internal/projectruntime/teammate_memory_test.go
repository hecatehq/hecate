package projectruntime

import (
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

func TestStoreConformance_TeammateMemory(t *testing.T) {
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
			s := tc.new(t)
			t.Run("owners and lifecycle", func(t *testing.T) { testNotebookLifecycle(t, s) })
			t.Run("concurrent writers", func(t *testing.T) { testNotebookCAS(t, s) })
			t.Run("role change race", func(t *testing.T) { testNotebookRoleChangeRace(t, s) })
			if sqlStore, ok := s.(*SQLiteStore); ok {
				t.Run("migration and reopen", func(t *testing.T) { testNotebookMigration(t, sqlStore) })
			}
		})
	}
}

func testNotebook(revision string, owner RosterMember) TeammateMemory {
	at := time.Date(2026, 6, 1, 0, 0, 0, 123, time.UTC)
	book := TeammateMemory{Revision: revision, Lessons: []TeammateLesson{{
		ID: "lesson", Paused: true, RecallGeneration: "generation", Versions: []TeammateLessonVersion{
			{Text: "first", Source: "operator", CreatedAt: at, MembershipRevision: owner.MembershipRevision},
			{Text: revision, Source: "operator", CreatedAt: at.Add(time.Hour), ExpiresAt: at.Add(24 * time.Hour),
				MembershipRevision: owner.MembershipRevision, Reusable: owner.ProjectID == ""},
		},
	}}}
	if owner.ProjectID != "" {
		book.Packages = []PackageEvidence{{
			Directory: "ui", Manager: "bun", MembershipRevision: owner.MembershipRevision, ObservedAt: at,
			Tasks: [3]string{"a", "b"}, SuggestionID: "suggestion",
		}}
		book.Lessons[0].Versions[1].PackageDirectory = "ui"
		book.Lessons[0].EvidenceStale = true
	}
	return book
}

func assertNotebook(t *testing.T, s Store, owner RosterMember, want TeammateMemory) {
	t.Helper()
	got, err := s.GetTeammateMemory(t.Context(), owner)
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("read memory for %+v: %+v, %v; want %+v", owner, got, err, want)
	}
}

func testNotebookLifecycle(t *testing.T, s Store) {
	ctx := t.Context()
	personal := RosterMember{TeammateID: types.PersonalTeammateID}
	named := RosterMember{TeammateID: "one"}
	create := func() {
		t.Helper()
		if _, err := s.CreateTeammate(ctx, Teammate{ID: named.TeammateID, Name: "One"}); err != nil {
			t.Fatal(err)
		}
	}
	join := func(project, role string) RosterMember {
		t.Helper()
		m, err := s.UpsertRosterMember(ctx, RosterMember{ProjectID: project, TeammateID: named.TeammateID, RoleID: role})
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	denied := func(owner RosterMember, expected string, want error) {
		t.Helper()
		got, err := s.GetTeammateMemory(ctx, owner)
		if !errors.Is(err, want) || got.Revision != "" || len(got.Lessons) != 0 {
			t.Fatalf("unauthorized read for %+v: %+v, %v; want %v", owner, got, err, want)
		}
		if err := s.CompareAndSetTeammateMemory(ctx, owner, expected, TeammateMemory{Revision: "new"}); !errors.Is(err, want) {
			t.Fatalf("unauthorized write for %+v: %v; want %v", owner, err, want)
		}
	}

	denied(named, "", ErrNotFound)
	if _, err := s.CreateTeammate(ctx, Teammate{ID: personal.TeammateID, Name: "Alias"}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("reserved personal ID: %v", err)
	}
	create()
	a, b := join("alpha", "review"), join("beta", "")
	for _, tc := range []struct {
		owner    RosterMember
		revision string
	}{{personal, "builtin"}, {named, "named"}, {a, "a"}, {b, "b"}} {
		assertNotebook(t, s, tc.owner, TeammateMemory{})
		book := testNotebook(tc.revision, tc.owner)
		if err := s.CompareAndSetTeammateMemory(ctx, tc.owner, "", book); err != nil {
			t.Fatal(err)
		}
		book.Lessons[0].Versions[0].Text = "mutated input"
		if tc.owner.ProjectID != "" {
			book.Packages[0].Tasks[0] = "mutated input"
		}
		got, err := s.GetTeammateMemory(ctx, tc.owner)
		if err != nil || len(got.Lessons) != 1 || len(got.Lessons[0].Versions) != 2 {
			t.Fatalf("read memory: %+v, %v", got, err)
		}
		got.Lessons[0].Versions[1].Text = "mutated output"
		got.Lessons[0].Paused = false
		if tc.owner.ProjectID != "" {
			got.Packages[0].Manager = "mutated output"
		}
		assertNotebook(t, s, tc.owner, testNotebook(tc.revision, tc.owner))
	}
	if _, err := s.UpdateTeammate(ctx, Teammate{ID: named.TeammateID, Name: "Renamed"}); err != nil {
		t.Fatal(err)
	}
	wrong := a
	wrong.RoleID = ""
	denied(wrong, "a", ErrRosterChanged)
	wrong = a
	wrong.MembershipRevision = b.MembershipRevision
	denied(wrong, "a", ErrRosterChanged)
	wrong.MembershipRevision = ""
	denied(wrong, "a", ErrRosterChanged)
	wrong = a
	wrong.TeammateID = types.PersonalTeammateID
	denied(wrong, "", ErrRosterChanged)
	wrong = a
	wrong.ProjectID = ""
	denied(wrong, "", ErrInvalid)
	edited := join("alpha", "support")
	denied(a, "a", ErrRosterChanged)
	assertNotebook(t, s, edited, testNotebook("a", a))
	if err := s.DeleteRoleDefaults(ctx, "alpha", "support"); err != nil {
		t.Fatal(err)
	}
	denied(edited, "a", ErrRosterChanged)
	unassigned := join("alpha", "")
	assertNotebook(t, s, unassigned, testNotebook("a", a))
	removal := &RosterRemoval{Mode: RosterRemovalFinish, Runs: []RosterRunRef{{TaskID: "task", RunID: "run"}}}
	if err := s.CompareAndSetRosterRemoval(ctx, unassigned, removal); err != nil {
		t.Fatal(err)
	}
	denied(unassigned, "a", ErrRosterChanged)
	unassigned.Removal = removal
	denied(unassigned, "a", ErrRosterChanged)
	if err := s.CompareAndSetRosterRemoval(ctx, unassigned, nil); err != nil {
		t.Fatal(err)
	}
	rejoined := join("alpha", "review")
	denied(a, "", ErrRosterChanged)
	assertNotebook(t, s, rejoined, TeammateMemory{})
	assertNotebook(t, s, b, testNotebook("b", b))
	if err := s.CompareAndSetTeammateMemory(ctx, rejoined, "", testNotebook("rejoined", rejoined)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DeleteProject(ctx, "alpha"); err != nil {
		t.Fatal(err)
	}
	assertNotebook(t, s, join("alpha", "review"), TeammateMemory{})
	if err := s.DeleteRosterMember(ctx, "beta", named.TeammateID); err != nil {
		t.Fatal(err)
	}
	assertNotebook(t, s, join("beta", ""), TeammateMemory{})
	for _, project := range []string{"alpha", "beta"} {
		if err := s.DeleteRosterMember(ctx, project, named.TeammateID); err != nil {
			t.Fatal(err)
		}
	}
	assertNotebook(t, s, named, testNotebook("named", named))
	if err := s.DeleteTeammate(ctx, named.TeammateID); err != nil {
		t.Fatal(err)
	}
	denied(named, "named", ErrNotFound)
	create()
	assertNotebook(t, s, named, TeammateMemory{})
	assertNotebook(t, s, personal, testNotebook("builtin", personal))
	for _, owner := range []RosterMember{named, join("alpha", "review")} {
		if err := s.CompareAndSetTeammateMemory(ctx, owner, "", testNotebook("clear", owner)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Clear(ctx); err != nil {
		t.Fatal(err)
	}
	create()
	for _, owner := range []RosterMember{personal, named, join("alpha", "review")} {
		assertNotebook(t, s, owner, TeammateMemory{})
	}
}

func testNotebookCAS(t *testing.T, s Store) {
	ctx := t.Context()
	owner := RosterMember{TeammateID: types.PersonalTeammateID}
	start := make(chan struct{})
	result := make(chan error, 2)
	for _, revision := range []string{"left", "right"} {
		go func() {
			<-start
			result <- s.CompareAndSetTeammateMemory(ctx, owner, "", testNotebook(revision, owner))
		}()
	}
	close(start)
	a, b := <-result, <-result
	if !(a == nil && errors.Is(b, ErrMemoryChanged) || b == nil && errors.Is(a, ErrMemoryChanged)) {
		t.Fatalf("concurrent writers: %v and %v, want exactly one winner", a, b)
	}
	got, err := s.GetTeammateMemory(ctx, owner)
	if err != nil || got.Revision != "left" && got.Revision != "right" {
		t.Fatalf("winning revision: %+v, %v", got, err)
	}
	assertNotebook(t, s, owner, testNotebook(got.Revision, owner))
	for _, revision := range []string{"", got.Revision} {
		if err := s.CompareAndSetTeammateMemory(ctx, owner, got.Revision, TeammateMemory{Revision: revision}); !errors.Is(err, ErrInvalid) {
			t.Fatalf("non-fresh revision %q: %v", revision, err)
		}
	}
	empty := TeammateMemory{Revision: "forgotten"}
	if err := s.CompareAndSetTeammateMemory(ctx, owner, got.Revision, empty); err != nil {
		t.Fatal(err)
	}
	if err := s.CompareAndSetTeammateMemory(ctx, owner, "", got); !errors.Is(err, ErrMemoryChanged) {
		t.Fatalf("stale empty revision: %v", err)
	}
	assertNotebook(t, s, owner, empty)
}

func testNotebookRoleChangeRace(t *testing.T, s Store) {
	ctx := t.Context()
	if _, err := s.CreateTeammate(ctx, Teammate{ID: "changing", Name: "Reviewer"}); err != nil {
		t.Fatal(err)
	}
	member, err := s.UpsertRosterMember(ctx, RosterMember{TeammateID: "changing", ProjectID: "race"})
	if err != nil {
		t.Fatal(err)
	}
	var current TeammateMemory
	for _, role := range []string{"qa", "dev", "ops", "review", "support"} {
		next := testNotebook(role, member)
		written := make(chan error, 1)
		go func() {
			written <- s.CompareAndSetTeammateMemory(ctx, member, current.Revision, next)
		}()
		change := member
		change.RoleID = role
		updated, updateErr := s.UpsertRosterMember(ctx, change)
		writeErr := <-written
		if updateErr != nil {
			t.Fatal(updateErr)
		}
		if writeErr == nil {
			// A save that won the race must retain the old membership stamp.
			current = next
		} else if !errors.Is(writeErr, ErrRosterChanged) {
			t.Fatal(writeErr)
		}
		member = updated
		assertNotebook(t, s, member, current)
	}
}

func testNotebookMigration(t *testing.T, s *SQLiteStore) {
	ctx := t.Context()
	legacy, err := s.CreateTeammate(ctx, Teammate{ID: "legacy", Name: "Legacy"})
	if err != nil {
		t.Fatal(err)
	}
	member, err := s.UpsertRosterMember(ctx, RosterMember{TeammateID: legacy.ID, ProjectID: "migration"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.client.DB().ExecContext(ctx, "ALTER TABLE "+s.rosterTable+" DROP COLUMN memory_packages"); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{s.teammatesTable, s.rosterTable} {
		for _, column := range []string{"memory_revision", "memory_lessons"} {
			if _, err := s.client.DB().ExecContext(ctx, "ALTER TABLE "+table+" DROP COLUMN "+column); err != nil {
				t.Fatal(err)
			}
		}
	}
	if _, err := s.client.DB().ExecContext(ctx, "DROP TABLE "+s.personalMemoryTable); err != nil {
		t.Fatal(err)
	}
	reopen := func() Store {
		t.Helper()
		store, err := newSQLStore(ctx, s.client)
		if err != nil {
			t.Fatal(err)
		}
		return store
	}
	owners := []RosterMember{member, {TeammateID: legacy.ID}, {TeammateID: types.PersonalTeammateID}}
	migrated := reopen()
	for _, owner := range owners {
		assertNotebook(t, migrated, owner, TeammateMemory{})
		if err := migrated.CompareAndSetTeammateMemory(ctx, owner, "", testNotebook("saved", owner)); err != nil {
			t.Fatal(err)
		}
	}
	reopened := reopen()
	for _, owner := range owners {
		assertNotebook(t, reopened, owner, testNotebook("saved", owner))
	}
	// Clearing SQL rows must not require restarting the built-in contact.
	if _, err := reopened.Clear(ctx); err != nil {
		t.Fatal(err)
	}
	personal := RosterMember{TeammateID: types.PersonalTeammateID}
	assertNotebook(t, reopened, personal, TeammateMemory{})
	if err := reopened.CompareAndSetTeammateMemory(ctx, personal, "saved", testNotebook("stale", personal)); !errors.Is(err, ErrMemoryChanged) {
		t.Fatalf("unexpected stale result after clear: %v", err)
	}
	if err := reopened.CompareAndSetTeammateMemory(ctx, personal, "", testNotebook("again", personal)); err != nil {
		t.Fatal(err)
	}
}
