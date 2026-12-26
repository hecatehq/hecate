package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/internal/providers"
	"github.com/hecatehq/hecate/pkg/types"
)

const delegateTool = "delegate_to_teammate"

type delegationProvider struct {
	*fakeProvider
	pauseAt int
	started chan struct{}
	release chan struct{}
}

func (p *delegationProvider) Chat(ctx context.Context, req types.ChatRequest) (*types.ChatResponse, error) {
	resp, err := p.fakeProvider.Chat(ctx, req)
	if p.pauseAt == p.CallCount() {
		close(p.started)
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-p.release:
		}
	}
	return resp, err
}

func delegateCall(t *testing.T, id, brief string) *types.ChatResponse {
	t.Helper()
	args := projectJourneyJSON(t, map[string]string{"teammate_id": id, "brief": brief})
	return &types.ChatResponse{Model: "gpt-4o-mini", Choices: []types.ChatChoice{{
		FinishReason: "tool_calls",
		Message: types.Message{Role: "assistant", ToolCalls: []types.ToolCall{{
			ID: "call_delegate", Type: "function", Function: types.ToolCallFunction{Name: delegateTool, Arguments: args},
		}}},
	}}}
}

func delegationAnswer(text string) *types.ChatResponse {
	return &types.ChatResponse{Model: "gpt-4o-mini", Choices: []types.ChatChoice{{
		FinishReason: "stop", Message: types.Message{Role: "assistant", Content: text},
	}}}
}

func offersDelegation(req types.ChatRequest) bool {
	return slices.ContainsFunc(req.Tools, func(tool types.Tool) bool { return tool.Function.Name == delegateTool })
}

type delegationFixture struct {
	apiTestClient
	provider        *delegationProvider
	projectID, path string
	lead            TaskTeammateResponse
	worker          teammateResponse
	target          map[string]string
}

func newDelegationFixture(t *testing.T, pauseAt int, configure ...func(*Handler)) delegationFixture {
	t.Helper()
	t.Setenv("TMPDIR", t.TempDir())
	p := &delegationProvider{
		fakeProvider: &fakeProvider{name: "openai", response: delegationAnswer("Back with the lead.")},
		pauseAt:      pauseAt, started: make(chan struct{}), release: make(chan struct{}),
	}
	h := newTestAPIHandlerWithSettings(quietLogger(), []providers.Provider{p}, config.Config{}, nil)
	for _, setup := range configure {
		setup(h)
	}
	c := newAPITestClient(t, NewServer(quietLogger(), h))
	projectID := createProjectForWorkTest(t, c.handler).Data.ID
	project := "/hecate/v1/projects/" + projectID
	lead := addAssignmentTeammate(t, c, project, "", "Hermes")
	worker := createChatPolicyTeammate(t, c)
	link := mustRequestJSON[teammateEnvelope[rosterMemberResponse]](c, "PUT", project+"/roster/"+worker.ID, "{}").Data
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectTeammateChatBody(t, projectID, lead)).Data
	p.responses = []*types.ChatResponse{delegateCall(t, worker.ID, "Check the proposed release."), delegationAnswer("Missing migration notes.")}
	return delegationFixture{c, p, projectID, teammateChatsPath + "/" + session.ID, lead, worker, map[string]string{
		"teammate_id": worker.ID, "expected_membership_revision": link.MembershipRevision, "expected_execution_revision": worker.ExecutionRevision,
	}}
}

func (f delegationFixture) payload(targets ...map[string]string) map[string]any {
	return map[string]any{
		"content": "Arrange a release review.", "client_request_id": "review",
		"teammate_id": f.lead.TeammateID, "expected_membership_revision": f.lead.MembershipRevision,
		"delegation_targets": targets,
	}
}

type failWorkerAppend struct {
	chat.Store
	assistants int
}

