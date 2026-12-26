package api

import (
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/taskschedule"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestResponsibilityFailureTrigger(t *testing.T) {
	t.Parallel()
	h, c, member, link := newRosterRemovalTest(t)
	ctx := t.Context()
	body := `{"expected_membership_revision":"` + member.MembershipRevision + `","title":"Review","prompt":"Check tests","agent_preset_id":"review_qa"}`
	target := mustRequestJSONStatus[TaskResponse](c, 201, "POST", link+"/responsibilities", body).Data
	path := "/hecate/v1/tasks/" + target.ID + "/schedule"
	subscription := `{"kind":"task_failed","source_task_id":"build","enabled":true}`
	for _, source := range []types.Task{
		{ID: "build", ProjectID: target.ProjectID, Prompt: "private build prompt"},
		{ID: "lint", ProjectID: target.ProjectID},
		{ID: "recall", ProjectID: target.ProjectID, AssignmentID: "assignment", TeammateRecall: &types.TeammateRecall{}},
		{ID: "other", ProjectID: "other-project"},
		{ID: "chat", ProjectID: target.ProjectID, OriginKind: "chat"},
		{ID: "watcher", ProjectID: target.ProjectID, ExecutionKind: "agent_loop", Teammate: types.TaskTeammate(member)},
	} {
		if _, err := h.taskStore.CreateTask(ctx, source); err != nil {
			t.Fatal(err)
		}
	}
	list := mustRequestJSON[TasksResponse](c, "GET", "/hecate/v1/tasks?project_id="+target.ProjectID, "")
	seen := map[string]bool{}
	for _, item := range list.Data {
		seen[item.ID] = true
		if item.FailureTriggerSource != (item.ID == "build" || item.ID == "lint") {
			t.Fatalf("unexpected failure trigger eligibility for Task %q", item.ID)
		}
	}
	if !seen["build"] || !seen["recall"] {
		t.Fatalf("missing trigger candidates %v", seen)
	}
	for _, rejected := range []string{target.ID, "watcher", "chat", "recall", "other", "missing", ""} {
		c.mustRequestStatus(400, "PUT", path, strings.Replace(subscription, "build", rejected, 1))
	}
	c.mustRequestStatus(400, "PUT", "/hecate/v1/tasks/other/schedule", subscription)
	c.mustRequestStatus(400, "PUT", path, strings.Replace(subscription, "task_failed", "cron", 1))
	c.mustRequestStatus(400, "PUT", path, strings.TrimSuffix(subscription, "}")+`,"cron_expression":"* * * * *"}`)
	enabled := mustRequestJSON[TaskScheduleResponse](c, "PUT", path, subscription).Data
	if !enabled.Enabled || enabled.SourceTaskID != "build" || enabled.NextRunAt != "" || enabled.Timezone != "UTC" {
		t.Fatalf("subscription: %+v", enabled)
	}
	when := time.Now().UTC()
	fail := func(id string) {
		t.Helper()
		task, _, err := h.taskStore.GetTask(ctx, "build")
		if err != nil {
			t.Fatal(err)
		}
		run, err := h.taskStore.CreateRun(ctx, types.TaskRun{ID: id, TaskID: "build", ProjectID: task.ProjectID, StartedAt: when, Status: "running"})
		if err != nil {
			t.Fatal(err)
		}
		task.Status, task.LatestRunID, run.Status, run.LastError = "failed", run.ID, "failed", "do not disclose"
		if _, err := h.taskStore.ApplyRunTerminalTransition(ctx, taskstate.TerminalRunTransition{Task: task, Run: run, FinishedAt: when}); err != nil {
			t.Fatal(err)
		}
	}
	dispatch := func() []TaskScheduleOccurrenceItem {
		t.Helper()
		manager := taskschedule.NewManager(taskschedule.ManagerOptions{Store: h.taskStore.(taskstate.ScheduleStore), Tasks: h.taskStore, Starter: h.taskApplication()})
		if err := manager.RunOnce(ctx, when.Add(time.Minute)); err != nil {
			t.Fatal(err)
		}
		return mustRequestJSON[TaskScheduleOccurrencesResponse](c, "GET", path+"/occurrences", "").Data
	}
	if history := dispatch(); len(history) != 0 {
		t.Fatal("subscription ran before any failure")
	}
	fail("failed-build")
	c.mustRequestStatus(200, "PUT", path, subscription)
	history := dispatch()
	if len(history) != 1 || history[0].SourceTaskID != "build" || history[0].SourceRunID != "failed-build" || history[0].Status != "started" || history[0].RunID == "" {
		t.Fatalf("history: %+v", history)
	}
	stored := mustRequestJSON[TaskResponse](c, "GET", "/hecate/v1/tasks/"+target.ID, "").Data
	if stored.Prompt != "Check tests" || stored.Teammate == nil || *stored.Teammate != member || stored.LatestRunID != history[0].RunID {
		t.Fatalf("target changed: %+v", stored)
	}
	run, found, err := h.taskStore.GetRun(ctx, target.ID, stored.LatestRunID)
	if err != nil || !found {
		t.Fatalf("triggered run: %t %v", found, err)
	}
	run.Status, run.FinishedAt = "completed", when.Add(2*time.Minute)
	if _, err := h.taskStore.UpdateRun(ctx, run); err != nil {
		t.Fatal(err)
	}
	inbox := mustRequestJSON[teammateInboxResponse](c, "GET", "/hecate/v1/teammate-inbox", "")
	if len(inbox.Reports) != 1 || inbox.Reports[0].RunID != run.ID {
		t.Fatalf("missing report: %+v", inbox)
	}
	c.mustRequestStatus(200, "PUT", path, strings.Replace(subscription, "build", "lint", 1))
	inbox = mustRequestJSON[teammateInboxResponse](c, "GET", "/hecate/v1/teammate-inbox", "")
	if len(inbox.Reports) != 0 {
		t.Fatalf("report from prior subscription leaked to current one: %+v", inbox)
	}
	c.mustRequestStatus(200, "PUT", path, subscription)
	when = when.Add(3 * time.Minute)
	fail("after-removal")
	c.mustRequestStatus(200, "DELETE", link, "")
	if rows := dispatch(); len(rows) != 2 || rows[0].Status != "failed" || rows[0].RunID != "" {
		t.Fatalf("stale member triggered work: %+v", rows)
	}
	c.mustRequestStatus(200, "PUT", path, strings.Replace(subscription, "true", "false", 1))
}
