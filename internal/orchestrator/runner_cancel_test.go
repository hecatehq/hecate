package orchestrator

import (
	"context"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/profiler"
	"github.com/hecatehq/hecate/internal/taskruncoord"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestRunner_TeammateTerminalHookAfterCancellationDrain(t *testing.T) {
	for _, operation := range []string{"cancel", "reject"} {
		t.Run(operation, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			store := taskstate.NewMemoryStore()
			task, run, _, approval := seedAwaitingApprovalRun(t, ctx, store, operation)
			task.Teammate = types.TaskTeammate{TeammateID: "reviewer", RoleID: "qa", MembershipRevision: "rev"}
			if _, err := store.UpdateTask(ctx, task); err != nil {
				t.Fatal(err)
			}
			runner, _ := newApprovalLifecycleRunner(store)
			executor, signal := context.WithCancel(ctx)
			defer signal()
			job := runner.registerJob(run.ID, signal)
			drain := sync.OnceFunc(func() { runner.unregisterJob(run.ID, job) })
			defer drain()

			gate := taskruncoord.NewOriginGate()
			runner.SetOriginRunGate(gate)
			hooks := make(chan types.Task, 3)
			block := make(chan struct{})
			release := sync.OnceFunc(func() { close(block) })
			defer release()
			gate.SetTeammateTerminalHook(func(_ context.Context, task types.Task) {
				if runner.hasInFlightJob(run.ID) {
					t.Error("terminal hook ran before executor drain")
				}
				hooks <- task
				<-block
			})
			done := make(chan error, 1)
			go func() {
				if operation == "reject" {
					approval.Status = "rejected"
					_, err := runner.RejectTaskAfterApproval(ctx, task, approval, deterministicApprovalID)
					done <- err
					return
				}
				_, err := runner.CancelRun(ctx, task, run.ID, "stop")
				done <- err
			}()
			select {
			case <-executor.Done():
			case <-hooks:
				t.Fatal("terminal hook blocked the cancellation signal")
			case err := <-done:
				t.Fatalf("returned without signalling the executor: %v", err)
			case <-time.After(5 * time.Second):
				t.Fatal("executor was not signalled")
			}
			if stored := requireApprovalLifecycleRun(t, ctx, store, task.ID, run.ID); stored.Status != "cancelled" {
				t.Fatalf("executor signalled with durable status %q", stored.Status)
			}
			drain()
			release()
			if err := waitForApprovalRaceResult(t, done, operation); err != nil {
				t.Fatal(err)
			}
			if _, err := runner.CancelRun(ctx, task, run.ID, "retry"); err != nil {
				t.Fatal(err)
			}
			if len(hooks) != 1 {
				t.Fatalf("got %d terminal hooks, want only the winner", len(hooks))
			}
			if got := <-hooks; got.ID != task.ID || got.Status != "cancelled" {
				t.Fatalf("unexpected terminal task %q status %q", got.ID, got.Status)
			}
		})
	}
}

func TestRunner_TeammateTerminalHookSkipsApprovalPause(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := taskstate.NewMemoryStore()
	runner, _ := newApprovalLifecycleRunner(store)
	task, err := store.CreateTask(ctx, types.Task{ID: "task", Status: "running", Teammate: types.TaskTeammate{TeammateID: "one"}})
	if err != nil {
		t.Fatal(err)
	}
	run, err := store.CreateRun(ctx, types.TaskRun{TaskID: task.ID, ID: "run", Status: "running"})
	if err != nil {
		t.Fatal(err)
	}
	gate := taskruncoord.NewOriginGate()
	runner.SetOriginRunGate(gate)
	var hooks int
	gate.SetTeammateTerminalHook(func(context.Context, types.Task) { hooks++ })
	for _, status := range []string{"awaiting_approval", "completed", "completed"} {
		if _, err := runner.applyTerminalRunTransition(ctx, terminalRunTransition{Task: task, Run: run, Status: status}); err != nil {
			t.Fatal(err)
		}
		if status == "awaiting_approval" && hooks != 0 {
			t.Fatal("approval pause fired a terminal hook")
		}
	}
	if hooks != 1 {
		t.Fatalf("got %d terminal hooks, want only the first completion", hooks)
	}
}

