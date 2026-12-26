package taskstate

import (
	"errors"
	"testing"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

func runReportSubscription(t *testing.T, store scheduleConformanceStore) {
	t.Helper()
	ctx, base := t.Context(), scheduleTestTime()
	on, off := true, false
	for _, id := range []string{"build", "athena", "hermes", "other"} {
		task := types.Task{ID: id, ProjectID: "alpha"}
		if id != "build" {
			task.Teammate = types.TaskTeammate{TeammateID: id, MembershipRevision: "r1"}
			task.ExecutionKind, task.WorkspaceMode, task.WorkspaceSystemPromptPolicy = "agent_loop", "ephemeral", types.WorkspaceSystemPromptExclude
			task.AgentPresetID, task.AgentPresetToolsEnabled, task.SandboxReadOnly, task.BudgetMicrosUSD = "review", &on, true, 50000
			task.AgentPresetBrowserAllowed, task.AgentPresetBrowserInteractionsAllowed, task.AgentPresetBrowserTextEntryAllowed = &off, &off, &off
		}
		if _, err := store.CreateTask(ctx, task); err != nil {
			t.Fatal(err)
		}
	}
	read := func(id string) TaskSchedule {
		t.Helper()
		sch, found, err := store.GetTaskScheduleByTask(ctx, id)
		if err != nil || !found {
			t.Fatalf("read %q: found=%t err=%v", id, found, err)
		}
		return sch
	}
	set := func(id, kind, from string, reject bool) {
		t.Helper()
		old, _, err := store.GetTaskScheduleByTask(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		sch := TaskSchedule{ID: "schedule-" + id, TaskID: id, SourceTaskID: from, Kind: kind, Timezone: "UTC", Enabled: true}
		if kind == TaskScheduleKindCron {
			sch.CronExpression, sch.NextRunAt = "0 * * * *", base.Add(time.Hour)
		} else if kind == TaskScheduleKindOnce {
			sch.RunAt, sch.NextRunAt = base, base
		}
		_, applied, err := store.CompareAndSwapTaskSchedule(ctx, TaskScheduleCompareAndSwap{Schedule: sch, ExpectedRevision: old.Revision})
		if reject {
			if applied || !errors.Is(err, ErrReportSourceChanged) {
				t.Fatalf("unexpected enrollment: applied=%t err=%v", applied, err)
			}
		} else if err != nil || !applied {
			t.Fatalf("enrollment failed: applied=%t err=%v", applied, err)
		}
	}
	claim := func(taskID, id string) TaskScheduleOccurrence {
		t.Helper()
		sch := read(taskID)
		var next time.Time
		if sch.Kind == TaskScheduleKindCron {
			next = sch.NextRunAt.Add(time.Hour)
		}
		o, ok, err := store.ClaimTaskScheduleOccurrence(ctx, TaskScheduleOccurrenceClaim{
			OccurrenceID: id, ScheduleID: sch.ID, ExpectedScheduleRevision: sch.Revision,
			ScheduledFor: sch.NextRunAt, NextRunAt: next, ClaimOwner: "worker", ClaimedAt: base.Add(time.Minute),
		})
		if !ok || err != nil {
			t.Fatalf("claim %q: %t %v", taskID, ok, err)
		}
		return o
	}
	fire := func(id string) TerminalRunTransition {
		t.Helper()
		build, err := store.ApplyRunStartTransition(ctx, RunStartTransition{
			Task: types.Task{ID: "build", LatestRunID: id, Status: "queued"},
			Run:  types.TaskRun{ID: id, TaskID: "build", ProjectID: "alpha", Status: "queued", StartedAt: base},
		})
		if err != nil {
			t.Fatal(err)
		}
		build.Task.Status, build.Run.Status = "failed", "failed"
		if _, err := store.ApplyRunTerminalTransition(ctx, TerminalRunTransition{Task: build.Task, Run: build.Run, FinishedAt: base}); err != nil {
			t.Fatal(err)
		}
		o := claim("athena", "occurrence-"+id)
		a := taskScheduleRunAdmission("athena", "response-"+id, o, "worker", base.Add(time.Minute))
		a.Run.ProjectID, a.Run.ScheduleKind = "alpha", TaskScheduleKindTaskFailed
		start, err := store.ApplyTaskScheduleRunAdmission(ctx, a)
		if err != nil || !start.Applied {
			t.Fatalf("start: %t %v", start.Applied, err)
		}
		start.Task.Status, start.Run.Status = "completed", "completed"
		tr := TerminalRunTransition{Task: start.Task, Run: start.Run, FinishedAt: base.Add(2 * time.Minute)}
		if _, err := store.ApplyRunTerminalTransition(ctx, tr); err != nil {
			t.Fatal(err)
		}
		return tr
	}
	// A worker can lose its claim before Run admission. Changing timer
	// kinds must not turn its one-off into a report eligible for sharing.
	set("athena", TaskScheduleKindOnce, "", false)
	once := claim("athena", "once")
	set("athena", TaskScheduleKindCron, "", false)
	set("hermes", TaskScheduleKindTeammateReport, "athena", false)
	assertRetired := func(o TaskScheduleOccurrence) {
		t.Helper()
		if _, ok, err := store.ReclaimTaskScheduleOccurrence(ctx, TaskScheduleOccurrenceReclaim{
			ScheduleID: o.ScheduleID, ScheduledFor: o.ScheduledFor, StaleBefore: base.Add(2 * time.Hour),
			ClaimOwner: "recovery", ClaimedAt: base.Add(3 * time.Hour),
		}); err != nil || ok {
			t.Fatalf("recovered claim with changed kind: %t %v", ok, err)
		}
		result, err := store.ApplyTaskScheduleRunAdmission(ctx, taskScheduleRunAdmission("athena", "late-"+o.ID, o, "worker", base.Add(4*time.Hour)))
		if err != nil || !result.Skipped || result.Applied {
			t.Fatalf("admitted claim with changed kind: %+v %v", result, err)
		}
	}
	assertRetired(once)
	cron := claim("athena", "cron")
	set("athena", TaskScheduleKindOnce, "", false)
	assertRetired(cron)
	set("athena", TaskScheduleKindTaskFailed, "build", false)
	set("hermes", TaskScheduleKindTeammateReport, "athena", false)
	set("athena", TaskScheduleKindTeammateReport, "hermes", true)
	set("other", TaskScheduleKindTeammateReport, "hermes", true)
	fire("one")
	last := fire("two")
	o := claim("hermes", "review")
	if o.SourceTaskID != "athena" || o.SourceRunID != last.Run.ID {
		t.Fatalf("wrong receipt: %+v", o)
	}
	if _, err := store.ApplyRunTerminalTransition(ctx, last); err != nil {
		t.Fatal(err)
	}
	if sch := read("hermes"); !sch.Enabled || sch.PendingRunID != "" || !sch.NextRunAt.IsZero() {
		t.Fatalf("duplicate signal after replay: %+v", sch)
	}
	fire("three")
	set("other", TaskScheduleKindCron, "", false)
	set("athena", TaskScheduleKindTeammateReport, "other", false)
	if sch := read("hermes"); sch.Enabled || sch.PendingRunID != "" || !sch.NextRunAt.IsZero() {
		t.Fatalf("source became reviewer without revoking downstream: %+v", sch)
	}
	result, err := store.ApplyTaskScheduleRunAdmission(ctx, taskScheduleRunAdmission("hermes", "late", o, "worker", base.Add(time.Hour)))
	if err != nil || !result.Skipped || result.Applied {
		t.Fatalf("late claim: %+v %v", result, err)
	}
	set("athena", TaskScheduleKindTaskFailed, "build", false)
	set("hermes", TaskScheduleKindTeammateReport, "athena", false)
	fire("four")
	if err := store.DeleteTask(ctx, "build"); err != nil {
		t.Fatal(err)
	}
	if sch := read("hermes"); sch.Enabled || sch.PendingRunID != "" {
		t.Fatalf("deleted upstream left pending reviews: %+v", sch)
	}
}
