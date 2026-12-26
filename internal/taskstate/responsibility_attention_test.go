package taskstate

import (
	"slices"
	"testing"
	"time"

	"github.com/hecatehq/hecate/pkg/types"
)

func runStoreResponsibilityUpdates(t *testing.T, store scheduleConformanceStore) {
	ctx := t.Context()
	reader := store.(ResponsibilityUpdatesReader)
	base := scheduleTestTime()
	check := func(attentionLimit, reportLimit int, attention, reports []ResponsibilityUpdate) {
		t.Helper()
		got, err := reader.ListResponsibilityUpdates(ctx, attentionLimit, reportLimit)
		if err != nil || !slices.Equal(got.Attention, attention) || !slices.Equal(got.Reports, reports) {
			t.Fatalf("ListResponsibilityUpdates(%d, %d) = (%+v, %v), want attention %+v, reports %+v", attentionLimit, reportLimit, got, err, attention, reports)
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
	add("Z", second, func(_ *types.Task, r *types.TaskRun) { r.StepCount, r.ArtifactCount = 9, 4 })
	add("first", second.Add(time.Millisecond), func(*types.Task, *types.TaskRun) {})
	add("fallback", time.Time{}, func(*types.Task, *types.TaskRun) {})
	success := func(_ *types.Task, r *types.TaskRun) { r.Status = "completed" }
	add("unfinished", time.Time{}, success)
	add("invalid-count", second, func(_ *types.Task, r *types.TaskRun) {
		r.Status, r.ArtifactCount = "completed", -1
	})
	add("empty", second, success)
	add("daily", second, func(_ *types.Task, r *types.TaskRun) {
		r.Status, r.StepCount, r.ArtifactCount = "completed", 8, 3
	})
	add("weekly", second.Add(time.Millisecond), success)
	for id, change := range map[string]func(*types.Task, *types.TaskRun){
		"manual": func(_ *types.Task, r *types.TaskRun) {
			r.ScheduleID = ""
			r.ScheduleOccurrenceID = ""
			r.ScheduledFor = time.Time{}
		},
		"retry":         func(task *types.Task, _ *types.TaskRun) { task.LatestRunID = "other" },
		"other-fire":    func(_ *types.Task, r *types.TaskRun) { r.ScheduleOccurrenceID = "other-" + r.ID },
		"other-cron":    func(_ *types.Task, r *types.TaskRun) { r.ScheduleID = "other" },
		"other-time":    func(_ *types.Task, r *types.TaskRun) { r.ScheduledFor = second },
		"other-project": func(_ *types.Task, r *types.TaskRun) { r.ProjectID = "beta" },
		"approval":      func(_ *types.Task, r *types.TaskRun) { r.Status = "awaiting_approval" },
		"cancelled":     func(_ *types.Task, r *types.TaskRun) { r.Status = "cancelled" },
		"active":        func(_ *types.Task, r *types.TaskRun) { r.Status = "running" },
		"workflow":      func(_ *types.Task, r *types.TaskRun) { r.WorkflowVersion = "1" },
		"assignment":    func(_ *types.Task, r *types.TaskRun) { r.AssignmentID = "work" },
		"no-member":     func(task *types.Task, _ *types.TaskRun) { task.Teammate.MembershipRevision = " \t " },
		"personal":      func(task *types.Task, _ *types.TaskRun) { task.Teammate.TeammateID = types.PersonalTeammateID },
		"chat":          func(task *types.Task, _ *types.TaskRun) { task.OriginKind = "chat" },
		"external":      func(task *types.Task, _ *types.TaskRun) { task.ExecutionKind = "external" },
		"recall":        func(task *types.Task, _ *types.TaskRun) { task.TeammateRecall = &types.TeammateRecall{} },
	} {
		add(id, second.Add(time.Minute), change)
		add("report-"+id, second.Add(time.Minute), func(task *types.Task, r *types.TaskRun) {
			success(task, r)
			change(task, r)
		})
	}
	expected := func(id string, at time.Time) ResponsibilityUpdate {
		return ResponsibilityUpdate{
			TaskID: id, Title: "Daily review", ProjectID: "alpha", TeammateID: "qa", TeammateName: "Ada",
			OccurrenceID: "fire-" + id, Status: "run_failed", RunID: "run-" + id, UpdatedAt: at,
		}
	}
	a := expected("a", second)
	a.Status, a.RunID = "trigger_failed", ""
	z, first, fallback := expected("Z", second), expected("first", second.Add(time.Millisecond)), expected("fallback", base)
	daily, empty, weekly := expected("daily", second), expected("empty", second), expected("weekly", second.Add(time.Millisecond))
	daily.Status, empty.Status, weekly.Status = "completed", "completed", "completed"
	daily.StepCount, daily.ArtifactCount = 8, 3
	attention := []ResponsibilityUpdate{first, z, a, fallback}
	reports := []ResponsibilityUpdate{weekly, daily, empty}
	check(0, 0, nil, nil)
	check(2, 0, attention[:2], nil)
	check(0, 2, nil, reports[:2])
	check(1, 2, attention[:1], reports[:2])
	check(100, 100, attention, reports)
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
	check(10, 10, attention[1:], reports)
	finish(s, TaskScheduleOccurrenceSkipped, "", base.Add(2*time.Minute))
	check(10, 10, attention[1:], reports)
	s = get("weekly")
	claim(s, "newest-weekly", base.Add(2*time.Minute))
	check(10, 10, attention[1:], reports[1:])
	finish(s, TaskScheduleOccurrenceSkipped, "", base.Add(2*time.Minute))
	check(10, 10, attention[1:], reports[1:])
	for _, id := range []string{"a", "daily"} {
		s = get(id)
		s.Enabled = false
		if _, ok, err := store.CompareAndSwapTaskSchedule(ctx, TaskScheduleCompareAndSwap{Schedule: s, ExpectedRevision: s.Revision}); err != nil || !ok {
			t.Fatalf("pause: %v, %v", ok, err)
		}
	}
	check(10, 10, []ResponsibilityUpdate{z, fallback}, reports[2:])
	for _, id := range []string{"fallback", "empty"} {
		s = get(id)
		s.Kind, s.CronExpression, s.RunAt = TaskScheduleKindOnce, "", s.NextRunAt
		if _, ok, err := store.CompareAndSwapTaskSchedule(ctx, TaskScheduleCompareAndSwap{Schedule: s, ExpectedRevision: s.Revision}); err != nil || !ok {
			t.Fatalf("switch to once: %v, %v", ok, err)
		}
	}
	check(10, 10, []ResponsibilityUpdate{z}, nil)
	if _, err := store.CreateTask(ctx, types.Task{ID: "build", ProjectID: "alpha"}); err != nil {
		t.Fatal(err)
	}
	// A new subscription retains cron history, but that history does not
	// describe the new trigger's current state.
	for _, id := range []string{"a", "daily"} {
		s = get(id)
		s.Enabled, s.Kind, s.CronExpression, s.NextRunAt = true, TaskScheduleKindTaskFailed, "", time.Time{}
		s.SourceTaskID = "build"
		if _, ok, err := store.CompareAndSwapTaskSchedule(ctx, TaskScheduleCompareAndSwap{Schedule: s, ExpectedRevision: s.Revision}); err != nil || !ok {
			t.Fatalf("switch to failure trigger: %v, %v", ok, err)
		}
	}
	check(10, 10, []ResponsibilityUpdate{z}, nil)
	s = get("daily")
	s.Kind, s.CronExpression, s.NextRunAt, s.SourceTaskID = TaskScheduleKindCron, "* * * * *", base.Add(2*time.Minute), ""
	if _, ok, err := store.CompareAndSwapTaskSchedule(ctx, TaskScheduleCompareAndSwap{Schedule: s, ExpectedRevision: s.Revision}); err != nil || !ok {
		t.Fatalf("restore cron: %v, %v", ok, err)
	}
	claim(get("daily"), "interrupted", base.Add(3*time.Minute))
	s = get("daily")
	s.Kind, s.CronExpression, s.NextRunAt, s.SourceTaskID = TaskScheduleKindTaskFailed, "", time.Time{}, "build"
	if _, ok, err := store.CompareAndSwapTaskSchedule(ctx, TaskScheduleCompareAndSwap{Schedule: s, ExpectedRevision: s.Revision}); err != nil || !ok {
		t.Fatalf("replace interrupted cron: %v, %v", ok, err)
	}
	occurrences, err := store.ListTaskScheduleOccurrences(ctx, TaskScheduleOccurrenceFilter{ScheduleID: s.ID})
	if err != nil || len(occurrences) != 2 || occurrences[0].ID != "interrupted" || occurrences[0].Status != TaskScheduleOccurrenceSkipped {
		t.Fatalf("timed claim was not retired on enrollment: %+v, %v", occurrences, err)
	}
	s = get("Z")
	claim(s, "malformed", base.Add(2*time.Minute))
	finish(s, TaskScheduleOccurrenceFailed, "run-Z", base.Add(2*time.Minute))
	check(10, 10, nil, nil)
}
