package api

import (
	"bytes"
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
	"github.com/hecatehq/hecate/internal/orchestrator"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

func detachedTaskFixture(t *testing.T) (*Handler, chat.Session, types.Task, types.TaskRun) {
	t.Helper()
	ctx := t.Context()
	tasks := taskstate.NewMemoryStore()
	sessions := chat.NewMemoryStore()
	h := &Handler{taskStore: tasks, agentChat: sessions, agentChatLive: newAgentChatLive(agentChatSnapshotConfig{})}
	msg := chat.Message{ID: "ask", Role: "user", TurnID: "turn", TaskID: "task", RunID: "run", ExecutionMode: chat.ExecutionModeHecateTask,
		ToolsEnabled: true, Status: "completed", Workspace: "/work"}
	reply := msg
	reply.ID, reply.Role, reply.Status, reply.StartedAt = "answer", "assistant", "running", time.Now().UTC()
	s, err := sessions.Create(ctx, chat.Session{ID: "conversation", AgentID: chat.DefaultAgentID, Workspace: "/work", WorkspaceMode: chat.WorkspaceModePersistent, Teammate: &chat.TeammateSnapshot{ID: "athena", Name: "Athena"},
		Status: "running", TaskID: "task", LatestRunID: "run", TurnsUsed: 3, Messages: []chat.Message{msg, reply}})
	if err != nil {
		t.Fatal(err)
	}
	task, err := tasks.CreateTask(ctx, types.Task{ID: s.TaskID, OriginID: s.ID, OriginKind: "chat", PersonalTeammateID: "athena", ExecutionKind: "agent_loop"})
	if err != nil {
		t.Fatal(err)
	}
	run, err := tasks.CreateRun(ctx, types.TaskRun{TaskID: task.ID, ID: s.LatestRunID, Status: "completed", FinishedAt: time.Now().UTC()})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tasks.CreateArtifact(ctx, types.TaskArtifact{TaskID: task.ID, RunID: run.ID, ID: "summary", Name: "agent-final-answer.txt", Kind: "summary", Status: "ready", ContentText: "Finished."}); err != nil {
		t.Fatal(err)
	}
	return h, s, task, run
}

func TestDetachedTeammateLegacyTurn(t *testing.T) {
	for _, tc := range []struct{ name, pending, result string }{
		{"approve", "awaiting_approval", "completed"},
		{"reject", "awaiting_approval", "cancelled"},
		{"stop", "queued", "cancelled"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h, s, task, run := detachedTaskFixture(t)
			ctx := t.Context()
			// A continuation can still use a Task created before outcome attribution.
			task.PersonalTeammateID, task.LatestRunID, task.Status = "", run.ID, tc.pending
			run.Status, run.FinishedAt = tc.pending, time.Time{}
			if _, err := h.taskStore.UpdateTask(ctx, task); err != nil {
				t.Fatal(err)
			}
			if _, err := h.taskStore.UpdateRun(ctx, run); err != nil {
				t.Fatal(err)
			}
			if _, err := h.agentChat.UpdateMessage(ctx, s.ID, "answer", func(m *chat.Message) { m.Status = tc.pending }); err != nil {
				t.Fatal(err)
			}
			if _, err := h.agentChat.UpdateSession(ctx, s.ID, func(item *chat.Session) { item.Status = tc.pending }); err != nil {
				t.Fatal(err)
			}
			h.reconcileAgentChatStore(ctx)
			if tc.name == "stop" {
				h.taskRunner = orchestrator.NewRunner(quietLogger(), h.taskStore, nil, orchestrator.Config{})
				req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/cancel", nil)
				req.SetPathValue("id", s.ID)
				rec := httptest.NewRecorder()
				h.HandleCancelChatSession(rec, req)
				if rec.Code != http.StatusAccepted {
					t.Fatalf("stop status=%d body=%s", rec.Code, rec.Body)
				}
				var response ChatSessionResponse
				if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil || response.Data.Status != tc.result {
					t.Fatalf("stop reply status=%q err=%v", response.Data.Status, err)
				}
			} else {
				run.Status, run.FinishedAt = tc.result, time.Now().UTC()
				if _, err := h.taskStore.UpdateRun(ctx, run); err != nil {
					t.Fatal(err)
				}
			}
			read, err := h.readLiveChatSession(ctx, s.ID)
			if err != nil {
				t.Fatal(err)
			}
			saved := read.session
			if busy, status := h.hecateAgentSessionBusy(ctx, saved); busy {
				t.Fatalf("next message blocked by %q after %s", status, tc.name)
			}
			if saved.Status != tc.result || saved.Messages[1].Status != tc.result || saved.TurnsUsed != s.TurnsUsed+1 {
				t.Fatalf("session=%q reply=%q turns=%d", saved.Status, saved.Messages[1].Status, saved.TurnsUsed)
			}
			if tc.result == "completed" && saved.Messages[1].Content != "Finished." {
				t.Fatal("lost the original answer")
			}
			if stored, found, err := h.taskStore.GetTask(ctx, task.ID); err != nil || !found || stored.PersonalTeammateID != "" {
				t.Fatalf("changed attribution while reading the reply, found=%v err=%v", found, err)
			}
		})
	}
}

