package api

import (
	"context"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/agentprofiles"
	"github.com/hecatehq/hecate/internal/taskschedule"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestTeammateResponsibilityThroughScheduledAdmission(t *testing.T) {
	t.Parallel()
	// This test supplies the result after checking admission. Do not let a
	// worker without a model finish the run before the first Inbox read.
	queue := &nonClaimingRunQueue{}
	h, server := newEmbeddedProjectServerWithQueue(t, queue)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := h.Shutdown(ctx); err != nil {
			t.Error(err)
		}
	})
	c := newAPITestClient(t, server)
	root := t.TempDir()
	project := mustRequestJSONStatus[ProjectResponse](c, 201, "POST", "/hecate/v1/projects", projectJourneyJSON(t, map[string]any{
		"name": "Reviews", "roots": []map[string]any{{"id": "root", "path": root, "kind": "git", "active": true}},
	})).Data
	path := "/hecate/v1/projects/" + project.ID
	member := addAssignmentTeammate(t, c, path, "", "Athena")
	base := path + "/roster/" + member.TeammateID + "/responsibilities"
	list := base + "?expected_membership_revision=" + url.QueryEscape(member.MembershipRevision)
	body := projectJourneyJSON(t, map[string]any{"title": "Daily review", "prompt": "Report risks", "agent_preset_id": "review_qa", "expected_membership_revision": member.MembershipRevision, "source_root": root, "budget_micros_usd": 50000, "requested_provider": "ollama", "requested_model": "local"})
	task := mustRequestJSONStatus[TaskResponse](c, 201, "POST", base, body).Data
	canonical, err := filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	if task.Status != types.TaskStatusNotStarted || task.LatestRunID != "" || task.Teammate == nil || *task.Teammate != member || task.ProjectID != project.ID || task.OriginKind != "" || task.AssignmentID != "" ||
		task.WorkspaceMode != "ephemeral" || task.WorkingDirectory != canonical || task.SandboxAllowedRoot != "" || task.BudgetMicrosUSD != 50000 || !task.SandboxReadOnly || task.SandboxNetwork || task.AgentPresetApprovalPolicy != agentprofiles.ApprovalRequire || task.RequestedModel != "local" || task.RequestedProvider != "ollama" || task.Prompt != "Report risks" || strings.Contains(task.SystemPrompt, "Athena") {
		t.Fatalf("unexpected responsibility: %+v", task)
	}
	schedule := "/hecate/v1/tasks/" + task.ID + "/schedule"
	c.mustRequestStatus(404, "GET", schedule, "")
	c.mustRequestStatus(200, "PUT", teammatePath+"/"+member.TeammateID, `{"name":"Renamed"}`)
	got := mustRequestJSON[responsibilitiesResponse](c, "GET", list, "")
	if got.Object != "teammate_responsibilities" || got.HasMore || len(got.Data) != 1 || got.Data[0] != (responsibilitySummary{ID: task.ID, Title: task.Title, Status: task.Status}) {
		t.Fatalf("list = %+v", got)
	}
	enabled := mustRequestJSON[TaskScheduleResponse](c, "PUT", schedule, enableCron).Data
	due, err := time.Parse(time.RFC3339Nano, enabled.NextRunAt)
	if err != nil {
		t.Fatal(err)
	}
	manager := taskschedule.NewManager(taskschedule.ManagerOptions{Store: h.taskStore.(taskstate.ScheduleStore), Tasks: h.taskStore, Starter: h.taskApplication()})
	if err := manager.RunOnce(t.Context(), due); err != nil {
		t.Fatal(err)
	}
	history := mustRequestJSON[TaskScheduleOccurrencesResponse](c, "GET", schedule+"/occurrences", "").Data
	if len(history) != 1 || history[0].Status != taskstate.TaskScheduleOccurrenceStarted || history[0].RunID == "" {
		t.Fatalf("history = %+v", history)
	}
	if depth, err := queue.Depth(t.Context()); err != nil || depth != 1 {
		t.Fatalf("scheduled jobs = %d, want 1, err = %v", depth, err)
	}
	stored := mustRequestJSON[TaskResponse](c, "GET", "/hecate/v1/tasks/"+task.ID, "").Data
	if stored.Teammate == nil || *stored.Teammate != member || stored.LatestRunID != history[0].RunID {
		t.Fatalf("original owner lost: %+v", stored)
	}
	inbox := func() teammateInboxResponse {
		t.Helper()
		rec := c.mustRequestStatus(200, "GET", "/hecate/v1/teammate-inbox", "")
		got := decodeRecorder[teammateInboxResponse](t, rec)
		if got.Object != "teammate_inbox" || got.Data == nil || len(got.Data) != 0 || got.HasMore || got.Reports == nil ||
			got.ReportsHaveMore || rec.Header().Get("Cache-Control") != "private, no-store" ||
			strings.Contains(rec.Body.String(), "Report risks") || strings.Contains(rec.Body.String(), canonical) ||
			strings.Contains(rec.Body.String(), "private") || strings.Contains(rec.Body.String(), "membership_revision") {
			t.Fatalf("unexpected report envelope: %s", rec.Body)
		}
		return got
	}
	if len(inbox().Reports) != 0 {
		t.Fatal("unfinished run produced a report")
	}
	run, ok, err := h.taskStore.GetRun(t.Context(), task.ID, stored.LatestRunID)
	if err != nil || !ok {
		t.Fatalf("scheduled run: %t %v", ok, err)
	}
	run.Status, run.FinishedAt, run.StepCount, run.ArtifactCount = "completed", due.Add(time.Minute), 5, 2
	run.WorkspacePath, run.OtelStatusMessage = "private-workspace", "private-message"
	if _, err := h.taskStore.UpdateRun(t.Context(), run); err != nil {
		t.Fatal(err)
	}
	reports := inbox().Reports
	if len(reports) != 1 || reports[0].Status != "completed" || reports[0].Source != "responsibility" ||
		reports[0].TaskID != task.ID || reports[0].Title != "Daily review" || reports[0].ProjectID != project.ID ||
		reports[0].OccurrenceID != history[0].ID || reports[0].RunID != run.ID || !reports[0].UpdatedAt.Equal(run.FinishedAt) ||
		reports[0].TeammateID != member.TeammateID || reports[0].TeammateName != "Athena" ||
		reports[0].StepCount != 5 || reports[0].ArtifactCount != 2 {
		t.Fatalf("completed scheduled report: %+v", reports)
	}
	if err := os.Rename(root, root+"-moved"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Rename(root+"-moved", root) })
	c.mustRequestStatus(409, "PUT", schedule, enableCron)
	c.mustRequestStatus(200, "PUT", schedule, pauseCron)
	if len(inbox().Reports) != 0 {
		t.Fatal("paused schedule still reported a result")
	}
	c.mustRequestStatus(204, "DELETE", schedule, "")
}

