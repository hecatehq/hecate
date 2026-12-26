package api

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

const activityEndpoint = "/hecate/v1/teammate-activity"

type profileActivityRow struct {
	TeammateID         string `json:"teammate_id"`
	MembershipRevision string `json:"membership_revision"`
	Status             string `json:"status"`
	Goals              []struct {
		SessionID   string    `json:"session_id"`
		GoalID      string    `json:"goal_id"`
		TurnID      string    `json:"turn_id"`
		Status      string    `json:"status"`
		LaunchSteps int       `json:"launch_steps"`
		UpdatedAt   time.Time `json:"updated_at"`
	} `json:"goals"`
}

func readProfileActivity(f goalFixture, projectID string) map[string]profileActivityRow {
	f.t.Helper()
	scope, query := "personal", "?scope=personal"
	if projectID != "" {
		scope, query = "project", "?scope=project&project_id="+projectID
	}
	rec := f.mustRequestStatus(200, "GET", activityEndpoint+query, "")
	var got struct {
		Object    string               `json:"object"`
		Scope     string               `json:"scope"`
		ProjectID string               `json:"project_id"`
		HasMore   *bool                `json:"has_more"`
		Data      []profileActivityRow `json:"data"`
	}
	// The profile feed must not grow a transcript, goal text, task details
	// or a second copy of directory data.
	raw := rec.Body.String()
	d := json.NewDecoder(rec.Body)
	d.DisallowUnknownFields()
	if err := d.Decode(&got); err != nil {
		f.t.Fatal(err)
	}
	if rec.Header().Get("Cache-Control") != "private, no-store" || got.Object != "teammate_activity" ||
		got.Scope != scope || got.ProjectID != projectID || got.HasMore == nil || *got.HasMore || got.Data == nil ||
		strings.Contains(raw, "Private") {
		f.t.Fatalf("unexpected activity envelope: %s", raw)
	}
	rows := make(map[string]profileActivityRow)
	for _, row := range got.Data {
		if row.TeammateID == "" || rows[row.TeammateID].TeammateID != "" || row.Goals == nil ||
			(row.MembershipRevision == "") != (projectID == "") {
			f.t.Fatalf("missing, duplicate or wrong-scope activity: %+v", row)
		}
		rows[row.TeammateID] = row
	}
	return rows
}

func TestTeammateActivity_LiveGoalAndLatestLaunch(t *testing.T) {
	f := newGoalFixture(t, 1, goalProgressCall(t, "continue", "Private progress"),
		goalProgressCall(t, "blocked", "Private question"), goalProgressCall(t, "completed", "Private result"))
	release := sync.OnceFunc(func() { close(f.provider.release) })
	defer release()
	first := f.send(f.payload("start", "Private objective", nil)).Data
	awaitSignal(t, f.provider.started, "background goal")
	running := readProfileActivity(f, f.projectID)[f.lead.TeammateID]
	if running.Status != "running" || running.MembershipRevision != f.lead.MembershipRevision ||
		len(running.Goals) != 1 || running.Goals[0].SessionID != first.ID || running.Goals[0].Status != "running" {
		t.Fatalf("live goal missing from its owner's profile: %+v", running)
	}
	if row := readProfileActivity(f, "")[f.lead.TeammateID]; row.Status != "idle" || len(row.Goals) != 0 {
		t.Fatalf("project activity crossed into the personal directory: %+v", row)
	}
	release()
	check := func(status string, steps int) *ChatGoalItem {
		t.Helper()
		goal := f.wait(status).Goal
		row := readProfileActivity(f, f.projectID)[f.lead.TeammateID]
		if row.Status != status || len(row.Goals) != 1 {
			t.Fatalf("expected one %s checkpoint: %+v", status, row)
		}
		g := row.Goals[0]
		if g.GoalID != first.Goal.ID || g.TurnID != goal.TurnID || g.SessionID != first.ID ||
			g.Status != status || g.LaunchSteps != steps || g.UpdatedAt.IsZero() {
			t.Fatalf("unexpected %s checkpoint: %+v", status, g)
		}
		return goal
	}
	blocked := check("blocked", 2)
	f.send(f.payload("continue", "Private guidance", blocked))
	done := check("review", 1)
	if done.TurnID == blocked.TurnID || done.Steps != 3 || f.provider.CallCount() != 3 {
		t.Fatal("reading activity replayed work or confused launch and lifetime steps")
	}
}