func TestDetachedTeammateLegacyDeletion(t *testing.T) {
	h, s, task, _ := detachedTaskFixture(t)
	task.PersonalTeammateID = ""
	if _, err := h.taskStore.UpdateTask(t.Context(), task); err != nil {
		t.Fatal(err)
	}
	if status := deleteTeammateTaskForTest(t, h, task.ID); status != http.StatusConflict {
		t.Fatalf("deleting an unrecovered legacy reply returned %d", status)
	}
	if _, err := h.restoreTeammateResult(t.Context(), s); err != nil {
		t.Fatal(err)
	}
	if status := deleteTeammateTaskForTest(t, h, task.ID); status != http.StatusNoContent {
		t.Fatalf("deleting a saved legacy reply returned %d", status)
	}
}

func TestDetachedTeammateLegacyDeletionIgnoresOrdinaryChat(t *testing.T) {
	h, s, task, _ := detachedTaskFixture(t)
	task.PersonalTeammateID = ""
	if _, err := h.taskStore.UpdateTask(t.Context(), task); err != nil {
		t.Fatal(err)
	}
	s.Teammate = nil
	h.agentChat = chat.NewMemoryStore()
	if _, err := h.agentChat.Create(t.Context(), s); err != nil {
		t.Fatal(err)
	}
	if status := deleteTeammateTaskForTest(t, h, task.ID); status != http.StatusNoContent {
		t.Fatalf("ordinary chat deletion returned %d", status)
	}
}

func TestDetachedTeammateReplayProjectsActiveRun(t *testing.T) {
	h, session, _, run := detachedTaskFixture(t)
	ctx := t.Context()
	store := chat.NewMemoryStore()
	h.agentChat = store
	user, reply := session.Messages[0], session.Messages[1]
	session.Messages = nil
	if _, err := store.Create(ctx, session); err != nil {
		t.Fatal(err)
	}
	body := CreateChatMessageRequest{ClientRequestID: "recover-active", Content: "Continue"}
	guard, _, err := beginChatMessageRequest(ctx, h.chatApplication(), session.ID, body)
	if err != nil {
		t.Fatal(err)
	}
	user.Content = body.Content
	if _, err := guard.appendUserMessage(ctx, session.ID, user); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AppendMessage(ctx, session.ID, reply); err != nil {
		t.Fatal(err)
	}
	run.Status = "awaiting_approval"
	if _, err := h.taskStore.UpdateRun(ctx, run); err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	replay := func() {
		t.Helper()
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/messages", bytes.NewReader(data))
		req.SetPathValue("id", session.ID)
		rec := httptest.NewRecorder()
		h.HandleCreateChatMessage(rec, req)
		var got ChatSessionResponse
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &got) != nil ||
			got.MessageRequest == nil || !got.MessageRequest.Replay || got.MessageRequest.CommittedMessageID != user.ID {
			t.Fatalf("expected original request, status=%d body=%s", rec.Code, rec.Body)
		}
		if got.Data.Status != run.Status || len(got.Data.Messages) != 2 || got.Data.Messages[1].Status != run.Status {
			t.Fatalf("replayed status=%q messages=%d, want %s", got.Data.Status, len(got.Data.Messages), run.Status)
		}
	}
	replay()
	if _, err := store.UpdateSession(ctx, session.ID, func(s *chat.Session) {
		s.Status, s.Messages[1].Status = run.Status, run.Status
	}); err != nil {
		t.Fatal(err)
	}
	run.Status = "queued"
	if _, err := h.taskStore.UpdateRun(ctx, run); err != nil {
		t.Fatal(err)
	}
	replay()
}

