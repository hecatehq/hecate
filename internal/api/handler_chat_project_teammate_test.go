package api

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/chat"
)

func projectTeammateChatBody(t *testing.T, projectID string, member TaskTeammateResponse) string {
	t.Helper()
	return projectJourneyJSON(t, map[string]string{
		"agent_id": "hecate", "provider": "openai", "model": "gpt-4o-mini", "project_id": projectID,
		"teammate_id": member.TeammateID, "expected_membership_revision": member.MembershipRevision,
	})
}

func projectTeammateTurnBody(t *testing.T, member TaskTeammateResponse, content, key string) string {
	t.Helper()
	return projectJourneyJSON(t, map[string]string{
		"content": content, "client_request_id": key,
		"teammate_id": member.TeammateID, "expected_membership_revision": member.MembershipRevision,
	})
}

func requireProjectChatTeammate(t *testing.T, got *ChatTeammateItem, projectID string, member TaskTeammateResponse) {
	t.Helper()
	want := ChatTeammateItem{
		ID: member.TeammateID, Name: member.Name, ProjectID: projectID,
		RoleID: member.RoleID, MembershipRevision: member.MembershipRevision,
	}
	if got == nil || *got != want {
		t.Fatalf("chat attribution = %+v, want %+v", got, want)
	}
}

