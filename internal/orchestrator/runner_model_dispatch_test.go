package orchestrator

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

// Inject the intervening owner change synchronously at the exact store call.
type modelCallInterleaveStore struct {
	taskstate.Store
	before func(taskstate.ModelCallDispatch) error
}

func (s modelCallInterleaveStore) RecordModelCallDispatch(ctx context.Context, u taskstate.ModelCallDispatch) error {
	if err := s.before(u); err != nil {
		return err
	}
	return s.Store.RecordModelCallDispatch(ctx, u)
}

func TestModelCallDispatchOwnerChanges(t *testing.T) {
	for _, scenario := range []struct {
		name, owner                        string
		index                              int
		confirm, liveContext, storeFailure bool
	}{
		{name: "cancel at confirmation", owner: "cancelled", index: 1, confirm: true},
		{name: "cancel before next request", owner: "cancelled", index: 2},
		{name: "cancel with live context", owner: "cancelled", index: 1, confirm: true, liveContext: true},
		{name: "requeued", owner: "queued", index: 1},
		{name: "replacement before dispatch", owner: "running", index: 1},
		{name: "replacement before confirmation", owner: "running", index: 1, confirm: true},
		{name: "replacement after storage failure", owner: "running", index: 1, storeFailure: true},
	} {
		for _, tc := range approvalLifecycleStores(t) {
			t.Run(scenario.name+"/"+tc.name, func(t *testing.T) {
				ctx := t.Context()
				queue := &recordingQueue{}
				runner := newClaimedRunProcessorTestRunner(tc.store, queue)
				task, run := createQueuedClaimedExecutionRun(t, ctx, tc.store, "task", "run")
				task.ExecutionKind = "agent_loop"
				if _, err := tc.store.UpdateTask(ctx, task); err != nil {
					t.Fatal(err)
				}
				answer := makeAssistantMsg("ready")
				if scenario.index == 2 {
					answer = makeAssistantMsg("", agentLoopToolCall("test", "shell_exec", `{"command":"echo ok"}`))
				}
				resp := withResolvedRoute(makeChatResp(answer))
				resp.Cost.TotalMicrosUSD = 37
				llm := &scriptedLLM{responses: []*types.ChatResponse{resp}}
				runner.agent = NewAgentLoopExecutor(llm, &stubExecutor{}, nil, nil, 3, nil, HTTPRequestPolicy{})
				interrupted := false
				runner.store = modelCallInterleaveStore{tc.store, func(update taskstate.ModelCallDispatch) error {
					if update.Index != scenario.index || update.Checkpointed != scenario.confirm {
						return nil
					}
					interrupted = true
					current, ok, err := tc.store.GetRun(ctx, task.ID, run.ID)
					if err != nil || !ok {
						t.Fatalf("current run: %v %v", ok, err)
					}
					task.LatestRunID = run.ID
					if scenario.owner == "cancelled" {
						winner, err := runner.commitTerminalRunTransition(ctx, cancelRunTerminalTransition(task, current, "operator stop", "cancel", "operator-trace", nil, time.Now()))
						if err != nil || winner.Run.Status != "cancelled" {
							t.Fatalf("cancel: %v %v", winner.Run.Status, err)
						}
						if !scenario.liveContext {
							runner.cancelInFlightJob(run.ID)
						}
						return nil
					}
					task.Status, current.Status = "queued", "queued"
					state, err := tc.store.ApplyRunStateTransition(ctx, taskstate.RunStateTransition{Task: task, Run: current, ExpectedRunStatuses: []string{"running"}})
					if err != nil || !state.Applied {
						t.Fatalf("requeue: %v %v", state.Applied, err)
					}
					if scenario.owner == "running" {
						claim, err := persistClaimedRunStartTransition(ctx, tc.store, prepareClaimedRunStartTransition(claimedRunStartTransitionInput{
							Task: state.Task, Run: state.Run, TraceID: "replacement", Now: time.Now(),
						}))
						if err != nil || !claim.Applied {
							t.Fatalf("claim: %v %v", claim.Applied, err)
						}
					}
					if scenario.storeFailure {
						return errors.New("unavailable")
					}
					return nil
				}}
				runner.queueCoordinator.processQueuedRun(QueueClaim{ClaimID: "old", Job: QueueJob{TaskID: task.ID, RunID: run.ID}})
				stored, ok, err := tc.store.GetRun(ctx, task.ID, run.ID)
				if err != nil || !ok || !interrupted {
					t.Fatalf("missing interruption, status=%s error=%v", stored.Status, err)
				}
				events, err := tc.store.ListRunEvents(ctx, task.ID, run.ID, 0, 50)
				if err != nil {
					t.Fatal(err)
				}
				counts := map[string]int{}
				for _, ev := range events {
					counts[ev.EventType]++
				}
				if counts["run.failed"]+counts["run.finished"]+counts["assistant.final_answer"] != 0 {
					t.Fatalf("unexpected result: %v", counts)
				}
				if stored.Status != scenario.owner {
					t.Fatalf("run status = %s, want %s", stored.Status, scenario.owner)
				}
				if scenario.owner == "cancelled" {
					assertClaimedRunAcked(t, queue, "old")
					wantIndex := 0
					if scenario.confirm {
						wantIndex = 1
					}
					if stored.LastError != "operator stop" || stored.ModelCallCount != 1 || stored.TotalCostMicrosUSD != 37 || stored.ModelCallInFlight.Index != wantIndex ||
						stored.Provider != "ollama" || stored.StepCount == 0 || stored.ArtifactCount == 0 || llm.calls.Load() != 1 || counts["run.cancelled"] != 1 || counts["model.call.completed"] != 1 {
						t.Fatalf("lost cancellation or usage: status=%q reason=%q calls=%d cost=%d fence=%d provider=%q steps=%d artifacts=%d events=%v", stored.Status, stored.LastError, stored.ModelCallCount, stored.TotalCostMicrosUSD, stored.ModelCallInFlight.Index, stored.Provider, stored.StepCount, stored.ArtifactCount, counts)
					}
				} else {
					var wantCalls int32
					if scenario.confirm {
						wantCalls = 1
					}
					if (scenario.owner == "running" && stored.TraceID != "replacement") || len(queue.acked) != 0 || llm.calls.Load() != wantCalls || counts["model.call.completed"] != 0 {
						t.Fatalf("stale worker mutated state: status=%s trace=%s acked=%v requests=%d events=%v", stored.Status, stored.TraceID, queue.acked, llm.calls.Load(), counts)
					}
				}
			})
		}
	}
}
