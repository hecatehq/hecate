package api

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/agentprofiles"
	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/modelcaps"
	"github.com/hecatehq/hecate/internal/providers"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

const teammateChatsPath = "/hecate/v1/chat/sessions"

func newTeammateChatClient(t *testing.T) (apiTestClient, *fakeProvider) {
	t.Helper()
	t.Setenv("TMPDIR", t.TempDir())
	provider := &fakeProvider{
		name: "openai",
		capabilities: providers.Capabilities{
			Name: "openai", Kind: providers.KindCloud, DefaultModel: "gpt-4o-mini",
			Models: []string{"gpt-4o-mini", "text-only"},
			ModelCapabilities: map[string]types.ModelCapabilities{
				"text-only": {ToolCalling: modelcaps.ToolCallingNone, Source: modelcaps.SourceProvider},
			},
		},
		response: &types.ChatResponse{
			Model: "gpt-4o-mini",
			Choices: []types.ChatChoice{{
				Message: types.Message{Role: "assistant", Content: "Done."}, FinishReason: "stop",
			}},
		},
	}
	return newAPITestClient(t, newTestHTTPHandler(quietLogger(), provider)), provider
}

// Trigger another request synchronously between the first session read and
// decoding the body. No scheduler timing is required to exercise the race.
type delayedTeammateBody struct {
	io.Reader
	beforeRead func()
}

func (body *delayedTeammateBody) Read(buf []byte) (int, error) {
	if f := body.beforeRead; f != nil {
		body.beforeRead = nil
		f()
	}
	return body.Reader.Read(buf)
}

func TestChatTeammate_DelayedFirstSendCannotReplaceManagedWorkspace(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath,
		`{"teammate_id":"personal","provider":"openai","model":"gpt-4o-mini"}`).Data
	path := teammateChatsPath + "/" + session.ID
	var first ChatSessionResponse
	body := &delayedTeammateBody{
		Reader: strings.NewReader(`{"content":"stale request"}`),
		beforeRead: func() {
			first = mustRequestJSON[ChatSessionResponse](c, "POST", path+"/messages", `{"content":"first"}`)
		},
	}
	req := httptest.NewRequest("POST", path+"/messages", body)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	c.handler.ServeHTTP(rec, req)
	if rec.Code != 409 {
		t.Fatalf("delayed send status = %d, want conflict", rec.Code)
	}
	stored := mustRequestJSON[ChatSessionResponse](c, "GET", path, "").Data
	if first.Data.Workspace == "" || stored.Workspace != first.Data.Workspace || stored.TaskID != first.Data.TaskID ||
		stored.LatestRunID != first.Data.LatestRunID || len(stored.Messages) != 2 || provider.CallCount() != 1 {
		t.Fatalf("delayed request started new work: %+v", stored)
	}
}

type failingTeammateTaskLookup struct{ taskstate.Store }

func (s failingTeammateTaskLookup) GetTask(context.Context, string) (types.Task, bool, error) {
	return types.Task{}, false, errors.New("private database diagnostics")
}

func TestChatTeammate_TaskLookupFailureIsPrivate(t *testing.T) {
	h, handler := newProjectWorkTestServer()
	c := newAPITestClient(t, handler)
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, `{"teammate_id":"personal"}`).Data
	if _, err := h.agentChat.UpdateSession(t.Context(), session.ID, func(s *chat.Session) {
		s.TaskID, s.LatestRunID, s.Workspace = "task", "run", t.TempDir()
	}); err != nil {
		t.Fatal(err)
	}
	h.taskStore = failingTeammateTaskLookup{h.taskStore}
	rec := c.mustRequestStatus(500, "POST", teammateChatsPath+"/"+session.ID+"/messages", `{"content":"next"}`)
	if strings.Contains(rec.Body.String(), "private database diagnostics") {
		t.Fatalf("raw task store error in body: %s", rec.Body.String())
	}
}

