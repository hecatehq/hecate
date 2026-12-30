package api

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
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
