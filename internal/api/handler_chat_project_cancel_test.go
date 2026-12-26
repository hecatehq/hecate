package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/internal/providers"
	"github.com/hecatehq/hecate/pkg/types"
)

type drainingProjectChatProvider struct {
	*fakeProvider
	started   chan struct{}
	cancelled chan struct{}
	release   chan struct{}
}

func (p *drainingProjectChatProvider) Chat(ctx context.Context, req types.ChatRequest) (*types.ChatResponse, error) {
	reply, err := p.fakeProvider.Chat(ctx, req)
	if p.CallCount() != 1 {
		return reply, err
	}
	close(p.started)
	select {
	case <-ctx.Done():
		close(p.cancelled)
		<-p.release
	case <-p.release:
	}
	return nil, context.Canceled
}

func TestChatProjectTeammate_CancelledTurnDrainsBeforeWorkspaceReuse(t *testing.T) {
	t.Run("chat stop fences the successor until settlement", func(t *testing.T) {
		testTeammateChatCancellation(t, true, true)
	})
	t.Run("task cancellation drains the previous executor", func(t *testing.T) {
		testTeammateChatCancellation(t, true, false)
	})
}

func TestChatTeammate_PersonalCancellationDrainsBeforeWorkspaceReuse(t *testing.T) {
	testTeammateChatCancellation(t, false, false)
}

