package api

import (
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func goalAcceptanceBody(t *testing.T, goal *ChatGoalItem) string {
	t.Helper()
	return projectJourneyJSON(t, map[string]string{"goal_id": goal.ID, "expected_turn_id": goal.TurnID})
}

type goalReviewRow struct {
	GoalID    string    `json:"goal_id"`
	TurnID    string    `json:"turn_id"`
	MessageID string    `json:"message_id"`
	Action    string    `json:"action"`
	CreatedAt time.Time `json:"created_at"`
}

type goalReviewEnvelope struct {
	Data struct {
		Reviews []goalReviewRow `json:"goal_reviews"`
	} `json:"data"`
}

func TestTeammateGoal_ReviewDecisionsFollowTheExactLaunch(t *testing.T) {
	f := newGoalFixture(t, 0,
		goalProgressCall(t, "continue", "Private preparation."),
		goalProgressCall(t, "completed", "Private draft."),
		goalProgressCall(t, "completed", "Private revision."),
		goalProgressCall(t, "blocked", "Another question."),
	)
	path := f.path + "/goal/accept"
	f.send(f.payload("start", "Prepare release notes.", nil))
	first := f.wait("review")
	changes := f.payload("revise", "Include migration steps.", first.Goal)
	f.send(changes)
	revised := f.wait("review")
	if revised.Goal.ID != first.Goal.ID || revised.Goal.TurnID == first.Goal.TurnID ||
		!strings.Contains(projectJourneyJSON(t, f.provider.LastRequest().Messages), "Include migration steps.") {
		t.Fatal("requesting changes did not continue the original goal with the operator's feedback")
	}
	replay := mustRequestJSON[goalReviewEnvelope](f.apiTestClient, "POST", f.path+"/messages", projectJourneyJSON(t, changes))
	if len(replay.Data.Reviews) != 1 || replay.Data.Reviews[0].Action != "changes_requested" || f.provider.CallCount() != 3 {
		t.Fatal("replaying the request for changes should return one decision without redispatch")
	}
	f.mustRequestStatus(409, "POST", path, goalAcceptanceBody(t, first.Goal))
	wrong := *revised.Goal
	wrong.ID = revised.Goal.TurnID
	f.mustRequestStatus(409, "POST", path, goalAcceptanceBody(t, &wrong))
	inbox := func() []teammateInboxItem {
		return mustRequestJSON[teammateInboxResponse](f.apiTestClient, "GET", "/hecate/v1/teammate-inbox", "").Data
	}
	if items := inbox(); len(items) != 1 || items[0].TurnID != revised.Goal.TurnID || items[0].Status != "review" {
		t.Fatal("stale acceptance cleared the current review")
	}

	body := goalAcceptanceBody(t, revised.Goal)
	rec := f.mustRequest("POST", path, body)
	result := decodeRecorder[ChatSessionResponse](t, rec)
	s := result.Data
	if result.Object != "chat_session" || s.ID != first.ID || s.Goal == nil || s.Goal.Status != "accepted" ||
		s.Goal.Report != revised.Goal.Report || s.TurnsUsed != revised.TurnsUsed || s.TaskID != revised.TaskID ||
		s.LatestRunID != revised.LatestRunID || s.Workspace != revised.Workspace || len(s.Messages) != len(revised.Messages) {
		t.Fatal("acceptance must preserve the reviewed report and work without adding a turn")
	}
	history := decodeRecorder[goalReviewEnvelope](t, rec).Data.Reviews
	if len(history) != 2 || history[0].Action != "changes_requested" || history[1].Action != "accepted" {
		t.Fatalf("unexpected review history: %+v", history)
	}
	for i, launch := range []ChatSessionItem{first, revised} {
		row := history[i]
		if row.GoalID != launch.Goal.ID || row.TurnID != launch.Goal.TurnID || row.CreatedAt.IsZero() ||
			row.MessageID != launch.Messages[len(launch.Messages)-1].ID {
			t.Fatalf("decision %d does not reference its final reviewed answer: %+v", i, row)
		}
	}
	if got := mustRequestJSON[goalReviewEnvelope](f.apiTestClient, "POST", path, body); !slices.Equal(got.Data.Reviews, history) {
		t.Fatal("retrying acceptance rewrote review history")
	}
	f.mustRequestStatus(409, "POST", f.path+"/messages", projectJourneyJSON(t, f.payload("late", "Try again.", revised.Goal)))
	f.wait("accepted")
	if row := readProfileActivity(f, f.projectID)[f.lead.TeammateID]; row.Status != "idle" || len(row.Goals) != 0 ||
		len(inbox()) != 0 || f.provider.CallCount() != 3 {
		t.Fatal("closed goal still needs attention or started work")
	}

	next := f.payload("new", "Review dependencies.", revised.Goal)
	next["goal"].(map[string]string)["action"] = "start"
	f.send(next)
	f.wait("blocked")
	f.mustRequestStatus(409, "POST", path, body)
	if got := mustRequestJSON[goalReviewEnvelope](f.apiTestClient, "GET", f.path, ""); !slices.Equal(got.Data.Reviews, history) {
		t.Fatal("replacement lost past decisions or incorrectly treated the new goal as a review")
	}
}

func TestTeammateGoal_AcceptanceRequiresAnUnambiguousReview(t *testing.T) {
	f := newGoalFixture(t, 0, goalProgressCall(t, "completed", "Ready."))
	f.send(f.payload("start", "Check manifest.", nil))
	g := f.wait("review").Goal
	valid := goalAcceptanceBody(t, g)
	for _, invalid := range []string{
		"{}", valid + "{}",
		strings.Replace(valid, `"goal_id":`, `"goal_id":"old","goal_id":`, 1),
		strings.Replace(valid, `"goal_id":`, `"Goal_ID":`, 1),
		strings.Replace(valid, `"goal_id":`, `"content":"Start work","goal_id":`, 1),
		projectJourneyJSON(t, map[string]string{"goal_id": g.ID}),
		projectJourneyJSON(t, map[string]string{"expected_turn_id": g.TurnID}),
	} {
		f.mustRequestStatus(400, "POST", f.path+"/goal/accept", invalid)
	}
	f.wait("review")
	if f.provider.CallCount() != 1 {
		t.Fatal("invalid review dispatched work")
	}
}

func TestTeammateGoal_AcceptanceCannotResolveAnApproval(t *testing.T) {
	f := newGoalFixture(t, 0, goalProgressCall(t, "blocked", "Need input."))
	body := f.payload("start", "Check the release.", nil)
	for k, v := range f.target {
		body[k] = v
	}
	f.send(body)
	s := f.wait("awaiting_approval")
	path := f.path + "/goal/accept"
	accept := goalAcceptanceBody(t, s.Goal)
	f.mustRequestStatus(409, "POST", path, accept)
	approvals := "/hecate/v1/tasks/" + s.TaskID + "/approvals"
	waiting := mustRequestJSON[TaskApprovalsResponse](f.apiTestClient, "GET", approvals, "").Data
	if len(waiting) != 1 || waiting[0].RunID != s.LatestRunID || waiting[0].Status != "pending" {
		t.Fatal("goal acceptance changed the pending approval")
	}
	f.mustRequestStatus(200, "POST", approvals+"/"+waiting[0].ID+"/resolve", `{"decision":"approve"}`)
	f.wait("blocked")
	f.mustRequestStatus(409, "POST", path, accept)
	f.wait("blocked")
}

func TestTeammateGoal_CannotAcceptDuringAnotherTurn(t *testing.T) {
	f := newGoalFixture(t, 2, goalProgressCall(t, "completed", "Ready."), delegationAnswer("Unrelated answer."))
	release := sync.OnceFunc(func() { close(f.provider.release) })
	defer release()
	f.send(f.payload("start", "Check manifest.", nil))
	ready := f.wait("review")
	body := projectTeammateTurnBody(t, f.lead, "Check something else.", "ordinary")
	sent := make(chan *httptest.ResponseRecorder, 1)
	go func() { sent <- performRequest(t, f.handler, "POST", f.path+"/messages", body) }()
	awaitSignal(t, f.provider.started, "ordinary turn")
	path, accept := f.path+"/goal/accept", goalAcceptanceBody(t, ready.Goal)
	f.mustRequestStatus(409, "POST", path, accept)
	release()
	if rec := waitForStateMutationRecorder(t, sent, "ordinary turn"); rec.Code != 200 {
		t.Fatalf("ordinary turn failed: %d", rec.Code)
	}
	f.wait("review")
	history := mustRequestJSON[goalReviewEnvelope](f.apiTestClient, "POST", path, accept).Data.Reviews
	if len(history) != 1 || history[0].MessageID != ready.Messages[len(ready.Messages)-1].ID || f.provider.CallCount() != 2 {
		t.Fatal("review must identify the goal answer, not the most recent assistant message")
	}
}
