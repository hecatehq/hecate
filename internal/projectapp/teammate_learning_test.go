package projectapp

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"

	"github.com/hecatehq/hecate/internal/projectlearning"
	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/pkg/types"
)

type learningFixture struct {
	Roster
	scope ExperienceScope
	task  types.Task
}

func newLearning(t *testing.T) learningFixture {
	t.Helper()
	r := Roster{Store: projectruntime.NewMemoryStore(), HasProject: func(context.Context, string) (bool, error) { return true, nil }}
	if _, err := r.Store.CreateTeammate(t.Context(), projectruntime.Teammate{ID: "one", Name: "One"}); err != nil {
		t.Fatal(err)
	}
	member, err := r.Store.UpsertRosterMember(t.Context(), projectruntime.RosterMember{TeammateID: "one", ProjectID: "alpha", RoleID: "review"})
	if err != nil {
		t.Fatal(err)
	}
	return learningFixture{r, ExperienceScope{TeammateID: "one", ProjectID: "alpha", MembershipRevision: member.MembershipRevision},
		types.Task{WorkingDirectory: t.TempDir(), ExecutionKind: "agent_loop", OriginKind: "chat", OriginID: "chat", ProjectID: "alpha", Teammate: types.TaskTeammate{
			TeammateID: "one", RoleID: "review", MembershipRevision: member.MembershipRevision}}}
}

func (f learningFixture) read(t *testing.T, taskID, manager string) {
	t.Helper()
	f.task.ID = taskID
	err := f.ObservePackage(t.Context(), f.task, projectlearning.Observation{Directory: "ui", Manager: manager, ObservedAt: time.Now()})
	if err != nil {
		t.Fatal(err)
	}
}

func (f learningFixture) view(t *testing.T, want int) MemoryView {
	t.Helper()
	v, err := f.ReadMemory(t.Context(), f.scope)
	if err != nil || len(v.Suggestions(f.scope)) != want {
		t.Fatalf("expected %d suggestions; got %+v err=%v", want, v, err)
	}
	return v
}

func (f learningFixture) proposal(t *testing.T) MemoryChange {
	t.Helper()
	f.read(t, "a", "bun")
	f.read(t, "a", "bun")
	f.view(t, 0)
	f.read(t, "b", "bun")
	v := f.view(t, 1)
	s := v.Suggestions(f.scope)[0]
	if s.Text != "Use bun in ui/." || s.TaskCount != 2 || s.ID == "" || s.ExpiresAt.Sub(s.ObservedAt) != 14*24*time.Hour {
		t.Fatal(s)
	}
	return MemoryChange{Action: "accept", Text: s.Text, ExpectedRevision: v.Book.Revision, SuggestionID: s.ID}
}

func TestRoster_LearningReviewAndContradiction(t *testing.T) {
	f := newLearning(t)
	c := f.proposal(t)
	if notes, token := previewRecall(t, f.Roster, f.scope); len(notes) != 0 || token != "" {
		t.Fatal("unreviewed suggestion selected")
	}
	digest := previewLesson(t, f.Roster, f.scope, c)
	c.Text = "Use Bun for UI work only."
	if _, err := f.ChangeMemory(t.Context(), f.scope, c, digest); !errors.Is(err, projectruntime.ErrMemoryChanged) {
		t.Fatalf("unreviewed edit: %v", err)
	}
	book := confirmLesson(t, f.Roster, f.scope, c)
	f.view(t, 0)
	if _, err := f.ChangeMemory(t.Context(), f.scope, c, digest); !errors.Is(err, projectruntime.ErrMemoryChanged) {
		t.Fatal("replayed suggestion")
	}
	notes, token := previewRecall(t, f.Roster, f.scope)
	if len(notes) != 1 || notes[0].Text != c.Text || token == "" {
		t.Fatal("reviewed wording unavailable")
	}
	task := admittedRecall(t, f.Roster, f.scope, token, 4096, 4)
	f.read(t, "c", "")
	assertRecallStale(t, f.Roster, task)
	f.read(t, "d", "npm")
	f.read(t, "e", "npm")
	v := f.view(t, 1)
	if v.Suggestions(f.scope)[0].Manager != "npm" || LessonStatus(v.Book.Lessons[0], f.scope, v.AsOf) != "needs_review" {
		t.Fatal("failed to suspend conflicting lesson")
	}
	assertRecallStale(t, f.Roster, task)
	c = MemoryChange{Action: "correct", ExpectedRevision: v.Book.Revision, LessonID: book.Lessons[0].ID, Text: "Use a separate tool."}
	book = confirmLesson(t, f.Roster, f.scope, c)
	f.read(t, "f", "bun")
	f.read(t, "g", "bun")
	v = f.view(t, 0)
	if v.Book.Revision != book.Revision || LessonStatus(v.Book.Lessons[0], f.scope, v.AsOf) != "saved" || !book.Lessons[0].Versions[1].ExpiresAt.IsZero() {
		t.Fatal("manual correction did not take precedence")
	}
}

