package api

import (
	"strings"
	"testing"
)

const supersededAdvice = "Review the archived release checklist"
const unsharedAdvice = "Private signing policy for the lead reviewer"

type pendingLessonShare struct {
	project                       string
	sourcePath, sourceQuery       string
	recipientPath, recipientQuery string
	recipient                     TaskTeammateResponse
	command                       map[string]any
}

func prepareLessonShare(t *testing.T, c apiTestClient) pendingLessonShare {
	t.Helper()
	project := createProjectForWorkTest(t, c.handler).Data.ID
	base := "/hecate/v1/projects/" + project
	source := addAssignmentTeammate(t, c, base, "", "Athena")
	recipient := addAssignmentTeammate(t, c, base, "", "Hermes")
	q := "?scope=project&project_id=" + project + "&expected_membership_revision="
	path := teammatePath + "/" + source.TeammateID + "/memory"
	scope := q + source.MembershipRevision
	book := saveRecallLesson(t, c, path, scope, map[string]any{"action": "add", "expected_revision": "", "text": supersededAdvice})
	id := book.Lessons[0].ID
	book = saveRecallLesson(t, c, path, scope, map[string]any{
		"action": "correct", "lesson_id": id, "expected_revision": book.Revision, "text": recallLesson,
	})
	book = saveRecallLesson(t, c, path, scope, map[string]any{"action": "add", "expected_revision": book.Revision, "text": unsharedAdvice})
	return pendingLessonShare{
		project: project, sourcePath: path, sourceQuery: scope, recipient: recipient,
		recipientPath: teammatePath + "/" + recipient.TeammateID, recipientQuery: q + recipient.MembershipRevision,
		command: map[string]any{
			"action": "share", "expected_revision": book.Revision, "lesson_id": id, "version": 2,
			"recipient_id": recipient.TeammateID, "recipient_membership_revision": recipient.MembershipRevision,
		},
	}
}