func testTeammateChatCancellation(t *testing.T, projectChat, stopFromChat bool) {
	t.Setenv("TMPDIR", t.TempDir())
	provider := &drainingProjectChatProvider{
		fakeProvider: &fakeProvider{name: "openai", response: &types.ChatResponse{
			Model: "gpt-4o-mini",
			Choices: []types.ChatChoice{{
				Message: types.Message{Role: "assistant", Content: "Done."}, FinishReason: "stop",
			}},
		}},
		started: make(chan struct{}), cancelled: make(chan struct{}), release: make(chan struct{}),
	}
	release := sync.OnceFunc(func() { close(provider.release) })
	defer release()
	h := newTestAPIHandlerWithSettings(quietLogger(), []providers.Provider{provider}, config.Config{}, nil)
	c := newAPITestClient(t, NewServer(quietLogger(), h))
	create := `{"teammate_id":"personal","provider":"openai","model":"gpt-4o-mini"}`
	var firstBody, blockedBody, nextBody string
	var projectID string
	var a TaskTeammateResponse
	if projectChat {
		projectID = createProjectForWorkTest(t, c.handler).Data.ID
		project := "/hecate/v1/projects/" + projectID
		a = addAssignmentTeammate(t, c, project, "", "Athena")
		b := addAssignmentTeammate(t, c, project, "", "Hermes")
		create = projectTeammateChatBody(t, projectID, a)
		firstBody = projectTeammateTurnBody(t, a, "cancelled draft 770", "first")
		blockedBody = projectTeammateTurnBody(t, b, "review", "handoff")
		nextBody = projectTeammateTurnBody(t, a, "try again", "next")
	} else {
		const notebook = teammatePath + "/personal/memory"
		const query = "?scope=personal"
		saveRecallLesson(t, c, notebook, query, map[string]any{"action": "add", "expected_revision": "", "text": recallLesson})
		firstBody = projectJourneyJSON(t, map[string]string{
			"content": "cancelled draft 770", "client_request_id": "first",
			"teammate_recall_token": reviewRecallLesson(t, c, notebook, query),
		})
		blockedBody = `{"content":"review","client_request_id":"handoff"}`
		nextBody = `{"content":"try again","client_request_id":"next","start_fresh":true}`
	}
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, create).Data
	path := teammateChatsPath + "/" + session.ID
	post := func(url, body string) <-chan *httptest.ResponseRecorder {
		done := make(chan *httptest.ResponseRecorder, 1)
		go func() { done <- performRequest(t, c.handler, "POST", url, body) }()
		return done
	}
	sent := post(path+"/messages", firstBody)
	awaitSignal(t, provider.started, "first turn did not reach provider")
	waitForChatTaskLink(t, h.agentChat, session.ID)
	cancelPath, wantStatus, wantConflict := path+"/cancel", http.StatusAccepted, errCodeSessionStopping
	if !stopFromChat {
		linked := mustRequestJSON[ChatSessionResponse](c, "GET", path, "").Data
		cancelPath = "/hecate/v1/tasks/" + linked.TaskID + "/runs/" + linked.LatestRunID + "/cancel"
		wantStatus, wantConflict = http.StatusOK, "previous teammate is still stopping"
	}
	cancel := post(cancelPath, "{}")
	awaitSignal(t, provider.cancelled, "operator cancellation did not reach provider")
	rec := waitForStateMutationRecorder(t, sent, "cancelled chat watcher")
	first := decodeRecorder[ChatSessionResponse](t, rec).Data
	if rec.Code != http.StatusOK || first.Status != "cancelled" || first.TaskID == "" || first.LatestRunID == "" ||
		first.Workspace == "" || len(first.Messages) != 2 || first.Messages[1].Status != "cancelled" {
		t.Fatalf("expected a cancelled turn with a managed workspace: %d %s", rec.Code, rec.Body.String())
	}

	// The watcher has released the Chat turn, but its executor still owns the workspace.
	// An exhausted link write leaves only the durable chat origin for recovery.
	unlinked, found, err := h.agentChat.Get(t.Context(), session.ID)
	if err != nil || !found {
		t.Fatalf("load session: found=%v err=%v", found, err)
	}
	unlinked.TaskID, unlinked.LatestRunID = "", ""
	if busy, _ := h.hecateAgentSessionBusy(t.Context(), unlinked); !busy {
		t.Fatal("terminal but undrained unlinked task no longer fenced the workspace")
	}
	handoff := post(path+"/messages", blockedBody)
	conflict := waitForStateMutationRecorder(t, handoff, "handoff during drain")
	if conflict.Code != http.StatusConflict || !strings.Contains(conflict.Body.String(), wantConflict) {
		t.Fatalf("expected a draining executor conflict: %d %s", conflict.Code, conflict.Body.String())
	}
	stored := mustRequestJSON[ChatSessionResponse](c, "GET", path, "").Data
	if len(stored.Messages) != 2 || stored.TaskID != first.TaskID || stored.LatestRunID != first.LatestRunID || provider.CallCount() != 1 {
		t.Fatalf("handoff committed work before executor exit: %+v", stored)
	}
	release()
	if rec := waitForStateMutationRecorder(t, cancel, "operator cancellation"); rec.Code != wantStatus {
		t.Fatalf("cancel = %d, want %d: %s", rec.Code, wantStatus, rec.Body.String())
	}

	// Even the original recipient needs a fresh task after an interrupted turn.
	if busy, _ := h.hecateAgentSessionBusy(t.Context(), unlinked); busy {
		t.Fatal("unlinked task kept the workspace busy after the executor exited")
	}
	// A terminal watcher retains this lease until process exit and output drain.
	writer, err := h.workspaceCoordinator.AcquireWriter(t.Context(), first.Workspace)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Release()
	blocked := c.mustRequestStatus(409, "POST", path+"/messages", nextBody)
	if !strings.Contains(blocked.Body.String(), "active terminals") || provider.CallCount() != 1 {
		t.Fatal("admitted a new turn before terminal cleanup finished")
	}
	writer.Release()
	if !projectChat {
		requireRecallConflict(t, c, path+"/messages", projectJourneyJSON(t, map[string]string{
			"content": "try again", "expected_recall_task_id": first.TaskID, "client_request_id": "next",
		}))
	}
	next := mustRequestJSON[ChatSessionResponse](c, "POST", path+"/messages", nextBody).Data
	if next.Status != "completed" || next.TaskID == "" || next.TaskID == first.TaskID || next.Workspace != first.Workspace ||
		len(next.Messages) != 4 || provider.CallCount() != 2 {
		t.Fatalf("follow-up did not start a fresh task in the original workspace: %+v", next)
	}
	if projectChat {
		requireProjectChatTeammate(t, next.Messages[3].Teammate, projectID, a)
	} else if next.Teammate == nil || next.Teammate.ID != types.PersonalTeammateID {
		t.Fatal("lost the personal owner after cancellation")
	}
	messages := projectJourneyJSON(t, provider.LastRequest().Messages)
	if strings.Contains(messages, "cancelled draft 770") || strings.Contains(messages, recallLesson) {
		t.Fatal("replayed the cancelled request or private lesson")
	}
	run := mustRequestJSON[TaskRunResponse](c, "GET", "/hecate/v1/tasks/"+next.TaskID+"/runs/"+next.LatestRunID, "").Data
	if run.WorkspacePath != first.Workspace {
		t.Fatalf("follow-up run workspace = %q, want %q", run.WorkspacePath, first.Workspace)
	}
	// The durable link can still point at a completed Task if a later
	// segment fails to link. Its terminal must not overlap a retry.
	writer, err = h.workspaceCoordinator.AcquireWriter(t.Context(), next.Workspace)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Release()
	blocked = c.mustRequestStatus(409, "POST", path+"/messages", blockedBody)
	if !strings.Contains(blocked.Body.String(), "active terminals") || provider.CallCount() != 2 {
		t.Fatal("terminal writer bypassed a completed link")
	}
}

