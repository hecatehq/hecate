package projectapp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/pkg/types"
)

func testRecallRoute() RecallRoute {
	return RecallRoute{Provider: "cloud", Model: "review", Instance: types.ProviderInstanceIdentity{ID: "one", Kind: types.ProviderInstanceIdentityRuntime}}
}

func previewRecall(t *testing.T, r Roster, scope ExperienceScope) ([]RecallLesson, string) {
	t.Helper()
	review, err := r.ReviewRecall(t.Context(), scope, testRecallRoute())
	if err != nil {
		t.Fatal(err)
	}
	return review.Preview()
}

func admittedRecall(t *testing.T, r Roster, scope ExperienceScope, token string, maxBytes, maxItems int) types.Task {
	t.Helper()
	route := testRecallRoute()
	snapshot, err := r.AdmitRecall(t.Context(), scope, route, token, maxBytes, maxItems)
	if err != nil {
		t.Fatal(err)
	}
	task := types.Task{ExecutionKind: "agent_loop", OriginKind: "chat", OriginID: "chat", ProjectID: scope.ProjectID,
		RequestedProvider: route.Provider, RequestedModel: route.Model, TeammateRecall: snapshot}
	if scope.ProjectID == "" {
		task.PersonalTeammateID = scope.TeammateID
	} else {
		task.Teammate = types.TaskTeammate{TeammateID: scope.TeammateID, MembershipRevision: scope.MembershipRevision, RoleID: "review"}
	}
	return task
}

func assertRecallStale(t *testing.T, r Roster, task types.Task) {
	t.Helper()
	if message, err := r.ResolveRecall(t.Context(), task, testRecallRoute()); message != "" || !errors.Is(err, types.ErrTeammateRecallStale) {
		t.Fatalf("expected no message and stale recall; got bytes=%d err=%v", len(message), err)
	}
}

func TestRoster_RecallWholeLessonBudgets(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	r := Roster{Store: projectruntime.NewMemoryStore()}
	scope := ExperienceScope{TeammateID: types.PersonalTeammateID}
	var book projectruntime.TeammateMemory
	for _, text := range []string{"fifth", "fourth", "third", strings.Repeat("é", 512), "a\n\"quote\""} {
		book = confirmLesson(t, r, scope, MemoryChange{Action: "add", Text: text, ExpectedRevision: book.Revision})
	}
	preview, token := previewRecall(t, r, scope)
	if len(preview) != 5 || preview[4].Reason != "budget" || preview[4].Selected || preview[4].Text != "" {
		t.Fatal("expected four visible lessons and one withheld receipt")
	}
	full := admittedRecall(t, r, scope, token, 10000, 20)
	body, err := r.ResolveRecall(ctx, full, testRecallRoute())
	if err != nil || len(body) != full.TeammateRecall.Bytes || !strings.HasPrefix(body, recallFrame) {
		t.Fatalf("invalid framed advisory: %v", err)
	}
	var texts []string
	if err := json.Unmarshal([]byte(strings.TrimPrefix(body, recallFrame)), &texts); err != nil ||
		!slices.Equal(texts, []string{preview[0].Text, preview[1].Text, "third", "fourth"}) {
		t.Fatal("expected a single advisory of exact, untruncated lesson strings")
	}
	for _, ref := range full.TeammateRecall.Lessons {
		if strings.Contains(body, ref.ID) {
			t.Fatal("metadata in advisory")
		}
	}
	one := admittedRecall(t, r, scope, token, 4096, 1)
	size := one.TeammateRecall.Bytes
	for _, limit := range []int{size, size + 64} {
		task := admittedRecall(t, r, scope, token, limit, 4)
		if task.TeammateRecall.Bytes != size || task.TeammateRecall.Digest != one.TeammateRecall.Digest ||
			task.TeammateRecall.Lessons[2].Selected || task.TeammateRecall.Lessons[2].Reason != "budget" {
			t.Fatal("smaller budget substituted a later, smaller lesson")
		}
	}
	for _, limits := range [][2]int{{size - 1, 4}, {4096, 0}} {
		if _, err := r.AdmitRecall(ctx, scope, testRecallRoute(), token, limits[0], limits[1]); !errors.Is(err, types.ErrTeammateRecallStale) {
			t.Fatalf("admitted an empty review: %v", err)
		}
	}
	for _, prefix := range []string{"a", "b", "c"} {
		book = confirmLesson(t, r, scope, MemoryChange{Action: "add", Text: prefix + strings.Repeat("\"", 1023), ExpectedRevision: book.Revision})
	}
	preview, token = previewRecall(t, r, scope)
	task := admittedRecall(t, r, scope, token, 10000, 20)
	if !preview[0].Selected || preview[1].Reason != "budget" || task.TeammateRecall.Bytes > 4096 || task.TeammateRecall.Bytes <= 2048 {
		t.Fatal("byte ceiling must include JSON escaping")
	}
}

