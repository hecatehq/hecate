package api

import (
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/internal/providers"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestAgentChatStream_GoalSettlesDuringCheckpointRead(t *testing.T) {
	t.Run("reconnect before final checkpoint", func(t *testing.T) { testGoalStreamSettlement(t, false) })
	t.Run("idle stream observes first running row", func(t *testing.T) { testGoalStreamSettlement(t, true) })
}

func testGoalStreamSettlement(t *testing.T, subscribeBeforeLaunch bool) {
	const sessionID, turnID = "goal_session", "goal_turn"
	store := &staleFirstAgentChatGetStore{
		Store: chat.NewMemoryStore(), sessionID: sessionID,
		captured: make(chan struct{}), release: make(chan struct{}),
	}
	h := newTestAPIHandlerWithSettings(quietLogger(), []providers.Provider{&fakeProvider{}}, config.Config{}, nil)
	h.SetAgentChatStore(store)
	owner := &chat.TeammateSnapshot{ID: "lead", Name: "Lead", ProjectID: "project", MembershipRevision: "rev"}
	_, err := store.Create(t.Context(), chat.Session{
		ID: sessionID, ProjectID: owner.ProjectID, Teammate: owner, WorkspaceMode: chat.WorkspaceModePersistent,
		Status: "idle", TaskID: "task", LatestRunID: "run",
	})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewServer(quietLogger(), h))
	t.Cleanup(server.Close)
	subscribe := func() *streamCollector {
		stream := startStreamCollector(t, server.URL, sessionID)
		stream.awaitFrame(t, "snapshot", 3*time.Second)
		return stream
	}
	var stream *streamCollector
	if subscribeBeforeLaunch {
		stream = subscribe()
	}
	live := h.agentChatLive
	lifecycle := live.snapshotLifecycle(sessionID)
	registered := live.registerChatWork(lifecycle, func() {}, true)
	lifecycle.release()
	if registered != agentChatTurnAccepted {
		t.Fatalf("registerChatWork() = %v, want accepted", registered)
	}
	live.setGoal(sessionID, turnID)
	if _, err := store.AppendMessage(t.Context(), sessionID, chat.Message{
		ID: "request", Role: "user", TurnID: turnID, Teammate: owner,
		Content: "Check the manifest.", Context: chat.ContextPacket{GoalID: turnID},
	}); err != nil {
		t.Fatal(err)
	}
	interim, err := store.AppendMessage(t.Context(), sessionID, chat.Message{
		ID: "reply", Role: "assistant", TurnID: turnID, Teammate: owner,
		TaskID: "task", RunID: "run", Status: "running",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !subscribeBeforeLaunch {
		stream = subscribe()
		// The watcher can publish a terminal Task before the coordinator
		// saves the outcome. Hold that read across the final write.
		interim, err = store.UpdateMessage(t.Context(), sessionID, "reply", func(m *chat.Message) {
			m.Status = "completed"
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	store.armed.Store(true)
	live.publishSession(interim)
	awaitSignal(t, store.captured, "stream did not read the intermediate task result")
	const report = "Manifest checked."
	final, err := store.UpdateMessage(t.Context(), sessionID, "reply", func(m *chat.Message) {
		m.Status = "completed"
		m.Context.GoalOutcome = types.GoalProgressCompleted
		m.Content = report
		m.CompletedAt = time.Now().UTC()
	})
	if err != nil {
		t.Fatal(err)
	}
	live.setGoal(sessionID, "")
	live.publishSession(final)
	live.clearTurn(sessionID)
	close(store.release)

	done := stream.awaitFrame(t, "done", 3*time.Second)
	var response ChatSessionResponse
	if err := json.Unmarshal([]byte(done.Data), &response); err != nil {
		t.Fatal(err)
	}
	goal := response.Data.Goal
	if goal == nil || goal.TurnID != turnID || goal.Status != "review" || goal.Report != report {
		t.Fatalf("done goal = %+v, want final checkpoint ready for review", goal)
	}
}

func TestTeammateDelegation_SessionReadSpansWholeTurn(t *testing.T) {
	const sessionID = "delegation_session"
	store := &staleFirstAgentChatGetStore{
		Store: chat.NewMemoryStore(), sessionID: sessionID,
		captured: make(chan struct{}), release: make(chan struct{}),
	}
	if _, err := store.Create(t.Context(), chat.Session{ID: sessionID, Status: "completed", LatestRunID: "previous"}); err != nil {
		t.Fatal(err)
	}
	h := newTestAPIHandlerWithSettings(quietLogger(), []providers.Provider{&fakeProvider{}}, config.Config{}, nil)
	h.SetAgentChatStore(store)
	handler := NewServer(quietLogger(), h)
	req := httptest.NewRequestWithContext(t.Context(), "GET", "/hecate/v1/chat/sessions/"+sessionID, nil)
	rec := httptest.NewRecorder()
	store.armed.Store(true)
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		handler.ServeHTTP(rec, req)
	}()
	awaitSignal(t, store.captured, "session read did not start")

	// Neither end of the read sees an active turn. The revision must survive
	// clearing the last worker until the reader has validated its snapshot.
	live := h.agentChatLive
	lease := live.snapshotLifecycle(sessionID)
	registered := live.registerTurn(lease, func() {})
	lease.release()
	if registered != agentChatTurnAccepted {
		t.Fatal("turn blocked by snapshot reader")
	}
	live.setDelegating(sessionID, true)
	if _, err := store.UpdateSession(t.Context(), sessionID, func(s *chat.Session) {
		s.LatestRunID = "final"
	}); err != nil {
		t.Fatal(err)
	}
	live.setDelegating(sessionID, false)
	live.clearTurn(sessionID)
	close(store.release)
	awaitSignal(t, finished, "session read did not finish")
	var response ChatSessionResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if rec.Code != 200 || response.Data.LatestRunID != "final" || response.Data.Status != "completed" {
		t.Fatalf("GET returned status %d, run %q, session %q", rec.Code, response.Data.LatestRunID, response.Data.Status)
	}
	live.mu.Lock()
	defer live.mu.Unlock()
	if live.lifecycles[sessionID] != nil {
		t.Fatal("session read leaked its lifecycle snapshot")
	}
}