func TestTeammateActivity_ApprovalBelongsToCurrentGoalOwnerNotStarter(t *testing.T) {
	f := newGoalFixture(t, 0, goalProgressCall(t, "completed", "Private result"))
	body := f.payload("start", "Private objective", nil)
	for k, v := range f.target {
		body[k] = v
	}
	f.send(body)
	s := f.wait("awaiting_approval")
	rows := readProfileActivity(f, f.projectID)
	if starter := rows[f.lead.TeammateID]; starter.Status != "idle" || len(starter.Goals) != 0 {
		t.Fatalf("goal attributed to the conversation starter: %+v", starter)
	}
	owner := rows[f.worker.ID]
	if owner.MembershipRevision != f.target["expected_membership_revision"] || owner.Status != "awaiting_approval" ||
		len(owner.Goals) != 1 || owner.Goals[0].Status != "awaiting_approval" || owner.Goals[0].SessionID != s.ID {
		t.Fatalf("missing approval for the actual recipient: %+v", owner)
	}
	path := "/hecate/v1/tasks/" + s.TaskID + "/approvals"
	waiting := mustRequestJSON[TaskApprovalsResponse](f.apiTestClient, "GET", path, "").Data
	if len(waiting) != 1 || waiting[0].Status != "pending" || waiting[0].RunID != s.LatestRunID {
		t.Fatal("profile read changed the approval")
	}
	f.mustRequestStatus(200, "POST", path+"/"+waiting[0].ID+"/resolve", `{"decision":"approve"}`)
	f.wait("review")
	member := "/hecate/v1/projects/" + f.projectID + "/roster/" + f.worker.ID
	f.mustRequestStatus(200, "DELETE", member, "")
	link := mustRequestJSON[teammateEnvelope[rosterMemberResponse]](f.apiTestClient, "PUT", member, "{}").Data
	rejoined := readProfileActivity(f, f.projectID)[f.worker.ID]
	if rejoined.MembershipRevision != link.MembershipRevision || rejoined.MembershipRevision == owner.MembershipRevision ||
		rejoined.Status != "idle" || len(rejoined.Goals) != 0 {
		t.Fatalf("a new membership inherited the prior checkpoint: %+v", rejoined)
	}
}

func TestTeammateActivity_PersonalRunAndExplicitScope(t *testing.T) {
	f := newGoalFixture(t, 1, delegationAnswer("Private reply"))
	for _, query := range []string{"", "?scope=all", "?scope=project", "?scope=project&project_id=",
		"?scope=personal&project_id=" + f.projectID, "?scope=personal&scope=personal",
		"?scope=project&project_id=" + f.projectID + "&project_id=other"} {
		f.mustRequestStatus(400, "GET", activityEndpoint+query, "")
	}
	release := sync.OnceFunc(func() { close(f.provider.release) })
	defer release()
	session := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "POST", teammateChatsPath,
		`{"teammate_id":"personal","provider":"openai","model":"gpt-4o-mini"}`).Data
	sent := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		sent <- performRequest(t, f.handler, "POST", teammateChatsPath+"/"+session.ID+"/messages", `{"content":"Private prompt"}`)
	}()
	awaitSignal(t, f.provider.started, "personal turn")
	if row := readProfileActivity(f, "")["personal"]; row.Status != "running" || len(row.Goals) != 0 {
		t.Fatalf("personal turn: %+v", row)
	}
	if _, found := readProfileActivity(f, f.projectID)["personal"]; found {
		t.Fatal("personal activity appeared on a project roster")
	}
	release()
	if rec := waitForStateMutationRecorder(t, sent, "personal turn"); rec.Code != 200 {
		t.Fatalf("personal turn failed: %d", rec.Code)
	}
	if row := readProfileActivity(f, "")["personal"]; row.Status != "idle" || f.provider.CallCount() != 1 {
		t.Fatalf("completed personal run still active or dispatched again: %+v", row)
	}
}