func (s *failWorkerAppend) AppendMessage(ctx context.Context, id string, m chat.Message) (chat.Session, error) {
	if m.Role == "assistant" {
		s.assistants++
		if s.assistants == 2 {
			return chat.Session{}, errors.New("failed to persist worker row")
		}
	}
	return s.Store.AppendMessage(ctx, id, m)
}

func TestTeammateDelegation_InterruptedBriefExcludedFromHistory(t *testing.T) {
	f := newDelegationFixture(t, 0, func(h *Handler) { h.agentChat = &failWorkerAppend{Store: h.agentChat} })
	f.mustRequestStatus(500, "POST", f.path+"/messages", projectJourneyJSON(t, f.payload(f.target)))
	if f.provider.CallCount() != 1 {
		t.Fatal("expected interruption after the first lead response")
	}
	other := addAssignmentTeammate(t, f.apiTestClient, "/hecate/v1/projects/"+f.projectID, "", "Apollo")
	f.mustRequestStatus(200, "POST", f.path+"/messages", projectTeammateTurnBody(t, other, "New work", "follow-up"))
	history := projectJourneyJSON(t, f.provider.LastRequest().Messages)
	if !strings.Contains(history, "New work") || strings.Contains(history, "Check the proposed release.") || strings.Contains(history, "Arrange a release review.") {
		t.Fatal("interrupted handoff was treated as a completed exchange")
	}
}

type stopAfterDelegationCommit struct {
	chat.Store
	live *agentChatLive
}

func (s stopAfterDelegationCommit) CommitMessageRequest(ctx context.Context, lease chat.MessageRequestLease, m chat.Message) (chat.Session, error) {
	session, err := s.Store.CommitMessageRequest(ctx, lease, m)
	if err == nil {
		// Stop closes admission first, before it looks for an active Run.
		closure := s.live.closeSessionLifecycle(session.ID)
		closure.release()
	}
	return session, err
}

func TestTeammateDelegation_StopDuringUserCommit(t *testing.T) {
	f := newDelegationFixture(t, 0, func(h *Handler) { h.agentChat = stopAfterDelegationCommit{h.agentChat, h.agentChatLive} })
	body := projectJourneyJSON(t, f.payload(f.target))
	for range 2 {
		s := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "POST", f.path+"/messages", body).Data
		if len(s.Messages) != 2 || s.Messages[1].Status != "cancelled" || s.Status != "cancelled" || s.TaskID != "" || f.provider.CallCount() != 0 {
			t.Fatalf("committed turn must settle cancelled without dispatch: status=%q rows=%d calls=%d", s.Status, len(s.Messages), f.provider.CallCount())
		}
	}
}

func TestTeammateDelegation_ReconnectBetweenRuns(t *testing.T) {
	var live *agentChatLive
	f := newDelegationFixture(t, 0, func(h *Handler) { live = h.agentChatLive })
	body := projectJourneyJSON(t, f.payload(f.target))
	post := func() ChatSessionResponse {
		return mustRequestJSON[ChatSessionResponse](f.apiTestClient, "POST", f.path+"/messages", body)
	}
	session := post().Data
	if session.Status != "completed" {
		t.Fatal("expected a settled task")
	}
	lifecycle := live.snapshotLifecycle(session.ID)
	defer lifecycle.release()
	if live.registerTurn(lifecycle, func() {}) != agentChatTurnAccepted {
		t.Fatal("register")
	}
	defer live.clearTurn(session.ID)
	live.setDelegating(session.ID, true)
	get := func() ChatSessionItem {
		return mustRequestJSON[ChatSessionResponse](f.apiTestClient, "GET", f.path, "").Data
	}
	list := mustRequestJSON[ChatSessionsResponse](f.apiTestClient, "GET", teammateChatsPath, "").Data
	if len(list) != 1 || list[0].Status != "running" || get().Status != "running" || post().Data.Status != "running" {
		t.Fatal("terminal task exposed as a settled turn during delegation")
	}
	live.setDelegating(session.ID, false)
	if get().Status != "completed" || f.provider.CallCount() != 3 {
		t.Fatal("reconnect changed durable state or started another task")
	}
}

