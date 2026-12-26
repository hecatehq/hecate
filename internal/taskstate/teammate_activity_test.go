package taskstate

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/hecatehq/hecate/pkg/types"
)

func runStoreListTeammateActivity(t *testing.T, store Store) {
	ctx := t.Context()
	reader := store.(interface {
		ListTeammateActivity(context.Context, string, int) ([]TeammateActivityRun, error)
	})
	add := func(id, status string, task types.Task, edit func(*types.TaskRun)) types.TaskRun {
		t.Helper()
		task.ID = "task-" + id
		task.Prompt = "private"
		task.Title = "not activity metadata"
		if _, err := store.CreateTask(ctx, task); err != nil {
			t.Fatal(err)
		}
		run := types.TaskRun{ID: id, TaskID: task.ID, Number: 1, Status: status, ProjectID: task.ProjectID, WorkItemID: task.WorkItemID, AssignmentID: task.AssignmentID}
		if edit != nil {
			edit(&run)
		}
		if _, err := store.CreateRun(ctx, run); err != nil {
			t.Fatal(err)
		}
		return run
	}
	check := func(project string, limit int, want ...TeammateActivityRun) {
		t.Helper()
		got, err := reader.ListTeammateActivity(ctx, project, limit)
		if err != nil || !slices.Equal(got, want) {
			t.Fatalf("ListTeammateActivity(%q,%d) = %+v, %v; want %+v", project, limit, got, err, want)
		}
	}

	member := types.TaskTeammate{TeammateID: "one", MembershipRevision: "r1"}
	chat := types.Task{ProjectID: "p", OriginKind: "chat", OriginID: "session", ExecutionKind: "agent_loop", Teammate: member}
	assignment := chat
	assignment.Teammate.RoleID = "qa"
	assignment.OriginKind, assignment.WorkItemID, assignment.OriginID, assignment.AssignmentID = "project_work_item", "w", "w", "a"
	responsibility := types.Task{ProjectID: "p", ExecutionKind: "agent_loop", Teammate: member}
	other := chat
	other.ProjectID = "other"
	add("elsewhere", "awaiting_approval", other, nil)
	add("a", "queued", assignment, nil)
	add("b", "running", responsibility, func(r *types.TaskRun) { r.ScheduleID = "scheduled" })
	add("B", "running", chat, func(r *types.TaskRun) {
		r.GoalProviderInstance.ID = "incomplete"
		r.ContextPacket = []byte(`{"refs":{"turn_id":"ordinary"}}`)
	})
	waiting := add("z", "awaiting_approval", chat, func(r *types.TaskRun) {
		r.GoalProviderInstance = types.ProviderInstanceIdentity{ID: "pin", Kind: "runtime"}
		r.ContextPacket = []byte(`{"turn_id":"wrong","refs":{"turn_id":"launch-id"},"prompt":"private"}`)
	})
	for _, status := range []string{"completed", "failed", "cancelled", "unexpected"} {
		add(status, status, chat, nil)
	}
	for id, mutate := range map[string]func(*types.Task){
		"missing-member":   func(t *types.Task) { t.Teammate = types.TaskTeammate{} },
		"missing-revision": func(t *types.Task) { t.Teammate.MembershipRevision = "" },
		"reserved":         func(t *types.Task) { t.Teammate.TeammateID = types.PersonalTeammateID },
		"mixed":            func(t *types.Task) { t.PersonalTeammateID = "other" },
		"work-item":        func(t *types.Task) { t.WorkItemID = "w" },
		"workflow":         func(t *types.Task) { t.WorkflowMode = "qa" },
		"external":         func(t *types.Task) { t.ExecutionKind = "external" },
		"no-session":       func(t *types.Task) { t.OriginID = " " },
	} {
		task := chat
		mutate(&task)
		add(id, "awaiting_approval", task, nil)
	}
	add("project-mismatch", "running", chat, func(r *types.TaskRun) { r.ProjectID = "other" })
	add("assignment-mismatch", "running", assignment, func(r *types.TaskRun) { r.AssignmentID = "other" })
	bad := assignment
	bad.OriginID = "not-the-work-item"
	add("bad-origin", "running", bad, nil)
	bad = responsibility
	bad.TeammateRecall = &types.TeammateRecall{}
	add("responsibility-recall", "running", bad, nil)
	moved := add("moved", "running", chat, nil)
	moved.TaskID = "task-a"
	moved.WorkItemID, moved.AssignmentID = "w", "a"
	if _, err := store.CreateRun(ctx, moved); err != nil {
		t.Fatal(err)
	}

	personal := types.Task{PersonalTeammateID: types.PersonalTeammateID, OriginKind: "chat", OriginID: "me", ExecutionKind: "agent_loop"}
	add("self", "running", personal, nil)
	personal.PersonalTeammateID = "one"
	add("named", "queued", personal, nil)
	personal.Teammate = member
	add("mixed-personal", "running", personal, nil)
	check("", 8,
		TeammateActivityRun{TeammateID: "personal", TaskID: "task-self", RunID: "self", SessionID: "me", Status: "running"},
		TeammateActivityRun{TeammateID: "one", TaskID: "task-named", RunID: "named", SessionID: "me", Status: "queued"})
	goal := TeammateActivityRun{ProjectID: "p", TeammateID: "one", MembershipRevision: "r1", TaskID: "task-z", RunID: "z", SessionID: "session", Status: "awaiting_approval", Goal: true, TurnID: "launch-id"}
	turn := TeammateActivityRun{ProjectID: "p", TeammateID: "one", MembershipRevision: "r1", TaskID: "task-B", RunID: "B", SessionID: "session", Status: "running"}
	recurring := TeammateActivityRun{ProjectID: "p", TeammateID: "one", MembershipRevision: "r1", TaskID: "task-b", RunID: "b", Status: "running"}
	work := TeammateActivityRun{ProjectID: "p", TeammateID: "one", MembershipRevision: "r1", RoleID: "qa", TaskID: "task-a", RunID: "a", Status: "queued"}
	check("p", 0)
	check("p", 2, goal, turn)
	check("p", 100, goal, turn, recurring, work)
	goal.TurnID = ""
	for _, packet := range []string{`{"refs":{"turn_id":123}}`, `{"refs":{"turn_id":true}}`, `{"refs":{"turn_id":{"value":"123"}}}`, `{"refs":{}}`} {
		waiting.ContextPacket = []byte(packet)
		if _, err := store.UpdateRun(ctx, waiting); err != nil {
			t.Fatal(err)
		}
		check("p", 1, goal)
	}
	waiting.Status = "completed"
	if _, err := store.UpdateRun(ctx, waiting); err != nil {
		t.Fatal(err)
	}
	check("p", 100, turn, recurring, work)
	pair := chat
	pair.OriginKind, pair.OriginID = types.ParallelTaskOrigin, "group"
	add("pair", "awaiting_approval", pair, nil)
	check("p", 1, TeammateActivityRun{ProjectID: "p", TeammateID: "one", MembershipRevision: "r1", TaskID: "task-pair", RunID: "pair", Status: "awaiting_approval"})
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := reader.ListTeammateActivity(cancelled, "p", 10); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled lookup: %v", err)
	}
}
