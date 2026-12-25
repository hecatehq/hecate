package taskstate

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/hecatehq/hecate/pkg/types"
)

func runStoreListActiveTeammateRuns(t *testing.T, store Store) {
	ctx := t.Context()
	const project = "alpha"
	member := types.TaskTeammate{TeammateID: "one", RoleID: "qa", MembershipRevision: "rev", Name: "Original"}
	add := func(id, status, taskProject, runProject string, teammate types.TaskTeammate) types.TaskRun {
		t.Helper()
		task := types.Task{
			ID: "task-" + id, ProjectID: taskProject, Teammate: teammate, Title: "Title " + id,
			Prompt: "private task prompt", Status: "queued",
		}
		if _, err := store.CreateTask(ctx, task); err != nil {
			t.Fatal(err)
		}
		run, err := store.CreateRun(ctx, types.TaskRun{ID: id, TaskID: task.ID, ProjectID: runProject, Status: status})
		if err != nil {
			t.Fatal(err)
		}
		return run
	}
	other, moved, rejoined := member, member, member
	other.TeammateID = "two"
	moved.RoleID = "dev"
	rejoined.MembershipRevision = "new"
	add("other", "running", project, project, other)
	add("moved", "running", project, project, moved)
	add("rejoined", "running", project, project, rejoined)
	add("different-task-project", "running", "beta", project, member)
	add("different-run-project", "running", project, "beta", member)
	add("unassigned", "running", project, project, types.TaskTeammate{})
	add("future", "unknown", project, project, member)
	add("done", "completed", project, project, member)
	add("c", "queued", project, project, member)
	running := add("a", "running", project, "", member)
	add("B", "awaiting_approval", project, project, member)
	roleless := member
	roleless.RoleID = ""
	add("chat", "running", project, project, roleless)
	add("other-project-chat", "running", "beta", "beta", roleless)
	oldRoleless := roleless
	oldRoleless.MembershipRevision = "old"
	add("old-chat", "running", project, project, oldRoleless)
	wantChat := []ActiveTeammateRun{{TaskID: "task-chat", RunID: "chat", Title: "Title chat", Status: "running"}}
	if got, err := store.ListActiveTeammateRuns(ctx, project, roleless); err != nil || !slices.Equal(got, wantChat) {
		t.Fatalf("roleless membership: got %+v, %v; want %+v", got, err, wantChat)
	}

	member.Name = "Renamed"
	check := func(want ...ActiveTeammateRun) {
		t.Helper()
		got, err := store.ListActiveTeammateRuns(ctx, project, member)
		if err != nil || !slices.Equal(got, want) {
			t.Fatalf("ListActiveTeammateRuns = %+v, %v; want %+v", got, err, want)
		}
	}
	waiting := ActiveTeammateRun{TaskID: "task-B", RunID: "B", Title: "Title B", Status: "awaiting_approval"}
	queued := ActiveTeammateRun{TaskID: "task-c", RunID: "c", Title: "Title c", Status: "queued"}
	check(waiting, ActiveTeammateRun{TaskID: "task-a", RunID: "a", Title: "Title a", Status: "running"}, queued)
	running.Status = "cancelled"
	if _, err := store.UpdateRun(ctx, running); err != nil {
		t.Fatal(err)
	}
	check(waiting, queued)

	incomplete := member
	incomplete.MembershipRevision = ""
	add("incomplete", "queued", project, project, incomplete)
	if got, err := store.ListActiveTeammateRuns(ctx, project, incomplete); err != nil || len(got) != 0 {
		t.Fatalf("incomplete scope returned %+v, %v", got, err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := store.ListActiveTeammateRuns(cancelled, project, member); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled lookup: %v", err)
	}
}
