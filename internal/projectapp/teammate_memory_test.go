package projectapp

import (
	"context"
	"errors"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/pkg/types"
)

func previewLesson(t *testing.T, r Roster, scope ExperienceScope, c MemoryChange) string {
	t.Helper()
	view, err := r.ChangeMemory(t.Context(), scope, c, "")
	if err != nil || view.PreviewDigest == "" || view.Book.Revision != c.ExpectedRevision {
		t.Fatalf("preview %s: %+v, %v", c.Action, view, err)
	}
	return view.PreviewDigest
}

func confirmLesson(t *testing.T, r Roster, scope ExperienceScope, c MemoryChange) projectruntime.TeammateMemory {
	t.Helper()
	digest := previewLesson(t, r, scope, c)
	view, err := r.ChangeMemory(t.Context(), scope, c, digest)
	if err != nil || view.PreviewDigest != "" || view.Book.Revision == "" || view.Book.Revision == c.ExpectedRevision {
		t.Fatalf("confirm %s: %+v, %v", c.Action, view, err)
	}
	return view.Book
}

func TestRoster_MemoryConfirmationBindsChangeAndRevision(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	r := Roster{Store: projectruntime.NewMemoryStore()}
	scope := ExperienceScope{TeammateID: types.PersonalTeammateID}
	first := MemoryChange{Action: "add", Text: "Ask before editing"}
	second := MemoryChange{Action: "add", Text: "Run tests first"}
	digest := previewLesson(t, r, scope, first)
	other := previewLesson(t, r, scope, second)
	for _, changed := range []MemoryChange{second, {Action: "add", Text: first.Text, Reusable: true}} {
		if _, err := r.ChangeMemory(ctx, scope, changed, digest); !errors.Is(err, projectruntime.ErrMemoryChanged) {
			t.Fatalf("confirmed unreviewed change %+v: %v", changed, err)
		}
	}
	if got, err := r.ReadMemory(ctx, scope); err != nil || len(got.Book.Lessons) != 0 || got.Book.Revision != "" {
		t.Fatalf("preview mutated memory: %+v, %v", got, err)
	}

	results := make(chan error, 2)
	start := make(chan struct{})
	confirm := func(c MemoryChange, d string) {
		<-start
		_, err := r.ChangeMemory(ctx, scope, c, d)
		results <- err
	}
	go confirm(first, digest)
	go confirm(second, other)
	close(start)
	a, b := <-results, <-results
	if a != nil {
		a, b = b, a
	}
	if a != nil || !errors.Is(b, projectruntime.ErrMemoryChanged) {
		t.Fatalf("want one success and one conflict, got %v and %v", a, b)
	}
	got, err := r.ReadMemory(ctx, scope)
	if err != nil || len(got.Book.Lessons) != 1 || got.Book.Revision == "" {
		t.Fatalf("concurrent confirmation: %+v, %v", got, err)
	}
	if _, err := r.ChangeMemory(ctx, scope, first, digest); !errors.Is(err, projectruntime.ErrMemoryChanged) {
		t.Fatalf("stale confirmation: %v", err)
	}
}

func TestRoster_MemoryExpiryInvalidatesPreviewAtDeadline(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r := Roster{Store: projectruntime.NewMemoryStore()}
		scope := ExperienceScope{TeammateID: types.PersonalTeammateID}
		expiry := time.Now().Add(time.Hour)
		add := MemoryChange{Action: "add", Text: "temporary", ExpiresAt: expiry}
		book := confirmLesson(t, r, scope, add)
		lesson := book.Lessons[0]
		add.ExpectedRevision = book.Revision
		forget := MemoryChange{Action: "forget", LessonID: lesson.ID, ExpectedRevision: book.Revision}
		time.Sleep(time.Hour - time.Nanosecond)
		addDigest := previewLesson(t, r, scope, add)
		forgetDigest := previewLesson(t, r, scope, forget)
		time.Sleep(time.Nanosecond)
		if got := LessonStatus(lesson, scope, time.Now()); got != "expired" {
			t.Fatalf("status at deadline = %s", got)
		}
		if _, err := r.ChangeMemory(t.Context(), scope, add, addDigest); !errors.Is(err, projectruntime.ErrMemoryChanged) {
			t.Fatalf("confirmed an already expired addition: %v", err)
		}
		// Forget is still valid, but the reviewed status has changed.
		if _, err := r.ChangeMemory(t.Context(), scope, forget, forgetDigest); !errors.Is(err, projectruntime.ErrMemoryChanged) {
			t.Fatalf("accepted stale status at confirmation: %v", err)
		}
		pause := MemoryChange{Action: "pause", LessonID: lesson.ID, ExpectedRevision: book.Revision}
		for _, c := range []MemoryChange{add, pause} {
			if _, err := r.ChangeMemory(t.Context(), scope, c, ""); !errors.Is(err, ErrLesson) {
				t.Fatalf("preview %s at expiry: %v", c.Action, err)
			}
		}
		confirmLesson(t, r, scope, forget)
	})
}