func TestDetachedTeammateProjectsCurrentProgress(t *testing.T) {
	for _, tc := range []struct{ name, conversation, want string }{
		{"silent tool", `[{"role":"user","content":"Check"},{"role":"assistant","content":"Checked."},{"role":"user","content":"Send"},{"role":"assistant","tool_calls":[{"id":"send"}]}]`, ""},
		{"new progress", `[{"role":"user","content":"Send"},{"role":"assistant","content":"Preparing."}]`, "Preparing."},
		{"unreadable", `[`, "Checked."},
		{"empty", `[]`, "Checked."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h, s, _, run := detachedTaskFixture(t)
			run.Status = "awaiting_approval"
			if _, err := h.taskStore.UpdateRun(t.Context(), run); err != nil {
				t.Fatal(err)
			}
			s.Messages[1].Content = "Checked."
			if _, err := h.taskStore.CreateArtifact(t.Context(), types.TaskArtifact{TaskID: run.TaskID, RunID: run.ID,
				ID: "current", Kind: "agent_conversation", Status: "ready", ContentText: tc.conversation}); err != nil {
				t.Fatal(err)
			}
			got, err := h.restoreTeammateResult(t.Context(), s)
			if err != nil || got.Messages[1].Content != tc.want || got.Status != run.Status || got.TurnsUsed != s.TurnsUsed {
				t.Fatalf("projected reply=%q status=%s turns=%d err=%v", got.Messages[1].Content, got.Status, got.TurnsUsed, err)
			}
		})
	}
}

func TestDetachedTeammateCancelledWithLateApproval(t *testing.T) {
	for _, path := range []string{"watcher", "recovery"} {
		t.Run(path, func(t *testing.T) {
			h, s, task, run := detachedTaskFixture(t)
			ctx := t.Context()
			run.Status = "cancelled"
			if _, err := h.taskStore.UpdateRun(ctx, run); err != nil {
				t.Fatal(err)
			}
			pending := types.TaskApproval{ID: "late", TaskID: task.ID, RunID: run.ID, StepID: "step", Status: "pending", Kind: "shell_exec"}
			if _, err := h.taskStore.CreateApproval(ctx, pending); err != nil {
				t.Fatal(err)
			}
			if _, err := h.taskStore.AppendStep(ctx, types.TaskStep{ID: pending.StepID, TaskID: task.ID, RunID: run.ID,
				Kind: "tool", ApprovalID: pending.ID, Status: "awaiting_approval"}); err != nil {
				t.Fatal(err)
			}
			var got chat.Session
			var err error
			if path == "watcher" {
				got, err = h.finishHecateAgentMessage(ctx, s, "answer", run.Status, "Stopped.", "", s.Messages[1].StartedAt, run.FinishedAt, &run, chat.Timing{})
			} else {
				got, err = h.restoreTeammateResult(ctx, s)
			}
			if err != nil || got.Status != run.Status {
				t.Fatalf("cancelled turn=%s err=%v", got.Status, err)
			}
			var matched int
			for _, a := range got.Messages[1].Activities {
				if a.ApprovalID == pending.ID {
					matched++
					if a.NeedsAction || a.Status == "pending" || a.Status == "awaiting_approval" {
						t.Errorf("stale %s activity, status=%s", a.Type, a.Status)
					}
				}
			}
			if matched != 2 {
				t.Fatalf("expected approval and step, got %d", matched)
			}
			if row, ok, err := h.taskStore.GetApproval(ctx, task.ID, pending.ID); err != nil || !ok || row.Status != "pending" {
				t.Fatal("reading a result must leave the approval decision to the runner")
			}
		})
	}
}

