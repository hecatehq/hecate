package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/projectwork"
	"github.com/hecatehq/hecate/pkg/types"
)

func requireTeammateConflict(t *testing.T, c apiTestClient, path, body, guidance string) {
	t.Helper()
	got := mustRequestJSONStatus[struct {
		Error struct {
			UserMessage    string `json:"user_message"`
			OperatorAction string `json:"operator_action"`
		} `json:"error"`
	}](c, http.StatusConflict, "POST", path, body).Error
	if !strings.Contains(got.UserMessage, guidance) || !strings.Contains(got.OperatorAction, "roster") {
		t.Fatalf("missing teammate conflict guidance: %+v", got)
	}
}

func addAssignmentTeammate(t *testing.T, c apiTestClient, projectPath, role, name string) TaskTeammateResponse {
	t.Helper()
	member := mustRequestJSONStatus[teammateEnvelope[teammateResponse]](c, 201, "POST", teammatePath, projectJourneyJSON(t, map[string]string{
		"name": name, "description": "Private teammate notes",
	})).Data
	link := mustRequestJSON[teammateEnvelope[rosterMemberResponse]](c, "PUT", projectPath+"/roster/"+member.ID, projectJourneyJSON(t, map[string]string{"role_id": role})).Data
	if link.MembershipRevision == "" {
		t.Fatal("roster did not return a membership revision")
	}
	return TaskTeammateResponse{TeammateID: member.ID, Name: name, RoleID: role, MembershipRevision: link.MembershipRevision}
}

func teammateLaunchBody(t *testing.T, member TaskTeammateResponse) string {
	t.Helper()
	return projectJourneyJSON(t, map[string]string{
		"teammate_id": member.TeammateID, "expected_membership_revision": member.MembershipRevision,
	})
}

func TestProjectWorkAPI_AssignmentTeammateSurvivesRenameAndRetry(t *testing.T) {
	t.Parallel()
	h, server := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)
	c := newAPITestClient(t, server)
	project := mustRequestJSONStatus[ProjectResponse](c, 201, "POST", "/hecate/v1/projects", projectJourneyJSON(t, map[string]any{
		"name": "Reviews", "default_provider": "ollama", "default_model": "qwen2.5-coder",
		"roots": []map[string]any{{"id": "root", "path": t.TempDir(), "kind": "git", "active": true}},
	})).Data
	path := "/hecate/v1/projects/" + project.ID
	assignments := path + "/work-items/work_review/assignments"
	c.mustRequestStatus(201, "POST", path+"/roles", `{"id":"reviewer","name":"Reviewer","default_driver_kind":"hecate_task"}`)
	c.mustRequestStatus(201, "POST", path+"/work-items", `{"id":"work_review","title":"Review","status":"ready","owner_role_id":"reviewer","root_id":"root"}`)
	c.mustRequestStatus(201, "POST", assignments, `{"id":"review","role_id":"reviewer","root_id":"root","driver_kind":"hecate_task"}`)
	athena := addAssignmentTeammate(t, c, path, "reviewer", "Athena")
	apollo := addAssignmentTeammate(t, c, path, "reviewer", "Apollo")
	addAssignmentTeammate(t, c, path, "", "Hermes")

	ready := mustRequestJSON[ProjectAssignmentLaunchReadinessEnvelope](c, "GET", assignments+"/review/launch-readiness", "").Data
	if got := ready.EligibleTeammates; len(got) != 2 || !slices.Contains(got, athena) || !slices.Contains(got, apollo) {
		t.Fatalf("eligible teammates = %+v, want both reviewers only", got)
	}
	started := mustRequestJSON[ProjectWorkAssignmentEnvelope](c, "POST", assignments+"/review/start", teammateLaunchBody(t, athena)).Data
	if started.ReadBackend != "cairnline" || started.Teammate == nil || *started.Teammate != athena {
		t.Fatalf("started assignment = %+v, want Athena on the Cairnline assignment", started)
	}
	portable := getMirroredCairnlineAssignmentForTest(t, h, project.ID, started.ID)
	if portable.ClaimedBy != "hecate" {
		t.Fatalf("portable claimant = %q, want hecate", portable.ClaimedBy)
	}
	ref := assignmentExecutionRefForTest(t, started)
	taskPath := "/hecate/v1/tasks/" + ref.TaskID
	waitForRunStatus(t, server, ref.TaskID, ref.RunID, "failed", "completed")
	c.mustRequestStatus(200, "PUT", teammatePath+"/"+athena.TeammateID, `{"name":"Renamed"}`)
	retry := mustRequestJSON[TaskRunResponse](c, "POST", taskPath+"/runs/"+ref.RunID+"/retry", `{}`).Data
	waitForRunStatus(t, server, ref.TaskID, retry.ID, "failed", "completed")
	history := mustRequestJSON[teammateEnvelope[teammateOutcomesResponse]](c, "GET",
		teammatePath+"/"+athena.TeammateID+"/outcomes?scope=project&project_id="+project.ID+"&expected_membership_revision="+athena.MembershipRevision, "").Data
	if len(history.Outcomes) != 1 || history.Outcomes[0].Kind != "assignment" || history.Outcomes[0].RunID != ref.RunID || history.Outcomes[0].Reattempts != 1 {
		t.Fatalf("expected one assignment outcome with a retry: %+v", history)
	}
	task := mustRequestJSON[TaskResponse](c, "GET", taskPath, "").Data
	if retry.ID == ref.RunID || task.LatestRunID != retry.ID || task.Teammate == nil || *task.Teammate != athena {
		t.Fatalf("retried task run %q, teammate = %+v, want original reviewer", task.LatestRunID, task.Teammate)
	}
	coordination := projectJourneyJSON(t, portable)
	for _, private := range []string{athena.Name, athena.TeammateID, athena.MembershipRevision, "Private teammate notes"} {
		if strings.Contains(task.Prompt+task.SystemPrompt, private) || strings.Contains(coordination, private) {
			t.Fatalf("teammate data %q leaked into the prompt or portable assignment", private)
		}
	}
	list := mustRequestJSON[ProjectWorkAssignmentsResponse](c, "GET", assignments, "").Data
	if len(list) != 1 || list[0].Teammate == nil || *list[0].Teammate != athena {
		t.Fatalf("assignment projection after rename = %+v, want launch snapshot", list)
	}
	c.mustRequestStatus(200, "DELETE", path+"/roster/"+athena.TeammateID, "")
	requireTeammateConflict(t, c, taskPath+"/runs/"+retry.ID+"/retry", `{}`, "Start a new assignment")
	if runs := mustRequestJSON[TaskRunsResponse](c, "GET", taskPath+"/runs", "").Data; len(runs) != 2 {
		t.Fatalf("run count = %d, want no retry after roster removal", len(runs))
	}
}

