package api

import (
	"strings"
	"testing"
)

const teammatePolicyPath = "/hecate/v1/agent-presets/thread_review"

func createChatPolicyTeammate(t *testing.T, c apiTestClient) teammateResponse {
	t.Helper()
	c.mustRequestStatus(201, "POST", "/hecate/v1/agent-presets", `{
		"id":"thread_review","name":"Thread review","surface":"hecate_chat",
		"provider_hint":"openai","model_hint":"gpt-4o-mini","execution_profile":"review",
		"instructions":"Compare the release manifests.","approval_policy":"require",
		"tools_enabled":true,"writes_allowed":false,"network_allowed":true,
		"browser_allowed":true,"browser_allowed_origins":["https://review.example.test"]
	}`)
	member := mustRequestJSONStatus[teammateEnvelope[teammateResponse]](c, 201, "POST", teammatePath,
		`{"name":"Athena","description":"Private directory notes","agent_preset_id":"thread_review"}`).Data
	if member.AgentPresetID != "thread_review" || member.ExecutionRevision == "" {
		t.Fatalf("missing execution binding: %+v", member)
	}
	return member
}

func currentChatPolicyTeammate(t *testing.T, c apiTestClient) teammateResponse {
	t.Helper()
	rows := mustRequestJSON[teammateEnvelope[[]teammateResponse]](c, "GET", teammatePath, "").Data
	if len(rows) != 1 || rows[0].ExecutionRevision == "" {
		t.Fatalf("expected one bound teammate: %+v", rows)
	}
	return rows[0]
}

func requireChatReviewTask(t *testing.T, c apiTestClient, session ChatSessionItem) {
	t.Helper()
	if session.Status != "completed" || session.TaskID == "" {
		t.Fatalf("expected a completed task-backed turn: %+v", session)
	}
	last := session.Messages[len(session.Messages)-1]
	scope := "frozen for the chat session"
	if last.Teammate != nil && last.Teammate.AgentPresetID != "" {
		scope = "frozen on the backing Task"
	}
	if last.ContextPacket == nil || !strings.Contains(projectJourneyJSON(t, last.ContextPacket.Items), scope) {
		t.Fatalf("missing policy scope %q in context: %+v", scope, last.ContextPacket)
	}
	task := mustRequestJSON[TaskResponse](c, "GET", "/hecate/v1/tasks/"+session.TaskID, "").Data
	if task.AgentPresetID != "thread_review" || task.ExecutionProfile != "review" ||
		task.RequestedProvider != "openai" || task.RequestedModel != "gpt-4o-mini" ||
		task.AgentPresetToolsEnabled == nil || !*task.AgentPresetToolsEnabled || task.AgentPresetApprovalPolicy != "require" ||
		!task.SandboxReadOnly || !task.SandboxNetwork || task.AgentPresetBrowserAllowed == nil || !*task.AgentPresetBrowserAllowed ||
		len(task.AgentPresetBrowserAllowedOrigins) != 1 || task.AgentPresetBrowserAllowedOrigins[0] != "https://review.example.test" ||
		!strings.Contains(task.SystemPrompt, "Compare the release manifests.") {
		t.Fatalf("task did not freeze the selected review policy: %+v", task)
	}
}