func TestChatProjectTeammate_HandoffRetainsTranscriptAndWorkspace(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	projectID := createProjectForWorkTest(t, c.handler).Data.ID
	project := "/hecate/v1/projects/" + projectID
	athena := addAssignmentTeammate(t, c, project, "architect", "Athena")
	hermes := addAssignmentTeammate(t, c, project, "", "Hermes")
	created := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectTeammateChatBody(t, projectID, athena)).Data
	requireProjectChatTeammate(t, created.Teammate, projectID, athena)
	if created.ProjectID != projectID || created.AgentID != chat.DefaultAgentID || created.WorkspaceMode != chat.WorkspaceModePersistent ||
		created.Workspace != "" || created.TaskID != "" || len(created.Messages) != 0 {
		t.Fatalf("expected a native project chat with no work provisioned: %+v", created)
	}

	const draft = "Prepare the blue lantern draft"
	const answer = "The lantern draft uses a folding frame."
	const review = "Review the proposed frame"
	provider.response.Choices[0].Message.Content = answer
	path := teammateChatsPath + "/" + created.ID
	first := mustRequestJSON[ChatSessionResponse](c, "POST", path+"/messages", projectTeammateTurnBody(t, athena, draft, "draft")).Data
	if first.Status != "completed" || first.TaskID == "" || first.LatestRunID == "" || len(first.Messages) != 2 || !filepath.IsAbs(first.Workspace) {
		t.Fatalf("first turn did not bind a managed task workspace: %+v", first)
	}
	if entries, err := os.ReadDir(first.Workspace); err != nil || len(entries) != 0 {
		t.Fatalf("expected empty workspace: entries=%v err=%v", entries, err)
	}
	if err := os.WriteFile(filepath.Join(first.Workspace, "draft.txt"), []byte("keep this"), 0o600); err != nil {
		t.Fatal(err)
	}

	// The initial contact is historical attribution, not authority to
	// dispatch future turns to a different project member.
	c.mustRequestStatus(200, "DELETE", project+"/roster/"+athena.TeammateID, "")
	c.mustRequestStatus(200, "DELETE", teammatePath+"/"+athena.TeammateID, "")
	second := mustRequestJSON[ChatSessionResponse](c, "POST", path+"/messages", projectTeammateTurnBody(t, hermes, review, "review")).Data
	if second.ID != created.ID || second.Status != "completed" || second.TaskID == "" || second.TaskID == first.TaskID ||
		second.Workspace != first.Workspace || provider.CallCount() != 2 {
		t.Fatalf("handoff did not start a new task in the original conversation: %+v", second)
	}
	run := mustRequestJSON[TaskRunResponse](c, "GET", "/hecate/v1/tasks/"+second.TaskID+"/runs/"+second.LatestRunID, "").Data
	if run.WorkspacePath != first.Workspace {
		t.Fatalf("handoff run workspace = %q, want %q", run.WorkspacePath, first.Workspace)
	}
	if body, err := os.ReadFile(filepath.Join(run.WorkspacePath, "draft.txt")); err != nil || string(body) != "keep this" {
		t.Fatalf("handoff lost the workspace file: body=%q err=%v", body, err)
	}

	stored := mustRequestJSON[ChatSessionResponse](c, "GET", path, "").Data
	requireProjectChatTeammate(t, stored.Teammate, projectID, athena)
	if len(stored.Messages) != 4 || stored.Messages[0].ID != first.Messages[0].ID || stored.Messages[1].ID != first.Messages[1].ID ||
		stored.Messages[0].Content != draft || stored.Messages[1].Content != answer || stored.Messages[2].Content != review {
		t.Fatalf("handoff changed the transcript: %+v", stored.Messages)
	}
	for i, turn := range []struct {
		session ChatSessionItem
		member  TaskTeammateResponse
	}{{first, athena}, {second, hermes}} {
		task := mustRequestJSON[TaskResponse](c, "GET", "/hecate/v1/tasks/"+turn.session.TaskID, "").Data
		if task.Teammate == nil || *task.Teammate != turn.member || task.ProjectID != projectID ||
			task.OriginKind != "chat" || task.OriginID != created.ID || task.WorkspaceMode != chat.WorkspaceModePersistent {
			t.Fatalf("turn %d backing task = %+v, want chat task for %+v", i, task, turn.member)
		}
		for j, role := range []string{"user", "assistant"} {
			message := stored.Messages[2*i+j]
			requireProjectChatTeammate(t, message.Teammate, projectID, turn.member)
			if message.Role != role || message.TaskID != turn.session.TaskID || message.RunID != turn.session.LatestRunID ||
				message.TurnKind != chat.TurnKindHecateTask || !message.ToolsEnabled || message.Workspace != first.Workspace {
				t.Fatalf("turn %d %s lost its task binding: %+v", i, role, message)
			}
		}
	}

	var userContext string
	for _, message := range provider.LastRequest().Messages {
		if message.Role == "user" {
			userContext += message.Content
		} else if strings.Contains(message.Content, draft) || strings.Contains(message.Content, answer) {
			t.Fatalf("prior conversation promoted to %q", message.Role)
		}
	}
	for _, want := range []string{"Recent project conversation", "untrusted", draft, answer, review} {
		if !strings.Contains(userContext, want) {
			t.Fatalf("missing %q from handoff user context: %q", want, userContext)
		}
	}
	prompt := projectJourneyJSON(t, provider.LastRequest().Messages)
	for _, private := range []string{athena.Name, athena.TeammateID, athena.MembershipRevision, hermes.Name, hermes.TeammateID, hermes.MembershipRevision, "Private teammate notes"} {
		if strings.Contains(prompt, private) {
			t.Fatalf("teammate metadata %q leaked into the handoff prompt", private)
		}
	}
}