func TestRoster_LearningExpiryAndReview(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := newLearning(t)
		f.read(t, "a", "bun")
		time.Sleep(7 * 24 * time.Hour)
		f.read(t, "b", "bun")
		f.view(t, 0)
		f.read(t, "c", "bun")
		v := f.view(t, 1)
		s := v.Suggestions(f.scope)[0]
		c := MemoryChange{Action: "accept", Text: s.Text, ExpectedRevision: v.Book.Revision, SuggestionID: s.ID}
		d := previewLesson(t, f.Roster, f.scope, c)
		f.read(t, "d", "bun")
		if _, err := f.ChangeMemory(t.Context(), f.scope, c, d); !errors.Is(err, projectruntime.ErrMemoryChanged) {
			t.Fatal("superseded preview applied")
		}
		v = f.view(t, 1)
		s = v.Suggestions(f.scope)[0]
		if s.TaskCount != 3 || s.ExpiresAt.Sub(s.ObservedAt) != 30*24*time.Hour {
			t.Fatal(s)
		}
		c.ExpectedRevision = v.Book.Revision
		d = previewLesson(t, f.Roster, f.scope, c)
		time.Sleep(29 * 24 * time.Hour)
		f.view(t, 1)
		f.read(t, "d", "bun")
		time.Sleep(24 * time.Hour)
		f.view(t, 0)
		if _, err := f.ChangeMemory(t.Context(), f.scope, c, d); !errors.Is(err, projectruntime.ErrMemoryChanged) {
			t.Fatal("expired preview applied")
		}
		f.read(t, "e", "bun")
		f.view(t, 0)
		f.read(t, "f", "bun")
		v = f.view(t, 1)
		c.SuggestionID = v.Suggestions(f.scope)[0].ID
		c.ExpectedRevision = v.Book.Revision
		confirmLesson(t, f.Roster, f.scope, c)
		_, token := previewRecall(t, f.Roster, f.scope)
		task := admittedRecall(t, f.Roster, f.scope, token, 4096, 4)
		time.Sleep(13 * 24 * time.Hour)
		f.read(t, "g", "bun")
		time.Sleep(24 * time.Hour)
		assertRecallStale(t, f.Roster, task)
		v = f.view(t, 0)
		if LessonStatus(v.Book.Lessons[0], f.scope, v.AsOf) != "expired" {
			t.Fatal("lesson lifetime extended without review")
		}
	})
}

func TestRoster_LearningDismissAndForget(t *testing.T) {
	for _, action := range []string{"forget", "dismiss"} {
		t.Run(action, func(t *testing.T) {
			f := newLearning(t)
			c := f.proposal(t)
			if action == "dismiss" {
				c.Action, c.Text = "dismiss", ""
			}
			b := confirmLesson(t, f.Roster, f.scope, c)
			if action == "forget" {
				b = confirmLesson(t, f.Roster, f.scope, MemoryChange{Action: "forget", ExpectedRevision: b.Revision, LessonID: b.Lessons[0].ID})
				if len(b.Packages) != 1 || !b.Packages[0].Muted || b.Packages[0].Manager != "" || b.Packages[0].Tasks != [3]string{} {
					t.Fatal("forgotten evidence retained")
				}
			}
			f.read(t, "c", "bun")
			v := f.view(t, 0)
			if len(v.Book.Lessons) != 0 {
				t.Fatal("unwanted lesson")
			}
			f.read(t, "d", "npm")
			f.read(t, "e", "npm")
			if action == "forget" {
				f.view(t, 0)
			} else {
				f.view(t, 1)
			}
		})
	}
}

func TestRoster_LearningNewerLessonStillSuspendsAfterForgettingOld(t *testing.T) {
	f := newLearning(t)
	c := f.proposal(t)
	old := confirmLesson(t, f.Roster, f.scope, c)
	f.read(t, "c", "npm")
	f.read(t, "d", "npm")
	view := f.view(t, 1)
	s := view.Suggestions(f.scope)[0]
	next := confirmLesson(t, f.Roster, f.scope, MemoryChange{Action: "accept", ExpectedRevision: view.Book.Revision, SuggestionID: s.ID, Text: s.Text})
	confirmLesson(t, f.Roster, f.scope, MemoryChange{Action: "forget", ExpectedRevision: next.Revision, LessonID: old.Lessons[0].ID})
	_, token := previewRecall(t, f.Roster, f.scope)
	task := admittedRecall(t, f.Roster, f.scope, token, 4096, 4)
	f.read(t, "e", "bun")
	assertRecallStale(t, f.Roster, task)
	f.view(t, 0)
}

