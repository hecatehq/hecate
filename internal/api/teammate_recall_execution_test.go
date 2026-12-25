package api

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/internal/projects"
	"github.com/hecatehq/hecate/internal/providers"
	"github.com/hecatehq/hecate/internal/storage"
)

const recallLesson = "Verify signed release manifests before publishing"
const recallRouteBody = `{"provider":"openai","model":"gpt-4o-mini"}`

func saveRecallLesson(t *testing.T, c apiTestClient, path, query string, cmd map[string]any) teammateMemoryResponse {
	t.Helper()
	preview := mustRequestJSON[teammateEnvelope[teammateMemoryResponse]](c, "POST", path+"/preview"+query, projectJourneyJSON(t, cmd)).Data
	cmd["preview_digest"] = preview.PreviewDigest
	return mustRequestJSON[teammateEnvelope[teammateMemoryResponse]](c, "POST", path+"/confirm"+query, projectJourneyJSON(t, cmd)).Data
}

func reviewRecallLesson(t *testing.T, c apiTestClient, path, query string) string {
	t.Helper()
	token := mustRequestJSON[teammateEnvelope[teammateRecallResponse]](c, "POST", path+"/recall"+query, recallRouteBody).Data.ReviewToken
	if token == "" {
		t.Fatal("expected a reviewed lesson")
	}
	return token
}

func requireRecallConflict(t *testing.T, c apiTestClient, path, body string) {
	t.Helper()
	if resp := c.mustRequestStatus(409, "POST", path, body); !strings.Contains(resp.Body.String(), "teammate.recall_stale") {
		t.Fatalf("expected fresh start guidance, got %s", resp.Body.String())
	}
}

func TestTeammateRecallChatConsentAndFreshStart(t *testing.T) {
	c, p := newTeammateChatClient(t)
	member, session := createNamedTeammateChat(t, c)
	notebook := teammatePath + "/" + member.ID + "/memory"
	base := teammateChatsPath + "/" + session.ID
	turns := base + "/messages"
	const q = "?scope=personal"
	saved := saveRecallLesson(t, c, notebook, q, map[string]any{"action": "add", "expected_revision": "", "text": recallLesson})
	token := reviewRecallLesson(t, c, notebook, q)
	for _, key := range []string{`"teammate_recall_token":""`, `"teammate_recall_token":null`, `"start_fresh":true,"start_fresh":false`, `"Start_Fresh":true`} {
		c.mustRequestStatus(400, "POST", turns, `{"content":"invalid",`+key+`}`)
	}
	requireRecallConflict(t, c, turns, `{"content":"invalid","teammate_recall_token":"other"}`)
	before := mustRequestJSON[ChatSessionResponse](c, "POST", turns, `{"content":"ordinary question"}`).Data
	if p.CallCount() != 1 || strings.Contains(projectJourneyJSON(t, p.LastRequest()), recallLesson) {
		t.Fatal("review alone must not disclose a lesson")
	}
	payload := projectJourneyJSON(t, map[string]string{"content": "review release", "teammate_recall_token": token})
	sent := mustRequestJSON[ChatSessionResponse](c, "POST", turns, payload).Data
	if sent.Status != "completed" || sent.TaskID == before.TaskID || sent.Workspace != before.Workspace || len(sent.Messages) != 4 {
		t.Fatalf("review did not start a clean task: %s (%s)", sent.Status, sent.Messages[len(sent.Messages)-1].Error)
	}
	req := p.LastRequest()
	matches := 0
	for _, m := range req.Messages {
		if strings.Contains(m.Content, recallLesson) {
			matches++
			if m.Role != "user" {
				t.Fatal("private guidance elevated to instructions")
			}
		}
		if strings.Contains(m.Content, "ordinary question") {
			t.Fatal("old prompt reached new task")
		}
	}
	if matches != 1 || len(req.Tools) == 0 {
		t.Fatal("expected one advisory on the actual tools-enabled request")
	}

	taskPath := "/hecate/v1/tasks/" + sent.TaskID
	runPath := taskPath + "/runs/" + sent.LatestRunID
	for _, url := range []string{base, taskPath, runPath, runPath + "/context", turns + "/" + sent.Messages[3].ID + "/context"} {
		got := c.mustRequestStatus(200, "GET", url, "").Body.String()
		if strings.Contains(got, recallLesson) || strings.Contains(got, token) {
			t.Fatalf("private content in %s", url)
		}
		if strings.HasSuffix(url, "/context") && (!strings.Contains(got, `"status":"sent"`) || !strings.Contains(got, saved.Lessons[0].ID)) {
			t.Fatalf("missing delivery receipt in %s", url)
		}
	}
	requireRecallConflict(t, c, turns, `{"content":"old queue","client_request_id":"pre-review"}`)
	requireRecallConflict(t, c, turns, `{"content":"stale tab","expected_recall_task_id":"old"}`)
	follow := mustRequestJSON[ChatSessionResponse](c, "POST", turns, projectJourneyJSON(t, map[string]string{"content": "follow up", "expected_recall_task_id": sent.TaskID})).Data
	if follow.TaskID != sent.TaskID || strings.Count(projectJourneyJSON(t, p.LastRequest().Messages), recallLesson) != 1 {
		t.Fatal("continuation lost or duplicated the advisory")
	}
	saveRecallLesson(t, c, notebook, q, map[string]any{"action": "correct", "expected_revision": saved.Revision, "lesson_id": saved.Lessons[0].ID, "text": "Changed advice"})
	requireRecallConflict(t, c, turns, projectJourneyJSON(t, map[string]string{"content": "keep draft", "client_request_id": "stale", "expected_recall_task_id": sent.TaskID}))
	requireRecallConflict(t, c, turns, payload)
	if p.CallCount() != 3 {
		t.Fatal("stale grant reached provider")
	}
	fresh := mustRequestJSON[ChatSessionResponse](c, "POST", turns, `{"content":"keep draft","start_fresh":true,"client_request_id":"stale"}`).Data
	if fresh.Status != "completed" || fresh.TaskID == sent.TaskID || fresh.Workspace != sent.Workspace || len(fresh.Messages) != 8 {
		t.Fatal("fresh start did not preserve files and transcript without stale duplicates")
	}
	for _, old := range []string{recallLesson, "Changed advice", "review release", "follow up"} {
		if strings.Contains(projectJourneyJSON(t, p.LastRequest().Messages), old) {
			t.Fatalf("fresh start replayed %s", old)
		}
	}
	c.mustRequestStatus(200, "GET", taskPath, "")
}