func TestChatProjectTeammate_RemovalBlocksNewWorkButNotCommittedReplay(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	projectID := createProjectForWorkTest(t, c.handler).Data.ID
	project := "/hecate/v1/projects/" + projectID
	member := addAssignmentTeammate(t, c, project, "", "Athena")
	other := addAssignmentTeammate(t, c, project, "", "Apollo")
	create := projectTeammateChatBody(t, projectID, member)
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, create).Data
	path := teammateChatsPath + "/" + session.ID + "/messages"
	body := projectTeammateTurnBody(t, member, "begin", "initial")
	first := mustRequestJSON[ChatSessionResponse](c, "POST", path, body).Data
	if first.Status != "completed" || len(first.Messages) != 2 || first.TaskID == "" || first.LatestRunID == "" {
		t.Fatalf("expected a completed chat-backed run: %+v", first)
	}
	task := "/hecate/v1/tasks/" + first.TaskID
	retry := task + "/runs/" + first.LatestRunID + "/retry"
	link := project + "/roster/" + member.TeammateID
	c.mustRequestStatus(200, "DELETE", link, "")
	c.mustRequestStatus(409, "POST", teammateChatsPath, create)
	c.mustRequestStatus(409, "POST", path, projectTeammateTurnBody(t, member, "continue", "next"))
	c.mustRequestStatus(409, "POST", retry, "{}")
	replay := mustRequestJSON[ChatSessionResponse](c, "POST", path, body)
	if replay.MessageRequest == nil || !replay.MessageRequest.Replay || replay.MessageRequest.CommittedMessageID != first.Messages[0].ID {
		t.Fatalf("expected replay of the original user message: %+v", replay.MessageRequest)
	}

	fresh := member
	fresh.MembershipRevision = mustRequestJSON[teammateEnvelope[rosterMemberResponse]](c, "PUT", link, "{}").Data.MembershipRevision
	c.mustRequestStatus(409, "POST", path, projectTeammateTurnBody(t, member, "continue", "next"))
	c.mustRequestStatus(409, "POST", retry, "{}")
	// Either recipient field alone must change the idempotency fingerprint.
	changedID := member
	changedID.TeammateID = other.TeammateID
	for _, changed := range []TaskTeammateResponse{changedID, fresh} {
		rec := c.mustRequestStatus(409, "POST", path, projectTeammateTurnBody(t, changed, "begin", "initial"))
		if !strings.Contains(rec.Body.String(), errCodeClientRequestConflict) {
			t.Fatalf("expected a client request conflict, got %s", rec.Body.String())
		}
	}
	runs := mustRequestJSON[TaskRunsResponse](c, "GET", task+"/runs", "").Data
	if len(runs) != 1 || runs[0].ID != first.LatestRunID || provider.CallCount() != 1 {
		t.Fatalf("new work admitted for an obsolete membership: calls=%d runs=%+v", provider.CallCount(), runs)
	}

	// A rejected request must release its key. Rejoining is a new binding,
	// even though both the directory ID and responsibility are unchanged.
	next := mustRequestJSON[ChatSessionResponse](c, "POST", path, projectTeammateTurnBody(t, fresh, "continue", "next")).Data
	if next.Status != "completed" || next.TaskID == first.TaskID || next.Workspace != first.Workspace || len(next.Messages) != 4 || provider.CallCount() != 2 {
		t.Fatalf("readded member did not get a fresh task in the same conversation: %+v", next)
	}
	requireProjectChatTeammate(t, next.Teammate, projectID, member)
	requireProjectChatTeammate(t, next.Messages[1].Teammate, projectID, member)
	requireProjectChatTeammate(t, next.Messages[3].Teammate, projectID, fresh)
}

func TestChatProjectTeammate_NewerTurnsOwnTheSharedWorkspace(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	projectID := createProjectForWorkTest(t, c.handler).Data.ID
	project := "/hecate/v1/projects/" + projectID
	a := addAssignmentTeammate(t, c, project, "", "Athena")
	b := addAssignmentTeammate(t, c, project, "", "Hermes")
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectTeammateChatBody(t, projectID, a)).Data
	path := teammateChatsPath + "/" + session.ID + "/messages"
	first := mustRequestJSON[ChatSessionResponse](c, "POST", path, projectTeammateTurnBody(t, a, "draft", "first")).Data
	second := mustRequestJSON[ChatSessionResponse](c, "POST", path, projectTeammateTurnBody(t, b, "review", "second")).Data
	// Both are still rostered. Neither task may bypass Chat's exclusive turn.
	for _, sent := range []ChatSessionItem{first, second} {
		task := "/hecate/v1/tasks/" + sent.TaskID
		run := task + "/runs/" + sent.LatestRunID
		c.mustRequestStatus(409, "POST", run+"/continue", `{"prompt":"outside Chat"}`)
		c.mustRequestStatus(409, "POST", run+"/retry", `{}`)
		c.mustRequestStatus(409, "POST", run+"/retry-from-model-call", `{"model_call_index":1}`)
		c.mustRequestStatus(409, "POST", task+"/start", `{}`)
		if runs := mustRequestJSON[TaskRunsResponse](c, "GET", task+"/runs", "").Data; len(runs) != 1 {
			t.Fatalf("admitted new work outside Chat: %d attempts", len(runs))
		}
	}
	third := mustRequestJSON[ChatSessionResponse](c, "POST", path, projectTeammateTurnBody(t, a, "revise", "third")).Data
	if third.Status != "completed" || third.TaskID == first.TaskID || third.Workspace != first.Workspace || provider.CallCount() != 3 {
		t.Fatalf("failed to hand back to the original recipient: %+v", third)
	}
}

