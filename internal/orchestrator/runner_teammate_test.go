package orchestrator

import (
	"math"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestRunner_TeammateAttempt(t *testing.T) {
	t.Parallel()
	for _, operation := range []string{"start", "restart", "retry", "resume", "retry_from_model_call", "continue", "schedule"} {
		t.Run(operation, func(t *testing.T) {
			ctx := t.Context()
			store := taskstate.NewMemoryStore()
			runner := newClaimedRunProcessorTestRunner(store, &recordingQueue{})
			runner.workspaces = NewWorkspaceManager(t.TempDir())
			now := time.Now().UTC()
			task, err := store.CreateTask(ctx, types.Task{
				ID: "task", Status: types.TaskStatusNotStarted, ExecutionKind: "agent_loop",
				OriginKind: "chat", OriginID: "session", PersonalTeammateID: types.PersonalTeammateID,
				WorkspaceMode: "in_place", WorkingDirectory: t.TempDir(), CreatedAt: now, UpdatedAt: now,
			})
			if err != nil {
				t.Fatal(err)
			}
			var result *StartTaskResult
			want := types.TeammateAttemptReattempt
			switch operation {
			case "start":
				want = types.TeammateAttemptFirst
				result, err = runner.StartTaskWithRunInitializer(ctx, task, defaultResourceID, func(run *types.TaskRun) {
					run.TeammateAttempt, run.TeammateTokens = "forged", 5
				})
			case "schedule":
				want = ""
				occurrence := claimRunnerScheduleOccurrence(t, store, task.ID, "schedule", "occurrence", "owner", now)
				result, err = runner.StartScheduledTask(ctx, task, defaultResourceID, ScheduledTaskStart{
					ScheduleID: occurrence.ScheduleID, ScheduleOccurrenceID: occurrence.ID,
					ScheduledFor: occurrence.ScheduledFor, ClaimOwner: occurrence.ClaimOwner,
				})
			default:
				source, createErr := store.CreateRun(ctx, types.TaskRun{
					ID: "source", TaskID: task.ID, Number: 1, Status: "completed", ModelCallCount: 1,
					TeammateAttempt: types.TeammateAttemptFirst, TeammateTokens: 9,
				})
				if createErr != nil {
					t.Fatal(createErr)
				}
				if _, err := store.CreateArtifact(ctx, types.TaskArtifact{
					ID: "history", TaskID: task.ID, RunID: source.ID, Kind: "agent_conversation",
					Status: "ready", ContentText: `[{"role":"user","content":"inspect"},{"role":"assistant","content":"done"}]`,
				}); err != nil {
					t.Fatal(err)
				}
				switch operation {
				case "restart":
					result, err = runner.StartTask(ctx, task, defaultResourceID)
				case "retry":
					result, err = runner.RetryTask(ctx, task, source, defaultResourceID)
				case "resume":
					result, err = runner.ResumeTask(ctx, task, source, "session_prompt", defaultResourceID)
				case "retry_from_model_call":
					result, err = runner.RetryTaskFromModelCall(ctx, task, source, 1, "retry", defaultResourceID)
				case "continue":
					want = types.TeammateAttemptFollowup
					result, err = runner.ContinueAgentTask(ctx, task, source, "next", defaultResourceID)
				}
			}
			if err != nil {
				t.Fatal(err)
			}
			run, found, err := store.GetRun(ctx, task.ID, result.Run.ID)
			if err != nil || !found || run.TeammateAttempt != want || run.TeammateTokens != 0 {
				t.Fatalf("stored attempt = %q tokens = %d found = %t err = %v, want %q with no inherited usage", run.TeammateAttempt, run.TeammateTokens, found, err, want)
			}
		})
	}
}

func TestRunner_TeammateAttribution(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		change func(*types.Task)
		want   string
	}{
		{"roleless project chat", func(*types.Task) {}, "recipient"},
		{"assignment", func(task *types.Task) {
			task.OriginKind, task.WorkItemID, task.AssignmentID = "project_work_item", task.OriginID, "assignment"
			task.Teammate.RoleID = "review"
		}, "recipient"},
		{"anonymous", func(task *types.Task) { task.Teammate = types.TaskTeammate{} }, ""},
		{"mixed", func(task *types.Task) { task.PersonalTeammateID = "contact" }, ""},
		{"reserved", func(task *types.Task) { task.Teammate.TeammateID = types.PersonalTeammateID }, ""},
		{"missing revision", func(task *types.Task) { task.Teammate.MembershipRevision = "" }, ""},
		{"synthetic", func(task *types.Task) { task.ExecutionKind = "stub" }, ""},
		{"standalone", func(task *types.Task) { task.OriginKind = "" }, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			task := types.Task{
				ExecutionKind: "agent_loop", OriginKind: "chat", OriginID: "origin", ProjectID: "project",
				Teammate: types.TaskTeammate{TeammateID: "recipient", MembershipRevision: "rev"},
			}
			tc.change(&task)
			if got := task.OutcomeTeammateID(); got != tc.want {
				t.Fatalf("outcome teammate = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestRunner_TeammateUsageRequiresUniqueCompleteCalls(t *testing.T) {
	t.Parallel()
	step := types.TaskStep{
		Kind: "model", Status: "completed", ToolName: "builtin.agent_loop_llm",
		Input: map[string]any{"model_call_index": 1}, TeammateTokens: 10,
	}
	if teammateRunTokens([]types.TaskStep{step}, 2) != 0 || teammateRunTokens([]types.TaskStep{step, step}, 2) != 0 {
		t.Fatal("missing or duplicate model calls must leave usage unknown")
	}
}

func TestRunner_TeammateUsageSettlement(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, attempt, answer, status string
		prior, want                   int64
	}{
		{"recovered", types.TeammateAttemptFirst, "done", "completed", 17, 40},
		{"failed after response", types.TeammateAttemptFirst, " ", "failed", 17, 40},
		{"failed provider call", types.TeammateAttemptFirst, "", "failed", 17, 0},
		{"missing usage", types.TeammateAttemptFirst, "done", "completed", 0, 0},
		{"overflow", types.TeammateAttemptFirst, "done", "completed", math.MaxInt64, 0},
		{"retry", types.TeammateAttemptReattempt, "done", "completed", 0, 0},
		{"unnamed", "", "done", "completed", 0, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			runner, store, trace, task, run := newExecutionResultPersisterFixture(t, ctx, "usage")
			defer trace.Finalize()
			run.TeammateAttempt = tc.attempt
			run.ModelCallCount = 1
			if _, err := store.UpdateRun(ctx, run); err != nil {
				t.Fatal(err)
			}
			if _, err := store.AppendStep(ctx, types.TaskStep{
				ID: "prior", TaskID: task.ID, RunID: run.ID, Index: 1,
				Kind: "model", Status: "completed", ToolName: "builtin.agent_loop_llm",
				Input: map[string]any{"model_call_index": 1}, TeammateTokens: tc.prior,
			}); err != nil {
				t.Fatal(err)
			}
			llm := &scriptedLLM{}
			if tc.answer != "" {
				resp := makeChatResp(makeAssistantMsg(tc.answer))
				resp.Usage = types.Usage{PromptTokens: 10, CachedPromptTokens: 2, CompletionTokens: 11, TotalTokens: 23}
				llm.responses = []*types.ChatResponse{resp}
			}
			runner.agent = NewAgentLoopExecutor(llm, &stubExecutor{}, &stubExecutor{}, &stubExecutor{}, 4, nil, HTTPRequestPolicy{})
			result, err := runner.executeRun(ctx, trace, task, run, run.RequestID, &ResumeCheckpoint{
				SourceRunID: run.ID, SameRun: true, ThisRunModelCallCount: 1,
				AgentConversation: []byte(`[{"role":"user","content":"start"},{"role":"assistant","content":"work"},{"role":"user","content":"continue"}]`),
			})
			if err != nil {
				t.Fatal(err)
			}
			stored, found, err := store.GetRun(ctx, task.ID, run.ID)
			if err != nil || !found || stored.Status != tc.status || stored.TeammateAttempt != tc.attempt || stored.TeammateTokens != tc.want {
				t.Fatalf("stored attempt = %q tokens = %d status = %q found = %t err = %v, want %q/%d/%s", stored.TeammateAttempt, stored.TeammateTokens, stored.Status, found, err, tc.attempt, tc.want, tc.status)
			}
			for _, step := range result.Steps {
				if tc.attempt != types.TeammateAttemptFirst && step.TeammateTokens != 0 {
					t.Fatalf("unexpected usage on non-first step: %d", step.TeammateTokens)
				}
			}
		})
	}
}