func TestDetachedTeammateTimeoutKeepsTaskApproval(t *testing.T) {
	h, s, _, run := detachedTaskFixture(t)
	run.Status = "awaiting_approval"
	if _, err := h.taskStore.UpdateRun(t.Context(), run); err != nil {
		t.Fatal(err)
	}
	if _, err := h.agentChat.UpdateMessage(t.Context(), s.ID, "answer", func(m *chat.Message) {
		m.Activities = []chat.Activity{{Type: "approval", ApprovalID: "still-open", Status: "pending", NeedsAction: true}}
	}); err != nil {
		t.Fatal(err)
	}
	watcher, cancel := context.WithTimeout(t.Context(), 0)
	defer cancel()
	_, waitErr := h.waitForHecateAgentRun(watcher, run.TaskID, run.ID, s.ID, "answer")
	if !errors.Is(waitErr, context.DeadlineExceeded) {
		t.Fatalf("expected the watcher to time out, got %v", waitErr)
	}
	errorText := hecateTaskWatchErrorText(watcher, waitErr)
	output := hecateAgentFallbackOutput("failed", run.TaskID, run.ID, errorText)
	got, err := h.finishHecateAgentMessage(t.Context(), s, "answer", "failed", output, errorText,
		s.Messages[1].StartedAt, time.Now(), &run, chat.Timing{})
	if err != nil || !slices.ContainsFunc(got.Messages[1].Activities, func(a chat.Activity) bool {
		return a.ApprovalID == "still-open" && a.Status == "pending" && a.NeedsAction
	}) {
		t.Fatalf("watcher timeout hid the active Task approval, err=%v", err)
	}
	reply := got.Messages[1]
	if reply.Status != "failed" || reply.Content != reply.Error || !strings.Contains(reply.Error, "Check Tasks before trying again") {
		t.Fatalf("missing retry guidance on timed-out reply: status=%q content=%q error=%q", reply.Status, reply.Content, reply.Error)
	}
}

func TestHecateTaskWatchKeepsOtherErrors(t *testing.T) {
	if got := hecateTaskWatchErrorText(t.Context(), context.DeadlineExceeded); got != context.DeadlineExceeded.Error() {
		t.Fatalf("a store timeout while the watcher was active changed to %q", got)
	}
	watcher, cancel := context.WithTimeout(t.Context(), 0)
	defer cancel()
	err := errors.New("task unavailable")
	if got := hecateTaskWatchErrorText(watcher, err); got != err.Error() {
		t.Fatalf("a concurrent failure changed to %q", got)
	}
}

func deleteTeammateTaskForTest(t *testing.T, h *Handler, taskID string) int {
	t.Helper()
	req := httptest.NewRequestWithContext(t.Context(), http.MethodDelete, "/tasks/"+taskID, nil)
	req.SetPathValue("id", taskID)
	rec := httptest.NewRecorder()
	h.HandleDeleteTask(rec, req)
	return rec.Code
}

func TestDetachedTeammateDeletionBeforeTaskLink(t *testing.T) {
	h, s, task, _ := detachedTaskFixture(t)
	// A fast worker finished before the gateway linked the first run.
	if _, err := h.agentChat.UpdateSession(t.Context(), s.ID, func(s *chat.Session) {
		s.TaskID, s.LatestRunID = "", ""
	}); err != nil {
		t.Fatal(err)
	}
	if status := deleteTeammateTaskForTest(t, h, task.ID); status != http.StatusConflict {
		t.Fatalf("pre-link deletion status=%d, want conflict", status)
	}
}

type changedTeammateRunStore struct{ taskstate.Store }

func (s changedTeammateRunStore) GetTask(ctx context.Context, id string) (types.Task, bool, error) {
	old, ok, err := s.Store.GetTask(ctx, id)
	if err != nil || !ok {
		return old, ok, err
	}
	next := old
	next.LatestRunID = "after-check"
	if _, err := s.Store.UpdateTask(ctx, next); err != nil {
		return old, false, err
	}
	_, err = s.Store.CreateRun(ctx, types.TaskRun{ID: next.LatestRunID, TaskID: id, Status: "completed"})
	return old, true, err
}