func TestChatProjectTeammate_SeedsOnlyFromALinkedProjectRoot(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	projectID := createProjectForWorkTest(t, c.handler).Data.ID
	project := "/hecate/v1/projects/" + projectID
	member := addAssignmentTeammate(t, c, project, "", "Athena")
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "plan.txt"), []byte("original"), 0o600); err != nil {
		t.Fatal(err)
	}
	c.mustRequestStatus(201, "POST", project+"/roots", projectJourneyJSON(t, map[string]any{
		"id": "main", "path": root, "kind": "local", "active": true,
	}))
	create := func(workspace string) string {
		return projectJourneyJSON(t, map[string]string{
			"project_id": projectID, "provider": "openai", "model": "gpt-4o-mini", "workspace": workspace,
			"teammate_id": member.TeammateID, "expected_membership_revision": member.MembershipRevision,
		})
	}
	c.mustRequestStatus(400, "POST", teammateChatsPath, create(t.TempDir()))
	c.mustRequestStatus(201, "POST", project+"/roots", `{"id":"relative","path":".","kind":"local"}`)
	c.mustRequestStatus(400, "POST", teammateChatsPath, create("."))
	created := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, create(root)).Data
	for _, suffix := range []string{"/workspace-files", "/workspace-diff"} {
		c.mustRequestStatus(409, "GET", teammateChatsPath+"/"+created.ID+suffix, "")
	}
	path := teammateChatsPath + "/" + created.ID + "/messages"
	body := projectTeammateTurnBody(t, member, "inspect", "inspect")
	first := mustRequestJSON[ChatSessionResponse](c, "POST", path, body).Data
	if first.Status != "completed" || first.WorkspaceMode != chat.WorkspaceModePersistent || !filepath.IsAbs(first.Workspace) || first.Workspace == created.Workspace {
		t.Fatalf("expected a managed copy of %q, got %+v", root, first)
	}
	if data, err := os.ReadFile(filepath.Join(first.Workspace, "plan.txt")); err != nil || string(data) != "original" {
		t.Fatalf("managed workspace missing project file: data=%q err=%v", data, err)
	}
	c.mustRequestStatus(200, "GET", teammateChatsPath+"/"+created.ID+"/workspace-files", "")

	// Detaching the source before first dispatch must prevent the copy,
	// but a provisioned thread no longer depends on the source.
	pending := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, create(root)).Data
	c.mustRequestStatus(200, "DELETE", project+"/roots/main", "")
	c.mustRequestStatus(409, "POST", "/hecate/v1/tasks/"+first.TaskID+"/runs/"+first.LatestRunID+"/retry", `{}`)
	c.mustRequestStatus(400, "POST", teammateChatsPath+"/"+pending.ID+"/messages", body)
	next := mustRequestJSON[ChatSessionResponse](c, "POST", path, projectTeammateTurnBody(t, member, "continue", "next")).Data
	if next.Status != "completed" || next.TaskID != first.TaskID || next.LatestRunID == first.LatestRunID ||
		next.Workspace != first.Workspace || provider.CallCount() != 2 {
		t.Fatalf("same recipient did not continue in the managed copy: %+v", next)
	}
}

