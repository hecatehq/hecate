package orchestrator

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/profiler"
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
					case tc.name == "stale recovery", tc.name == "withdrawn on retry" && checks > 3:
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

func TestRunner_TeammateRecallRevokedDuringAttemptWrite(t *testing.T) {
	spec := newAgentLoopSpec(t)
	grantRecall(&spec.Task)
	spec.Run.Provider, spec.Run.Model = spec.Task.RequestedProvider, spec.Task.RequestedModel
	route := types.RouteDecision{Provider: spec.Run.Provider, Model: spec.Run.Model, ProviderInstance: spec.Task.TeammateRecall.Instance}
	started, release := make(chan struct{}), make(chan struct{})
	var actions []taskstate.TeammateDeliveryAction
	spec.recordTeammateDelivery = func(ctx context.Context, action taskstate.TeammateDeliveryAction) error {
		actions = append(actions, action)
		if action == taskstate.TeammateAttempted {
			close(started)
			select {
			case <-release:
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		return nil
	}
	revoked := false
	spec.teammateRecall = func(context.Context) (string, error) {
		if revoked {
			return "", types.ErrTeammateRecallStale
		}
		return recallText, nil
	}
	disclosed := false
	loop := &AgentLoopExecutor{llm: AgentLLMClientFunc(func(ctx context.Context, req types.ChatRequest) (*types.ChatResponse, error) {
		_, err := providerdispatch.PrepareTeammateRecall(ctx, route, req)
		disclosed = err == nil
		return nil, err
	})}
	done := make(chan error, 1)
	go func() {
		messages := []types.Message{{Role: "user", Content: "question"}}
		_, err := loop.dispatchModelCall(t.Context(), spec, "", messages, 1, agentLoopChatRequest(spec, messages, nil))
		done <- err
	}()
	select {
	case <-started:
	case err := <-done:
		t.Fatalf("no receipt started: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("receipt did not start")
	}
	revoked = true
	close(release)
	if err := <-done; err == nil || disclosed || !slices.Equal(actions, []taskstate.TeammateDeliveryAction{
		taskstate.TeammateAttempted, taskstate.TeammateWithdrawn,
	}) {
		t.Fatalf("err=%v disclosed=%v receipts=%v", err, disclosed, actions)
	}
}

type immediateApprovalStore struct {
	taskstate.Store
	published func(types.TaskApproval)
}

func (s *immediateApprovalStore) CreateApproval(ctx context.Context, approval types.TaskApproval) (types.TaskApproval, error) {
	result, err := s.Store.CreateApproval(ctx, approval)
	if err == nil {
		s.published(result)
	}
	return result, err
}

func TestRunner_ImmediateApprovalDoesNotEraseTeammateDelivery(t *testing.T) {
	ctx := t.Context()
	store := &immediateApprovalStore{Store: taskstate.NewMemoryStore()}
	runner := NewRunner(slog.New(slog.NewJSONHandler(io.Discard, nil)), store, profiler.NewInMemoryTracer(nil),
		Config{DeferQueueStart: true, ApprovalPolicies: []string{"network_egress"}})
	attachTestQueueCoordinator(runner, &recordingQueue{})
	task := types.Task{ID: "task", Status: types.TaskStatusNotStarted, SandboxNetwork: true, Prompt: "question",
		WorkspaceMode: "in_place", WorkingDirectory: t.TempDir()}
	grantRecall(&task)
	if _, err := store.CreateTask(ctx, task); err != nil {
		t.Fatal(err)
	}
	runner.SetTeammateRecallResolver(func(context.Context, types.Task) (string, error) { return recallText, nil })
	runner.SetAgentLLMClient(AgentLLMClientFunc(func(ctx context.Context, req types.ChatRequest) (*types.ChatResponse, error) {
		resp := makeChatResp(makeAssistantMsg("ordinary answer"))
		resp.Route = types.RouteDecision{Provider: task.RequestedProvider, Model: task.RequestedModel, ProviderInstance: task.TeammateRecall.Instance}
		_, err := providerdispatch.PrepareTeammateRecall(ctx, resp.Route, req)
		return resp, err
	}))
	// Drive the worker to completion between publication and the return
	// from CreateApproval, before StartTask can write its stale snapshot.
	store.published = func(approval types.TaskApproval) {
		run := requireApprovalLifecycleRun(t, ctx, store, task.ID, approval.RunID)
		if run.ApprovalCount != 1 || approval.Kind != "network_egress" {
			t.Fatalf("published before count: count=%d kind=%s", run.ApprovalCount, approval.Kind)
		}
		admitted := requireApprovalLifecycleTask(t, ctx, store, task.ID)
		_, err := runner.ResolveTaskApproval(ctx, ResolveApprovalRequest{
			Task: admitted, ApprovalID: approval.ID, Decision: "approve", IDGenerator: deterministicApprovalID,
		})
		if err != nil {
			t.Fatal(err)
		}
		runner.queueCoordinator.processQueuedRun(QueueClaim{ClaimID: "claim", Job: QueueJob{TaskID: task.ID, RunID: run.ID}})
	}
	result, err := runner.StartTask(ctx, task, deterministicApprovalID)
	if err != nil {
		t.Fatal(err)
	}
	run := requireApprovalLifecycleRun(t, ctx, store, task.ID, result.Run.ID)
	if run.Status != "completed" || run.TeammateDelivery != (types.TeammateDelivery{Attempts: 1, Sent: 1}) {
		t.Fatalf("worker result overwritten: status=%q receipts=%+v error=%q", run.Status, run.TeammateDelivery, run.LastError)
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
