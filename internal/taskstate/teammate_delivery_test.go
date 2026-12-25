package taskstate

import (
	"sync"
	"testing"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

func runStoreTeammateDelivery(t *testing.T, store Store) {
	ctx := t.Context()
	grant := &types.TeammateRecall{
		Provider: "local", Model: "one", Digest: "grant",
		Lessons: []types.TeammateLessonRef{{ID: "ref", Version: 1, Selected: true}},
	}
	task, err := store.CreateTask(ctx, types.Task{
		ID: "review", LatestRunID: "review-run", Status: "running", TeammateRecall: grant,
	})
	if err != nil {
		t.Fatal(err)
	}
	grant.Lessons[0].ID = "mutated-input"
	task.TeammateRecall.Digest = "mutated-result"
	task.TeammateRecall.Lessons[0].ID = "mutated-result"
	task, ok, err := store.GetTask(ctx, task.ID)
	if !ok || err != nil || task.TeammateRecall.Digest != "grant" || task.TeammateRecall.Lessons[0].ID != "ref" {
		t.Fatalf("grant mutated through caller alias: found=%v err=%v grant=%+v", ok, err, task.TeammateRecall)
	}
	run := types.TaskRun{
		ID: task.LatestRunID, TaskID: task.ID, Status: task.Status, Number: 1,
		StartedAt: time.Now().UTC(), Provider: "local", Model: "one",
	}
	if _, err := store.CreateRun(ctx, run); err != nil {
		t.Fatal(err)
	}
	write := func(action TeammateDeliveryAction, grant string) error {
		return store.RecordTeammateDelivery(ctx, TeammateDeliveryUpdate{
			TaskID: task.ID, RunID: run.ID, Digest: grant, Action: action,
		})
	}
	if write(TeammateSent, "grant") == nil || write(TeammateWithdrawn, "grant") == nil || write(TeammateAttempted, "wrong") == nil {
		t.Fatal("accepted out-of-order or mismatched receipt")
	}
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			if err := write(TeammateAttempted, "grant"); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	for _, action := range []TeammateDeliveryAction{TeammateSent, TeammateWithheld, TeammateWithdrawn} {
		if err := write(action, "grant"); err != nil {
			t.Fatal(err)
		}
	}
	want := types.TeammateDelivery{Attempts: 3, Sent: 1, Withheld: 2}
	// Both reconciliation and cancellation can arrive with snapshots built
	// before the dispatches. Neither may erase or forge trusted counters.
	run.TeammateDelivery.Sent = 999
	run.Status, task.Status = "queued", "queued"
	state, err := store.ApplyRunStateTransition(ctx, RunStateTransition{
		Task: task, Run: run, ExpectedRunStatuses: []string{"running"},
	})
	if err != nil || !state.Applied || state.Run.TeammateDelivery != want {
		t.Fatalf("requeue: %+v, %v", state.Run.TeammateDelivery, err)
	}
	if write(TeammateAttempted, "grant") == nil {
		t.Fatal("accepted queued dispatch")
	}
	run.Status, task.Status = "cancelled", "cancelled"
	result, err := store.ApplyRunTerminalTransition(ctx, TerminalRunTransition{Task: task, Run: run})
	if err != nil || result.Run.TeammateDelivery != want {
		t.Fatalf("cancellation: %+v, %v", result.Run.TeammateDelivery, err)
	}
	if write(TeammateAttempted, "grant") == nil {
		t.Fatal("accepted post-cancellation dispatch")
	}
	if err := write(TeammateSent, "grant"); err != nil {
		t.Fatal(err)
	}
	want.Sent++
	current, ok, err := store.GetRun(ctx, task.ID, run.ID)
	if err != nil || !ok || current.Status != "cancelled" || current.TeammateDelivery != want {
		t.Fatalf("late confirmation: %+v, %s, %v", current.TeammateDelivery, current.Status, err)
	}
}