func TestChatTeammate_PersonalChatProvisionsAndReusesEmptyWorkspace(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	want := ChatTeammateItem{ID: "personal", Name: "Hecate"}
	created := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath,
		`{"teammate_id":"personal","provider":"openai","model":"gpt-4o-mini"}`).Data
	if created.Teammate == nil || *created.Teammate != want || created.AgentID != chat.DefaultAgentID || created.ProjectID != "" {
		t.Fatalf("expected a personal Hecate chat outside projects: %+v", created)
	}
	if created.WorkspaceMode != chat.WorkspaceModePersistent || created.Workspace != "" || created.TaskID != "" {
		t.Fatalf("before first send: mode=%q workspace=%q task=%q", created.WorkspaceMode, created.Workspace, created.TaskID)
	}
	if directory := mustRequestJSON[teammateEnvelope[[]teammateResponse]](c, "GET", teammatePath, "").Data; len(directory) != 0 {
		t.Fatal("personal chat created a directory entry")
	}
	path := teammateChatsPath + "/" + created.ID + "/messages"
	first := mustRequestJSON[ChatSessionResponse](c, "POST", path, `{"content":"start"}`).Data
	if first.Teammate == nil || *first.Teammate != want || first.Status != "completed" || first.TaskID == "" || first.LatestRunID == "" || !filepath.IsAbs(first.Workspace) {
		t.Fatalf("first turn did not bind a managed task workspace: %+v", first)
	}
	if len(first.Messages) != 2 || first.Messages[1].TurnKind != chat.TurnKindHecateTask || !first.Messages[1].ToolsEnabled || len(provider.LastRequest().Tools) == 0 {
		t.Fatalf("expected task-backed tools turn: %+v", first.Messages)
	}
	task := mustRequestJSON[TaskResponse](c, "GET", "/hecate/v1/tasks/"+first.TaskID, "").Data
	if task.OriginKind != "chat" || task.OriginID != created.ID || task.ProjectID != "" || task.WorkspaceMode != chat.WorkspaceModePersistent {
		t.Fatalf("unexpected backing task: %+v", task)
	}
	if entries, err := os.ReadDir(first.Workspace); err != nil || len(entries) != 0 {
		t.Fatalf("expected empty workspace: entries=%v err=%v", entries, err)
	}
	marker := filepath.Join(first.Workspace, "note.txt")
	if err := os.WriteFile(marker, []byte("keep me"), 0o600); err != nil {
		t.Fatal(err)
	}
	second := mustRequestJSON[ChatSessionResponse](c, "POST", path, `{"content":"continue"}`).Data
	if second.Status != "completed" || second.TaskID != first.TaskID || second.LatestRunID == first.LatestRunID || second.Workspace != first.Workspace {
		t.Fatalf("follow-up did not continue in the same workspace: %+v", second)
	}
	run := mustRequestJSON[TaskRunResponse](c, "GET", "/hecate/v1/tasks/"+second.TaskID+"/runs/"+second.LatestRunID, "").Data
	if run.WorkspacePath != first.Workspace {
		t.Fatalf("follow-up run workspace = %q, want %q", run.WorkspacePath, first.Workspace)
	}
	if body, err := os.ReadFile(filepath.Join(run.WorkspacePath, "note.txt")); err != nil || string(body) != "keep me" {
		t.Fatalf("follow-up run lost the workspace file: body=%q err=%v", body, err)
	}
}

func createNamedTeammateChat(t *testing.T, c apiTestClient) (teammateResponse, ChatSessionItem) {
	t.Helper()
	member := mustRequestJSONStatus[teammateEnvelope[teammateResponse]](c, 201, "POST", teammatePath,
		`{"name":"Athena","description":"Private directory notes"}`).Data
	created := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath,
		fmt.Sprintf(`{"teammate_id":%q,"workspace_mode":"persistent","provider":"openai","model":"gpt-4o-mini"}`, member.ID)).Data
	return member, created
}