func TestDetachedTeammateDeletionAfterFastContinuation(t *testing.T) {
	h, s, task, _ := detachedTaskFixture(t)
	if _, err := h.restoreTeammateResult(t.Context(), s); err != nil {
		t.Fatal(err)
	}
	// The next turn can start and finish after the gateway reads the Task.
	h.taskStore = changedTeammateRunStore{h.taskStore}
	if status := deleteTeammateTaskForTest(t, h, task.ID); status != http.StatusConflict {
		t.Fatalf("stale deletion status=%d, want conflict", status)
	}
}

func TestDetachedTeammatePreservesResultBeforeTaskDeletion(t *testing.T) {
	h, s, task, _ := detachedTaskFixture(t)
	if status := deleteTeammateTaskForTest(t, h, task.ID); status != http.StatusConflict {
		t.Fatalf("unrecovered reply deletion status=%d, want conflict", status)
	}
	saved, err := h.restoreTeammateResult(t.Context(), s)
	if err != nil || saved.Status != "completed" || saved.Messages[1].Content != "Finished." {
		t.Fatalf("lost reply, status=%q err=%v", saved.Status, err)
	}
	if status := deleteTeammateTaskForTest(t, h, task.ID); status != http.StatusNoContent {
		t.Fatalf("saved reply deletion status=%d, want success", status)
	}
}

func TestDetachedTeammateUsesCurrentSummaryAfterToolCall(t *testing.T) {
	h, s, _, run := detachedTaskFixture(t)
	if _, err := h.taskStore.CreateArtifact(t.Context(), types.TaskArtifact{
		ID: "convo-run", TaskID: run.TaskID, RunID: run.ID, Kind: "agent_conversation", Status: "ready",
		ContentText: `[
			{"role":"user","content":"Check."},{"role":"assistant","content":"Checked."},
			{"role":"user","content":"Send."},{"role":"assistant","tool_calls":[{"id":"send"}]}
		]`,
	}); err != nil {
		t.Fatal(err)
	}
	ready, err := h.restoreTeammateResult(t.Context(), s)
	if err != nil {
		t.Fatal(err)
	}
	if got := ready.Messages[1].Content; got != "Finished." {
		t.Fatalf("recovered reply = %q, want current run summary", got)
	}
}

func TestDetachedTeammateAdmissionWaitsForFinalReply(t *testing.T) {
	h, s, _, run := detachedTaskFixture(t)
	run.Status = "awaiting_approval"
	if _, err := h.taskStore.UpdateRun(t.Context(), run); err != nil {
		t.Fatal(err)
	}
	seen, err := h.restoreTeammateResult(t.Context(), s)
	if err != nil || seen.Status != run.Status {
		t.Fatalf("pending: status=%q err=%v", seen.Status, err)
	}
	// The worker settles between reading the session and admitting another prompt.
	run.Status = "completed"
	if _, err = h.taskStore.UpdateRun(t.Context(), run); err != nil {
		t.Fatal(err)
	}
	if busy, _ := h.hecateAgentSessionBusy(t.Context(), seen); !busy {
		t.Fatal("admitted a new prompt before saving the previous result")
	}
	ready, err := h.restoreTeammateResult(t.Context(), s)
	if err != nil {
		t.Fatal(err)
	}
	if busy, _ := h.hecateAgentSessionBusy(t.Context(), ready); busy {
		t.Fatal("still blocked after saving the result")
	}
}

func TestDetachedTeammateLiveWatcherCannotReopenResult(t *testing.T) {
	h, s, task, run := detachedTaskFixture(t)
	peer := &Handler{agentChat: h.agentChat, taskStore: h.taskStore, agentChatLive: newAgentChatLive(agentChatSnapshotConfig{})}
	if _, err := peer.restoreTeammateResult(t.Context(), s); err != nil {
		t.Fatal(err)
	}
	if _, err := h.waitForHecateAgentRun(t.Context(), task.ID, run.ID, s.ID, "answer"); err != nil {
		t.Fatal(err)
	}
	current, _, err := h.agentChat.Get(t.Context(), s.ID)
	if err != nil || current.Status != "completed" || current.Messages[1].Status != "completed" {
		t.Fatalf("delayed watcher reopened a terminal response: %q, err=%v", current.Status, err)
	}
	final, err := h.finishHecateAgentMessage(t.Context(), s, "answer", "completed", "Late duplicate", "", s.Messages[1].StartedAt, run.FinishedAt, &run, chat.Timing{})
	if err != nil || final.TurnsUsed != 4 || final.Messages[1].Content != "Finished." ||
		len(final.Messages[1].Activities) != len(current.Messages[1].Activities) {
		t.Fatalf("delayed watcher overwrote recovery: turns=%d err=%v", final.TurnsUsed, err)
	}
}