func TestTeammateDelegation_TasksStayAttributedAcrossOneTurn(t *testing.T) {
	f := newDelegationFixture(t, 0)
	server := httptest.NewServer(f.handler)
	t.Cleanup(server.Close)
	stream := startStreamCollector(t, server.URL, strings.TrimPrefix(f.path, teammateChatsPath+"/"))
	body := projectJourneyJSON(t, f.payload(f.target))
	path := f.path + "/messages"
	response := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "POST", path, body)
	s := response.Data
	if s.Status != "completed" || s.Workspace == "" || s.TurnsUsed != 1 || len(s.Messages) != 4 ||
		f.provider.CallCount() != 3 || s.AgentPreset != nil {
		t.Fatalf("want lead, reviewer, lead in one operator turn; status=%s turns=%d rows=%d calls=%d", s.Status, s.TurnsUsed, len(s.Messages), f.provider.CallCount())
	}
	user, first, worker, last := s.Messages[0], s.Messages[1], s.Messages[2], s.Messages[3]
	var settled ChatSessionResponse
	done := stream.awaitFrame(t, "done", 5*time.Second)
	if err := json.Unmarshal([]byte(done.Data), &settled); err != nil || settled.Data.LatestRunID != last.RunID || len(settled.Data.Messages) != 4 {
		t.Fatal("chat stream ended before the lead returned")
	}
	if user.Role != "user" || user.TurnID == "" || user.TaskID == "" || user.TaskID != first.TaskID || user.RunID != first.RunID ||
		s.TaskID != last.TaskID || s.LatestRunID != last.RunID || last.Content != "Back with the lead." {
		t.Fatal("original user link overwritten or session does not point at the final response")
	}
	requireProjectChatTeammate(t, user.Teammate, f.projectID, f.lead)
	requireProjectChatTeammate(t, first.Teammate, f.projectID, f.lead)
	requireProjectChatTeammate(t, last.Teammate, f.projectID, f.lead)
	if worker.Teammate == nil || worker.Teammate.ID != f.worker.ID || worker.Teammate.ExecutionRevision != f.worker.ExecutionRevision ||
		worker.Content != "Missing migration notes." {
		t.Fatal("reviewer identity, policy revision or answer lost")
	}
	seen := map[string]bool{}
	for _, m := range s.Messages[1:] {
		if m.Role != "assistant" || m.Status != "completed" || m.TurnID != user.TurnID || !m.ToolsEnabled ||
			m.Workspace != s.Workspace || m.TaskID == "" || seen[m.TaskID] || m.RunID == "" || m.TurnKind != chat.TurnKindHecateTask {
			t.Fatalf("bad assistant task link: %+v", m)
		}
		seen[m.TaskID] = true
		if m.ContextPacket == nil || m.ContextPacket.Refs == nil || m.ContextPacket.Refs.MessageID != m.ID ||
			m.ContextPacket.Refs.TaskID != m.TaskID || m.ContextPacket.Refs.RunID != m.RunID {
			t.Fatal("context inspector points at the wrong delegation hop")
		}
		task := mustRequestJSON[TaskResponse](f.apiTestClient, "GET", "/hecate/v1/tasks/"+m.TaskID, "").Data
		if task.Teammate == nil || task.Teammate.TeammateID != m.Teammate.ID || task.OriginID != s.ID ||
			task.OriginKind != "chat" || task.ProjectID != f.projectID || task.WorkspaceMode != chat.WorkspaceModePersistent {
			t.Fatal("task lost chat or roster ownership")
		}
		if m.ID == worker.ID {
			if task.AgentPresetID != f.worker.AgentPresetID || !task.SandboxReadOnly || task.AgentPresetApprovalPolicy != "require" ||
				!strings.Contains(task.SystemPrompt, "Compare the release manifests.") || !strings.Contains(task.Prompt, "Check the proposed release.") {
				t.Fatal("delegation did not use the reviewer's instructions, permissions and brief")
			}
		} else if task.AgentPresetID != "" || task.SandboxReadOnly || task.SandboxNetwork || strings.Contains(task.SystemPrompt, "Compare the release manifests.") {
			t.Fatal("lead inherited reviewer's policy")
		}
	}
	leadPrompt := projectJourneyJSON(t, f.provider.LastRequest().Messages)
	if !strings.Contains(leadPrompt, worker.Content) || strings.Contains(leadPrompt, f.worker.ExecutionRevision) ||
		strings.Contains(leadPrompt, f.worker.Description) || strings.Contains(leadPrompt, "Compare the release manifests.") {
		t.Fatal("lead should receive the report, not private reviewer metadata or instructions")
	}
	replay := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "POST", path, body)
	if replay.MessageRequest == nil || !replay.MessageRequest.Replay || replay.MessageRequest.CommittedMessageID != user.ID ||
		replay.Data.TaskID != s.TaskID || len(replay.Data.Messages) != 4 || f.provider.CallCount() != 3 {
		t.Fatal("same-key replay did not settle on the complete turn")
	}
	f.mustRequestStatus(409, "POST", path, projectTeammateTurnBody(t, f.lead, "Arrange a release review.", "review"))
	f.mustRequestStatus(200, "POST", path, projectTeammateTurnBody(t, f.lead, "Continue.", "next"))
	if f.provider.CallCount() != 4 || offersDelegation(f.provider.LastRequest()) {
		t.Fatal("delegation authority outlived the approved turn")
	}
}