func TestChatTeammate_RenameKeepsSnapshotAndDeletionBlocksNewTurns(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	member, created := createNamedTeammateChat(t, c)
	want := ChatTeammateItem{ID: member.ID, Name: "Athena"}
	path := teammateChatsPath + "/" + created.ID
	c.mustRequestStatus(200, "PUT", teammatePath+"/"+member.ID, `{"name":"Renamed teammate"}`)
	const body = `{"content":"start","client_request_id":"start-chat"}`
	sent := mustRequestJSON[ChatSessionResponse](c, "POST", path+"/messages", body).Data
	if sent.Status != "completed" || sent.Teammate == nil || *sent.Teammate != want || sent.TaskID == "" {
		t.Fatalf("renamed teammate lost original attribution: %+v", sent)
	}
	prompt := projectJourneyJSON(t, provider.LastRequest().Messages)
	for _, private := range []string{member.ID, member.Name, member.Description, "Renamed teammate"} {
		if strings.Contains(prompt, private) {
			t.Fatalf("teammate metadata %q leaked into the provider request", private)
		}
	}
	c.mustRequestStatus(200, "DELETE", teammatePath+"/"+member.ID, "")
	c.mustRequestStatus(409, "POST", path+"/messages", `{"content":"continue"}`)
	replay := mustRequestJSON[ChatSessionResponse](c, "POST", path+"/messages", body)
	if replay.MessageRequest == nil || !replay.MessageRequest.Replay {
		t.Fatalf("expected replay of committed message, got %+v", replay.MessageRequest)
	}
	stored := mustRequestJSON[ChatSessionResponse](c, "GET", path, "").Data
	if stored.Teammate == nil || *stored.Teammate != want || len(stored.Messages) != 2 || stored.LatestRunID != sent.LatestRunID || provider.CallCount() != 1 {
		t.Fatalf("deleted identity changed history or dispatched new work: calls=%d chat=%+v", provider.CallCount(), stored)
	}
	list := mustRequestJSON[ChatSessionsResponse](c, "GET", teammateChatsPath, "").Data
	if len(list) != 1 || list[0].Teammate == nil || *list[0].Teammate != want {
		t.Fatalf("listed history lost teammate attribution: %+v", list)
	}
}

func TestChatTeammate_OnlyPersonalConversationCanStartBackingTaskAttempts(t *testing.T) {
	for _, owner := range []string{"personal", "named"} {
		t.Run(owner, func(t *testing.T) {
			c, provider := newTeammateChatClient(t)
			var created ChatSessionItem
			if owner == "personal" {
				created = mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath,
					`{"teammate_id":"personal","provider":"openai","model":"gpt-4o-mini"}`).Data
			} else {
				_, created = createNamedTeammateChat(t, c)
			}
			path := teammateChatsPath + "/" + created.ID + "/messages"
			first := mustRequestJSON[ChatSessionResponse](c, "POST", path, `{"content":"start"}`).Data
			if first.Status != "completed" || first.TaskID == "" || first.LatestRunID == "" || first.Workspace == "" {
				t.Fatalf("expected a completed chat-backed run: %+v", first)
			}
			task := "/hecate/v1/tasks/" + first.TaskID
			run := task + "/runs/" + first.LatestRunID
			if item := mustRequestJSON[TaskResponse](c, "GET", task, "").Data; !item.ConversationTurnRequired || item.Teammate != nil {
				t.Fatal("expected a conversation-owned Task without personal attribution")
			}
			for _, attempt := range []struct{ path, body string }{
				{run + "/continue", `{"prompt":"outside Chat"}`},
				{run + "/retry", `{}`},
				{run + "/retry-from-model-call", `{"model_call_index":1}`},
				{task + "/start", `{}`},
			} {
				rec := c.mustRequestStatus(409, "POST", attempt.path, attempt.body)
				if !strings.Contains(rec.Body.String(), "personal conversation") {
					t.Fatalf("%s: expected guidance back to the conversation, got %s", attempt.path, rec.Body.String())
				}
			}
			runs := mustRequestJSON[TaskRunsResponse](c, "GET", task+"/runs", "").Data
			if len(runs) != 1 || runs[0].ID != first.LatestRunID || provider.CallCount() != 1 {
				t.Fatalf("admitted work outside Chat: calls=%d runs=%+v", provider.CallCount(), runs)
			}
			next := mustRequestJSON[ChatSessionResponse](c, "POST", path, `{"content":"continue"}`).Data
			if next.Status != "completed" || next.TaskID != first.TaskID || next.LatestRunID == first.LatestRunID ||
				next.Workspace != first.Workspace || len(next.Messages) != 4 || provider.CallCount() != 2 {
				t.Fatalf("failed to continue through the owning conversation: %+v", next)
			}
		})
	}
}

