package taskstate

import (
	"errors"
	"testing"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

func runParallelReviewConformance(t *testing.T, store Store) {
	ctx := t.Context()
	at := time.Date(2026, 12, 31, 23, 55, 0, 0, time.UTC)
	pair := func(group string) [2]types.Task {
		var tasks [2]types.Task
		for i, member := range []string{"a", "b"} {
			tasks[i] = types.Task{
				ID: group + member, ProjectID: "project", OriginKind: types.ParallelTaskOrigin, OriginID: group,
				Teammate:           types.TaskTeammate{TeammateID: member, MembershipRevision: "rev"},
				ParallelBaseCommit: "base", Status: types.TaskStatusNotStarted, CreatedAt: at, UpdatedAt: at,
			}
		}
		return tasks
	}
	save := func(key string, now time.Time) {
		t.Helper()
		if err := store.SaveParallelReview(ctx, key, now); err != nil {
			t.Fatal(err)
		}
	}
	reject := func(key string, now time.Time) {
		t.Helper()
		if err := store.CreateParallelTasks(ctx, key, now, pair("unexpected")); !errors.Is(err, ErrParallelReviewUnavailable) {
			t.Fatalf("expected unavailable review for %q: %v", key, err)
		}
	}
	save("stale", at.Add(-15*time.Minute))
	reject("stale", at)
	save("pending", at)
	reject("other", at)
	// Expired reviews were pruned on the next preflight, even if the
	// wall clock moves backwards later.
	reject("stale", at.Add(-time.Minute))

	// A conflict on the second insert must not expose the first Task,
	// overwrite the existing row or consume the review on rollback.
	existing := types.Task{ID: "taken", Title: "unrelated"}
	if _, err := store.CreateTask(ctx, existing); err != nil {
		t.Fatal(err)
	}
	conflict := pair("partial")
	conflict[1].ID = existing.ID
	if err := store.CreateParallelTasks(ctx, "pending", at, conflict); err == nil {
		t.Fatal("accepted a conflicting Task ID")
	}
	if rows, err := store.ListTasks(ctx, TaskFilter{}); err != nil || len(rows) != 1 || rows[0].Title != existing.Title {
		t.Fatalf("partial creation or overwrite: %+v, %v", rows, err)
	}

	results := make(chan error, 2)
	for _, id := range []string{"first", "second"} {
		go func() { results <- store.CreateParallelTasks(ctx, "pending", at, pair(id)) }()
	}
	a, b := <-results, <-results
	if !(a == nil && errors.Is(b, ErrParallelReviewUnavailable) || b == nil && errors.Is(a, ErrParallelReviewUnavailable)) {
		t.Fatalf("expected exactly one winner, got %v and %v", a, b)
	}
	project := "project"
	rows, err := store.ListTasks(ctx, TaskFilter{ProjectID: &project})
	if err != nil || len(rows) != 2 || rows[0].OriginID != rows[1].OriginID {
		t.Fatalf("expected just the winning pair: %+v, %v", rows, err)
	}
	for _, task := range rows {
		if err := store.DeleteTask(ctx, task.ID); err != nil {
			t.Fatal(err)
		}
	}
	reject("pending", at)
}
