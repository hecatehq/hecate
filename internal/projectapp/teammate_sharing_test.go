package projectapp

import (
	"context"
	"errors"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/hecatehq/hecate/internal/projectruntime"
)

type unavailableShares struct{ projectruntime.TeammateStore }

func (unavailableShares) ListLessonShares(context.Context, projectruntime.RosterMember, bool) ([]projectruntime.LessonShare, error) {
	return nil, context.Canceled
}

func TestRoster_FailedShareReadLeavesEditUncommitted(t *testing.T) {
	f := newLearning(t)
	c := MemoryChange{Action: "add", Text: "Private"}
	digest := previewLesson(t, f.Roster, f.scope, c)
	broken := f.Roster
	broken.Store = unavailableShares{f.Store}
	if _, err := broken.ChangeMemory(t.Context(), f.scope, c, digest); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if book := f.view(t, 0).Book; book.Revision != "" || len(book.Lessons) != 0 {
		t.Fatal("commit despite failed projection")
	}
}

func addRecipient(t *testing.T, r Roster, id, project string) ExperienceScope {
	t.Helper()
	if _, err := r.Store.CreateTeammate(t.Context(), projectruntime.Teammate{ID: id, Name: id}); err != nil {
		t.Fatal(err)
	}
	member, err := r.Store.UpsertRosterMember(t.Context(), projectruntime.RosterMember{TeammateID: id, ProjectID: project, RoleID: "review"})
	if err != nil {
		t.Fatal(err)
	}
	return ExperienceScope{TeammateID: id, ProjectID: project, MembershipRevision: member.MembershipRevision}
}

func offer(book projectruntime.TeammateMemory, target ExperienceScope) MemoryChange {
	lesson := book.Lessons[0]
	return MemoryChange{Action: "share", LessonID: lesson.ID, Version: len(lesson.Versions), ExpectedRevision: book.Revision,
		RecipientID: target.TeammateID, RecipientMembershipRevision: target.MembershipRevision}
}

func TestRoster_ShareBoundToOneReviewAndRecipient(t *testing.T) {
	f := newLearning(t)
	ctx := t.Context()
	target := addRecipient(t, f.Roster, "two", "alpha")
	other := addRecipient(t, f.Roster, "three", "alpha")
	outside := addRecipient(t, f.Roster, "four", "beta")
	book := confirmLesson(t, f.Roster, f.scope, f.proposal(t))
	c := offer(book, target)
	digest := previewLesson(t, f.Roster, f.scope, c)
	for _, bad := range []MemoryChange{offer(book, f.scope), offer(book, outside), {Action: "share"}} {
		if _, err := f.ChangeMemory(ctx, f.scope, bad, ""); err == nil {
			t.Fatal("invalid target admitted")
		}
	}
	if _, err := f.ChangeMemory(ctx, f.scope, offer(book, other), digest); !errors.Is(err, projectruntime.ErrMemoryChanged) {
		t.Fatal("review transferred to another recipient")
	}
	if notes, token := previewRecall(t, f.Roster, target); len(notes) != 0 || token != "" {
		t.Fatal("preview exposed a lesson")
	}
	book = confirmLesson(t, f.Roster, f.scope, c)
	if _, err := f.ChangeMemory(ctx, f.scope, c, digest); !errors.Is(err, projectruntime.ErrMemoryChanged) {
		t.Fatal("replayed confirmation accepted")
	}
	if _, err := f.ChangeMemory(ctx, f.scope, offer(book, target), ""); err == nil {
		t.Fatal("duplicate share")
	}
	v, err := f.ReadMemory(ctx, target)
	if err != nil || len(v.Received) != 1 || len(v.Book.Lessons) != 0 || len(v.Suggestions(target)) != 0 {
		t.Fatalf("expected one read-only grant, got %+v: %v", v, err)
	}
	forward := offer(book, other)
	forward.LessonID, forward.ExpectedRevision = v.Received[0].Share.ID, v.Book.Revision
	if _, err := f.ChangeMemory(ctx, target, forward, ""); err == nil {
		t.Fatal("received advice was forwardable")
	}
	for _, scope := range []ExperienceScope{other, {TeammateID: target.TeammateID}} {
		if notes, token := previewRecall(t, f.Roster, scope); len(notes) != 0 || token != "" {
			t.Fatal("shared lesson escaped its scope")
		}
	}
	confirmLesson(t, f.Roster, target, MemoryChange{Action: "add", Text: "private project"})
	personal := ExperienceScope{TeammateID: target.TeammateID}
	personalBook := confirmLesson(t, f.Roster, personal, MemoryChange{Action: "add", Text: "private reusable", Reusable: true})
	if _, err := f.ChangeMemory(ctx, personal, offer(personalBook, other), ""); err == nil {
		t.Fatal("personal lesson shareable")
	}
	notes, token := previewRecall(t, f.Roster, target)
	if len(notes) != 3 || notes[0].Scope != "project" || notes[1].Scope != "shared" ||
		notes[1].ID != v.Received[0].Share.ID || notes[1].ID == c.LessonID || notes[2].Scope != "personal" {
		t.Fatalf("unexpected selection: %+v", notes)
	}
	all := admittedRecall(t, f.Roster, target, token, 4096, 4)
	own := admittedRecall(t, f.Roster, target, token, 4096, 1)
	book = confirmLesson(t, f.Roster, f.scope, MemoryChange{Action: "retire", ShareID: notes[1].ID, ExpectedRevision: book.Revision})
	assertRecallStale(t, f.Roster, all)
	confirmLesson(t, f.Roster, f.scope, offer(book, target))
	assertRecallStale(t, f.Roster, all)
	if body, err := f.ResolveRecall(ctx, own, testRecallRoute()); err != nil || !strings.Contains(body, "private project") || strings.Contains(body, notes[1].Text) {
		t.Fatalf("unselected share affected private recall: %q, %v", body, err)
	}
}