func TestTeammateRecallProjectHandoff(t *testing.T) {
	_, p := newTeammateChatClient(t)
	db, err := storage.NewSQLiteClient(t.Context(), storage.SQLiteConfig{
		Path: filepath.Join(t.TempDir(), "history.db"), TablePrefix: "recall",
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	store, err := chat.NewSQLiteStore(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	h := newTestAPIHandlerWithSettings(quietLogger(), []providers.Provider{p}, config.Config{}, nil)
	h.SetAgentChatStore(store)
	c := newAPITestClient(t, NewServer(quietLogger(), h))
	id := createProjectForWorkTest(t, c.handler).Data.ID
	path := "/hecate/v1/projects/" + id
	athena := addAssignmentTeammate(t, c, path, "", "Athena")
	hermes := addAssignmentTeammate(t, c, path, "", "Hermes")
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectTeammateChatBody(t, id, athena)).Data
	notebook := teammatePath + "/" + athena.TeammateID + "/memory"
	q := "?scope=project&project_id=" + id + "&expected_membership_revision=" + athena.MembershipRevision
	saveRecallLesson(t, c, notebook, q, map[string]any{"action": "add", "expected_revision": "", "text": recallLesson})
	token := reviewRecallLesson(t, c, notebook, q)
	send := func(member TaskTeammateResponse) string {
		return projectJourneyJSON(t, map[string]string{"teammate_id": member.TeammateID, "expected_membership_revision": member.MembershipRevision,
			"content": "personal facts", "teammate_recall_token": token})
	}
	turns := teammateChatsPath + "/" + session.ID + "/messages"
	requireRecallConflict(t, c, turns, send(hermes))
	p.response.Choices[0].Message.Content = "private reply"
	first := mustRequestJSON[ChatSessionResponse](c, "POST", turns, send(athena)).Data
	if first.Status != "completed" || !strings.Contains(projectJourneyJSON(t, p.LastRequest().Messages), recallLesson) {
		t.Fatal("project recall missing")
	}
	p.response.Choices[0].Message.Content = "new reply"
	next := mustRequestJSON[ChatSessionResponse](c, "POST", turns, projectTeammateTurnBody(t, hermes, "new topic", "new")).Data
	actual := projectJourneyJSON(t, p.LastRequest().Messages)
	if next.Status != "completed" || next.TaskID == first.TaskID || strings.Contains(actual, "private reply") || strings.Contains(actual, "personal facts") || strings.Contains(actual, recallLesson) {
		t.Fatal("handoff replayed private history")
	}
	for _, key := range []string{"third", "fourth", "fifth"} {
		c.mustRequestStatus(200, "POST", turns, projectTeammateTurnBody(t, hermes, "continue", key))
	}
	calls := p.CallCount()
	resp := c.mustRequestStatus(400, "POST", teammateChatsPath+"/"+session.ID+"/compact", "{}")
	if !strings.Contains(resp.Body.String(), "private lesson") || p.CallCount() != calls {
		t.Fatal("manual compaction attempted to summarize the private exchange")
	}
}

func TestTeammateRecallSameProviderAlias(t *testing.T) {
	_, p := newTeammateChatClient(t)
	p.aliases = []string{"prod"}
	h := newTestAPIHandlerWithSettings(quietLogger(), []providers.Provider{p}, config.Config{}, nil)
	c := newAPITestClient(t, NewServer(quietLogger(), h))
	member, session := createNamedTeammateChat(t, c)
	path := teammatePath + "/" + member.ID + "/memory"
	saveRecallLesson(t, c, path, "?scope=personal", map[string]any{"action": "add", "expected_revision": "", "text": recallLesson})
	token := reviewRecallLesson(t, c, path, "?scope=personal")
	turns := teammateChatsPath + "/" + session.ID + "/messages"
	first := mustRequestJSON[ChatSessionResponse](c, "POST", turns, projectJourneyJSON(t, map[string]string{"content": "first", "provider": "prod", "teammate_recall_token": token})).Data
	next := mustRequestJSON[ChatSessionResponse](c, "POST", turns, projectJourneyJSON(t, map[string]string{"content": "second", "provider": "prod", "expected_recall_task_id": first.TaskID})).Data
	if next.Status != "completed" || first.TaskID != next.TaskID || !strings.Contains(projectJourneyJSON(t, p.LastRequest().Messages), recallLesson) {
		t.Fatal("the same reviewed connection alias lost the task or selection")
	}
}

func TestTeammateRecallAssignmentExecutionAndStaleRetry(t *testing.T) {
	_, p := newTeammateChatClient(t)
	h := newTestAPIHandlerWithSettings(quietLogger(), []providers.Provider{p}, config.Config{
		Server:   config.ServerConfig{DataDir: t.TempDir()},
		Projects: config.ProjectsConfig{CoordinationBackend: "cairnline", CairnlineConnector: "embedded", CairnlineReadSource: "embedded", CairnlineReplacementMode: "embedded"},
	}, nil)
	h.SetProjectStore(projects.NewMemoryStore())
	server := NewServer(quietLogger(), h)
	c := newAPITestClient(t, server)
	project := mustRequestJSONStatus[ProjectResponse](c, 201, "POST", "/hecate/v1/projects", projectJourneyJSON(t, map[string]any{
		"name": "Reviews", "default_provider": "openai", "default_model": "gpt-4o-mini", "default_agent_profile": "review_qa",
		"roots": []map[string]any{{"id": "root", "path": t.TempDir(), "kind": "git", "active": true}},
	})).Data
	path := "/hecate/v1/projects/" + project.ID
	assignments := path + "/work-items/work_review/assignments"
	c.mustRequestStatus(201, "POST", path+"/roles", `{"id":"reviewer","name":"Reviewer","default_driver_kind":"hecate_task"}`)
	c.mustRequestStatus(201, "POST", path+"/work-items", `{"id":"work_review","title":"Review","status":"ready","owner_role_id":"reviewer","root_id":"root"}`)
	c.mustRequestStatus(201, "POST", assignments, `{"id":"review","role_id":"reviewer","root_id":"root","driver_kind":"hecate_task"}`)
	member := addAssignmentTeammate(t, c, path, "reviewer", "Athena")
	notebook := teammatePath + "/" + member.TeammateID + "/memory"
	q := "?scope=project&project_id=" + project.ID + "&expected_membership_revision=" + member.MembershipRevision
	saved := saveRecallLesson(t, c, notebook, q, map[string]any{"action": "add", "expected_revision": "", "text": recallLesson})
	token := reviewRecallLesson(t, c, notebook, q)
	start := assignments + "/review/start"
	c.mustRequestStatus(400, "POST", start, `{"teammate_recall_token":"other"}`)
	cmd := map[string]string{"teammate_id": member.TeammateID, "expected_membership_revision": member.MembershipRevision, "teammate_recall_token": "other"}
	requireRecallConflict(t, c, start, projectJourneyJSON(t, cmd))
	cmd["teammate_recall_token"] = token
	assignment := mustRequestJSON[ProjectWorkAssignmentEnvelope](c, "POST", start, projectJourneyJSON(t, cmd)).Data
	ref := assignmentExecutionRefForTest(t, assignment)
	waitForRunStatus(t, server, ref.TaskID, ref.RunID, "completed", "failed")
	if p.CallCount() == 0 || !strings.Contains(projectJourneyJSON(t, p.LastRequest().Messages), recallLesson) {
		t.Fatal("named assignment did not receive guidance")
	}
	portable := projectJourneyJSON(t, getMirroredCairnlineAssignmentForTest(t, h, project.ID, assignment.ID))
	if strings.Contains(portable, recallLesson) || strings.Contains(portable, saved.Lessons[0].ID) || strings.Contains(portable, token) {
		t.Fatal("Hecate private state escaped into coordination")
	}
	run := "/hecate/v1/tasks/" + ref.TaskID + "/runs/" + ref.RunID
	for _, url := range []string{run + "/context", assignments + "/review/context"} {
		result := c.mustRequestStatus(200, "GET", url, "").Body.String()
		if strings.Contains(result, recallLesson) || !strings.Contains(result, `"status":"sent"`) {
			t.Fatalf("expected body-free sent receipt: %s", url)
		}
	}
	saveRecallLesson(t, c, notebook, q, map[string]any{"action": "pause", "lesson_id": saved.Lessons[0].ID, "expected_revision": saved.Revision})
	requireRecallConflict(t, c, run+"/retry", "{}")
}