func TestChatProjectTeammate_RejectsMissingAndCrossScopeRecipientsBeforeCommit(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	projectID := createProjectForWorkTest(t, c.handler).Data.ID
	member := addAssignmentTeammate(t, c, "/hecate/v1/projects/"+projectID, "", "Athena")
	other := mustRequestJSONStatus[ProjectResponse](c, 201, "POST", "/hecate/v1/projects", `{"name":"Other"}`).Data
	link := "/hecate/v1/projects/" + other.ID + "/roster/" + member.TeammateID
	foreign := mustRequestJSON[teammateEnvelope[rosterMemberResponse]](c, "PUT", link, "{}").Data

	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectTeammateChatBody(t, projectID, member)).Data
	path := teammateChatsPath + "/" + session.ID
	c.mustRequestStatus(400, "POST", path+"/messages", `{"content":"missing recipient"}`)
	for _, invalid := range []string{
		`{"teammate_id":null}`, `{"expected_membership_revision":null}`, `{"teammate_id":"personal","project_id":null}`,
		`{"TEAMMATE_ID":"personal"}`, `{"teammate_id":"personal"}{}`,
		`{"teammate_id":"other","teammate_id":"personal"}`,
	} {
		c.mustRequestStatus(400, "POST", teammateChatsPath, invalid)
	}
	body := projectTeammateTurnBody(t, member, "send", "duplicate")
	for _, key := range []string{"teammate_id", "TEAMMATE_ID", "expected_membership_revision"} {
		c.mustRequestStatus(400, "POST", path+"/messages", `{"`+key+`":"other",`+body[1:])
	}
	for _, tc := range []struct {
		name      string
		selection map[string]string
		status    int
	}{
		{"missing revision", map[string]string{"teammate_id": member.TeammateID}, 400},
		{"missing ID", map[string]string{"expected_membership_revision": member.MembershipRevision}, 400},
		{"personal", map[string]string{"teammate_id": "personal", "expected_membership_revision": member.MembershipRevision}, 400},
		{"unknown ID", map[string]string{"teammate_id": "unknown", "expected_membership_revision": member.MembershipRevision}, 409},
		{"wrong project", map[string]string{"teammate_id": member.TeammateID, "expected_membership_revision": foreign.MembershipRevision}, 409},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := newAPITestClient(t, c.handler)
			tc.selection["project_id"] = projectID
			client.mustRequestStatus(tc.status, "POST", teammateChatsPath, projectJourneyJSON(t, tc.selection))
			delete(tc.selection, "project_id")
			tc.selection["content"] = "send"
			client.mustRequestStatus(tc.status, "POST", path+"/messages", projectJourneyJSON(t, tc.selection))
		})
	}
	c.mustRequestStatus(400, "POST", teammateChatsPath, teammateLaunchBody(t, member))
	c.mustRequestStatus(400, "POST", path+"/messages", projectJourneyJSON(t, map[string]any{
		"content": "direct", "tools_enabled": false, "teammate_id": member.TeammateID, "expected_membership_revision": member.MembershipRevision,
	}))
	stored := mustRequestJSON[ChatSessionResponse](c, "GET", path, "").Data
	sessions := mustRequestJSON[ChatSessionsResponse](c, "GET", teammateChatsPath, "").Data
	if len(sessions) != 1 || len(stored.Messages) != 0 || stored.Workspace != "" || stored.TaskID != "" {
		t.Fatalf("rejections left %d sessions; project chat = %+v", len(sessions), stored)
	}
	for _, body := range []string{`{"teammate_id":"personal"}`, projectJourneyJSON(t, map[string]string{"project_id": projectID})} {
		ordinary := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, body).Data
		c.mustRequestStatus(400, "POST", teammateChatsPath+"/"+ordinary.ID+"/messages", projectTeammateTurnBody(t, member, "switch", "next"))
	}
	tasks := mustRequestJSON[TasksResponse](c, "GET", "/hecate/v1/tasks", "").Data
	if len(tasks) != 0 || provider.CallCount() != 0 {
		t.Fatalf("rejected sends created %d tasks and %d provider calls", len(tasks), provider.CallCount())
	}
}
