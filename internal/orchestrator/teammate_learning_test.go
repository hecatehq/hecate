package orchestrator

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/projectlearning"
	"github.com/hecatehq/hecate/internal/taskruncoord"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

func packageLearningWork(root string) (types.Task, types.TaskRun) {
	task := types.Task{
		WorkingDirectory: root,
		ID:               "task", LatestRunID: "run", Status: "queued", Prompt: "inspect",
		ExecutionKind: "agent_loop", OriginKind: "chat", OriginID: "session", ProjectID: "project",
		Teammate: types.TaskTeammate{TeammateID: "athena", MembershipRevision: "v1"},
	}
	run := types.TaskRun{
		ID: task.LatestRunID, TaskID: task.ID, Status: task.Status, Number: 1,
		ProjectID: task.ProjectID, TeammateAttempt: types.TeammateAttemptFirst,
		WorkspacePath: root, StartedAt: time.Now().UTC(),
	}
	return task, run
}

func TestRunner_PackageObserverScope(t *testing.T) {
	runner := &Runner{}
	task, run := packageLearningWork(t.TempDir())
	if runner.packageObserver(t.Context(), task, run) != nil {
		t.Fatal("enabled without an observer")
	}
	runner.SetTeammatePackageObserver(func(context.Context, types.Task, projectlearning.Observation) {
		t.Fatal("unexpected observation")
	})
	for name, modify := range map[string]func(*types.Task, *types.TaskRun){
		"personal": func(q *types.Task, r *types.TaskRun) {
			q.ProjectID, r.ProjectID, q.PersonalTeammateID, q.Teammate = "", "", "athena", types.TaskTeammate{}
		},
		"missing membership": func(q *types.Task, _ *types.TaskRun) { q.Teammate.MembershipRevision = "" },
		"other project":      func(_ *types.Task, r *types.TaskRun) { r.ProjectID = "elsewhere" },
		"unscoped":           func(q *types.Task, _ *types.TaskRun) { q.OriginKind = "" },
		"follow-up":          func(_ *types.Task, r *types.TaskRun) { r.TeammateAttempt = types.TeammateAttemptFollowup },
		"retry":              func(_ *types.Task, r *types.TaskRun) { r.TeammateAttempt = types.TeammateAttemptReattempt },
		"later run":          func(_ *types.Task, r *types.TaskRun) { r.Number = 2 },
		"schedule":           func(_ *types.Task, r *types.TaskRun) { r.ScheduleID = "schedule" },
		"QA":                 func(_ *types.Task, r *types.TaskRun) { r.WorkflowMode = "qa" },
		"unknown workspace":  func(_ *types.Task, r *types.TaskRun) { r.WorkspacePath = "" },
		"empty source":       func(q *types.Task, _ *types.TaskRun) { q.WorkingDirectory = "" },
		"reused workspace":   func(q *types.Task, _ *types.TaskRun) { q.WorkspaceReuse = true },
	} {
		q, r := task, run
		modify(&q, &r)
		if runner.packageObserver(t.Context(), q, r) != nil {
			t.Errorf("enabled for %s", name)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	observe := runner.packageObserver(ctx, task, run)
	cancel()
	observe(projectlearning.Observation{})
}

func TestRunner_PackageObservationFromNativeRead(t *testing.T) {
	ctx := t.Context()
	root := t.TempDir()
	const manifest = `{"packageManager":"bun@1.3.13"}`
	const lock = "private lockfile contents"
	for name, body := range map[string]string{"package.json": manifest, "bun.lock": lock} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	task, run := packageLearningWork(root)
	store := taskstate.NewMemoryStore()
	if _, err := store.CreateTask(ctx, task); err != nil {
		t.Fatal(err)
	}
	if _, err := store.CreateRun(ctx, run); err != nil {
		t.Fatal(err)
	}
	runner := newClaimedRunProcessorTestRunner(store, &recordingQueue{})
	gate := taskruncoord.NewOriginGate()
	gate.SetTeammateValidator(func(context.Context, types.Task, string) error { return nil })
	runner.SetOriginRunGate(gate)
	var facts []projectlearning.Observation
	runner.SetTeammatePackageObserver(func(_ context.Context, owner types.Task, fact projectlearning.Observation) {
		if owner.ID != task.ID || owner.Teammate != task.Teammate || owner.ProjectID != task.ProjectID {
			t.Fatal("observer saw wrong task")
		}
		facts = append(facts, fact)
	})
	read := func(id, args string) types.ToolCall {
		return types.ToolCall{ID: id, Type: "function", Function: types.ToolCallFunction{Name: "read_file", Arguments: args}}
	}
	llm := &scriptedLLM{responses: []*types.ChatResponse{
		makeChatResp(makeAssistantMsg("use npm",
			read("missing", `{"path":"ui/package.json"}`),
			read("partial", `{"path":"package.json","max_bytes":10}`),
			read("range", `{"path":"package.json","start_line":1}`),
			read("full", `{"path":"package.json"}`),
		)),
		makeChatResp(makeAssistantMsg("done")),
	}}
	runner.SetAgentLLMClient(llm)
	runner.queueCoordinator.processQueuedRun(QueueClaim{ClaimID: "claim", Job: QueueJob{TaskID: task.ID, RunID: run.ID}})
	current := requireApprovalLifecycleRun(t, ctx, store, task.ID, run.ID)
	if current.Status != "completed" || len(llm.lastReqs) != 2 || len(facts) != 1 || facts[0].Directory != "." || facts[0].Manager != "bun" {
		t.Fatalf("status=%s error=%q calls=%d facts=%+v", current.Status, current.LastError, len(llm.lastReqs), facts)
	}
	found := false
	for _, m := range llm.lastReqs[1].Messages {
		if strings.Contains(m.Content, lock) {
			t.Error("disclosed lockfile contents")
		}
		if m.ToolCallID == "full" && strings.Contains(m.Content, manifest) {
			found = true
		}
	}
	if !found {
		t.Error("lost ordinary tool result")
	}
}