func TestRoster_MemoryPauseCorrectionAndForget(t *testing.T) {
	t.Parallel()
	r := Roster{Store: projectruntime.NewMemoryStore()}
	scope := ExperienceScope{TeammateID: types.PersonalTeammateID}
	book := confirmLesson(t, r, scope, MemoryChange{Action: "add", Text: "  original ", Reusable: true})
	id := book.Lessons[0].ID
	for _, tc := range []struct{ action, status string }{{"pause", "paused"}, {"resume", "saved"}, {"pause", "paused"}} {
		book = confirmLesson(t, r, scope, MemoryChange{Action: tc.action, LessonID: id, ExpectedRevision: book.Revision})
		if got := LessonStatus(book.Lessons[0], scope, time.Now()); got != tc.status {
			t.Fatalf("%s: status = %s, want %s", tc.action, got, tc.status)
		}
	}
	book = confirmLesson(t, r, scope, MemoryChange{Action: "correct", LessonID: id, ExpectedRevision: book.Revision, Text: "replacement"})
	l := book.Lessons[0]
	if l.ID != id || l.Paused || len(l.Versions) != 2 || l.Versions[0].Text != "original" || !l.Versions[0].Reusable ||
		l.Versions[1].Text != "replacement" || l.Versions[1].Reusable || l.Versions[1].Source != "operator" {
		t.Fatalf("correction must retain history but reset reuse: %+v", l)
	}
	book = confirmLesson(t, r, scope, MemoryChange{Action: "forget", LessonID: id, ExpectedRevision: book.Revision})
	got, err := r.ReadMemory(t.Context(), scope)
	if err != nil || len(got.Book.Lessons) != 0 || got.Book.Revision != book.Revision {
		t.Fatalf("forget left history: %+v, %v", got, err)
	}
}

