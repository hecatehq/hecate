package taskstate

import (
	"slices"
	"testing"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

func runStoreResponsibilityAttention(t *testing.T, store scheduleConformanceStore) {
	ctx := t.Context()
	reader := store.(ResponsibilityAttentionReader)
	base := scheduleTestTime()
	check := func(limit int, want ...ResponsibilityAttention) {
		t.Helper()
		got, err := reader.ListResponsibilityAttention(ctx, limit)
		if err != nil || !slices.Equal(got, want) {
			t.Fatalf("ListResponsibilityAttention(%d) = (%+v, %v), want %+v", limit, got, err, want)
		}
	}
	claim := func(schedule TaskSchedule, occurrence string, next time.Time) {
		t.Helper()
		if _, ok, err := store.ClaimTaskScheduleOccurrence(ctx, TaskScheduleOccurrenceClaim{
			OccurrenceID: occurrence, ScheduleID: schedule.ID, ExpectedScheduleRevision: schedule.Revision,
			ScheduledFor: schedule.NextRunAt, NextRunAt: next, ClaimOwner: "worker", ClaimedAt: schedule.NextRunAt,
		}); err != nil || !ok {
			t.Fatalf("claim %s: %v, %v", occurrence, ok, err)
		}
	}
	finish := func(schedule TaskSchedule, status, runID string, at time.Time) {
		t.Helper()
		if _, ok, err := store.CompleteTaskScheduleOccurrence(ctx, TaskScheduleOccurrenceCompletion{
			ScheduleID: schedule.ID, ScheduledFor: schedule.NextRunAt, ClaimOwner: "worker",
			Status: status, RunID: runID, Error: "private diagnostic", CompletedAt: at,
		}); err != nil || !ok {
			t.Fatalf("finish %s: %v, %v", schedule.ID, ok, err)
		}
	}
	add := func(id string, at time.Time, change func(*types.Task, *types.TaskRun)) {
		t.Helper()
		task := types.Task{
			ID: id, Title: "Daily review", ProjectID: "alpha", ExecutionKind: "agent_loop",
			Teammate: types.TaskTeammate{TeammateID: "qa", Name: "Ada", MembershipRevision: "r1"},
			Prompt:   "private task", LastError: "private error",
		}
		schedule := TaskSchedule{
			ID: "cron-" + id, TaskID: id, Kind: TaskScheduleKindCron, CronExpression: "* * * * *",
			Timezone: "UTC", Enabled: true, NextRunAt: base,
		}
		var run types.TaskRun
		status := TaskScheduleOccurrenceFailed
		if change != nil {
			task.LatestRunID = "run-" + id
			run = types.TaskRun{
				ID: task.LatestRunID, TaskID: id, ProjectID: "alpha", Status: "failed", Number: 1,
				StartedAt: base, FinishedAt: at, LastError: "private failure",
				ScheduleID: schedule.ID, ScheduleOccurrenceID: "fire-" + id, ScheduledFor: base,
			}
			status = TaskScheduleOccurrenceStarted
			change(&task, &run)
		}
		if _, err := store.CreateTask(ctx, task); err != nil {
			t.Fatal(err)
		}
		if run.ID != "" {
			if _, err := store.CreateRun(ctx, run); err != nil {
				t.Fatal(err)
			}
		}
		schedule = mustCreateTaskSchedule(t, store, schedule)
		next := base.Add(time.Minute)
		claim(schedule, "fire-"+id, next)
		if status == TaskScheduleOccurrenceStarted {
			at = base
		}
		finish(schedule, status, run.ID, at)
	}
	second := base.Add(time.Second)
	add("a", second, nil)
	add("Z", second, func(*types.Task, *types.TaskRun) {})
	add("first", second.Add(time.Millisecond), func(*types.Task, *types.TaskRun) {})
	add("fallback", time.Time{}, func(*types.Task, *types.TaskRun) {})
	for id, change := range map[string]func(*types.Task, *types.TaskRun){
		"manual": func(_ *types.Task, r *types.TaskRun) {
			r.ScheduleID = ""
			r.ScheduleOccurrenceID = ""
			r.ScheduledFor = time.Time{}
		},
		"retry":         func(task *types.Task, _ *types.TaskRun) { task.LatestRunID = "other" },
		"other-fire":    func(_ *types.Task, r *types.TaskRun) { r.ScheduleOccurrenceID = "other" },
		"other-time":    func(_ *types.Task, r *types.TaskRun) { r.ScheduledFor = second },
		"other-project": func(_ *types.Task, r *types.TaskRun) { r.ProjectID = "beta" },
		"approval":      func(_ *types.Task, r *types.TaskRun) { r.Status = "awaiting_approval" },
		"success":       func(_ *types.Task, r *types.TaskRun) { r.Status = "completed" },
		"no-member":     func(task *types.Task, _ *types.TaskRun) { task.Teammate.MembershipRevision = " \t " },
		"personal":      func(task *types.Task, _ *types.TaskRun) { task.Teammate.TeammateID = types.PersonalTeammateID },
		"chat":          func(task *types.Task, _ *types.TaskRun) { task.OriginKind = "chat" },
		"external":      func(task *types.Task, _ *types.TaskRun) { task.ExecutionKind = "external" },
		"recall":        func(task *types.Task, _ *types.TaskRun) { task.TeammateRecall = &types.TeammateRecall{} },
	} {
		add(id, second.Add(time.Minute), change)
	}
	expected := func(id string, at time.Time) ResponsibilityAttention {
		return ResponsibilityAttention{
			TaskID: id, Title: "Daily review", ProjectID: "alpha", TeammateID: "qa", TeammateName: "Ada",
			OccurrenceID: "fire-" + id, Status: "run_failed", RunID: "run-" + id, UpdatedAt: at,
		}
	}
	a := expected("a", second)
	a.Status, a.RunID = "trigger_failed", ""
	z, first, fallback := expected("Z", second), expected("first", second.Add(time.Millisecond)), expected("fallback", base)
	check(0)
	check(2, first, z)
	check(100, first, z, a, fallback)
	get := func(id string) TaskSchedule {
		t.Helper()
		s, ok, err := store.GetTaskScheduleByTask(ctx, id)
		if err != nil || !ok {
			t.Fatalf("get %s: %v, %v", id, ok, err)
		}
		return s
	}
	s := get("first")
	claim(s, "newest", base.Add(2*time.Minute))
	check(10, z, a, fallback)
	finish(s, TaskScheduleOccurrenceSkipped, "", base.Add(2*time.Minute))
	check(10, z, a, fallback)
	s = get("a")
	s.Enabled = false
	if _, ok, err := store.CompareAndSwapTaskSchedule(ctx, TaskScheduleCompareAndSwap{Schedule: s, ExpectedRevision: s.Revision}); err != nil || !ok {
		t.Fatalf("pause: %v, %v", ok, err)
	}
	check(10, z, fallback)
	s = get("fallback")
	s.Kind, s.CronExpression, s.RunAt = TaskScheduleKindOnce, "", s.NextRunAt
	if _, ok, err := store.CompareAndSwapTaskSchedule(ctx, TaskScheduleCompareAndSwap{Schedule: s, ExpectedRevision: s.Revision}); err != nil || !ok {
		t.Fatalf("switch to once: %v, %v", ok, err)
	}
	check(10, z)
	s = get("Z")
	claim(s, "malformed", base.Add(2*time.Minute))
	finish(s, TaskScheduleOccurrenceFailed, "run-Z", base.Add(2*time.Minute))
	check(10)
}