func TestTeammateDelegation_RejectsAmbiguousAndStaleScopes(t *testing.T) {
	f := newDelegationFixture(t, 0)
	lead := map[string]string{"teammate_id": f.lead.TeammateID, "expected_membership_revision": f.lead.MembershipRevision}
	stale := map[string]string{"teammate_id": f.worker.ID, "expected_membership_revision": "stale", "expected_execution_revision": f.worker.ExecutionRevision}
	unreviewed := map[string]string{"teammate_id": f.worker.ID, "expected_membership_revision": f.target["expected_membership_revision"]}
	path := f.path + "/messages"
	valid := projectJourneyJSON(t, f.payload(f.target))
	for _, invalid := range []string{
		strings.Replace(valid, `"delegation_targets":[`, `"delegation_targets":[],"delegation_targets":[`, 1),
		strings.Replace(valid, `"delegation_targets":[{`, `"delegation_targets":[{"teammate_id":"different",`, 1),
		strings.Replace(valid, `"expected_execution_revision":`, `"Expected_execution_revision":`, 1),
		strings.Replace(valid, `"expected_execution_revision":`, `"extra":"unexpected","expected_execution_revision":`, 1),
	} {
		f.mustRequestStatus(400, "POST", path, invalid)
	}
	for _, bad := range []map[string]any{
		f.payload(lead), f.payload(f.target, f.target), f.payload(lead, f.target, f.target),
		f.payload(map[string]string{"teammate_id": f.worker.ID}),
	} {
		f.mustRequestStatus(400, "POST", path, projectJourneyJSON(t, bad))
	}
	for field, value := range map[string]any{
		"teammate_recall_token": "not-reviewed", "attachment_ids": []string{"unavailable"},
		"mcp_servers": []map[string]string{{"name": "custom", "command": "example"}},
	} {
		bad := f.payload(f.target)
		bad[field] = value
		f.mustRequestStatus(400, "POST", path, projectJourneyJSON(t, bad))
	}
	for _, bad := range []map[string]string{stale, unreviewed} {
		f.mustRequestStatus(409, "POST", path, projectJourneyJSON(t, f.payload(bad)))
	}
	stored := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "GET", f.path, "").Data
	if len(stored.Messages) != 0 || stored.TaskID != "" || f.provider.CallCount() != 0 {
		t.Fatal("invalid delegation request started work")
	}
}