func TestRoster_RecallInvalidation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		r := Roster{Store: projectruntime.NewMemoryStore()}
		scope := ExperienceScope{TeammateID: types.PersonalTeammateID}
		book := confirmLesson(t, r, scope, MemoryChange{Action: "add", Text: "initial"})
		_, token := previewRecall(t, r, scope)
		task := admittedRecall(t, r, scope, token, 4096, 4)
		id := book.Lessons[0].ID
		change := func(action, text string) {
			t.Helper()
			book = confirmLesson(t, r, scope, MemoryChange{Action: action, LessonID: id, Text: text, ExpectedRevision: book.Revision})
		}
		change("pause", "")
		assertRecallStale(t, r, task)
		paused, none := previewRecall(t, r, scope)
		if none != "" || paused[0].Text != "" || paused[0].Reason != "paused" {
			t.Fatal("paused lesson was available")
		}
		change("resume", "")
		assertRecallStale(t, r, task)
		if _, err := r.AdmitRecall(ctx, scope, testRecallRoute(), token, 4096, 4); !errors.Is(err, types.ErrTeammateRecallStale) {
			t.Fatal("resume revived an old review")
		}
		_, token = previewRecall(t, r, scope)
		task = admittedRecall(t, r, scope, token, 4096, 4)
		change("correct", "initial")
		assertRecallStale(t, r, task)
		_, token = previewRecall(t, r, scope)
		task = admittedRecall(t, r, scope, token, 4096, 4)
		change("forget", "")
		assertRecallStale(t, r, task)
		confirmLesson(t, r, scope, MemoryChange{Action: "add", Text: "expires", ExpectedRevision: book.Revision, ExpiresAt: time.Now().Add(time.Hour)})
		_, token = previewRecall(t, r, scope)
		task = admittedRecall(t, r, scope, token, 4096, 4)
		time.Sleep(time.Hour)
		assertRecallStale(t, r, task)
		expired, none := previewRecall(t, r, scope)
		if none != "" || expired[0].Text != "" || expired[0].Reason != "expired" {
			t.Fatal("expiry did not apply at deadline")
		}
	})
}

func TestRoster_RecallRejectsSameLengthStorageDrift(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	r := Roster{Store: projectruntime.NewMemoryStore()}
	scope := ExperienceScope{TeammateID: types.PersonalTeammateID}
	book := confirmLesson(t, r, scope, MemoryChange{Action: "add", Text: "initial"})
	_, token := previewRecall(t, r, scope)
	task := admittedRecall(t, r, scope, token, 4096, 4)
	owner := projectruntime.RosterMember{TeammateID: scope.TeammateID}
	// Bypass the application to simulate corruption preserving the version
	// number and byte count. Both admission and dispatch must detect it.
	previous := book.Revision
	book.Revision = "other"
	book.Lessons[0].Versions[0].Text = "changed"
	if err := r.Store.CompareAndSetTeammateMemory(ctx, owner, previous, book); err != nil {
		t.Fatal(err)
	}
	if _, err := r.AdmitRecall(ctx, scope, testRecallRoute(), token, 4096, 4); !errors.Is(err, types.ErrTeammateRecallStale) {
		t.Fatal("admitted a same-length substitution")
	}
	assertRecallStale(t, r, task)
}

type exactRecallStore struct {
	projectruntime.TeammateStore
	reads []projectruntime.RosterMember
	fail  bool
}