type revokeAfterRead struct {
	projectruntime.TeammateStore
	source string
	revoke func()
}

func (s *revokeAfterRead) GetTeammateMemory(ctx context.Context, member projectruntime.RosterMember) (projectruntime.TeammateMemory, error) {
	book, err := s.TeammateStore.GetTeammateMemory(ctx, member)
	if member.TeammateID == s.source && s.revoke != nil {
		s.revoke()
		s.revoke = nil
	}
	return book, err
}

func TestRoster_RetiredWhileReadingSharedVersion(t *testing.T) {
	f := newLearning(t)
	target := addRecipient(t, f.Roster, "two", "alpha")
	book := confirmLesson(t, f.Roster, f.scope, MemoryChange{Action: "add", Text: "Withdraw me."})
	book = confirmLesson(t, f.Roster, f.scope, offer(book, target))
	notes, token := previewRecall(t, f.Roster, target)
	task := admittedRecall(t, f.Roster, target, token, 4096, 4)
	dispatch := f.Roster
	dispatch.Store = &revokeAfterRead{f.Store, f.scope.TeammateID, func() {
		confirmLesson(t, f.Roster, f.scope, MemoryChange{Action: "retire", ShareID: notes[0].ID, ExpectedRevision: book.Revision})
	}}
	assertRecallStale(t, dispatch, task)
}

func TestRoster_ShareStopsPermanently(t *testing.T) {
	for _, action := range []string{"pause", "forget", "correct", "contradiction", "expiry", "source", "recipient"} {
		t.Run(action, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				f := newLearning(t)
				target := addRecipient(t, f.Roster, "two", "alpha")
				book := confirmLesson(t, f.Roster, f.scope, f.proposal(t))
				book = confirmLesson(t, f.Roster, f.scope, offer(book, target))
				_, token := previewRecall(t, f.Roster, target)
				task := admittedRecall(t, f.Roster, target, token, 4096, 4)
				switch action {
				case "expiry":
					time.Sleep(14 * 24 * time.Hour)
				case "contradiction":
					f.read(t, "c", "npm")
				case "source", "recipient":
					member := f.scope
					if action == "recipient" {
						member = target
					}
					if err := f.Store.DeleteRosterMember(t.Context(), member.ProjectID, member.TeammateID); err != nil {
						t.Fatal(err)
					}
					rejoined, err := f.Store.UpsertRosterMember(t.Context(), projectruntime.RosterMember{
						ProjectID: member.ProjectID, TeammateID: member.TeammateID, RoleID: "review"})
					if err != nil {
						t.Fatal(err)
					}
					if action == "recipient" {
						target.MembershipRevision = rejoined.MembershipRevision
					}
				default:
					c := MemoryChange{Action: action, LessonID: book.Lessons[0].ID, ExpectedRevision: book.Revision}
					if action == "correct" {
						c.Text = "New private wording."
					}
					book = confirmLesson(t, f.Roster, f.scope, c)
					if action == "pause" {
						c.Action, c.ExpectedRevision = "resume", book.Revision
						confirmLesson(t, f.Roster, f.scope, c)
					}
				}
				assertRecallStale(t, f.Roster, task)
				if notes, token := previewRecall(t, f.Roster, target); len(notes) != 0 || token != "" {
					t.Fatal("retired share visible to recipient")
				}
			})
		})
	}
}
