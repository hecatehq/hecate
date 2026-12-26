package taskstate

import (
	"slices"
	"testing"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

func runStoreListTaskResponsibilities(t *testing.T, store Store) {
	ctx := t.Context()
	project, none := "alpha", ""
	member := types.TaskTeammate{TeammateID: "one", RoleID: "qa", MembershipRevision: "current", Name: "Original"}
	old, roleless, missingID, missingRevision, personal := member, member, member, member, member
	old.MembershipRevision = "old"
	roleless.RoleID = ""
	missingID.TeammateID = ""
	missingRevision.MembershipRevision = ""
	personal.TeammateID = types.PersonalTeammateID
	ts := time.Now().UTC().Truncate(time.Second)
	add := func(id string, change func(*types.Task)) {
		t.Helper()
		ts = ts.Add(time.Second)
		task := types.Task{
			ID: id, ProjectID: project, Teammate: member, ExecutionKind: "agent_loop",
			Status: "queued", CreatedAt: ts, UpdatedAt: ts,
		}
		if change != nil {
			change(&task)
		}
		if _, err := store.CreateTask(ctx, task); err != nil {
			t.Fatal(err)
		}
	}
	add("first", nil)
	add("Z", func(task *types.Task) { task.UpdatedAt = ts.Add(time.Second) })
	add("latest", func(task *types.Task) { task.Status = "completed" })
	// All these records are newer, so limiting before scoping loses all matches.
	add("roleless", func(task *types.Task) { task.Teammate = roleless })
	add("old", func(task *types.Task) { task.Teammate = old })
	add("other member", func(task *types.Task) { task.Teammate.TeammateID = "two" })
	add("other project", func(task *types.Task) { task.ProjectID = "beta" })
	add("unscoped", func(task *types.Task) { task.ProjectID = "" })
	add("unowned", func(task *types.Task) { task.Teammate = types.TaskTeammate{} })
	add("missing id", func(task *types.Task) { task.Teammate = missingID })
	add("missing revision", func(task *types.Task) { task.Teammate = missingRevision })
	add("reserved", func(task *types.Task) { task.Teammate = personal })
	add("chat", func(task *types.Task) { task.OriginKind, task.OriginID = "chat", "session" })
	add("assignment", func(task *types.Task) { task.AssignmentID = "assignment" })
	add("work item", func(task *types.Task) { task.WorkItemID = "item" })
	add("origin kind", func(task *types.Task) { task.OriginKind = "chat" })
	add("origin id", func(task *types.Task) { task.OriginID = "session" })
	add("personal", func(task *types.Task) { task.PersonalTeammateID = "one" })
	add("recall", func(task *types.Task) { task.TeammateRecall = &types.TeammateRecall{} })
	add("qa", func(task *types.Task) { task.WorkflowMode = types.WorkflowModeQA })
	add("shell", func(task *types.Task) { task.ExecutionKind = "shell" })

	check := func(filter TaskFilter, want ...string) {
		t.Helper()
		tasks, err := store.ListTasks(ctx, filter)
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, task := range tasks {
			got = append(got, task.ID)
		}
		if !slices.Equal(got, want) {
			t.Fatalf("got %q, want %q", got, want)
		}
	}
	member.Name = "Renamed"
	check(TaskFilter{ProjectID: &project, Responsibility: &member}, "latest", "Z", "first")
	check(TaskFilter{ProjectID: &project, Responsibility: &member, Limit: 1}, "latest")
	check(TaskFilter{ProjectID: &project, Responsibility: &member, Limit: 1, Status: "queued"}, "Z")
	check(TaskFilter{ProjectID: &project, Responsibility: &roleless}, "roleless")
	check(TaskFilter{Responsibility: &member})
	check(TaskFilter{ProjectID: &none, Responsibility: &member})
	check(TaskFilter{ProjectID: &project, Responsibility: &missingID})
	check(TaskFilter{ProjectID: &project, Responsibility: &missingRevision})
	check(TaskFilter{ProjectID: &project, Responsibility: &personal})
	check(TaskFilter{ProjectID: &project, Limit: 1}, "shell")
}