func TestChatTeammate_OnlyPersonalConversationCanResumeFailedWork(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	provider.err = errors.New("provider unavailable")
	_, session := createNamedTeammateChat(t, c)
	path := teammateChatsPath + "/" + session.ID + "/messages"
	first := mustRequestJSON[ChatSessionResponse](c, "POST", path, `{"content":"start"}`).Data
	if first.Status != "failed" || first.LatestRunID == "" {
		t.Fatalf("expected a failed turn, got %+v", first)
	}
	task := "/hecate/v1/tasks/" + first.TaskID
	rec := c.mustRequestStatus(409, "POST", task+"/runs/"+first.LatestRunID+"/resume", `{}`)
	if !strings.Contains(rec.Body.String(), "personal conversation") {
		t.Fatalf("expected guidance back to the conversation, got %s", rec.Body.String())
	}
	if runs := mustRequestJSON[TaskRunsResponse](c, "GET", task+"/runs", "").Data; len(runs) != 1 {
		t.Fatalf("resumed outside Chat: %d attempts", len(runs))
	}
}

func TestTaskItem_ConversationTurnRequired(t *testing.T) {
	member := types.TaskTeammate{TeammateID: "member", MembershipRevision: "rev"}
	for _, tc := range []struct {
		name string
		task types.Task
		want bool
	}{
		{"personal", types.Task{OriginKind: "chat", PersonalTeammateID: "private-contact"}, true},
		{"project", types.Task{OriginKind: "chat", ProjectID: "p", Teammate: member}, true},
		{"legacy chat", types.Task{OriginKind: "chat"}, false},
		{"assignment", types.Task{OriginKind: "project_work_item", ProjectID: "p", Teammate: member}, false},
		{"responsibility", types.Task{ProjectID: "p", Teammate: member}, false},
	} {
		wire := projectJourneyJSON(t, renderTaskItem(tc.task))
		if strings.Contains(wire, "private-contact") || strings.Contains(wire, `"conversation_turn_required":true`) != tc.want {
			t.Errorf("%s: unexpected conversation ownership response: %s", tc.name, wire)
		}
	}
}

func TestChatTeammate_DeletionBlocksNewBackingTaskAttempts(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	member, created := createNamedTeammateChat(t, c)
	sent := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath+"/"+created.ID+"/messages", `{"content":"start"}`).Data
	if sent.Status != "completed" || sent.TaskID == "" || sent.LatestRunID == "" {
		t.Fatalf("expected a completed chat-backed run: %+v", sent)
	}
	task := "/hecate/v1/tasks/" + sent.TaskID
	run := task + "/runs/" + sent.LatestRunID
	c.mustRequestStatus(200, "DELETE", teammatePath+"/"+member.ID, "")
	removed := c.mustRequestStatus(409, "POST", run+"/continue", `{"prompt":"new prompt outside chat"}`)
	if !strings.Contains(removed.Body.String(), "removed from the directory") {
		t.Fatalf("expected removed contact guidance, got %s", removed.Body.String())
	}
	c.mustRequestStatus(409, "POST", run+"/retry", `{}`)
	c.mustRequestStatus(409, "POST", run+"/retry-from-model-call", `{"model_call_index":1}`)
	c.mustRequestStatus(409, "POST", task+"/start", `{}`)
	runs := mustRequestJSON[TaskRunsResponse](c, "GET", task+"/runs", "").Data
	if len(runs) != 1 || runs[0].ID != sent.LatestRunID || provider.CallCount() != 1 {
		t.Fatalf("new work admitted after deletion: calls=%d runs=%+v", provider.CallCount(), runs)
	}
}

func TestChatTeammate_DeletionOfBackingTaskBlocksFollowUpBeforeCommit(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	created := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath,
		`{"teammate_id":"personal","provider":"openai","model":"gpt-4o-mini"}`).Data
	path := teammateChatsPath + "/" + created.ID
	first := mustRequestJSON[ChatSessionResponse](c, "POST", path+"/messages", `{"content":"start"}`).Data
	if first.Status != "completed" || first.TaskID == "" || first.Workspace == "" || len(first.Messages) != 2 {
		t.Fatalf("expected a completed turn in a managed workspace: %+v", first)
	}
	c.mustRequestStatus(204, "DELETE", "/hecate/v1/tasks/"+first.TaskID, "")
	c.mustRequestStatus(409, "POST", path+"/messages", `{"content":"continue"}`)
	stored := mustRequestJSON[ChatSessionResponse](c, "GET", path, "").Data
	if len(stored.Messages) != len(first.Messages) || stored.Workspace != first.Workspace || stored.LatestRunID != first.LatestRunID || provider.CallCount() != 1 {
		t.Fatalf("follow-up with missing task changed the chat: calls=%d chat=%+v", provider.CallCount(), stored)
	}
}