func TestRoster_MemoryScopeAndRoleChanges(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	r := Roster{
		Store:      projectruntime.NewMemoryStore(),
		HasProject: func(context.Context, string) (bool, error) { return true, nil },
		HasRole:    func(context.Context, string, string) (bool, error) { return true, nil },
	}
	personal := ExperienceScope{TeammateID: "one"}
	if _, err := r.Store.CreateTeammate(ctx, projectruntime.Teammate{ID: personal.TeammateID, Name: "One"}); err != nil {
		t.Fatal(err)
	}
	join := func(project, role string) ExperienceScope {
		t.Helper()
		m, err := r.Set(ctx, projectruntime.RosterMember{TeammateID: personal.TeammateID, ProjectID: project, RoleID: role})
		if err != nil {
			t.Fatal(err)
		}
		return ExperienceScope{TeammateID: m.TeammateID, ProjectID: project, MembershipRevision: m.MembershipRevision}
	}
	alpha, beta := join("alpha", "review"), join("beta", "review")
	for _, scope := range []ExperienceScope{
		{}, {TeammateID: " one"}, {TeammateID: "one", ProjectID: "alpha"},
		{TeammateID: "one", MembershipRevision: alpha.MembershipRevision},
		{TeammateID: types.PersonalTeammateID, ProjectID: "alpha", MembershipRevision: alpha.MembershipRevision},
	} {
		if _, err := r.ReadMemory(ctx, scope); !errors.Is(err, projectruntime.ErrInvalid) {
			t.Fatalf("malformed scope %+v: %v", scope, err)
		}
	}
	add := MemoryChange{Action: "add", Text: "alpha only"}
	digest := previewLesson(t, r, alpha, add)
	for _, other := range []ExperienceScope{beta, personal, {TeammateID: types.PersonalTeammateID}} {
		if _, err := r.ChangeMemory(ctx, other, add, digest); !errors.Is(err, projectruntime.ErrMemoryChanged) {
			t.Fatalf("cross-scope confirmation %+v: %v", other, err)
		}
	}
	if _, err := r.ChangeMemory(ctx, alpha, MemoryChange{Action: "add", Text: "private", Reusable: true}, ""); !errors.Is(err, ErrLesson) {
		t.Fatalf("project reuse: %v", err)
	}
	book := confirmLesson(t, r, alpha, add)
	for _, other := range []ExperienceScope{beta, personal} {
		if got, err := r.ReadMemory(ctx, other); err != nil || len(got.Book.Lessons) != 0 || got.Book.Revision != "" {
			t.Fatalf("alpha lesson leaked to %+v: %+v, %v", other, got, err)
		}
	}

	change := MemoryChange{Action: "correct", LessonID: book.Lessons[0].ID, ExpectedRevision: book.Revision, Text: "updated"}
	digest = previewLesson(t, r, alpha, change)
	next := join("alpha", "build")
	if _, err := r.ChangeMemory(ctx, alpha, change, digest); !errors.Is(err, projectruntime.ErrRosterChanged) {
		t.Fatalf("stale membership: %v", err)
	}
	if _, err := r.ChangeMemory(ctx, next, change, digest); !errors.Is(err, projectruntime.ErrMemoryChanged) {
		t.Fatalf("retargeted confirmation: %v", err)
	}
	view, err := r.ReadMemory(ctx, next)
	if err != nil || len(view.Book.Lessons) != 1 || LessonStatus(view.Book.Lessons[0], next, view.AsOf) != "needs_review" {
		t.Fatalf("role change must suppress unreviewed lessons: %+v, %v", view, err)
	}
	book = confirmLesson(t, r, next, change)
	if got := LessonStatus(book.Lessons[0], next, time.Now()); got != "saved" {
		t.Fatalf("reviewed correction status = %s", got)
	}
}

func TestRoster_MemoryActionLimits(t *testing.T) {
	t.Parallel()
	r := Roster{Store: projectruntime.NewMemoryStore()}
	scope := ExperienceScope{TeammateID: types.PersonalTeammateID}
	book := confirmLesson(t, r, scope, MemoryChange{Action: "add", Text: strings.Repeat("é", 512)})
	id := book.Lessons[0].ID
	reject := func(c MemoryChange) {
		t.Helper()
		c.ExpectedRevision = book.Revision
		if _, err := r.ChangeMemory(t.Context(), scope, c, ""); !errors.Is(err, ErrLesson) {
			t.Fatalf("invalid change %+v: %v", c, err)
		}
	}
	for _, text := range []string{" \t", strings.Repeat("é", 513), "a\x00b", "a\u202eb", "a\xffb"} {
		reject(MemoryChange{Action: "add", Text: text})
	}
	for _, c := range []MemoryChange{
		{Action: "add", LessonID: id, Text: "duplicate"},
		{Action: "correct", LessonID: "unknown", Text: "missing"},
		{Action: "resume", LessonID: id},
		{Action: "pause", LessonID: id, Text: "extra"},
		{Action: "forget", LessonID: id, Reusable: true},
		{Action: "forget", LessonID: id, ExpiresAt: time.Now().Add(time.Hour)},
		{Action: "publish", LessonID: id},
	} {
		reject(c)
	}
	for range 9 {
		book = confirmLesson(t, r, scope, MemoryChange{Action: "correct", LessonID: id, Text: "updated", ExpectedRevision: book.Revision})
	}
	reject(MemoryChange{Action: "correct", LessonID: id, Text: "version eleven"})
	for range 19 {
		book = confirmLesson(t, r, scope, MemoryChange{Action: "add", Text: "another lesson", ExpectedRevision: book.Revision})
	}
	reject(MemoryChange{Action: "add", Text: "lesson twenty-one"})
}