const teammateTestProject = "/hecate/v1/projects/proj_start"
const teammateTestLaunch = teammateTestProject + "/work-items/work_start/assignments/asgn_start/start"

func TestProjectWorkAPI_AssignmentTeammateRejectsStaleOrInvalidSelection(t *testing.T) {
	t.Parallel()
	h, server := newProjectWorkTestServer()
	seedProjectWorkAssignmentStartTest(t, h, projectWorkAssignmentStartSeed{Workspace: t.TempDir(), Driver: projectwork.AssignmentDriverHecateTask})
	c := newAPITestClient(t, server)
	athena := addAssignmentTeammate(t, c, teammateTestProject, "role_backend", "Athena")
	for _, invalid := range []string{
		`{"teammate_id":"` + athena.TeammateID + `"}`, `{"expected_membership_revision":"stale"}`,
		`{"teammate_id":"","expected_membership_revision":""}`,
		`{"teammate_id":"a","teammate_id":"b","expected_membership_revision":"rev"}`,
		`{"teammate_id":"a","expected_membership_revision":"one","expected_membership_revision":"two"}`,
		`{"teammate_id":null,"expected_membership_revision":null}`, `{"teammate":"Athena"}`,
		`null`, `{}{}`,
	} {
		c.mustRequestStatus(400, "POST", teammateTestLaunch, invalid)
	}

	link := teammateTestProject + "/roster/" + athena.TeammateID
	stale := teammateLaunchBody(t, athena)
	c.mustRequestStatus(200, "DELETE", link, "")
	requireTeammateConflict(t, c, teammateTestLaunch, stale, "Reopen Review & start")
	c.mustRequestStatus(200, "PUT", link, `{"role_id":"role_backend"}`)
	c.mustRequestStatus(409, "POST", teammateTestLaunch, stale)
	c.mustRequestStatus(201, "POST", teammateTestProject+"/roles", `{"id":"other","name":"Other"}`)
	wrongRole := addAssignmentTeammate(t, c, teammateTestProject, "other", "Apollo")
	c.mustRequestStatus(409, "POST", teammateTestLaunch, teammateLaunchBody(t, wrongRole))
	other := mustRequestJSONStatus[ProjectResponse](c, 201, "POST", "/hecate/v1/projects", `{"name":"Other project"}`).Data
	otherPath := "/hecate/v1/projects/" + other.ID
	c.mustRequestStatus(201, "POST", otherPath+"/roles", `{"id":"role_backend","name":"Backend"}`)
	// Even the same teammate and role cannot reuse a revision from another project.
	otherLink := mustRequestJSON[teammateEnvelope[rosterMemberResponse]](c, "PUT", otherPath+"/roster/"+athena.TeammateID, `{"role_id":"role_backend"}`).Data
	athena.MembershipRevision = otherLink.MembershipRevision
	c.mustRequestStatus(409, "POST", teammateTestLaunch, teammateLaunchBody(t, athena))
	if tasks, err := h.taskStore.ListTasks(t.Context(), taskstateFilterAll()); err != nil || len(tasks) != 0 {
		t.Fatalf("invalid selections created tasks: %+v, err=%v", tasks, err)
	}
	// No failed selection may leave a claim that blocks an ordinary, unnamed launch.
	started := mustRequestJSON[ProjectWorkAssignmentEnvelope](c, "POST", teammateTestLaunch, `{}`).Data
	if started.Teammate != nil {
		t.Fatalf("unnamed assignment inferred teammate: %+v", started.Teammate)
	}
}