func TestTeammateSharing_ChatConsentRetirementAndHandoff(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	s := prepareLessonShare(t, c)
	other := addAssignmentTeammate(t, c, "/hecate/v1/projects/"+s.project, "", "Apollo")
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectTeammateChatBody(t, s.project, s.recipient)).Data
	turns := teammateChatsPath + "/" + session.ID + "/messages"
	recall := func() teammateRecallResponse {
		t.Helper()
		return mustRequestJSON[teammateEnvelope[teammateRecallResponse]](c, "POST", s.recipientPath+"/memory/recall"+s.recipientQuery, recallRouteBody).Data
	}
	preview := mustRequestJSON[teammateEnvelope[teammateMemoryResponse]](c, "POST", s.sourcePath+"/preview"+s.sourceQuery, projectJourneyJSON(t, s.command)).Data
	inbox := s.recipientPath + "/memory" + s.recipientQuery
	unconfirmed := mustRequestJSON[teammateEnvelope[teammateMemoryResponse]](c, "GET", inbox, "").Data
	if before := recall(); len(unconfirmed.Received) != 0 || before.ReviewToken != "" || len(before.Lessons) != 0 || provider.CallCount() != 0 {
		t.Fatal("an unconfirmed share reached the recipient or provider")
	}
	s.command["preview_digest"] = preview.PreviewDigest
	book := mustRequestJSON[teammateEnvelope[teammateMemoryResponse]](c, "POST", s.sourcePath+"/confirm"+s.sourceQuery, projectJourneyJSON(t, s.command)).Data
	if len(book.Shares) != 1 || book.Shares[0].ID == "" || book.Shares[0].ID == book.Shares[0].LessonID {
		t.Fatal("expected an opaque share distinct from the private lesson")
	}
	grant := book.Shares[0]
	received := c.mustRequestStatus(200, "GET", inbox, "").Body.String()
	if !strings.Contains(received, recallLesson) || strings.Contains(received, supersededAdvice) || strings.Contains(received, unsharedAdvice) || strings.Contains(received, grant.LessonID) {
		t.Fatal("the recipient's notebook must expose only the approved version, not its source notebook")
	}
	review := recall()
	want := teammateRecallLessonResponse{ID: grant.ID, Scope: "shared", Version: 2, Selected: true, Reason: "shared", Text: recallLesson}
	if review.ReviewToken == "" || len(review.Lessons) != 1 || review.Lessons[0] != want || provider.CallCount() != 0 {
		t.Fatal("recipient should review only the shared version without calling the provider")
	}
	before := mustRequestJSON[ChatSessionResponse](c, "POST", turns, projectTeammateTurnBody(t, s.recipient, "ordinary question", "ordinary")).Data
	ordinary := projectJourneyJSON(t, provider.LastRequest())
	if before.Status != "completed" || provider.CallCount() != 1 || strings.Contains(ordinary, recallLesson) ||
		strings.Contains(ordinary, supersededAdvice) || strings.Contains(ordinary, unsharedAdvice) {
		t.Fatal("sharing and preview alone must not disclose a lesson to a model")
	}
	send := func(member TaskTeammateResponse, key, value string) string {
		t.Helper()
		return projectJourneyJSON(t, map[string]string{
			"content": "private question", "teammate_id": member.TeammateID, "expected_membership_revision": member.MembershipRevision, key: value,
		})
	}
	requireRecallConflict(t, c, turns, send(other, "teammate_recall_token", review.ReviewToken))
	provider.response.Choices[0].Message.Content = "private answer"
	body := send(s.recipient, "teammate_recall_token", review.ReviewToken)
	sent := mustRequestJSON[ChatSessionResponse](c, "POST", turns, body).Data
	req := provider.LastRequest()
	wire := projectJourneyJSON(t, req.Messages)
	if sent.Status != "completed" || sent.TaskID == before.TaskID || provider.CallCount() != 2 || strings.Count(wire, recallLesson) != 1 ||
		strings.Contains(wire, supersededAdvice) || strings.Contains(wire, unsharedAdvice) || strings.Contains(wire, "ordinary question") ||
		strings.Contains(wire, grant.ID) || strings.Contains(wire, grant.LessonID) || strings.Contains(wire, review.ReviewToken) {
		t.Fatal("review must send exactly the approved version in a clean task")
	}
	for _, m := range req.Messages {
		if strings.Contains(m.Content, recallLesson) && m.Role != "user" {
			t.Fatal("shared advice elevated to instructions")
		}
	}
	ctx := "/hecate/v1/tasks/" + sent.TaskID + "/runs/" + sent.LatestRunID + "/context"
	receipt := c.mustRequestStatus(200, "GET", ctx, "").Body.String()
	if !strings.Contains(receipt, grant.ID) || !strings.Contains(receipt, `"scope":"shared"`) || !strings.Contains(receipt, `"status":"sent"`) ||
		strings.Contains(receipt, recallLesson) || strings.Contains(receipt, grant.LessonID) || strings.Contains(receipt, review.ReviewToken) {
		t.Fatal("expected a body-free delivery receipt keyed by share ID")
	}
	saveRecallLesson(t, c, s.sourcePath, s.sourceQuery, map[string]any{
		"action": "retire", "expected_revision": book.Revision, "share_id": grant.ID,
	})
	requireRecallConflict(t, c, turns, send(s.recipient, "expected_recall_task_id", sent.TaskID))
	requireRecallConflict(t, c, turns, body)
	if after := recall(); after.ReviewToken != "" || len(after.Lessons) != 0 || provider.CallCount() != 2 {
		t.Fatal("retirement did not invalidate the outstanding review and ongoing task")
	}
	provider.response.Choices[0].Message.Content = "new answer"
	next := mustRequestJSON[ChatSessionResponse](c, "POST", turns, projectTeammateTurnBody(t, other, "new topic", "handoff")).Data
	wire = projectJourneyJSON(t, provider.LastRequest().Messages)
	if next.Status != "completed" || next.TaskID == sent.TaskID || strings.Contains(wire, recallLesson) ||
		strings.Contains(wire, "private question") || strings.Contains(wire, "private answer") {
		t.Fatal("handoff disclosed a private exchange")
	}
}

func TestTeammateSharing_ExcludesReceivedAdviceFromBenchmarks(t *testing.T) {
	c, provider := newBenchmarkClient(t)
	s := prepareLessonShare(t, c)
	saveRecallLesson(t, c, s.sourcePath, s.sourceQuery, s.command)
	// Arm order alternates by case. A single case leaves the with-memory request in LastRequest.
	const comparison = `{"provider":"lab","model":"small","cases":[{"question":"Main repo?","expected":"Bun"}]}`
	path := s.recipientPath + "/benchmark/"
	preview := func() teammateRecallResponse {
		t.Helper()
		return mustRequestJSON[teammateEnvelope[teammateRecallResponse]](c, "POST", path+"preview"+s.recipientQuery, comparison).Data
	}
	if sharedOnly := preview(); len(sharedOnly.Lessons) != 0 || sharedOnly.ReviewToken != "" {
		t.Fatal("a received lesson alone must not authorize a benchmark")
	}
	const own = "Recipient's own advice"
	saveRecallLesson(t, c, s.recipientPath+"/memory", s.recipientQuery, map[string]any{"action": "add", "expected_revision": "", "text": own})
	review := preview()
	if len(review.Lessons) != 1 || review.Lessons[0].Text != own || review.ReviewToken == "" {
		t.Fatal("expected only the recipient's own project lesson")
	}
	c.mustRequestStatus(200, "POST", path+"run"+s.recipientQuery, benchmarkRunBody(comparison, review.ReviewToken))
	wire := projectJourneyJSON(t, provider.LastRequest().Messages)
	if provider.CallCount() != 2 || !strings.Contains(wire, own) || strings.Contains(wire, recallLesson) {
		t.Fatal("benchmark comparison must use the recipient's own advice only")
	}
}