func TestChatTeammate_PersonalExecutionFrozenBeforeFirstTurn(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	member := createChatPolicyTeammate(t, c)
	create := map[string]string{"teammate_id": member.ID}
	c.mustRequestStatus(409, "POST", teammateChatsPath, projectJourneyJSON(t, create))
	create["expected_execution_revision"] = member.ExecutionRevision
	create["agent_preset_id"] = member.AgentPresetID
	c.mustRequestStatus(409, "POST", teammateChatsPath, projectJourneyJSON(t, create))
	delete(create, "agent_preset_id")
	created := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectJourneyJSON(t, create)).Data
	want := ChatTeammateItem{
		ID: member.ID, Name: member.Name, AgentPresetID: member.AgentPresetID,
		AgentPresetName: "Thread review", ExecutionRevision: member.ExecutionRevision,
	}
	if created.Teammate == nil || *created.Teammate != want || created.AgentPreset == nil || created.AgentPreset.ID != member.AgentPresetID ||
		created.Provider != "openai" || created.Model != "gpt-4o-mini" {
		t.Fatalf("personal policy or route not frozen at creation: %+v", created)
	}

	c.mustRequestStatus(200, "PATCH", teammatePolicyPath, `{"instructions":"Use the replacement policy.","writes_allowed":true,"approval_policy":"block"}`)
	c.mustRequestStatus(409, "POST", teammateChatsPath, projectJourneyJSON(t, create))
	c.mustRequestStatus(204, "DELETE", teammatePolicyPath, "")
	path := teammateChatsPath + "/" + created.ID
	sent := mustRequestJSON[ChatSessionResponse](c, "POST", path+"/messages", `{"content":"review"}`).Data
	requireChatReviewTask(t, c, sent)
	stored := mustRequestJSON[ChatSessionResponse](c, "GET", path, "").Data
	if stored.Teammate == nil || *stored.Teammate != want || stored.AgentPreset == nil ||
		stored.AgentPreset.Instructions != "Compare the release manifests." || stored.AgentPreset.WritesAllowed {
		t.Fatalf("personal snapshot lost after preset removal: %+v", stored)
	}
	prompt := projectJourneyJSON(t, provider.LastRequest().Messages)
	if !strings.Contains(prompt, stored.AgentPreset.Instructions) {
		t.Fatal("frozen instructions did not reach provider")
	}
	for _, private := range []string{member.ID, member.Name, member.Description, member.ExecutionRevision, "Use the replacement policy."} {
		if strings.Contains(prompt, private) {
			t.Fatalf("unexpected %q in provider request", private)
		}
	}
}

func TestChatTeammate_ExplicitRouteOverridesExecutionHints(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	createChatPolicyTeammate(t, c)
	c.mustRequestStatus(200, "PATCH", teammatePolicyPath, `{"provider_hint":"different","model_hint":"other-model"}`)
	member := currentChatPolicyTeammate(t, c)
	create := map[string]string{
		"teammate_id": member.ID, "expected_execution_revision": member.ExecutionRevision,
		"provider": "openai",
	}
	c.mustRequestStatus(400, "POST", teammateChatsPath, projectJourneyJSON(t, create))
	create["model"] = "gpt-4o-mini"
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectJourneyJSON(t, create)).Data
	if session.Provider != "openai" || session.Model != "gpt-4o-mini" || session.AgentPreset == nil ||
		session.AgentPreset.ProviderHint != "different" || session.AgentPreset.ModelHint != "other-model" {
		t.Fatalf("explicit route changed or overwrote the policy hints: %+v", session)
	}
	sent := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath+"/"+session.ID+"/messages", `{"content":"review"}`).Data
	requireChatReviewTask(t, c, sent)
	if provider.CallCount() != 1 {
		t.Fatal("explicit route did not reach provider")
	}
}

