package taskstate

import (
	"errors"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/hecatehq/hecate/pkg/types"
)

func runStoreModelCallDispatch(t *testing.T, store Store) {
	ctx := t.Context()
	task, err := store.CreateTask(ctx, types.Task{ID: "report", LatestRunID: "report-run", Status: "running"})
	if err != nil {
		t.Fatal(err)
	}
	run, err := store.CreateRun(ctx, types.TaskRun{
		ID: task.LatestRunID, TaskID: task.ID, Status: task.Status, Number: 1, TraceID: "owner",
	})
	if err != nil {
		t.Fatal(err)
	}
	write := func(trace string, index int, checkpointed bool) error {
		return store.RecordModelCallDispatch(ctx, ModelCallDispatch{
			TaskID: task.ID, RunID: run.ID, TraceID: trace, Index: index, Checkpointed: checkpointed, TotalCostMicrosUSD: 17,
		})
	}
	if write("stale", 1, false) == nil || write("owner", 1, true) == nil {
		t.Fatal("accepted a stale claim or an unsolicited checkpoint")
	}
	var winners atomic.Int32
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			if write("owner", 1, false) == nil {
				winners.Add(1)
			}
		})
	}
	wg.Wait()
	if winners.Load() != 1 || write("owner", 2, true) == nil || write("owner", 2, false) == nil {
		t.Fatalf("reservation exclusivity failed, winners = %d", winners.Load())
	}
	if err := write("owner", 1, true); err != nil {
		t.Fatal(err)
	}
	if write("owner", 1, false) == nil {
		t.Fatal("accepted a checkpointed call twice")
	}
	if err := write("owner", 2, false); err != nil {
		t.Fatal(err)
	}

	// A boot scan and a replacement claimant can both hold older snapshots.
	for _, status := range []string{"queued", "running"} {
		prior := run.Status
		run.Status, task.Status, run.TraceID = status, status, "replacement"
		state, err := store.ApplyRunStateTransition(ctx, RunStateTransition{
			Task: task, Run: run, ExpectedRunStatuses: []string{prior},
		})
		if err != nil || !state.Applied || state.Run.ModelCallInFlight.Index != 2 || state.Run.ModelCallCount != 1 || state.Run.TotalCostMicrosUSD != 17 {
			t.Fatalf("lost dispatch or prior usage after %s: %+v, %v", status, state.Run, err)
		}
		if write("owner", 2, true) == nil || write("replacement", 2, false) == nil || write("replacement", 2, true) == nil {
			t.Fatal("old owner released a fence or replacement repeated a request")
		}
		stale := state.Run
		stale.Status = "failed"
		_, err = store.ApplyRunTerminalTransition(ctx, TerminalRunTransition{
			Task: state.Task, Run: stale, ExpectedClaimTraceID: "owner",
		})
		if !errors.Is(err, ErrRunClaimLost) {
			t.Fatalf("displaced worker could fail a %s Run: %v", status, err)
		}
	}
	run.Status, task.Status = "failed", "failed"
	result, err := store.ApplyRunTerminalTransition(ctx, TerminalRunTransition{Task: task, Run: run})
	if err != nil || !result.Applied || result.Run.ModelCallInFlight.Index != 2 || write("replacement", 2, true) == nil {
		t.Fatalf("interrupted dispatch fence after terminal transition: %+v, %v", result.Run, err)
	}
	run.ID, task.LatestRunID, run.Status, task.Status = "retry", "retry", "queued", "queued"
	run.ModelCallInFlight = result.Run.ModelCallInFlight
	if _, err := store.ApplyRunStartTransition(ctx, RunStartTransition{Task: task, Run: run}); err == nil {
		t.Fatal("a new attempt inherited the prior reservation")
	}
}
