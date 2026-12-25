package orchestrator

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/providerdispatch"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

const recallText = "private operator note 水"

func grantRecall(task *types.Task) {
	task.ExecutionKind = "agent_loop"
	task.OriginKind, task.OriginID = "chat", "session"
	task.PersonalTeammateID = types.PersonalTeammateID
	task.RequestedProvider, task.RequestedModel = "one", "model"
	task.TeammateRecall = &types.TeammateRecall{
		Provider: "one", Model: "model", Digest: "grant", Bytes: len(recallText),
		Instance: types.ProviderInstanceIdentity{Kind: types.ProviderInstanceIdentityRuntime, ID: "first"},
		Lessons:  []types.TeammateLessonRef{{ID: "ref", Version: 1, Selected: true}},
	}
}

func TestRunner_TeammateRecallDelivery(t *testing.T) {
	for _, tc := range []struct {
		name, status string
		want         types.TeammateDelivery
	}{
		{"success", "completed", types.TeammateDelivery{Attempts: 1, Sent: 1}},
		{"transport failure", "failed", types.TeammateDelivery{Attempts: 1}},
		{"missing resolver", "cancelled", types.TeammateDelivery{Withheld: 1}},
		{"missing gateway hook", "failed", types.TeammateDelivery{Withheld: 1}},
		{"withdrawn on retry", "failed", types.TeammateDelivery{Attempts: 1, Withheld: 1}},
		{"stale recovery", "cancelled", types.TeammateDelivery{Withheld: 1}},
		{"storage failure", "queued", types.TeammateDelivery{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			store := taskstate.NewMemoryStore()
			task := types.Task{ID: "task", LatestRunID: "run", Status: "queued", Prompt: "question"}
			grantRecall(&task)
			run := types.TaskRun{ID: task.LatestRunID, TaskID: task.ID, Status: task.Status, Number: 1,
				Model: task.RequestedModel, Provider: task.RequestedProvider, StartedAt: time.Now().UTC()}
			if _, err := store.CreateTask(ctx, task); err != nil {
				t.Fatal(err)
			}
			if _, err := store.CreateRun(ctx, run); err != nil {
				t.Fatal(err)
			}
			queue := &recordingQueue{}
			runner := newClaimedRunProcessorTestRunner(store, queue)
			var checks int
			if tc.name != "missing resolver" {
				runner.SetTeammateRecallResolver(func(context.Context, types.Task) (string, error) {
					checks++
					switch {
					case tc.name == "storage failure":
						return "", errors.New(recallText)
					case tc.name == "stale recovery", tc.name == "withdrawn on retry" && checks > 2:
						return "", types.ErrTeammateRecallStale
					}
					return recallText, nil
				})
			}
			runner.SetAgentLLMClient(AgentLLMClientFunc(func(ctx context.Context, req types.ChatRequest) (*types.ChatResponse, error) {
				if checks != 1 || !req.Requirements.ExactProvider || !req.Requirements.NoProviderFailover ||
					req.Requirements.ProviderInstance != task.TeammateRecall.Instance || strings.Contains(req.Messages[0].Content, recallText) {
					t.Fatal("gateway received unbound or hydrated request")
				}
				resp := makeChatResp(makeAssistantMsg("ordinary answer"))
				resp.Route = types.RouteDecision{Provider: run.Provider, Model: run.Model, ProviderInstance: task.TeammateRecall.Instance}
				if tc.name == "missing gateway hook" {
					return resp, nil
				}
				wire, err := providerdispatch.PrepareTeammateRecall(ctx, resp.Route, req)
				if err != nil || len(wire.Messages) != 2 || wire.Messages[0].Content != recallText || wire.Messages[1].Content != task.Prompt {
					t.Fatalf("private input absent at final dispatch: %v", err)
				}
				current := requireApprovalLifecycleRun(t, ctx, store, task.ID, run.ID)
				if current.TeammateDelivery != (types.TeammateDelivery{Attempts: 1}) {
					t.Fatal("attempt was not durable before dispatch")
				}
				if tc.name == "transport failure" {
					return nil, errors.New(recallText)
				}
				if tc.name == "withdrawn on retry" {
					if _, err := providerdispatch.PrepareTeammateRecall(ctx, resp.Route, req); err == nil {
						t.Fatal("retried with stale private input")
					}
					return nil, types.ErrTeammateRecallStale
				}
				return resp, nil
			}))
			if tc.name == "stale recovery" {
				if err := runner.requeueDisconnectedRun(ctx, task, run, disconnectedRunRequeueOptions{}); err != nil {
					t.Fatal(err)
				}
			} else {
				runner.queueCoordinator.processQueuedRun(QueueClaim{ClaimID: "claim", Job: QueueJob{TaskID: task.ID, RunID: run.ID}})
			}
			current := requireApprovalLifecycleRun(t, ctx, store, task.ID, run.ID)
			if current.Status != tc.status || current.TeammateDelivery != tc.want {
				t.Fatalf("status=%s receipt=%+v error=%s", current.Status, current.TeammateDelivery, current.LastError)
			}
			artifacts, _ := store.ListArtifacts(ctx, taskstate.ArtifactFilter{TaskID: task.ID, RunID: run.ID})
			steps, _ := store.ListSteps(ctx, run.ID)
			events, _ := store.ListRunEvents(ctx, task.ID, run.ID, 0, 100)
			persisted, err := json.Marshal([]any{current, artifacts, steps, events})
			if err != nil || strings.Contains(string(persisted), recallText) {
				t.Fatal("private body or raw error retained in run state")
			}
		})
	}
}

func TestRunner_StaleTeammateRecallBlocksGrantAndRetryButAllowsRejection(t *testing.T) {
	ctx := t.Context()
	store := taskstate.NewMemoryStore()
	task, _, _, approval := seedAwaitingApprovalRun(t, ctx, store, "recall")
	grantRecall(&task)
	if _, err := store.UpdateTask(ctx, task); err != nil {
		t.Fatal(err)
	}
	runner, _ := newApprovalLifecycleRunner(store)
	runner.SetTeammateRecallResolver(func(context.Context, types.Task) (string, error) {
		return "", types.ErrTeammateRecallStale
	})
	req := ResolveApprovalRequest{Task: task, ApprovalID: approval.ID, Decision: "approve", IDGenerator: deterministicApprovalID}
	if _, err := runner.ResolveTaskApproval(ctx, req); !errors.Is(err, types.ErrTeammateRecallStale) {
		t.Fatalf("approve: %v", err)
	}
	req.Decision = "reject"
	result, err := runner.ResolveTaskApproval(ctx, req)
	if err != nil || result.Run.Status != "cancelled" || result.Task.TeammateRecall == nil {
		t.Fatalf("reject: result=%+v err=%v", result, err)
	}
	if _, err := runner.RetryTask(ctx, task, result.Run, deterministicApprovalID); !errors.Is(err, types.ErrTeammateRecallStale) {
		t.Fatalf("retry: %v", err)
	}
}