func TestChatProjectTeammate_ExecutionRevisionPinsQueuedTurnsAndTaskSegments(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	projectID := createProjectForWorkTest(t, c.handler).Data.ID
	member := createChatPolicyTeammate(t, c)
	link := "/hecate/v1/projects/" + projectID + "/roster/" + member.ID
	roster := mustRequestJSON[teammateEnvelope[rosterMemberResponse]](c, "PUT", link, "{}").Data
	create := map[string]string{
		"project_id": projectID, "teammate_id": member.ID, "expected_membership_revision": roster.MembershipRevision,
	}
	c.mustRequestStatus(409, "POST", teammateChatsPath, projectJourneyJSON(t, create))
	create["expected_execution_revision"] = member.ExecutionRevision
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectJourneyJSON(t, create)).Data
	initial := ChatTeammateItem{
		ID: member.ID, Name: member.Name, ProjectID: projectID, MembershipRevision: roster.MembershipRevision,
		AgentPresetID: member.AgentPresetID, AgentPresetName: "Thread review", ExecutionRevision: member.ExecutionRevision,
	}
	if session.AgentPreset != nil || session.Teammate == nil || *session.Teammate != initial {
		t.Fatalf("project chat should only freeze initial attribution: %+v", session)
	}
	path := teammateChatsPath + "/" + session.ID
	turn := func(key, revision string) string {
		t.Helper()
		body := map[string]string{
			"teammate_id": member.ID, "expected_membership_revision": roster.MembershipRevision,
			"content": "review", "client_request_id": key,
		}
		if revision != "" {
			body["expected_execution_revision"] = revision
		}
		return projectJourneyJSON(t, body)
	}
	c.mustRequestStatus(409, "POST", path+"/messages", turn("first", ""))
	firstBody := turn("first", member.ExecutionRevision)
	first := mustRequestJSON[ChatSessionResponse](c, "POST", path+"/messages", firstBody).Data
	requireChatReviewTask(t, c, first)
	again := mustRequestJSON[ChatSessionResponse](c, "POST", path+"/messages", turn("again", member.ExecutionRevision)).Data
	if again.TaskID != first.TaskID || again.LatestRunID == first.LatestRunID || len(again.Messages) != 4 {
		t.Fatalf("unchanged binding should reuse the backing task: %+v", again)
	}

	// No identity or roster changes: the same preset ID now describes a different policy.
	queued := turn("next", member.ExecutionRevision)
	c.mustRequestStatus(200, "PATCH", teammatePolicyPath, `{
		"instructions":"Verify the release signatures.","approval_policy":"block","network_allowed":false,
		"provider_hint":"different","model_hint":"other-model"
	}`)
	revised := currentChatPolicyTeammate(t, c)
	if revised.ExecutionRevision == member.ExecutionRevision {
		t.Fatalf("preset edit did not change revision: %+v", revised)
	}
	c.mustRequestStatus(409, "POST", path+"/messages", queued)
	replay := mustRequestJSON[ChatSessionResponse](c, "POST", path+"/messages", firstBody)
	if replay.MessageRequest == nil || !replay.MessageRequest.Replay || replay.MessageRequest.CommittedMessageID != first.Messages[0].ID {
		t.Fatalf("original request should replay after policy change: %+v", replay.MessageRequest)
	}
	conflict := c.mustRequestStatus(409, "POST", path+"/messages", turn("first", revised.ExecutionRevision))
	if !strings.Contains(conflict.Body.String(), errCodeClientRequestConflict) {
		t.Fatalf("a committed key cannot target a different policy: %s", conflict.Body.String())
	}
	stored := mustRequestJSON[ChatSessionResponse](c, "GET", path, "").Data
	if len(stored.Messages) != 4 || stored.LatestRunID != again.LatestRunID || provider.CallCount() != 2 {
		t.Fatalf("stale send or replay dispatched more work: %+v", stored)
	}

	next := mustRequestJSON[ChatSessionResponse](c, "POST", path+"/messages", turn("next", revised.ExecutionRevision)).Data
	if next.Status != "completed" || next.TaskID == first.TaskID || next.Workspace != first.Workspace ||
		next.AgentPreset != nil || next.Teammate == nil || *next.Teammate != initial || len(next.Messages) != 6 {
		t.Fatalf("new policy must start a new segment in the same project chat: %+v", next)
	}
	for i, message := range next.Messages {
		want := initial
		if i >= 4 {
			want.ExecutionRevision = revised.ExecutionRevision
		}
		if message.Teammate == nil || *message.Teammate != want {
			t.Fatalf("message %d attribution = %+v, want %+v", i, message.Teammate, want)
		}
	}
	task := mustRequestJSON[TaskResponse](c, "GET", "/hecate/v1/tasks/"+next.TaskID, "").Data
	if task.AgentPresetID != member.AgentPresetID || task.AgentPresetApprovalPolicy != "block" || task.SandboxNetwork ||
		task.RequestedProvider != "openai" || task.RequestedModel != "gpt-4o-mini" ||
		!strings.Contains(task.SystemPrompt, "Verify the release signatures.") || strings.Contains(task.SystemPrompt, "Compare the release manifests.") {
		t.Fatalf("new task did not use the refreshed policy and existing route: %+v", task)
	}
	requireChatReviewTask(t, c, first)
	c.mustRequestStatus(204, "DELETE", teammatePolicyPath, "")
	c.mustRequestStatus(409, "POST", path+"/messages", turn("missing", revised.ExecutionRevision))
	stored = mustRequestJSON[ChatSessionResponse](c, "GET", path, "").Data
	if len(stored.Messages) != 6 || stored.LatestRunID != next.LatestRunID || provider.CallCount() != 3 {
		t.Fatalf("removed policy silently downgraded or admitted another turn: %+v", stored)
	}
}

