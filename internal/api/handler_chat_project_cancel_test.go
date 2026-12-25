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
		testProjectChatCancellation(t, true)
	})
	t.Run("task cancellation drains the previous executor", func(t *testing.T) {
		testProjectChatCancellation(t, false)
	})
}

func testProjectChatCancellation(t *testing.T, stopFromChat bool) {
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
	projectID := createProjectForWorkTest(t, c.handler).Data.ID
	project := "/hecate/v1/projects/" + projectID
	a := addAssignmentTeammate(t, c, project, "", "Athena")
	b := addAssignmentTeammate(t, c, project, "", "Hermes")
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectTeammateChatBody(t, projectID, a)).Data
	path := teammateChatsPath + "/" + session.ID
	post := func(url, body string) <-chan *httptest.ResponseRecorder {
		done := make(chan *httptest.ResponseRecorder, 1)
		go func() { done <- performRequest(t, c.handler, "POST", url, body) }()
		return done
	}
	sent := post(path+"/messages", projectTeammateTurnBody(t, a, "draft", "first"))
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
	handoff := post(path+"/messages", projectTeammateTurnBody(t, b, "review", "handoff"))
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
	next := mustRequestJSON[ChatSessionResponse](c, "POST", path+"/messages", projectTeammateTurnBody(t, a, "try again", "next")).Data
	if next.Status != "completed" || next.TaskID == "" || next.TaskID == first.TaskID || next.Workspace != first.Workspace ||
		len(next.Messages) != 4 || provider.CallCount() != 2 {
		t.Fatalf("follow-up did not start a fresh task in the original workspace: %+v", next)
	}
	requireProjectChatTeammate(t, next.Messages[3].Teammate, projectID, a)
	run := mustRequestJSON[TaskRunResponse](c, "GET", "/hecate/v1/tasks/"+next.TaskID+"/runs/"+next.LatestRunID, "").Data
	if run.WorkspacePath != first.Workspace {
		t.Fatalf("follow-up run workspace = %q, want %q", run.WorkspacePath, first.Workspace)
	}
}