func TestChatTeammate_RejectsIncompatibleSessions(t *testing.T) {
	t.Parallel()
	h, server := newProjectWorkTestServer()
	if _, err := h.agentProfiles.Create(t.Context(), agentprofiles.Profile{
		ID: "text", Name: "Text only", Surface: agentprofiles.SurfaceHecateChat, ToolsEnabled: false,
	}); err != nil {
		t.Fatal(err)
	}
	c := newAPITestClient(t, server)
	c.mustRequestStatus(404, "POST", teammateChatsPath, `{"teammate_id":"unknown"}`)
	for _, tc := range []struct{ name, body string }{
		{"empty ID", `{"teammate_id":""}`},
		{"external agent", `{"teammate_id":"personal","agent_id":"claude_code"}`},
		{"project", `{"teammate_id":"personal","project_id":"project"}`},
		{"in place", `{"teammate_id":"personal","workspace_mode":"in_place"}`},
		{"ephemeral", `{"teammate_id":"personal","workspace_mode":"ephemeral"}`},
		{"source folder", fmt.Sprintf(`{"teammate_id":"personal","workspace":%q}`, t.TempDir())},
		{"skills", `{"teammate_id":"personal","workspace_skills":[{"path":".agents/skills/review/SKILL.md","sha256":"digest"}]}`},
		{"tools off preset", `{"teammate_id":"personal","agent_preset_id":"text"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			newAPITestClient(t, server).mustRequestStatus(400, "POST", teammateChatsPath, tc.body)
		})
	}
	if sessions := mustRequestJSON[ChatSessionsResponse](c, "GET", teammateChatsPath, "").Data; len(sessions) != 0 {
		t.Fatalf("rejected creates left %d sessions", len(sessions))
	}
}

func TestChatTeammate_RejectsDirectAndSourceWorkspaceTurnsBeforeCommit(t *testing.T) {
	c, provider := newTeammateChatClient(t)
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath,
		`{"teammate_id":"personal","provider":"openai","model":"gpt-4o-mini"}`).Data
	path := teammateChatsPath + "/" + session.ID
	c.mustRequestStatus(409, "PATCH", path+"/settings", `{"workspace_mode":"in_place"}`)
	c.mustRequestStatus(400, "POST", path+"/messages", `{"content":"direct","tools_enabled":false}`)
	c.mustRequestStatus(400, "POST", path+"/messages", fmt.Sprintf(`{"content":"use this folder","workspace":%q}`, t.TempDir()))
	rejected := mustRequestJSONStatus[struct {
		Error struct {
			Type           string `json:"type"`
			OperatorAction string `json:"operator_action"`
		} `json:"error"`
	}](c, 422, "POST", path+"/messages", `{"content":"no fallback","model":"text-only"}`).Error
	if rejected.Type != errCodeModelCapability || !strings.Contains(rejected.OperatorAction, "Connections") ||
		strings.Contains(rejected.OperatorAction, "direct model chat") {
		t.Fatalf("expected tool-capable model guidance for teammate conversation: %+v", rejected)
	}
	stored := mustRequestJSON[ChatSessionResponse](c, "GET", path, "").Data
	if stored.WorkspaceMode != chat.WorkspaceModePersistent || stored.Model != session.Model {
		t.Fatalf("rejected changes persisted: mode=%q model=%q", stored.WorkspaceMode, stored.Model)
	}
	tasks := mustRequestJSON[TasksResponse](c, "GET", "/hecate/v1/tasks", "").Data
	if provider.CallCount() != 0 || len(stored.Messages) != 0 || stored.Workspace != "" || len(tasks) != 0 {
		t.Fatalf("rejected turns: calls=%d messages=%d workspace=%q tasks=%d", provider.CallCount(), len(stored.Messages), stored.Workspace, len(tasks))
	}
}