func TestChatTeammate_PersonalRejectionBeforeFirstModelCall(t *testing.T) {
	_, p := newTeammateChatClient(t)
	cfg := config.Config{Server: config.ServerConfig{TaskApprovalPolicies: []string{"network_egress"}}}
	h := newTestAPIHandlerWithSettings(quietLogger(), []providers.Provider{p}, cfg, nil)
	c := newAPITestClient(t, NewServer(quietLogger(), h))
	member := createChatPolicyTeammate(t, c)
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectJourneyJSON(t, map[string]string{
		"teammate_id": member.ID, "expected_execution_revision": member.ExecutionRevision,
	})).Data
	path := teammateChatsPath + "/" + session.ID
	send := func(body, previousTaskID, decision string) ChatSessionItem {
		t.Helper()
		done := make(chan *httptest.ResponseRecorder, 1)
		go func() { done <- performRequest(t, c.handler, "POST", path+"/messages", body) }()
		taskID := waitForNewChatTaskLink(t, h.agentChat, session.ID, previousTaskID)
		base := "/hecate/v1/tasks/" + taskID + "/approvals"
		approvals := mustRequestJSON[TaskApprovalsResponse](c, "GET", base, "").Data
		if len(approvals) != 1 || approvals[0].Status != "pending" || approvals[0].Kind != "network_egress" || p.CallCount() != 0 {
			t.Fatal("expected a pending pre-execution approval with no provider call")
		}
		c.mustRequestStatus(200, "POST", base+"/"+approvals[0].ID+"/resolve", `{"decision":"`+decision+`"}`)
		return decodeRecorder[ChatSessionResponse](t, waitForStateMutationRecorder(t, done, "personal turn")).Data
	}
	const original = `{"content":"unapproved request 357","client_request_id":"first"}`
	first := send(original, "", "reject")
	// No model ran, so the first task has no conversation artifact to resume.
	next := send(`{"content":"second request 960","client_request_id":"second"}`, first.TaskID, "approve")
	requireChatReviewTask(t, c, next)
	messages := projectJourneyJSON(t, p.LastRequest().Messages)
	if next.Workspace != first.Workspace || next.Workspace == "" || !strings.Contains(messages, "second request 960") || strings.Contains(messages, "unapproved request 357") {
		t.Fatal("new task lost files or replayed the rejected prompt")
	}
	replayed := mustRequestJSON[ChatSessionResponse](c, "POST", path+"/messages", original).Data
	if replayed.TaskID != next.TaskID || len(replayed.Messages) != 4 || p.CallCount() != 1 {
		t.Fatal("original key started another attempt")
	}
}