type initialSnapshotRecorder struct {
	*httptest.ResponseRecorder
	started chan struct{}
	once    sync.Once
}

func (r *initialSnapshotRecorder) Flush() {
	r.ResponseRecorder.Flush()
	r.once.Do(func() { close(r.started) })
}

func TestDetachedTeammateStreamEndsOnRejection(t *testing.T) {
	h, s, _, run := detachedTaskFixture(t)
	heartbeat := make(chan time.Time, 1)
	h.agentChatStreamHeartbeatC = heartbeat
	run.Status = "awaiting_approval"
	if _, err := h.taskStore.UpdateRun(t.Context(), run); err != nil {
		t.Fatal(err)
	}
	if _, err := h.agentChat.UpdateMessage(t.Context(), s.ID, "answer", func(m *chat.Message) { m.Status = run.Status }); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/stream", nil)
	req.SetPathValue("id", s.ID)
	rec := &initialSnapshotRecorder{ResponseRecorder: httptest.NewRecorder(), started: make(chan struct{})}
	done := make(chan struct{})
	go func() { defer close(done); h.HandleChatSessionStream(rec, req) }()
	select {
	case <-rec.started:
	case <-ctx.Done():
		t.Fatal("no pending snapshot")
	}
	run.Status = "cancelled"
	if _, err := h.taskStore.UpdateRun(ctx, run); err != nil {
		t.Fatal(err)
	}
	heartbeat <- time.Now()
	<-done
	body := rec.Body.String()
	if !strings.Contains(body, `"status":"awaiting_approval"`) || !strings.Contains(body, `"status":"cancelled"`) ||
		strings.Count(body, "event: done\n") != 1 {
		t.Fatal("the pending stream did not deliver a terminal event")
	}
}

func TestDetachedTeammateResultOnlyOnce(t *testing.T) {
	h, s, _, run := detachedTaskFixture(t)
	h.reconcileAgentChatStore(t.Context())
	before, _, err := h.agentChat.Get(t.Context(), s.ID)
	if err != nil || before.Status != "running" {
		t.Fatalf("restart cancelled the durable task: %q, %v", before.Status, err)
	}
	var readers sync.WaitGroup
	// All readers saw the same pre-commit snapshot.
	for range 8 {
		readers.Go(func() {
			got, err := h.restoreTeammateResult(t.Context(), before)
			if err != nil || got.Status != "completed" || got.TurnsUsed != 4 || len(got.Messages) != 2 {
				t.Errorf("recovered status=%q turns=%d err=%v", got.Status, got.TurnsUsed, err)
				return
			}
			reply := got.Messages[1]
			if reply.Content != "Finished." || reply.Status != "completed" || !reply.CompletedAt.Equal(run.FinishedAt) {
				t.Errorf("unexpected reply status=%q content=%q at %v", reply.Status, reply.Content, reply.CompletedAt)
			}
		})
	}
	readers.Wait()
}