func (s *exactRecallStore) ListRoster(context.Context, string) ([]projectruntime.RosterMember, error) {
	panic("dispatch must not scan the roster")
}

func (s *exactRecallStore) GetTeammateMemory(ctx context.Context, owner projectruntime.RosterMember) (projectruntime.TeammateMemory, error) {
	s.reads = append(s.reads, owner)
	if s.fail {
		return projectruntime.TeammateMemory{}, errors.New("private notebook diagnostics")
	}
	return s.TeammateStore.GetTeammateMemory(ctx, owner)
}

func seedRecallHistory(t testing.TB, r Roster) {
	t.Helper()
	ctx := t.Context()
	if _, err := r.Store.CreateTeammate(ctx, projectruntime.Teammate{ID: "one", Name: "One"}); err != nil {
		t.Fatal(err)
	}
	for i := range 2000 {
		m, err := r.Store.UpsertRosterMember(ctx, projectruntime.RosterMember{TeammateID: "one", ProjectID: fmt.Sprint(i), RoleID: "review"})
		if err != nil {
			t.Fatal(err)
		}
		book := projectruntime.TeammateMemory{Revision: "one", Lessons: []projectruntime.TeammateLesson{{
			ID: "other", Versions: []projectruntime.TeammateLessonVersion{{
				Source: "operator", Text: "unrelated", MembershipRevision: m.MembershipRevision, CreatedAt: time.Now().UTC(),
			}},
		}}}
		if err := r.Store.CompareAndSetTeammateMemory(ctx, m, "", book); err != nil {
			t.Fatal(err)
		}
	}
}

func TestRoster_RecallExactMembershipAndReusableVersion(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	r := Roster{Store: projectruntime.NewMemoryStore(), HasProject: func(context.Context, string) (bool, error) { return true, nil }}
	personal := ExperienceScope{TeammateID: "one"}
	seedRecallHistory(t, r)
	join := func(project, role string) ExperienceScope {
		t.Helper()
		m, err := r.Store.UpsertRosterMember(ctx, projectruntime.RosterMember{TeammateID: "one", ProjectID: project, RoleID: role})
		if err != nil {
			t.Fatal(err)
		}
		return ExperienceScope{TeammateID: "one", ProjectID: project, MembershipRevision: m.MembershipRevision}
	}
	scope := join("alpha", "review")
	projectBook := confirmLesson(t, r, scope, MemoryChange{Action: "add", Text: "Résumé here"})
	book := confirmLesson(t, r, personal, MemoryChange{Action: "add", Text: "never reusable"})
	book = confirmLesson(t, r, personal, MemoryChange{Action: "add", Text: "RE\u0301SUME\u0301 \n here", Reusable: true, ExpectedRevision: book.Revision})
	book = confirmLesson(t, r, personal, MemoryChange{Action: "add", Text: "approved", Reusable: true, ExpectedRevision: book.Revision})
	preview, token := previewRecall(t, r, scope)
	if len(preview) != 3 || preview[0].Text != "Résumé here" || preview[0].Scope != "project" ||
		preview[1].Reason != "reusable" || preview[1].Text != "approved" || preview[2].Reason != "duplicate" || preview[2].Text != "" {
		t.Fatal("wrong project priority, duplicate handling or personal disclosure")
	}
	task := admittedRecall(t, r, scope, token, 4096, 4)
	projectBook = confirmLesson(t, r, scope, MemoryChange{Action: "add", Text: "later", ExpectedRevision: projectBook.Revision})
	if _, err := r.AdmitRecall(ctx, scope, testRecallRoute(), token, 4096, 4); !errors.Is(err, types.ErrTeammateRecallStale) {
		t.Fatal("admitted a new lesson absent from preview")
	}
	store := &exactRecallStore{TeammateStore: r.Store}
	indexed := Roster{Store: store}
	body, err := indexed.ResolveRecall(ctx, task, testRecallRoute())
	if err != nil || len(store.reads) != 2 || !strings.Contains(body, "approved") || !strings.Contains(body, "Résumé here") ||
		strings.Contains(body, "later") || strings.Contains(body, "unrelated") || strings.Contains(body, "never reusable") {
		t.Fatalf("dispatch changed after unrelated additions: %v", err)
	}
	store.fail = true
	if msg, err := indexed.ResolveRecall(ctx, task, testRecallRoute()); msg != "" || err != ErrRecallUnavailable {
		t.Fatal("storage failure exposed private diagnostics or lesson text")
	}
	confirmLesson(t, r, personal, MemoryChange{Action: "correct", LessonID: book.Lessons[2].ID, Text: "approved", ExpectedRevision: book.Revision})
	assertRecallStale(t, r, task)
	_, token = previewRecall(t, r, scope)
	task = admittedRecall(t, r, scope, token, 4096, 4)
	join("alpha", "other")
	scope = join("alpha", "review")
	assertRecallStale(t, r, task)
	preview, token = previewRecall(t, r, scope)
	if len(preview) != 3 || preview[0].Reason != "needs_review" || preview[0].Text != "" || preview[1].Reason != "needs_review" ||
		!preview[2].Selected || preview[2].Reason != "reusable" {
		t.Fatal("role return revived prior advice or correction inherited reuse")
	}
	reusableOnly := admittedRecall(t, r, scope, token, 4096, 4)
	confirmLesson(t, r, scope, MemoryChange{Action: "correct", LessonID: projectBook.Lessons[0].ID, Text: "corrected", ExpectedRevision: projectBook.Revision})
	preview, _ = previewRecall(t, r, scope)
	if preview[0].Text != "corrected" || preview[0].Version != 2 {
		t.Fatal("corrected version missing after role return")
	}
	if err := r.Store.DeleteRosterMember(ctx, "alpha", "one"); err != nil {
		t.Fatal(err)
	}
	assertRecallStale(t, r, reusableOnly)
}