func TestTeammateResponsibilityRequiresExplicitPolicyAndCurrentOwner(t *testing.T) {
	t.Parallel()
	h, c, member, link := newRosterRemovalTest(t)
	if _, err := h.agentProfiles.Create(t.Context(), agentprofiles.Profile{ID: "text", Name: "Text", Surface: agentprofiles.SurfaceHecateTask}); err != nil {
		t.Fatal(err)
	}
	base := link + "/responsibilities"
	body := `{"expected_membership_revision":"` + member.MembershipRevision + `","title":"Weekly","prompt":"Report","agent_preset_id":"review_qa"}`
	list := base + "?expected_membership_revision=" + url.QueryEscape(member.MembershipRevision)
	for _, extra := range []string{`"budget_micros_usd":null`, `"budget_micros_usd":1,"budget_micros_usd":0`, `"requested_provider":"a"`, `"title":"second"`, `"Prompt":"second"`, `"teammate_id":"different"`, `"workspace_mode":"in_place"`, `"sandbox_network":true`, `"enabled":true`, `"budget_micros_usd":-1`, `"source_root":"."`, `"source_root":"/"`, `"teammate_recall_token":"private"`} {
		c.mustRequestStatus(400, "POST", base, strings.TrimSuffix(body, "}")+","+extra+"}")
	}
	for _, preset := range []string{"", "text", "safe_external_review"} {
		c.mustRequestStatus(400, "POST", base, strings.Replace(body, "review_qa", preset, 1))
	}
	c.mustRequestStatus(400, "GET", base, "")
	c.mustRequestStatus(400, "GET", list+"&expected_membership_revision=old", "")
	c.mustRequestStatus(409, "POST", base, strings.Replace(body, member.MembershipRevision, "old", 1))
	if got := mustRequestJSON[responsibilitiesResponse](c, "GET", list, ""); got.Data == nil || len(got.Data) != 0 {
		t.Fatalf("invalid requests left work: %+v", got)
	}
	task := mustRequestJSONStatus[TaskResponse](c, 201, "POST", base, body).Data
	if task.WorkingDirectory != "" || task.Teammate == nil || *task.Teammate != member {
		t.Fatalf("want empty workspace with role: %+v", task)
	}
	c.mustRequestStatus(200, "DELETE", link, "")
	fresh := mustRequestJSON[teammateEnvelope[rosterMemberResponse]](c, "PUT", link, `{"role_id":"role_backend"}`).Data
	c.mustRequestStatus(409, "GET", list, "")
	c.mustRequestStatus(409, "POST", base, body)
	if got := mustRequestJSON[responsibilitiesResponse](c, "GET", base+"?expected_membership_revision="+url.QueryEscape(fresh.MembershipRevision), ""); len(got.Data) != 0 {
		t.Fatalf("work surfaced after rejoining: %+v", got)
	}
}