func TestRoster_LearningConcurrentReadsAndSeparateSources(t *testing.T) {
	f := newLearning(t)
	task := f.task
	earlier := time.Now().UTC().Add(-time.Second)
	f.read(t, "b", "bun")
	task.ID = "a"
	if err := f.ObservePackage(t.Context(), task, projectlearning.Observation{Directory: "ui", Manager: "bun", ObservedAt: earlier}); err != nil {
		t.Fatal(err)
	}
	v := f.view(t, 1)
	if !v.Suggestions(f.scope)[0].ObservedAt.After(earlier) {
		t.Fatal("out-of-order read rewound latest evidence")
	}
	f.task.WorkingDirectory = t.TempDir()
	f.read(t, "c", "bun")
	f.view(t, 0)
	task.ID = "late"
	if err := f.ObservePackage(t.Context(), task, projectlearning.Observation{Directory: "ui", Manager: "bun", ObservedAt: earlier}); err != nil {
		t.Fatal(err)
	}
	f.view(t, 0)
	f.read(t, "d", "bun")
	f.view(t, 0)
	f.read(t, "e", "bun")
	f.view(t, 1)
}

func TestRoster_LearningWithdrawalWinsOverLatePair(t *testing.T) {
	f := newLearning(t)
	now := time.Now().UTC()
	observe := func(taskID, manager string, ago time.Duration) {
		t.Helper()
		f.task.ID = taskID
		if err := f.ObservePackage(t.Context(), f.task, projectlearning.Observation{
			Directory: "ui", Manager: manager, ObservedAt: now.Add(-ago),
		}); err != nil {
			t.Fatal(err)
		}
	}
	observe("conflict", "", 4*time.Second)
	observe("later", "", time.Second)
	observe("a", "bun", 3*time.Second)
	observe("b", "bun", 2*time.Second)
	f.view(t, 0)
	observe("new", "bun", 0)
	f.view(t, 0)
}

func TestRoster_LearningScopeAndReordering(t *testing.T) {
	f := newLearning(t)
	c := f.proposal(t)
	task := f.task
	task.ID = "c"
	o := projectlearning.Observation{Directory: "ui", Manager: "yarn", ObservedAt: time.Now().Add(-time.Hour)}
	missing := f
	missing.HasProject = func(context.Context, string) (bool, error) { return false, nil }
	if err := missing.ObservePackage(t.Context(), task, o); !errors.Is(err, ErrProjectNotFound) {
		t.Fatal("learned after project deletion")
	}
	f.view(t, 1)
	if err := f.ObservePackage(t.Context(), task, o); err != nil {
		t.Fatal(err)
	}
	f.view(t, 0)
	f.read(t, "d", "yarn")
	f.view(t, 0)
	for _, bad := range []projectlearning.Observation{
		{Directory: "other", Manager: "bun", ObservedAt: time.Now()},
		{Directory: "ui", Manager: "other", ObservedAt: time.Now()},
		{Directory: "ui", Manager: "bun", ObservedAt: time.Now().Add(time.Hour)},
	} {
		if err := f.ObservePackage(t.Context(), task, bad); !errors.Is(err, projectruntime.ErrInvalid) {
			t.Fatalf("invalid evidence: %v", err)
		}
	}
	task.Teammate.RoleID = "build"
	if err := f.ObservePackage(t.Context(), task, o); !errors.Is(err, projectruntime.ErrRosterChanged) {
		t.Fatalf("wrong role: %v", err)
	}
	task.Teammate.RoleID = "review"
	m, err := f.Store.UpsertRosterMember(t.Context(), projectruntime.RosterMember{TeammateID: "one", ProjectID: "alpha", RoleID: "build"})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.ObservePackage(t.Context(), task, o); !errors.Is(err, projectruntime.ErrRosterChanged) {
		t.Fatalf("stale member: %v", err)
	}
	f.scope.MembershipRevision = m.MembershipRevision
	f.task.Teammate.MembershipRevision = m.MembershipRevision
	f.task.Teammate.RoleID = m.RoleID
	f.read(t, "e", "yarn")
	v := f.view(t, 0)
	c.ExpectedRevision = v.Book.Revision
	if _, err := f.ChangeMemory(t.Context(), f.scope, c, ""); !errors.Is(err, projectruntime.ErrMemoryChanged) {
		t.Fatal("reused old role suggestion")
	}
	f.read(t, "f", "yarn")
	f.view(t, 1)
}