func BenchmarkRoster_ResolveRecall2000Notebooks(b *testing.B) {
	ctx := b.Context()
	r := Roster{Store: projectruntime.NewMemoryStore(), HasProject: func(context.Context, string) (bool, error) { return true, nil }}
	seedRecallHistory(b, r)
	m, err := r.Store.UpsertRosterMember(ctx, projectruntime.RosterMember{TeammateID: "one", ProjectID: "active", RoleID: "review"})
	if err != nil {
		b.Fatal(err)
	}
	for _, owner := range []projectruntime.RosterMember{m, {TeammateID: m.TeammateID}} {
		book := projectruntime.TeammateMemory{Revision: "one"}
		for i := range 2 {
			book.Lessons = append(book.Lessons, projectruntime.TeammateLesson{
				ID: fmt.Sprint(i), Versions: []projectruntime.TeammateLessonVersion{{
					Source: "operator", Text: fmt.Sprintf("%s %d", owner.ProjectID+"note", i), CreatedAt: time.Now().UTC(),
					MembershipRevision: owner.MembershipRevision, Reusable: owner.ProjectID == "",
				}},
			})
		}
		if err := r.Store.CompareAndSetTeammateMemory(ctx, owner, "", book); err != nil {
			b.Fatal(err)
		}
	}
	route := testRecallRoute()
	scope := ExperienceScope{TeammateID: m.TeammateID, ProjectID: m.ProjectID, MembershipRevision: m.MembershipRevision}
	review, err := r.ReviewRecall(ctx, scope, route)
	if err != nil {
		b.Fatal(err)
	}
	_, token := review.Preview()
	grant, err := r.AdmitRecall(ctx, scope, route, token, 4096, 4)
	if err != nil {
		b.Fatal(err)
	}
	task := types.Task{ExecutionKind: "agent_loop", OriginKind: "chat", OriginID: "chat", ProjectID: m.ProjectID, TeammateRecall: grant,
		Teammate:          types.TaskTeammate{TeammateID: m.TeammateID, MembershipRevision: m.MembershipRevision, RoleID: m.RoleID},
		RequestedProvider: route.Provider, RequestedModel: route.Model}
	store := &exactRecallStore{TeammateStore: r.Store}
	r.Store = store
	b.ReportAllocs()
	for b.Loop() {
		store.reads = store.reads[:0]
		if _, err := r.ResolveRecall(ctx, task, route); err != nil || len(store.reads) != 2 {
			b.Fatalf("dispatch reads=%d err=%v", len(store.reads), err)
		}
	}
}
