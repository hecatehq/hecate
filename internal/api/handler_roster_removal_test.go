package api

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/orchestrator"
	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/internal/projectwork"
	"github.com/hecatehq/hecate/pkg/types"
)

const removalRoster = teammateTestProject + "/roster"

type stalledRosterRunner struct{ *orchestrator.Runner }

func (r stalledRosterRunner) CancelRun(ctx context.Context, task types.Task, id, reason string) (types.TaskRun, error) {
	run, err := r.Runner.CancelRun(ctx, task, id, reason)
	if err != nil {
		return run, err
	}
	return run, context.DeadlineExceeded
}

func TestRosterRemoval_StopAfterFinishRequiresConfirmedExit(t *testing.T) {
	t.Parallel()
	h, c, member, path := newRosterRemovalTest(t)
	run := seedRosterRun(t, h, member, "proj_start", "draining", "running")
	body := rosterRemovalBody(t, member, "", "")
	first := reviewRosterRemoval(t, c, path, body, run)
	c.mustRequestStatus(202, "DELETE", path, rosterRemovalBody(t, member, "finish", first))
	// A choice made against the earlier state must not override a pending finish.
	next := reviewRosterRemoval(t, c, path, rosterRemovalBody(t, member, "stop", first), run)
	d := h.rosterDepartures()
	d.Runner = stalledRosterRunner{h.taskRunner}
	result, err := d.Remove(t.Context(), &sync.Mutex{}, projectapp.RemovalRequest{
		ProjectID: "proj_start", TeammateID: member.TeammateID, ExpectedRevision: member.MembershipRevision,
		Mode: "stop", ReviewToken: next,
	})
	if !errors.Is(err, projectapp.ErrRosterStopFailed) || result.Deleted {
		t.Fatalf("stop completed without worker exit: deleted=%v err=%v", result.Deleted, err)
	}
	requireRosterRunStatus(t, h, run, "cancelled")
	// The executor can still write children after durable cancellation but
	// before drain. The retry must clean them even though the run is terminal.
	if _, err := h.taskStore.CreateApproval(t.Context(), types.TaskApproval{
		ID: "late", TaskID: run.TaskID, RunID: run.ID, Status: "pending",
		Kind: "agent_loop_tool_call", CreatedAt: time.Now().UTC(),
	}); err != nil {
		t.Fatal(err)
	}
	roster := mustRequestJSON[teammateEnvelope[[]rosterMemberResponse]](c, "GET", removalRoster, "").Data
	if len(roster) != 1 || roster[0].RemovalMode != "stop" {
		t.Fatalf("expected a pending stop after refresh: %+v", roster)
	}
	c.mustRequestStatus(409, "PUT", path, `{"role_id":""}`)
	c.mustRequestStatus(200, "DELETE", path, body)
	if a, ok, err := h.taskStore.GetApproval(t.Context(), run.TaskID, "late"); err != nil || !ok || a.Status != "cancelled" {
		t.Fatalf("late approval after retry: status=%q found=%v err=%v", a.Status, ok, err)
	}
}

func TestRosterRemoval_CleanupDefersDuringProjectDeletion(t *testing.T) {
	t.Parallel()
	h, c, member, path := newRosterRemovalTest(t)
	run := seedRosterRun(t, h, member, "proj_start", "finishing", "running")
	token := reviewRosterRemoval(t, c, path, rosterRemovalBody(t, member, "", ""), run)
	c.mustRequestStatus(202, "DELETE", path, rosterRemovalBody(t, member, "finish", token))
	_, release, err := h.projectMutationGate.beginDestructive(t.Context(), run.ProjectID)
	if err != nil {
		t.Fatal(err)
	}
	release = sync.OnceFunc(release)
	defer release()
	run.Status = "completed"
	if _, err := h.taskStore.UpdateRun(t.Context(), run); err != nil {
		t.Fatal(err)
	}
	task, found, err := h.taskStore.GetTask(t.Context(), run.TaskID)
	if err != nil || !found {
		t.Fatalf("task not found: %v", err)
	}
	h.finishRosterRemoval(t.Context(), task)
	list := func() []rosterMemberResponse {
		return mustRequestJSON[teammateEnvelope[[]rosterMemberResponse]](c, "GET", removalRoster, "").Data
	}
	if roster := list(); len(roster) != 1 || roster[0].RemovalMode != "finish" {
		t.Fatalf("cleanup bypassed project deletion: %+v", roster)
	}
	release()
	if roster := list(); len(roster) != 0 {
		t.Fatalf("cleanup not retried on roster refresh: %+v", roster)
	}
}