func TestDetachedTeammateResultChecksOwnership(t *testing.T) {
	for name, change := range map[string]func(*chat.Session, *types.Task, *types.TaskRun){
		"different teammate": func(_ *chat.Session, task *types.Task, _ *types.TaskRun) { task.PersonalTeammateID = "iris" },
		"legacy project member": func(_ *chat.Session, task *types.Task, _ *types.TaskRun) {
			task.PersonalTeammateID = ""
			task.Teammate = types.TaskTeammate{TeammateID: "athena", MembershipRevision: "v1"}
		},
		"legacy other conversation": func(_ *chat.Session, task *types.Task, _ *types.TaskRun) {
			task.PersonalTeammateID = ""
			task.OriginID = "elsewhere"
		},
		"other conversation": func(_ *chat.Session, task *types.Task, _ *types.TaskRun) { task.OriginID = "other" },
		"project":            func(s *chat.Session, _ *types.Task, _ *types.TaskRun) { s.ProjectID = "project" },
		"mismatched turn":    func(s *chat.Session, _ *types.Task, _ *types.TaskRun) { s.Messages[0].TurnID = "older" },
		"different run":      func(s *chat.Session, _ *types.Task, _ *types.TaskRun) { s.Messages[1].RunID = "other" },
		"direct":             func(s *chat.Session, _ *types.Task, _ *types.TaskRun) { s.Messages[0].ToolsEnabled = false },
		"goal":               func(s *chat.Session, _ *types.Task, _ *types.TaskRun) { s.Messages[0].Context.GoalID = "goal" },
		"interrupted goal":   func(_ *chat.Session, _ *types.Task, r *types.TaskRun) { r.GoalRole = types.GoalRoleLead },
		"other input":        func(_ *chat.Session, _ *types.Task, r *types.TaskRun) { r.InputRef = "unrelated" },
		"terminal":           func(s *chat.Session, _ *types.Task, _ *types.TaskRun) { s.Messages[1].Status = "cancelled" },
	} {
		t.Run(name, func(t *testing.T) {
			h, s, task, run := detachedTaskFixture(t)
			change(&s, &task, &run)
			if _, err := h.taskStore.UpdateTask(t.Context(), task); err != nil {
				t.Fatal(err)
			}
			if _, err := h.taskStore.UpdateRun(t.Context(), run); err != nil {
				t.Fatal(err)
			}
			if _, found, err := h.detachedTeammateRun(t.Context(), s); err != nil || found {
				t.Fatalf("unrelated result matched=%v, err=%v", found, err)
			}
		})
	}
}

func TestDetachedTeammateResultLeavesLiveAndNewerTurnsAlone(t *testing.T) {
	h, s, _, _ := detachedTaskFixture(t)
	lease := h.agentChatLive.snapshotLifecycle(s.ID)
	reg := h.agentChatLive.registerTurn(lease, func() {})
	lease.release()
	if reg != agentChatTurnAccepted {
		t.Fatal("turn not registered")
	}
	if _, found, err := h.detachedTeammateRun(t.Context(), s); err != nil || found {
		t.Fatalf("took over a live turn: found=%v err=%v", found, err)
	}
	h.agentChatLive.clearTurn(s.ID)
	if _, err := h.agentChat.AppendMessage(t.Context(), s.ID, chat.Message{Role: "user", ID: "new", TurnID: "next"}); err != nil {
		t.Fatal(err)
	}
	got, err := h.restoreTeammateResult(t.Context(), s)
	if err != nil || len(got.Messages) != 3 || got.TurnsUsed != 3 || got.Messages[1].Content != "" {
		t.Fatalf("stale read changed the newer turn: turns=%d err=%v", got.TurnsUsed, err)
	}
}

type unavailableResultStore struct{ taskstate.Store }

func (unavailableResultStore) ListArtifacts(context.Context, taskstate.ArtifactFilter) ([]types.TaskArtifact, error) {
	return nil, errors.New("private storage details")
}

func TestDetachedTeammateResultRetriesTransientRead(t *testing.T) {
	h, s, _, _ := detachedTaskFixture(t)
	tasks := h.taskStore
	h.taskStore = unavailableResultStore{tasks}
	if _, err := h.restoreTeammateResult(t.Context(), s); !errors.Is(err, errTeammateResult) {
		t.Fatalf("storage error: %v", err)
	}
	h.taskStore = tasks
	stored, _, err := h.agentChat.Get(t.Context(), s.ID)
	if err != nil || stored.Status != "running" || stored.TurnsUsed != 3 {
		t.Fatalf("premature settlement: status=%q err=%v", stored.Status, err)
	}
	got, err := h.restoreTeammateResult(t.Context(), stored)
	if err != nil || got.Messages[1].Content != "Finished." {
		t.Fatalf("result retry: status=%q err=%v", got.Status, err)
	}
}