func TestTeammateDelegation_BoundedSerialRequests(t *testing.T) {
	f := newDelegationFixture(t, 0)
	other := addAssignmentTeammate(t, f.apiTestClient, "/hecate/v1/projects/"+f.projectID, "", "Apollo")
	target := map[string]string{"teammate_id": other.TeammateID, "expected_membership_revision": other.MembershipRevision}
	f.provider.responses = []*types.ChatResponse{
		delegateCall(t, other.TeammateID, "Prepare the manifest."), delegationAnswer("Prepared."),
		delegateCall(t, f.worker.ID, "Check the manifest."), delegationAnswer("Missing release date."),
		delegateCall(t, other.TeammateID, "Add the date."), delegationAnswer("Updated."),
	}
	s := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "POST", f.path+"/messages", projectJourneyJSON(t, f.payload(f.target, target))).Data
	if s.Status != "completed" || f.provider.CallCount() != 7 || len(s.Messages) != 8 || offersDelegation(f.provider.LastRequest()) {
		t.Fatalf("want 3 bounded handoffs, then a lead without delegation; status=%s calls=%d rows=%d", s.Status, f.provider.CallCount(), len(s.Messages))
	}
	for i, id := range []string{f.lead.TeammateID, other.TeammateID, f.lead.TeammateID, f.worker.ID, f.lead.TeammateID, other.TeammateID, f.lead.TeammateID} {
		m := s.Messages[i+1]
		if m.Teammate == nil || m.Teammate.ID != id || m.Workspace != s.Workspace {
			t.Fatalf("wrong recipient or workspace on hop %d", i)
		}
	}
	prompt := projectJourneyJSON(t, f.provider.LastRequest().Messages)
	for _, report := range []string{"Prepared.", "Missing release date.", "Updated."} {
		if !strings.Contains(prompt, report) {
			t.Fatalf("lead lost report %q", report)
		}
	}
	f.mustRequestStatus(200, "POST", f.path+"/messages", projectTeammateTurnBody(t, other, "What did the lead decide?", "follow-up"))
	history := projectJourneyJSON(t, f.provider.LastRequest().Messages)
	if !strings.Contains(history, s.Messages[0].Content) || !strings.Contains(history, s.Messages[7].Content) ||
		strings.Contains(history, "Missing release date.") || strings.Contains(history, "Check the manifest.") {
		t.Fatal("future project handoff must include only the operator request and final lead answer")
	}
}

func delegationListCall() *types.ChatResponse {
	return &types.ChatResponse{Model: "gpt-4o-mini", Choices: []types.ChatChoice{{
		FinishReason: "tool_calls",
		Message: types.Message{Role: "assistant", ToolCalls: []types.ToolCall{{
			ID: "call_list", Type: "function", Function: types.ToolCallFunction{Name: "list_dir", Arguments: `{"path":"."}`},
		}}},
	}}}
}