func TestCancelRunWithMessageAlignsStartedTraceID(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	store := taskstate.NewMemoryStore()
	tracer := profiler.NewInMemoryTracer(nil)
	runner := &Runner{
		logger:   slog.New(slog.NewJSONHandler(io.Discard, nil)),
		store:    store,
		tracer:   tracer,
		policies: make(map[string]struct{}),
	}

	now := time.Now().UTC()
	task := types.Task{
		ID:        "task-trace",
		Status:    "running",
		CreatedAt: now,
		UpdatedAt: now,
	}
	run := types.TaskRun{
		ID:        "run-trace",
		TaskID:    task.ID,
		Status:    "running",
		StartedAt: now,
	}
	if _, err := store.CreateTask(ctx, task); err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	if _, err := store.CreateRun(ctx, run); err != nil {
		t.Fatalf("CreateRun: %v", err)
	}

	cancelled, err := runner.cancelRunWithMessage(ctx, task, run, "run cancelled", "request-trace", "incoming-trace-id")
	if err != nil {
		t.Fatalf("cancelRunWithMessage: %v", err)
	}
	trace, found := tracer.Get("request-trace")
	if !found {
		t.Fatalf("expected profiler trace for request")
	}
	if cancelled.TraceID != trace.TraceID {
		t.Fatalf("cancelled run trace id = %q, want started profiler trace id %q", cancelled.TraceID, trace.TraceID)
	}
	if cancelled.TraceID == "incoming-trace-id" {
		t.Fatalf("cancelled run kept stale incoming trace id")
	}

	updatedTask, found, err := store.GetTask(ctx, task.ID)
	if err != nil || !found {
		t.Fatalf("GetTask: found=%v err=%v", found, err)
	}
	if updatedTask.LatestTraceID != trace.TraceID {
		t.Fatalf("task latest trace id = %q, want %q", updatedTask.LatestTraceID, trace.TraceID)
	}

	events, err := store.ListRunEvents(ctx, task.ID, run.ID, 0, 10)
	if err != nil {
		t.Fatalf("ListRunEvents: %v", err)
	}
	if len(events) == 0 {
		t.Fatalf("expected run events")
	}
	if events[0].TraceID != trace.TraceID {
		t.Fatalf("first run event trace id = %q, want %q", events[0].TraceID, trace.TraceID)
	}
}

func TestCancelRunWithMessageClosesAgentTerminals(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	store := taskstate.NewMemoryStore()
	agent := &terminalCloseRecordingAgent{}
	runner := &Runner{
		logger: slog.New(slog.NewJSONHandler(io.Discard, nil)),
		store:  store,
		tracer: profiler.NewInMemoryTracer(nil),
		agent:  agent,
	}

	now := time.Now().UTC()
	task := types.Task{
		ID:        "task-terminal-close",
		Status:    "awaiting_approval",
		CreatedAt: now,
		UpdatedAt: now,
	}
	run := types.TaskRun{
		ID:        "run-terminal-close",
		TaskID:    task.ID,
		Status:    "awaiting_approval",
		StartedAt: now,
	}
	if _, err := store.CreateTask(ctx, task); err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	if _, err := store.CreateRun(ctx, run); err != nil {
		t.Fatalf("CreateRun: %v", err)
	}

	if _, err := runner.cancelRunWithMessage(ctx, task, run, "run cancelled", "request-close-terminals", "trace-close-terminals"); err != nil {
		t.Fatalf("cancelRunWithMessage: %v", err)
	}
	if len(agent.closed) != 1 || agent.closed[0] != run.ID {
		t.Fatalf("closed terminal runs = %v, want [%s]", agent.closed, run.ID)
	}
}

func TestCancelRunWithMessageAlignsExistingTraceID(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	store := taskstate.NewMemoryStore()
	tracer := profiler.NewInMemoryTracer(nil)
	existing := tracer.Start("request-trace-existing")
	defer existing.Finalize()
	runner := &Runner{
		logger:   slog.New(slog.NewJSONHandler(io.Discard, nil)),
		store:    store,
		tracer:   tracer,
		policies: make(map[string]struct{}),
	}

	now := time.Now().UTC()
	task := types.Task{
		ID:        "task-existing-trace",
		Status:    "running",
		CreatedAt: now,
		UpdatedAt: now,
	}
	run := types.TaskRun{
		ID:        "run-existing-trace",
		TaskID:    task.ID,
		Status:    "running",
		StartedAt: now,
	}
	if _, err := store.CreateTask(ctx, task); err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	if _, err := store.CreateRun(ctx, run); err != nil {
		t.Fatalf("CreateRun: %v", err)
	}

	cancelled, err := runner.cancelRunWithMessage(ctx, task, run, "run cancelled", existing.RequestID, "stale-trace-id")
	if err != nil {
		t.Fatalf("cancelRunWithMessage: %v", err)
	}
	if cancelled.TraceID != existing.TraceID {
		t.Fatalf("cancelled run trace id = %q, want existing profiler trace id %q", cancelled.TraceID, existing.TraceID)
	}
	if cancelled.TraceID == "stale-trace-id" {
		t.Fatalf("cancelled run kept stale incoming trace id")
	}

	updatedTask, found, err := store.GetTask(ctx, task.ID)
	if err != nil || !found {
		t.Fatalf("GetTask: found=%v err=%v", found, err)
	}
	if updatedTask.LatestTraceID != existing.TraceID {
		t.Fatalf("task latest trace id = %q, want %q", updatedTask.LatestTraceID, existing.TraceID)
	}

	events, err := store.ListRunEvents(ctx, task.ID, run.ID, 0, 10)
	if err != nil {
		t.Fatalf("ListRunEvents: %v", err)
	}
	if len(events) == 0 {
		t.Fatalf("expected run events")
	}
	if events[0].TraceID != existing.TraceID {
		t.Fatalf("first run event trace id = %q, want %q", events[0].TraceID, existing.TraceID)
	}
}

type terminalCloseRecordingAgent struct {
	closed []string
}

func (a *terminalCloseRecordingAgent) Execute(context.Context, ExecutionSpec) (*ExecutionResult, error) {
	return &ExecutionResult{Status: "completed"}, nil
}

func (a *terminalCloseRecordingAgent) CloseTerminalsForRun(_ context.Context, runID string) {
	a.closed = append(a.closed, runID)
}
