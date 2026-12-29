package orchestrator

import (
	"context"
	"math"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/taskruncoord"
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
					run.GoalProgress = types.TeammateGoalProgress{Status: "continue", Report: "forged"}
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
					GoalProviderInstance: types.ProviderInstanceIdentity{ID: "pin", Kind: types.ProviderInstanceIdentityRuntime},
					GoalProgress:         types.TeammateGoalProgress{Status: "continue", Report: "earlier"},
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
			if run.GoalProviderInstance.Valid() || run.GoalProgress != (types.TeammateGoalProgress{}) {
				t.Fatal("new run inherited goal authority or report")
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

// Exercise the real queued-to-running transition. Approval resolution requeues
// the same Run, but each dispatch belongs to its newly claimed execution.
func executeTeammateClaim(t *testing.T, runner *Runner, task types.Task, run types.TaskRun, checkpoint *ResumeCheckpoint) (*StartTaskResult, error) {
	t.Helper()
	trace := runner.tracer.Start(run.RequestID)
	defer trace.Finalize()
	claim, err := persistClaimedRunStartTransition(t.Context(), runner.store, prepareClaimedRunStartTransition(claimedRunStartTransitionInput{
		Task: task, Run: run, RequestID: run.RequestID, TraceID: trace.TraceID, RootSpanID: trace.RootSpanID(), Now: time.Now(),
	}))
	if err != nil || !claim.Applied {
		t.Fatalf("claim: applied=%t, err=%v", claim.Applied, err)
	}
	return runner.executeRun(t.Context(), trace, claim.Task, claim.Run, run.RequestID, checkpoint)
}

func TestRunner_TeammateUsageAtApprovalPause(t *testing.T) {
	for _, decision := range []string{"reject", "cancel", "approve"} {
		for _, tc := range approvalLifecycleStores(t) {
			t.Run(decision+"/"+tc.name, func(t *testing.T) {
				ctx := t.Context()
				runner := newClaimedRunProcessorTestRunner(tc.store, &recordingQueue{})
				runner.workspaces = NewWorkspaceManager(t.TempDir())
				task, err := tc.store.CreateTask(ctx, types.Task{
					ID: "task", Status: types.TaskStatusNotStarted, ExecutionKind: "agent_loop", Prompt: "inspect",
					OriginKind: "chat", OriginID: "session", PersonalTeammateID: types.PersonalTeammateID,
					WorkspaceMode: "in_place", WorkingDirectory: t.TempDir(),
				})
				if err != nil {
					t.Fatal(err)
				}
				started, err := runner.StartTask(ctx, task, defaultResourceID)
				if err != nil {
					t.Fatal(err)
				}
				resp := makeChatResp(makeAssistantMsg("inspect", types.ToolCall{
					ID: "call", Type: "function",
					Function: types.ToolCallFunction{Name: "shell_exec", Arguments: `{"command":"ls"}`},
				}))
				resp.Usage.TotalTokens = 37
				llm := &scriptedLLM{responses: []*types.ChatResponse{resp, makeChatResp(makeAssistantMsg("done"))}}
				runner.agent = NewAgentLoopExecutor(llm, &stubExecutor{}, &stubExecutor{}, &stubExecutor{}, 4, []string{"shell_exec"}, HTTPRequestPolicy{})
				paused, err := executeTeammateClaim(t, runner, started.Task, started.Run, nil)
				if err != nil || paused.Run.Status != "awaiting_approval" {
					t.Fatalf("expected approval pause: %+v, err=%v", paused, err)
				}
				wantStatus, wantTokens := "cancelled", int64(37)
				if decision == "cancel" {
					if _, err := runner.CancelRun(ctx, paused.Task, paused.Run.ID, "stop"); err != nil {
						t.Fatal(err)
					}
				} else {
					approvals, err := tc.store.ListApprovals(ctx, task.ID)
					if err != nil || len(approvals) != 1 {
						t.Fatalf("approvals: %+v err=%v", approvals, err)
					}
					resolved, err := runner.ResolveTaskApproval(ctx, ResolveApprovalRequest{
						Task: paused.Task, ApprovalID: approvals[0].ID, Decision: decision, IDGenerator: defaultResourceID,
					})
					if err != nil {
						t.Fatal(err)
					}
					if decision == "approve" {
						if resolved.Run.TeammateTokens != 0 {
							t.Fatal("approved run retained a partial total on requeue")
						}
						checkpoint, err := runner.resumeCheckpointForRun(ctx, task.ID, resolved.Run.ID)
						if err != nil {
							t.Fatal(err)
						}
						if _, err := executeTeammateClaim(t, runner, resolved.Task, resolved.Run, checkpoint); err != nil {
							t.Fatal(err)
						}
						wantStatus, wantTokens = "completed", 0
					}
				}
				outcomes, err := tc.store.ListTeammateOutcomes(ctx, taskstate.TeammateOutcomeScope{TeammateID: types.PersonalTeammateID}, 1)
				if err != nil || len(outcomes) != 1 || outcomes[0].Status != wantStatus || outcomes[0].TotalTokens != wantTokens {
					t.Fatalf("outcomes = %+v, err=%v; want %s with %d tokens", outcomes, err, wantStatus, wantTokens)
				}
			})
		}
	}
}

func TestRunner_GoalApprovalPreservesRequestedModelAndRoutedAccounting(t *testing.T) {
	for _, tc := range approvalLifecycleStores(t) {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			runner := newClaimedRunProcessorTestRunner(tc.store, &recordingQueue{})
			runner.workspaces = NewWorkspaceManager(t.TempDir())
			gate := taskruncoord.NewOriginGate()
			gate.SetTeammateValidator(func(context.Context, types.Task, string) error { return nil })
			runner.SetOriginRunGate(gate)
			s := goalSpec(t)
			s.Task.RequestedModel = "fast"
			s.Task.Status = types.TaskStatusNotStarted
			task, err := tc.store.CreateTask(ctx, s.Task)
			if err != nil {
				t.Fatal(err)
			}
			current, err := runner.StartTaskWithRunInitializer(ctx, task, defaultResourceID, func(run *types.TaskRun) {
				run.GoalProviderInstance = s.Run.GoalProviderInstance
			})
			if err != nil {
				t.Fatal(err)
			}
			routed := func(call types.ToolCall) *types.ChatResponse {
				resp := makeChatResp(makeAssistantMsg("", call))
				resp.Route = types.RouteDecision{Provider: task.RequestedProvider, Model: "fast-v2", ProviderInstance: s.Run.GoalProviderInstance}
				resp.Cost.TotalMicrosUSD = 13
				return resp
			}
			llm := &scriptedLLM{responses: []*types.ChatResponse{
				routed(agentLoopToolCall("inspect", "shell_exec", `{"command":"echo hi"}`)),
				routed(goalCall("completed")),
			}}
			shell := &stubExecutor{}
			runner.agent = NewAgentLoopExecutor(llm, shell, nil, nil, 3, []string{"shell_exec", AgentToolReportGoalProgress}, HTTPRequestPolicy{})
			current, err = executeTeammateClaim(t, runner, current.Task, current.Run, nil)
			for i := 1; i <= 2; i++ {
				if err != nil || current.Run.Status != "awaiting_approval" || current.Run.Model != "fast-v2" ||
					current.Run.TotalCostMicrosUSD != int64(i)*13 {
					t.Fatalf("pause %d: %+v, err=%v", i, current, err)
				}
				approvals, err := tc.store.ListApprovals(ctx, task.ID)
				if err != nil {
					t.Fatal(err)
				}
				approvalID := ""
				for _, approval := range approvals {
					if approval.Status == "pending" {
						approvalID = approval.ID
					}
				}
				resolved, err := runner.ResolveTaskApproval(ctx, ResolveApprovalRequest{
					Task: current.Task, ApprovalID: approvalID, Decision: "approve", IDGenerator: defaultResourceID,
				})
				if err != nil {
					t.Fatal(err)
				}
				checkpoint, err := runner.resumeCheckpointForRun(ctx, task.ID, resolved.Run.ID)
				if err != nil || checkpoint == nil || !checkpoint.PendingToolCallsApproved {
					t.Fatalf("approval checkpoint %d unavailable: %v", i, err)
				}
				current, err = executeTeammateClaim(t, runner, resolved.Task, resolved.Run, checkpoint)
				if err != nil {
					t.Fatalf("resume %d: %v", i, err)
				}
			}
			if current.Run.Status != "completed" || current.Run.GoalProgress.Status != "completed" ||
				current.Run.Model != "fast-v2" || current.Run.TotalCostMicrosUSD != 26 || len(llm.lastReqs) != 2 || len(shell.calls) != 1 {
				t.Fatalf("unexpected result: %+v", current.Run)
			}
			for _, req := range llm.lastReqs {
				if req.Model != "fast" || req.Scope.ProviderHint != task.RequestedProvider ||
					req.Requirements.ProviderInstance != s.Run.GoalProviderInstance || !req.Requirements.ExactProvider || !req.Requirements.NoProviderFailover {
					t.Fatal("resumed request lost the admitted model or provider pin")
				}
			}
		})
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
			task.LatestRunID = run.ID
			if _, err := store.UpdateTask(ctx, task); err != nil {
				t.Fatal(err)
			}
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
