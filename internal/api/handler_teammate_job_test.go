package api

import (
	"strings"
	"testing"
)

const jobDraft = `{"request_id":"0123456789abcdef0123456789abcdef","instructions":"Compare the release manifests.","provider":"openai","model":"gpt-4o-mini"}`

func TestTeammateJob_FrozenInstructionsAndRetry(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	const body = `{"name":"Sam","description":"Private label","job":` + jobDraft + `}`
	create := func(status int) teammateResponse {
		res := c.mustRequestStatus(status, "POST", teammatePath, body)
		if strings.Contains(res.Body.String(), "Compare the release") || strings.Contains(res.Body.String(), "0123456789abcdef") {
			t.Fatal("private job fields leaked into the directory response")
		}
		return decodeRecorder[teammateEnvelope[teammateResponse]](t, res).Data
	}
	member := create(201)
	p := member.AgentPreset
	if member.AgentPresetID == "" || member.ExecutionRevision == "" || p == nil ||
		p.BrowserAllowed == nil || *p.BrowserAllowed ||
		p.BrowserInteractionsAllowed == nil || *p.BrowserInteractionsAllowed ||
		p.NetworkAllowed || p.WritesAllowed {
		t.Fatalf("unexpected job preview: %+v", member)
	}
	if replay := create(200); replay.ID != member.ID || replay.ExecutionRevision != member.ExecutionRevision {
		t.Fatalf("retry changed binding: %+v", replay)
	}
	c.mustRequestStatus(409, "POST", teammatePath, strings.Replace(body, "Sam", "Other", 1))
	c.mustRequestStatus(409, "POST", teammatePath, strings.Replace(body, "Compare", "Rewrite", 1))
	if provider.CallCount() != 0 || currentChatPolicyTeammate(t, c).ID != member.ID {
		t.Fatal("unexpected work during creation")
	}
	chat := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectJourneyJSON(t, map[string]string{
		"teammate_id": member.ID, "expected_execution_revision": member.ExecutionRevision,
	})).Data
	if chat.Provider != "openai" || chat.Model != "gpt-4o-mini" {
		t.Fatalf("unexpected new conversation route: %s %s", chat.Provider, chat.Model)
	}
	reply := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath+"/"+chat.ID+"/messages", `{"content":"review"}`).Data
	task := mustRequestJSON[TaskResponse](c, "GET", "/hecate/v1/tasks/"+reply.TaskID, "").Data
	if task.AgentPresetID != member.AgentPresetID || task.AgentPresetApprovalPolicy != "require" || !task.SandboxReadOnly || task.SandboxNetwork || !strings.Contains(task.SystemPrompt, "Compare the release manifests.") {
		t.Fatalf("unexpected task execution policy: %+v", task)
	}
	prompt := projectJourneyJSON(t, provider.LastRequest().Messages)
	if !strings.Contains(prompt, "Compare the release manifests.") || strings.Contains(prompt, "Private label") {
		t.Fatal("wrong instructions in provider request")
	}
	c.mustRequestStatus(200, "PATCH", "/hecate/v1/agent-presets/"+member.AgentPresetID, `{"writes_allowed":true}`)
	c.mustRequestStatus(409, "POST", teammatePath, body)
}

func TestTeammateJob_RejectReplayAfterEditOrDeletion(t *testing.T) {
	c, _ := newTeammateChatClient(t)
	const body = `{"name":"Sam","job":` + jobDraft + `}`
	saved := mustRequestJSONStatus[teammateEnvelope[teammateResponse]](c, 201, "POST", teammatePath, body).Data
	path := teammatePath + "/" + saved.ID
	c.mustRequestStatus(200, "PUT", path, `{"name":"Changed"}`)
	c.mustRequestStatus(409, "POST", teammatePath, body)
	c.mustRequestStatus(409, "POST", teammatePath, strings.Replace(body, "Sam", "Changed", 1))
	c.mustRequestStatus(200, "DELETE", path, "")
	c.mustRequestStatus(409, "POST", teammatePath, body)
	if rows := mustRequestJSON[teammateEnvelope[[]teammateResponse]](c, "GET", teammatePath, "").Data; len(rows) != 0 {
		t.Fatal("late retry recreated a deleted teammate")
	}
}

func TestTeammateJob_RejectInvalidBeforeCreation(t *testing.T) {
	c, _ := newTeammateChatClient(t)
	const policies = "/hecate/v1/agent-presets"
	before := c.mustRequestStatus(200, "GET", policies, "").Body.String()
	for _, draft := range []string{
		"null", `{}`, jobDraft + `,"job":` + jobDraft, jobDraft + `,"agent_preset_id":""`,
		strings.Replace(jobDraft, "openai", "auto", 1),
		strings.Replace(jobDraft, "openai", "Auto", 1),
		strings.Replace(jobDraft, "0123456789abcdef", "invalid", 1),
		strings.Replace(jobDraft, "Compare the release manifests.", "", 1),
		strings.Replace(jobDraft, "Compare", strings.Repeat("x", 2001), 1),
		strings.Replace(jobDraft, `"model":`, `"provider":"other","model":`, 1),
		strings.Replace(jobDraft, `"model":`, `"writes_allowed":true,"model":`, 1),
	} {
		c.mustRequestStatus(400, "POST", teammatePath, `{"name":"Test","job":`+draft+`}`)
	}
	if rows := mustRequestJSON[teammateEnvelope[[]teammateResponse]](c, "GET", teammatePath, "").Data; len(rows) != 0 {
		t.Fatal("invalid job created a teammate")
	}
	contact := mustRequestJSONStatus[teammateEnvelope[teammateResponse]](c, 201, "POST", teammatePath, `{"name":"Existing"}`).Data
	c.mustRequestStatus(400, "PUT", teammatePath+"/"+contact.ID, `{"name":"Test","job":`+jobDraft+`}`)
	if after := c.mustRequestStatus(200, "GET", policies, "").Body.String(); before != after {
		t.Fatal("invalid job modified policies")
	}
}