func TestChatProjectTeammate_HandoffDoesNotCarryExecutionPolicy(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	projectID := createProjectForWorkTest(t, c.handler).Data.ID
	project := "/hecate/v1/projects/" + projectID
	author := addAssignmentTeammate(t, c, project, "", "Hermes")
	reviewer := createChatPolicyTeammate(t, c)
	link := mustRequestJSON[teammateEnvelope[rosterMemberResponse]](c, "PUT", project+"/roster/"+reviewer.ID, "{}").Data
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectTeammateChatBody(t, projectID, author)).Data
	path := teammateChatsPath + "/" + session.ID + "/messages"
	draft := mustRequestJSON[ChatSessionResponse](c, "POST", path, projectTeammateTurnBody(t, author, "draft", "first")).Data
	review := mustRequestJSON[ChatSessionResponse](c, "POST", path, projectJourneyJSON(t, map[string]string{
		"content": "review", "teammate_id": reviewer.ID, "expected_membership_revision": link.MembershipRevision,
		"expected_execution_revision": reviewer.ExecutionRevision,
	})).Data
	requireChatReviewTask(t, c, review)
	if review.AgentPreset != nil || !strings.Contains(projectJourneyJSON(t, provider.LastRequest().Messages), "Compare the release manifests.") {
		t.Fatal("review policy must apply to the provider request but not the session")
	}

	back := mustRequestJSON[ChatSessionResponse](c, "POST", path, projectTeammateTurnBody(t, author, "revise", "last")).Data
	if back.Status != "completed" || back.TaskID == review.TaskID || back.TaskID == draft.TaskID || back.Workspace != draft.Workspace ||
		back.AgentPreset != nil || len(back.Messages) != 6 || provider.CallCount() != 3 {
		t.Fatalf("expected a fresh unbound task in the same project chat: %+v", back)
	}
	requireProjectChatTeammate(t, back.Messages[4].Teammate, projectID, author)
	requireProjectChatTeammate(t, back.Messages[5].Teammate, projectID, author)
	task := mustRequestJSON[TaskResponse](c, "GET", "/hecate/v1/tasks/"+back.TaskID, "").Data
	if task.AgentPresetID != "" || task.AgentPresetApprovalPolicy != "" || task.AgentPresetToolsEnabled != nil ||
		task.AgentPresetBrowserAllowed != nil || task.AgentPresetBrowserInteractionsAllowed != nil ||
		task.AgentPresetBrowserTextEntryAllowed != nil || len(task.AgentPresetBrowserAllowedOrigins) != 0 ||
		task.SandboxNetwork || task.SandboxReadOnly || task.ExecutionProfile == "review" {
		t.Fatalf("unbound author inherited the reviewer's policy: %+v", task)
	}
	prompt := task.SystemPrompt + projectJourneyJSON(t, provider.LastRequest().Messages)
	for _, private := range []string{"Compare the release manifests.", reviewer.ID, reviewer.Name, reviewer.ExecutionRevision} {
		if strings.Contains(prompt, private) {
			t.Fatalf("handoff leaked %q into the author's prompt", private)
		}
	}
}

func TestChatProjectTeammate_ExecutionCannotOverrideSessionPolicy(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	projectID := createProjectForWorkTest(t, c.handler).Data.ID
	project := "/hecate/v1/projects/" + projectID
	author := addAssignmentTeammate(t, c, project, "", "Hermes")
	reviewer := createChatPolicyTeammate(t, c)
	link := mustRequestJSON[teammateEnvelope[rosterMemberResponse]](c, "PUT", project+"/roster/"+reviewer.ID, "{}").Data
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectJourneyJSON(t, map[string]string{
		"project_id": projectID, "teammate_id": author.TeammateID, "expected_membership_revision": author.MembershipRevision,
		"agent_preset_id": reviewer.AgentPresetID,
	})).Data
	// Even a matching preset ID is a separate source of authority. It may
	// have changed since the session snapshot was created.
	path := teammateChatsPath + "/" + session.ID
	c.mustRequestStatus(409, "POST", path+"/messages", projectJourneyJSON(t, map[string]string{
		"content": "review", "teammate_id": reviewer.ID, "expected_membership_revision": link.MembershipRevision,
		"expected_execution_revision": reviewer.ExecutionRevision,
	}))
	stored := mustRequestJSON[ChatSessionResponse](c, "GET", path, "").Data
	if len(stored.Messages) != 0 || stored.TaskID != "" || provider.CallCount() != 0 {
		t.Fatalf("mixed policy turn reached execution: %+v", stored)
	}
	sent := mustRequestJSON[ChatSessionResponse](c, "POST", path+"/messages", projectJourneyJSON(t, map[string]string{
		"content": "review", "teammate_id": author.TeammateID, "expected_membership_revision": author.MembershipRevision,
	})).Data
	requireChatReviewTask(t, c, sent)
}