func TestProjectWorkAPI_AssignmentTeammateRevokedAtFirstAdmission(t *testing.T) {
	t.Parallel()
	h, server := newProjectWorkTestServer()
	seedProjectWorkAssignmentStartTest(t, h, projectWorkAssignmentStartSeed{Workspace: t.TempDir(), Driver: projectwork.AssignmentDriverHecateTask})
	c := newAPITestClient(t, server)
	member := addAssignmentTeammate(t, c, teammateTestProject, "role_backend", "Athena")
	h.taskRunOriginGate().SetTeammateValidator(func(ctx context.Context, task types.Task, runID string) error {
		lock := h.projectMutationGate.rosterLock(task.ProjectID)
		if lock.TryLock() {
			lock.Unlock()
			t.Fatal("local roster writer could interrupt initial admission")
		}
		// A second runtime may still update shared storage independently.
		if err := h.projectRuntime.DeleteRosterMember(ctx, task.ProjectID, task.Teammate.TeammateID); err != nil {
			t.Fatal(err)
		}
		err := h.validateTaskTeammate(ctx, task, runID)
		if !lock.TryLock() {
			t.Fatal("membership check did not release the roster")
		}
		lock.Unlock()
		return err
	})
	requireTeammateConflict(t, c, teammateTestLaunch, teammateLaunchBody(t, member), "task was created")
	list := mustRequestJSON[ProjectWorkAssignmentsResponse](c, "GET", strings.TrimSuffix(teammateTestLaunch, "/asgn_start/start"), "").Data
	if len(list) != 1 || list[0].Status != "failed" {
		t.Fatalf("assignment after denied admission: %+v", list)
	}
	ref := assignmentExecutionRefForTest(t, list[0])
	if ref.Status != "failed" || ref.TaskID == "" || ref.RunID != "" {
		t.Fatalf("execution after denied admission: %+v", ref)
	}
}

func TestProjectWorkAPI_AssignmentTeammateRejectsOtherDrivers(t *testing.T) {
	t.Parallel()
	for _, driver := range []string{projectwork.AssignmentDriverExternalAgent, projectwork.AssignmentDriverManual} {
		t.Run(driver, func(t *testing.T) {
			h, server := newProjectWorkTestServer()
			seedProjectWorkAssignmentStartTest(t, h, projectWorkAssignmentStartSeed{Workspace: t.TempDir(), Driver: driver})
			c := newAPITestClient(t, server)
			member := addAssignmentTeammate(t, c, teammateTestProject, "role_backend", "Athena")
			c.mustRequestStatus(400, "POST", teammateTestLaunch, teammateLaunchBody(t, member))
		})
	}
}

func TestProjectWorkAPI_AssignmentTeammateConcurrentStartsKeepWinner(t *testing.T) {
	t.Parallel()
	h, server := newProjectWorkTestServer()
	seedProjectWorkAssignmentStartTest(t, h, projectWorkAssignmentStartSeed{Workspace: t.TempDir(), Driver: projectwork.AssignmentDriverHecateTask})
	c := newAPITestClient(t, server)
	members := []TaskTeammateResponse{
		addAssignmentTeammate(t, c, teammateTestProject, "role_backend", "Athena"),
		addAssignmentTeammate(t, c, teammateTestProject, "role_backend", "Apollo"),
	}
	start := make(chan struct{})
	type result struct {
		member TaskTeammateResponse
		status int
	}
	results := make(chan result, len(members))
	for _, member := range members {
		req := httptest.NewRequest(http.MethodPost, teammateTestLaunch, strings.NewReader(teammateLaunchBody(t, member)))
		go func() {
			<-start
			rec := httptest.NewRecorder()
			server.ServeHTTP(rec, req)
			results <- result{member, rec.Code}
		}()
	}
	close(start)
	winner, loser := <-results, <-results
	if loser.status == 200 {
		winner, loser = loser, winner
	}
	if winner.status != 200 || loser.status != 409 {
		t.Fatalf("concurrent launch statuses = %d, %d", winner.status, loser.status)
	}
	tasks := mustRequestJSON[TasksResponse](c, "GET", "/hecate/v1/tasks", "").Data
	if len(tasks) != 1 || tasks[0].Teammate == nil || *tasks[0].Teammate != winner.member {
		t.Fatalf("tasks = %+v, want one task for %+v", tasks, winner.member)
	}
}