func newRosterRemovalTest(t *testing.T) (*Handler, apiTestClient, TaskTeammateResponse, string) {
	t.Helper()
	h, server := newProjectWorkTestServerWithProviders(&fakeProvider{
		response: &types.ChatResponse{Choices: []types.ChatChoice{{
			Message: types.Message{Role: "assistant", Content: "Done."}, FinishReason: "stop",
		}}},
	})
	seedProjectWorkAssignmentStartTest(t, h, projectWorkAssignmentStartSeed{Workspace: t.TempDir(), Driver: projectwork.AssignmentDriverHecateTask})
	c := newAPITestClient(t, server)
	member := addAssignmentTeammate(t, c, teammateTestProject, "role_backend", "Athena")
	return h, c, member, removalRoster + "/" + member.TeammateID
}

// Persist the run without enqueueing it so the reviewed set changes only when
// the test admits new work, resolves an approval or asks the runner to stop.
func seedRosterRun(t *testing.T, h *Handler, member TaskTeammateResponse, project, id, status string) types.TaskRun {
	t.Helper()
	now := time.Now().UTC()
	task, err := h.taskStore.CreateTask(t.Context(), types.Task{
		ID: "task_" + id, Title: "Review " + id, Prompt: "Private task prompt",
		ProjectID: project, WorkItemID: "work_start", AssignmentID: "asgn_" + id,
		OriginKind: "project_work_item", OriginID: "work_start", Teammate: types.TaskTeammate(member),
		ExecutionKind: "agent_loop", RequestedProvider: "openai", RequestedModel: "gpt-4o-mini",
		Status: status, LatestRunID: "run_" + id, CreatedAt: now, UpdatedAt: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	run, err := h.taskStore.CreateRun(t.Context(), types.TaskRun{
		ID: task.LatestRunID, TaskID: task.ID, ProjectID: project, WorkItemID: task.WorkItemID, AssignmentID: task.AssignmentID,
		Number: 1, Status: status, StartedAt: now, WorkspacePath: t.TempDir(), Provider: task.RequestedProvider, Model: task.RequestedModel,
	})
	if err != nil {
		t.Fatal(err)
	}
	if status == "awaiting_approval" {
		if _, err := h.taskStore.CreateApproval(t.Context(), types.TaskApproval{
			ID: "approval_" + id, TaskID: task.ID, RunID: run.ID, Status: "pending",
			Kind: "agent_loop_tool_call", Reason: "Private approval reason", CreatedAt: now,
		}); err != nil {
			t.Fatal(err)
		}
	}
	return run
}

func rosterRemovalBody(t *testing.T, member TaskTeammateResponse, mode, token string) string {
	t.Helper()
	fields := map[string]string{"expected_membership_revision": member.MembershipRevision}
	if mode != "" {
		fields["mode"], fields["review_token"] = mode, token
	}
	return projectJourneyJSON(t, fields)
}

func reviewRosterRemoval(t *testing.T, c apiTestClient, path, body string, want ...types.TaskRun) string {
	t.Helper()
	rec := c.mustRequestStatus(409, "DELETE", path, body)
	if rec.Header().Get("Cache-Control") != "private, no-store" || strings.Contains(rec.Body.String(), "Private ") {
		t.Fatal("removal review was cacheable or exposed private details")
	}
	review := decodeRecorder[struct {
		Error struct {
			Type  string              `json:"type"`
			Token string              `json:"review_token"`
			Runs  []map[string]string `json:"active_runs"`
		} `json:"error"`
	}](t, rec).Error
	if review.Type != "roster.busy" || review.Token == "" || len(review.Runs) != len(want) {
		t.Fatalf("unexpected removal review: %s", rec.Body)
	}
	byID := make(map[string]types.TaskRun)
	for _, run := range want {
		byID[run.ID] = run
	}
	for _, row := range review.Runs {
		run, ok := byID[row["run_id"]]
		if !ok || len(row) != 4 || row["task_id"] != run.TaskID || row["status"] != run.Status || row["title"] != "Review "+strings.TrimPrefix(run.TaskID, "task_") {
			t.Fatalf("unexpected run details: %+v", row)
		}
		delete(byID, run.ID)
	}
	return review.Token
}

func requireRosterRunStatus(t *testing.T, h *Handler, run types.TaskRun, want string) {
	t.Helper()
	got, found, err := h.taskStore.GetRun(t.Context(), run.TaskID, run.ID)
	if err != nil || !found || got.Status != want {
		t.Fatalf("run %q status = %q, want %q (found=%v, err=%v)", run.ID, got.Status, want, found, err)
	}
}

func TestRosterRemoval_StopRequiresFreshReviewAndCancelsOnlyThisMembership(t *testing.T) {
	t.Parallel()
	h, c, member, path := newRosterRemovalTest(t)
	running := seedRosterRun(t, h, member, "proj_start", "running", "running")
	paused := seedRosterRun(t, h, member, "proj_start", "paused", "awaiting_approval")
	old, other := member, member
	old.MembershipRevision = "old-revision"
	other.TeammateID = "another-teammate"
	unrelated := []types.TaskRun{
		seedRosterRun(t, h, old, "proj_start", "old", "running"),
		seedRosterRun(t, h, other, "proj_start", "other", "running"),
		seedRosterRun(t, h, member, "another-project", "elsewhere", "running"),
		seedRosterRun(t, h, member, "proj_start", "done", "completed"),
	}

	token := reviewRosterRemoval(t, c, path, "", running, paused)
	queued := seedRosterRun(t, h, member, "proj_start", "new", "queued")
	fresh := reviewRosterRemoval(t, c, path, rosterRemovalBody(t, member, "stop", token), running, paused, queued)
	if fresh == token {
		t.Fatal("review token did not change after a new run joined")
	}
	for _, run := range []types.TaskRun{running, paused, queued} {
		requireRosterRunStatus(t, h, run, run.Status)
	}

	deleted := mustRequestJSON[teammateEnvelope[teammateDeletion]](c, "DELETE", path, rosterRemovalBody(t, member, "stop", fresh))
	if deleted.Object != "project_roster_member.deleted" || !deleted.Data.Deleted || deleted.Data.ID != member.TeammateID {
		t.Fatalf("unexpected stop result: %+v", deleted)
	}
	for _, run := range []types.TaskRun{running, paused, queued} {
		requireRosterRunStatus(t, h, run, "cancelled")
	}
	for _, run := range unrelated {
		requireRosterRunStatus(t, h, run, run.Status)
	}
	if approval, ok, err := h.taskStore.GetApproval(t.Context(), paused.TaskID, "approval_paused"); err != nil || !ok || approval.Status != "cancelled" {
		t.Fatalf("approval after stop = %+v, found=%v err=%v", approval, ok, err)
	}
	if list := mustRequestJSON[teammateEnvelope[[]teammateResponse]](c, "GET", teammatePath, "").Data; len(list) != 1 || list[0].ID != member.TeammateID {
		t.Fatalf("stop changed the teammate directory: %+v", list)
	}
	if list := mustRequestJSON[teammateEnvelope[[]rosterMemberResponse]](c, "GET", removalRoster, "").Data; list == nil || len(list) != 0 {
		t.Fatalf("roster after stop: %+v", list)
	}
}

func TestRosterRemoval_FinishAllowsExistingApprovalButBlocksNewWork(t *testing.T) {
	t.Parallel()
	h, c, member, path := newRosterRemovalTest(t)
	paused := seedRosterRun(t, h, member, "proj_start", "paused", "awaiting_approval")
	failed := seedRosterRun(t, h, member, "proj_start", "failed", "failed")
	token := reviewRosterRemoval(t, c, path, rosterRemovalBody(t, member, "", ""), paused)
	accepted := mustRequestJSONStatus[teammateEnvelope[rosterMemberResponse]](c, 202, "DELETE", path, rosterRemovalBody(t, member, "finish", token))
	if accepted.Object != "project_roster_member" || accepted.Data.RemovalMode != "finish" || accepted.Data.TeammateID != member.TeammateID || accepted.Data.MembershipRevision != member.MembershipRevision {
		t.Fatalf("unexpected deferred removal: %+v", accepted)
	}
	roster := mustRequestJSON[teammateEnvelope[[]rosterMemberResponse]](c, "GET", removalRoster, "")
	if roster.Object != "project_roster" || len(roster.Data) != 1 || roster.Data[0] != accepted.Data {
		t.Fatalf("deferred removal not visible: %+v", roster)
	}
	requireRosterRunStatus(t, h, paused, "awaiting_approval")
	ready := mustRequestJSON[ProjectAssignmentLaunchReadinessEnvelope](c, "GET", strings.TrimSuffix(teammateTestLaunch, "/start")+"/launch-readiness", "").Data
	if len(ready.EligibleTeammates) != 0 {
		t.Fatalf("departing teammate still eligible: %+v", ready.EligibleTeammates)
	}
	requireTeammateConflict(t, c, teammateTestLaunch, teammateLaunchBody(t, member), "Reopen Review & start")
	requireTeammateConflict(t, c, "/hecate/v1/tasks/"+failed.TaskID+"/runs/"+failed.ID+"/retry", `{}`, "Start a new assignment")
	if runs, err := h.taskStore.ListRuns(t.Context(), failed.TaskID); err != nil || len(runs) != 1 {
		t.Fatalf("failed task got another attempt: %+v, err=%v", runs, err)
	}
	approval := mustRequestJSON[TaskApprovalResponse](c, "POST", "/hecate/v1/tasks/"+paused.TaskID+"/approvals/approval_paused/resolve", `{"decision":"approve"}`).Data
	if approval.RunID != paused.ID || approval.Status != "approved" {
		t.Fatalf("unexpected approval: %+v", approval)
	}
	settled := waitForRunStatusWithClient(c, paused.TaskID, paused.ID, "completed", "failed", "cancelled")
	if settled.Data.Status != "completed" {
		t.Fatalf("approved run did not finish: %+v", settled.Data)
	}
	if list := mustRequestJSON[teammateEnvelope[[]rosterMemberResponse]](c, "GET", removalRoster, "").Data; list == nil || len(list) != 0 {
		t.Fatalf("roster after completion: %+v", list)
	}
	if task := mustRequestJSON[TaskResponse](c, "GET", "/hecate/v1/tasks/"+paused.TaskID, "").Data; task.Teammate == nil || *task.Teammate != member {
		t.Fatalf("historical attribution changed: %+v", task.Teammate)
	}
}

func TestRosterRemoval_RejectsMalformedRequestsAndStaleMembership(t *testing.T) {
	t.Parallel()
	h, c, member, path := newRosterRemovalTest(t)
	for _, invalid := range []string{
		`null`, `{}{}`, `{"force":true}`, strings.Repeat(" ", 16<<10) + `{}`,
		`{"expected_membership_revision":null}`, `{"expected_membership_revision":" "}`,
		`{"expected_membership_revision":"a","expected_membership_revision":"b"}`,
		`{"mode":"stop","review_token":"unbound"}`,
		`{"expected_membership_revision":"rev","mode":"finish"}`,
		`{"expected_membership_revision":"rev","review_token":"token"}`,
		rosterRemovalBody(t, member, "unknown", "token"),
	} {
		c.mustRequestStatus(400, "DELETE", path, invalid)
	}
	// If the last run settled while the dialog was open, no cancellation is needed.
	run := seedRosterRun(t, h, member, "proj_start", "last", "running")
	token := reviewRosterRemoval(t, c, path, rosterRemovalBody(t, member, "", ""), run)
	c.mustRequestStatus(200, "POST", "/hecate/v1/tasks/"+run.TaskID+"/runs/"+run.ID+"/cancel", "")
	old := rosterRemovalBody(t, member, "stop", token)
	c.mustRequestStatus(200, "DELETE", path, old)
	rejoined := mustRequestJSON[teammateEnvelope[rosterMemberResponse]](c, "PUT", path, `{"role_id":"role_backend"}`).Data
	if rejoined.MembershipRevision == member.MembershipRevision {
		t.Fatal("rejoining reused the previous revision")
	}
	c.mustRequestStatus(409, "DELETE", path, old)
	c.mustRequestStatus(409, "DELETE", path, rosterRemovalBody(t, member, "", ""))
	if list := mustRequestJSON[teammateEnvelope[[]rosterMemberResponse]](c, "GET", removalRoster, "").Data; len(list) != 1 || list[0] != rejoined {
		t.Fatalf("stale delete changed the new membership: %+v", list)
	}
}
