package taskstate

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

func runStoreListTeammateOutcomes(t *testing.T, store Store) {
	ctx := t.Context()
	start := time.Date(2026, 12, 1, 2, 0, 0, 0, time.UTC)
	scope := TeammateOutcomeScope{ProjectID: "alpha", TeammateID: "one", RoleID: "qa", MembershipRevision: "rev"}
	chat := types.Task{
		ProjectID: scope.ProjectID, Teammate: types.TaskTeammate{TeammateID: "one", Name: "Old name", RoleID: "qa", MembershipRevision: "rev"},
		OriginKind: "chat", OriginID: "session", ExecutionKind: "agent_loop",
		Prompt: "private", SystemPrompt: "private", Status: "running",
	}
	first := types.TaskRun{
		ProjectID: scope.ProjectID, Number: 1, TeammateAttempt: types.TeammateAttemptFirst,
		Status: "completed", StartedAt: start, FinishedAt: start.Add(time.Minute),
	}
	addRun := func(run types.TaskRun) {
		t.Helper()
		if _, err := store.CreateRun(ctx, run); err != nil {
			t.Fatal(err)
		}
	}
	add := func(id string, task types.Task, run types.TaskRun) {
		t.Helper()
		task.ID = "task-" + id
		if _, err := store.CreateTask(ctx, task); err != nil {
			t.Fatal(err)
		}
		run.ID, run.TaskID = id, task.ID
		addRun(run)
	}
	check := func(scope TeammateOutcomeScope, limit int, want ...TeammateOutcome) {
		t.Helper()
		got, err := store.ListTeammateOutcomes(ctx, scope, limit)
		if err != nil || !slices.Equal(got, want) {
			t.Fatalf("scope %+v, limit %d: got %+v, %v; want %+v", scope, limit, got, err, want)
		}
	}

	add("a", chat, first)
	done := TeammateOutcome{
		TaskID: "task-a", RunID: "a", OriginKind: "chat", Status: "completed",
		StartedAt: start, FinishedAt: first.FinishedAt, ToolGroup: 1,
	}
	cancelled := first
	cancelled.Status, cancelled.FinishedAt = "cancelled", time.Time{}
	add("B", chat, cancelled)
	stopped := TeammateOutcome{TaskID: "task-B", RunID: "B", OriginKind: "chat", Status: "cancelled", StartedAt: start, ToolGroup: 1}
	assignment := chat
	assignment.OriginKind, assignment.OriginID = "project_work_item", "item"
	assignment.WorkItemID, assignment.AssignmentID, assignment.ExecutionProfile = "item", "assignment", "review"
	failed := first
	failed.Status, failed.Provider, failed.Model = "failed", "provider", "model"
	failed.StartedAt, failed.FinishedAt = start.Add(time.Second), start.Add(3*time.Second)
	failed.TotalCostMicrosUSD, failed.TeammateTokens, failed.ModelCallCount = 8_000_000_001, 123, 2
	add("0", assignment, failed)
	latest := TeammateOutcome{
		TaskID: "task-0", RunID: "0", OriginKind: "project_work_item", Status: "failed",
		Provider: "provider", Model: "model", ExecutionProfile: "review", StartedAt: failed.StartedAt, FinishedAt: failed.FinishedAt,
		TotalCostMicrosUSD: 8_000_000_001, TotalTokens: 123, ModelCallCount: 2, Reattempts: 2, ToolGroup: 1,
	}
	for i, attempt := range []string{"reattempt", "followup", "reattempt", "", "unknown", "scheduled", "wrong-project"} {
		next := first
		next.ID, next.TaskID, next.Number = fmt.Sprintf("later-%d", i), "task-0", i+2
		next.TeammateAttempt, next.Model, next.TeammateTokens = attempt, "other-model", 999
		next.StartedAt = start.Add(time.Duration(i+1) * time.Hour)
		switch attempt {
		case "scheduled":
			next.TeammateAttempt, next.ScheduleID = "reattempt", "schedule"
		case "wrong-project":
			next.TeammateAttempt, next.ProjectID = "reattempt", "other"
		}
		addRun(next)
	}
	for id, change := range map[string]func(*types.Task, *types.TaskRun){
		"another":      func(t *types.Task, _ *types.TaskRun) { t.Teammate.TeammateID = "two" },
		"moved":        func(t *types.Task, _ *types.TaskRun) { t.Teammate.RoleID = "dev" },
		"rejoined":     func(t *types.Task, _ *types.TaskRun) { t.Teammate.MembershipRevision = "new" },
		"mixed":        func(t *types.Task, _ *types.TaskRun) { t.PersonalTeammateID = "one" },
		"origin":       func(t *types.Task, _ *types.TaskRun) { t.OriginKind = "other" },
		"no-origin":    func(t *types.Task, _ *types.TaskRun) { t.OriginID = "\t " },
		"blank-origin": func(t *types.Task, _ *types.TaskRun) { t.OriginID = "\u00a0" },
		"wrong-item":   func(t *types.Task, _ *types.TaskRun) { *t = assignment; t.OriginID = "another" },
		"wrong-kind":   func(t *types.Task, _ *types.TaskRun) { t.ExecutionKind = "shell" },
		"workflow":     func(t *types.Task, _ *types.TaskRun) { t.WorkflowMode = types.WorkflowModeQA },
		"task-project": func(t *types.Task, _ *types.TaskRun) { t.ProjectID = "beta" },
		"run-project":  func(_ *types.Task, r *types.TaskRun) { r.ProjectID = "beta" },
		"no-project":   func(_ *types.Task, r *types.TaskRun) { r.ProjectID = "" },
		"active":       func(_ *types.Task, r *types.TaskRun) { r.Status = "running" },
		"unknown":      func(_ *types.Task, r *types.TaskRun) { r.Status = "future" },
		"legacy":       func(_ *types.Task, r *types.TaskRun) { r.TeammateAttempt = "" },
		"wrong-first":  func(_ *types.Task, r *types.TaskRun) { r.TeammateAttempt = "followup" },
		"later":        func(_ *types.Task, r *types.TaskRun) { r.Number = 2 },
		"no-start":     func(_ *types.Task, r *types.TaskRun) { r.StartedAt = time.Time{} },
		"schedule":     func(_ *types.Task, r *types.TaskRun) { r.ScheduleID = "schedule" },
		"occurrence":   func(_ *types.Task, r *types.TaskRun) { r.ScheduleOccurrenceID = "occurrence" },
		"scheduled-at": func(_ *types.Task, r *types.TaskRun) { r.ScheduledFor = start },
	} {
		task, run := chat, first
		change(&task, &run)
		add(id, task, run)
	}

	// A damaged upsert must not charge the original owner for another Task's run.
	add("retargeted", chat, first)
	retargeted := first
	retargeted.ID, retargeted.TaskID = "retargeted", "task-another"
	addRun(retargeted)
	addRun(retargeted) // repeating the invalid payload must not restore attribution
	otherScope, otherRun := scope, done
	otherScope.TeammateID = "two"
	otherRun.TaskID, otherRun.RunID = "task-another", "another"
	check(otherScope, 100, otherRun)
	add("renumbered", chat, first)
	renumbered := first
	renumbered.ID, renumbered.TaskID, renumbered.Number = "renumbered", "task-renumbered", 2
	addRun(renumbered)
	reserved, reservedScope := chat, scope
	reserved.Teammate.TeammateID, reservedScope.TeammateID = "personal", "personal"
	add("reserved", reserved, first)
	check(reservedScope, 100)

	roleless, rolelessScope := chat, scope
	roleless.Teammate.RoleID, rolelessScope.RoleID = "", ""
	add("roleless", roleless, first)
	invalidAssignment := assignment
	invalidAssignment.Teammate.RoleID = ""
	add("roleless-assignment", invalidAssignment, first)
	noRole := done
	noRole.TaskID, noRole.RunID = "task-roleless", "roleless"
	check(rolelessScope, 100, noRole)
	check(TeammateOutcomeScope{TeammateID: "one", ProjectID: "alpha"}, 100)
	check(TeammateOutcomeScope{TeammateID: "one", RoleID: "qa"}, 100)
	check(TeammateOutcomeScope{}, 100)

	personal, unscoped := chat, first
	personal.ProjectID, unscoped.ProjectID, personal.Teammate = "", "", types.TaskTeammate{}
	for _, id := range []string{"personal", "one"} {
		personal.PersonalTeammateID = id
		add(id, personal, unscoped)
		want := done
		want.TaskID, want.RunID = "task-"+id, id
		check(TeammateOutcomeScope{TeammateID: id}, 100, want)
	}
	mixed := personal
	mixed.Teammate = chat.Teammate
	add("mixed-personal", mixed, unscoped)
	add("personal-project", personal, first)
	mixed = personal
	mixed.OriginKind = "project_work_item"
	add("personal-assignment", mixed, unscoped)
	check(TeammateOutcomeScope{TeammateID: "one"}, 100, TeammateOutcome{
		TaskID: "task-one", RunID: "one", OriginKind: "chat", Status: "completed", StartedAt: start, FinishedAt: first.FinishedAt, ToolGroup: 1,
	})

	// A global history cut before scope filtering would hide all three
	// eligible outcomes. Also exercise the store ceiling on the larger scope.
	bulk, newer := chat, first
	bulk.Teammate.TeammateID = "other"
	for i := range 2 * maxTeammateOutcomes {
		newer.StartedAt = start.Add(time.Duration(i+1) * time.Minute)
		add(fmt.Sprintf("bulk-%03d", i), bulk, newer)
	}
	bulkScope := scope
	bulkScope.TeammateID = "other"
	if got, err := store.ListTeammateOutcomes(ctx, bulkScope, 10000); err != nil || len(got) != maxTeammateOutcomes || !got[0].StartedAt.Equal(newer.StartedAt) {
		t.Fatalf("bulk scope count=%d, err=%v; want newest %d", len(got), err, maxTeammateOutcomes)
	}
	check(scope, 100, latest, done, stopped)
	check(scope, 2, latest, done)
	check(scope, 0)
	check(scope, -1)

	// Scope and sort before assigning ordinals. The same setup can have a
	// different ordinal on the next read, but its equivalent rows still match.
	setup := chat
	setup.Teammate.TeammateID = "tools"
	toolsScope := scope
	toolsScope.TeammateID = setup.Teammate.TeammateID
	yes, no := true, false
	setup.AgentPresetID, setup.AgentPresetToolsEnabled = "one", &yes
	setup.AgentPresetApprovalPolicy = types.AgentPresetApprovalRequire
	setup.AgentPresetBrowserAllowed, setup.AgentPresetBrowserInteractionsAllowed = &yes, &yes
	setup.AgentPresetBrowserTextEntryAllowed = &no
	setup.AgentPresetBrowserAllowedOrigins = []string{"https://b.test", "https://a.test"}
	grant := &types.TeammateRecall{Digest: "private"}
	delivery := types.TeammateDelivery{Attempts: 2, Sent: 1, Withheld: 3}
	pin := types.ProviderInstanceIdentity{ID: "connection", Kind: types.ProviderInstanceIdentityRuntime}
	cases := []struct {
		id     string
		change func(*types.Task, *types.TaskRun)
		group  int
	}{
		{"snapshot", func(*types.Task, *types.TaskRun) {}, 1},
		{"same", func(task *types.Task, run *types.TaskRun) {
			task.AgentPresetBrowserAllowedOrigins = []string{"https://a.test", "https://b.test", "https://a.test"}
			task.TeammateRecall, run.TeammateDelivery = grant, delivery
		}, 1},
		{"preset", func(t *types.Task, _ *types.TaskRun) { t.AgentPresetID = "two" }, 2},
		{"tools", func(t *types.Task, _ *types.TaskRun) { t.AgentPresetToolsEnabled = &no }, 3},
		{"approval", func(t *types.Task, _ *types.TaskRun) { t.AgentPresetApprovalPolicy = "" }, 4},
		{"inspect", func(t *types.Task, _ *types.TaskRun) { t.AgentPresetBrowserAllowed = &no }, 5},
		{"interact", func(t *types.Task, _ *types.TaskRun) { t.AgentPresetBrowserInteractionsAllowed = &no }, 6},
		{"entry", func(t *types.Task, _ *types.TaskRun) { t.AgentPresetBrowserTextEntryAllowed = &yes }, 7},
		{"absent", func(t *types.Task, _ *types.TaskRun) { t.AgentPresetBrowserTextEntryAllowed = nil }, 8},
		{"origins", func(t *types.Task, _ *types.TaskRun) { t.AgentPresetBrowserAllowedOrigins = []string{"https://a.test"} }, 9},
		{"writes", func(t *types.Task, _ *types.TaskRun) { t.SandboxReadOnly = true }, 10},
		{"network", func(t *types.Task, _ *types.TaskRun) { t.SandboxNetwork = true }, 11},
		{"mcp", func(t *types.Task, _ *types.TaskRun) { t.MCPServers = []types.MCPServerConfig{{Name: "private"}} }, 0},
		{"skill", func(t *types.Task, _ *types.TaskRun) {
			t.WorkspaceSkills = []types.WorkspaceSkillSnapshot{{Body: "private"}}
		}, 0},
		{"rich", func(_ *types.Task, r *types.TaskRun) { r.InputRef = "private" }, 0},
		{"goal", func(_ *types.Task, r *types.TaskRun) { r.GoalProviderInstance = pin }, 0},
		{"delegating", func(_ *types.Task, r *types.TaskRun) {
			r.DelegationProviderInstance, r.DelegationTargets[0] = pin, "colleague"
		}, 0},
		{"delegated", func(_ *types.Task, r *types.TaskRun) { r.DelegationProviderInstance = pin }, 0},
	}
	var expected []TeammateOutcome
	for i, c := range cases {
		task, run := setup, first
		run.StartedAt = start.Add(-time.Duration(i) * time.Minute)
		c.change(&task, &run)
		add(c.id, task, run)
		want := done
		want.TaskID, want.RunID, want.StartedAt = "task-"+c.id, c.id, run.StartedAt
		want.HasRecall, want.Delivery, want.ToolGroup = task.TeammateRecall != nil, run.TeammateDelivery, c.group
		expected = append(expected, want)
	}
	check(toolsScope, 100, expected...)
	// RTK is a mutable Chat preference, not the first attempt's snapshot.
	updated := setup
	updated.ID, updated.RTKEnabled = "task-snapshot", true
	if _, err := store.UpdateTask(ctx, updated); err != nil {
		t.Fatal(err)
	}
	check(toolsScope, 100, expected...)
	newest := first
	newest.StartedAt = start.Add(time.Second)
	setup.SandboxReadOnly = true
	add("newest", setup, newest)
	next := done
	next.TaskID, next.RunID, next.StartedAt = "task-newest", "newest", newest.StartedAt
	expected[0].ToolGroup, expected[1].ToolGroup = 2, 2
	check(toolsScope, 3, next, expected[0], expected[1])

	aborted, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := store.ListTeammateOutcomes(aborted, scope, 1); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled lookup: %v", err)
	}
}