func TestTeammateDelegation_WorkerMustStillObtainApproval(t *testing.T) {
	f := newDelegationFixture(t, 0)
	f.provider.responses = slices.Insert(f.provider.responses, 1, delegationListCall())
	server := httptest.NewServer(f.handler)
	t.Cleanup(server.Close)
	stream := startStreamCollector(t, server.URL, strings.TrimPrefix(f.path, teammateChatsPath+"/"))
	body := projectJourneyJSON(t, f.payload(f.target))
	sent := make(chan *httptest.ResponseRecorder, 1)
	go func() { sent <- performRequest(t, f.handler, "POST", f.path+"/messages", body) }()
	defer func() {
		if t.Failed() {
			performRequest(t, f.handler, "POST", f.path+"/cancel", "{}")
		}
	}()
	var turn ChatSessionResponse
	for turn.Data.Status != "awaiting_approval" {
		frame := stream.awaitFrame(t, "snapshot", 5*time.Second)
		if err := json.Unmarshal([]byte(frame.Data), &turn); err != nil {
			t.Fatal(err)
		}
	}
	worker := turn.Data
	if len(worker.Messages) != 3 || worker.Messages[2].Teammate == nil || worker.Messages[2].Teammate.ID != f.worker.ID ||
		worker.Messages[2].TaskID != worker.TaskID || f.provider.CallCount() != 2 {
		t.Fatal("must pause on the worker's task before returning to the lead")
	}
	path := "/hecate/v1/tasks/" + worker.TaskID + "/approvals"
	approvals := mustRequestJSON[TaskApprovalsResponse](f.apiTestClient, "GET", path, "").Data
	if len(approvals) != 1 || approvals[0].RunID != worker.LatestRunID || approvals[0].Status != "pending" {
		t.Fatal("expected a pending worker approval")
	}
	f.mustRequestStatus(200, "POST", path+"/"+approvals[0].ID+"/resolve", `{"decision":"approve"}`)
	rec := waitForStateMutationRecorder(t, sent, "approved delegation")
	done := decodeRecorder[ChatSessionResponse](t, rec).Data
	if rec.Code != 200 || done.Status != "completed" || len(done.Messages) != 4 || done.Messages[2].RunID != worker.LatestRunID ||
		done.TaskID == worker.TaskID || f.provider.CallCount() != 4 {
		t.Fatalf("expected same-run approval resume followed by lead synthesis: http=%d status=%s calls=%d", rec.Code, done.Status, f.provider.CallCount())
	}
}

func TestTeammateDelegation_FencesEachLaunch(t *testing.T) {
	for _, tc := range []struct {
		name    string
		pauseAt int
		status  string
	}{
		{"policy changes during lead work", 1, "failed"},
		{"operator stops the worker", 2, "cancelled"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newDelegationFixture(t, tc.pauseAt)
			release := sync.OnceFunc(func() { close(f.provider.release) })
			defer release()
			body := projectJourneyJSON(t, f.payload(f.target))
			sent := make(chan *httptest.ResponseRecorder, 1)
			go func() { sent <- performRequest(t, f.handler, "POST", f.path+"/messages", body) }()
			awaitSignal(t, f.provider.started, "did not reach paused model call")
			if offersDelegation(f.provider.LastRequest()) != (tc.pauseAt == 1) {
				t.Fatal("only lead may delegate")
			}
			if tc.pauseAt == 1 {
				f.mustRequestStatus(200, "PATCH", teammatePolicyPath, `{"instructions":"Replacement policy.","writes_allowed":true}`)
				release()
			} else {
				f.mustRequestStatus(409, "POST", f.path+"/messages", projectTeammateTurnBody(t, f.lead, "overlap", "overlap"))
				f.mustRequestStatus(http.StatusAccepted, "POST", f.path+"/cancel", "{}")
			}
			rec := waitForStateMutationRecorder(t, sent, "delegation settlement")
			s := decodeRecorder[ChatSessionResponse](t, rec).Data
			if rec.Code != 200 || s.Status != tc.status || f.provider.CallCount() != tc.pauseAt {
				t.Fatalf("delegation continued or lost stop reason: http=%d status=%s calls=%d", rec.Code, s.Status, f.provider.CallCount())
			}
			replay := mustRequestJSON[ChatSessionResponse](f.apiTestClient, "POST", f.path+"/messages", body)
			if replay.MessageRequest == nil || !replay.MessageRequest.Replay || replay.Data.Status != tc.status || f.provider.CallCount() != tc.pauseAt {
				t.Fatal("retry restarted a stopped or invalidated delegation")
			}
		})
	}
}
