package taskstate

import (
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

func runFailureSubscription(t *testing.T, store scheduleConformanceStore) {
	t.Helper()
	ctx := t.Context()
	base := scheduleTestTime()
	source := types.Task{ID: "build", ProjectID: "alpha", Prompt: "do not forward"}
	target := types.Task{ID: "inspect", ProjectID: "alpha", ExecutionKind: "agent_loop",
		Teammate: types.TaskTeammate{TeammateID: "athena", MembershipRevision: "r1"}}
	for _, task := range []types.Task{source, target} {
		if _, err := store.CreateTask(ctx, task); err != nil {
			t.Fatal(err)
		}
	}
	schedule := mustCreateTaskSchedule(t, store, TaskSchedule{
		ID: "watch", TaskID: target.ID, SourceTaskID: source.ID, Kind: TaskScheduleKindTaskFailed,
		Timezone: "UTC", Enabled: true, CreatedAt: base, UpdatedAt: base,
	})
	fire := func(number int, status string) TerminalRunTransition {
		t.Helper()
		run, err := store.CreateRun(ctx, types.TaskRun{
			ID: fmt.Sprintf("build-%d", number), TaskID: source.ID, Number: number, ProjectID: source.ProjectID,
			Status: "running", StartedAt: base,
		})
		if err != nil {
			t.Fatal(err)
		}
		run.Status, run.LastError = status, "private error"
		source.Status, source.LatestRunID = status, run.ID
		tr := TerminalRunTransition{Task: source, Run: run, FinishedAt: base}
		if _, err := store.ApplyRunTerminalTransition(ctx, tr); err != nil {
			t.Fatal(err)
		}
		return tr
	}
	read := func(enabled bool, pending string) TaskSchedule {
		t.Helper()
		got, found, err := store.GetTaskSchedule(ctx, schedule.ID)
		if err != nil || !found || got.PendingRunID != pending || got.SourceTaskID != source.ID ||
			got.Enabled != enabled || got.NextRunAt.IsZero() != (pending == "") {
			t.Fatalf("want enabled=%t pending=%q; got %+v (%v)", enabled, pending, got, err)
		}
		return got
	}
	claim := func(s TaskSchedule, id string) (TaskScheduleOccurrence, bool, error) {
		return store.ClaimTaskScheduleOccurrence(ctx, TaskScheduleOccurrenceClaim{
			OccurrenceID: id, ScheduleID: s.ID, ExpectedScheduleRevision: s.Revision,
			ScheduledFor: s.NextRunAt, ClaimOwner: id, ClaimedAt: base.Add(time.Minute),
		})
	}
	fire(1, "completed")
	fire(2, "cancelled")
	read(true, "")
	fire(3, "failed")
	stale := read(true, "build-3")
	replay := fire(4, "failed")
	if _, applied, err := claim(stale, "stale"); applied || err != nil {
		t.Fatalf("stale claim: %t %v", applied, err)
	}
	current := read(true, "build-4")
	var wg sync.WaitGroup
	for _, id := range []string{"worker-a", "worker-b"} {
		wg.Go(func() {
			if _, _, err := claim(current, id); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	history, err := store.ListTaskScheduleOccurrences(ctx, TaskScheduleOccurrenceFilter{ScheduleID: schedule.ID})
	if err != nil || len(history) != 1 || history[0].SourceTaskID != source.ID || history[0].SourceRunID != "build-4" {
		t.Fatalf("concurrent pickup = %+v (%v)", history, err)
	}
	if _, err := store.ApplyRunTerminalTransition(ctx, replay); err != nil {
		t.Fatal(err)
	}
	read(true, "")
	// A second signal can share the previous database timestamp without
	// wedging the schedule on the first occurrence's idempotency key.
	fire(5, "failed")
	second, ok, err := claim(read(true, "build-5"), "worker-c")
	if err != nil || !ok || !second.ScheduledFor.After(history[0].ScheduledFor) || second.SourceRunID != "build-5" {
		t.Fatalf("second = %+v %t %v", second, ok, err)
	}
	replace := func(enabled bool) {
		t.Helper()
		current := read(!enabled, "")
		schedule.Enabled = enabled
		_, applied, err := store.CompareAndSwapTaskSchedule(ctx, TaskScheduleCompareAndSwap{Schedule: schedule, ExpectedRevision: current.Revision})
		if err != nil || !applied {
			t.Fatalf("change enabled: %t %v", applied, err)
		}
	}
	replace(false)
	fire(6, "failed")
	replace(true)
	result, err := store.ApplyTaskScheduleRunAdmission(ctx, taskScheduleRunAdmission(target.ID, "not-admitted", second, "worker-c", base.Add(2*time.Minute)))
	if err != nil || !result.Skipped || result.Applied {
		t.Fatalf("pause failed to invalidate old claim: %+v %v", result, err)
	}
	read(true, "")
	fire(7, "failed")
	claimed, ok, err := claim(read(true, "build-7"), "worker-d")
	if err != nil || !ok {
		t.Fatalf("claim before delete = %t %v", ok, err)
	}
	fire(8, "failed")
	read(true, "build-8")
	if err := store.DeleteTask(ctx, source.ID); err != nil {
		t.Fatal(err)
	}
	read(false, "")
	preflight, err := store.PreflightTaskScheduleRunAdmission(ctx, taskScheduleRunPreflight(target.ID, claimed, "worker-d", base.Add(2*time.Minute)))
	if err != nil || !preflight.Skipped || preflight.Ready {
		t.Fatalf("deleted source left an actionable claim: %+v %v", preflight, err)
	}
}
