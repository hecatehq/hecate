package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/agentadapters"
	"github.com/hecatehq/hecate/internal/chat"
)

type testActivityRunner struct {
	agentadapters.Runner
	stops map[agentadapters.ActivityTarget]string
	calls int
}

func (r *testActivityRunner) ActivityStops(id string) map[agentadapters.ActivityTarget]string {
	if id != "chat" {
		return nil
	}
	return r.stops
}
func (r *testActivityRunner) CancelActivity(ctx context.Context, id string, target agentadapters.ActivityTarget, token string) error {
	r.calls++
	if _, ok := ctx.Deadline(); !ok || token == "" || r.ActivityStops(id)[target] != token {
		return agentadapters.ErrActivityNotActive
	}
	return nil
}

func TestAgentChatScopedCancellationIsLiveAndFenced(t *testing.T) {
	store := chat.NewMemoryStore()
	ctx := context.Background()
	seedSettlementMessage(t, store, "chat", "owner")
	h := newSettlementTestHandler(t, store)
	target := agentadapters.ActivityTarget{MessageID: "owner", ActivityID: "tool:1"}
	runner := &testActivityRunner{stops: map[agentadapters.ActivityTarget]string{target: "current"}}
	h.SetAgentChatRunner(runner)
	update := chat.Activity{Type: "tool_call", ID: "tool:1", Status: "running", Title: "Review"}
	if _, err := store.UpdateMessage(ctx, "chat", "owner", func(m *chat.Message) { m.Activities = []chat.Activity{update} }); err != nil {
		t.Fatal(err)
	}
	session, err := store.AppendMessage(ctx, "chat", chat.Message{ID: "later", Role: "assistant", Activities: []chat.Activity{update}})
	if err != nil {
		t.Fatal(err)
	}
	for _, cfg := range []agentChatSnapshotConfig{h.agentChatSnapshotConfig(), h.agentChatLive.snapshot} {
		res := renderChatSession(session, cfg)
		if a := res.Messages[0].Activities[0]; !a.Live || a.CancelToken != "current" {
			t.Fatalf("missing live activity: %+v", a)
		}
		if a := res.Messages[1].Activities[0]; a.Live || a.CancelToken != "" {
			t.Fatal("stop projected onto later turn")
		}
	}
	if raw, _ := json.Marshal(session); strings.Contains(string(raw), "current") {
		t.Fatal("persisted stop authority")
	}
	events, unsubscribe := h.agentChatLive.subscribe("chat")
	defer unsubscribe()
	h.handleAgentChatAvailableCommandsUpdate(agentadapters.AvailableCommandsUpdate{
		SessionID:     "chat",
		ActivityStops: map[agentadapters.ActivityTarget]string{target: "from-peer"},
	})
	select {
	case event := <-events:
		if event.SessionUpdate == nil || event.SessionUpdate.Data.Messages[0].Activities[0].CancelToken != "from-peer" {
			t.Fatal("command update did not use the publishing peer's stop token")
		}
	case <-time.After(time.Second):
		t.Fatal("missing live command update")
	}
	send := func(body string, want int) {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/hecate/v1/chat/sessions/chat/activities/cancel", strings.NewReader(body))
		req.SetPathValue("id", "chat")
		rec := httptest.NewRecorder()
		h.HandleCancelChatActivity(rec, req)
		if rec.Code != want {
			t.Fatalf("cancel returned %d, want %d: %s", rec.Code, want, rec.Body.String())
		}
	}
	valid := `{"message_id":"owner","activity_id":"tool:1","cancel_token":"current"}`
	send("{}", 400)
	send(strings.Replace(valid, "owner", "later", 1), 409)
	send(strings.Replace(valid, "current", "expired", 1), 409)
	send(valid, 202)
	closure := h.agentChatLive.closeSessionLifecycle("chat")
	defer closure.release()
	send(valid, 409)
	if runner.calls != 3 {
		t.Fatalf("destructive fence missed, calls=%d", runner.calls)
	}
	clear(runner.stops)
	if a := renderChatSession(session, h.agentChatSnapshotConfig()).Messages[0].Activities[0]; a.Live || a.CancelToken != "" {
		t.Fatal("stale capability")
	}
}

func TestScopedBackgroundActivitySettlesOnOriginalMessage(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	store := chat.NewMemoryStore()
	seedSettlementMessage(t, store, "chat", "first")
	h := newSettlementTestHandler(t, store)
	first, err := h.agentChatSettlements.acquireTurn(h, "chat", "first")
	if err != nil {
		t.Fatal(err)
	}
	a := agentadapters.Activity{Type: "tool_call", Status: "paused", Title: "Review", ID: "tool:1", ReplaceToolFields: true}
	first.scopedActivity("scope", a)
	first.finish()
	if _, err := store.AppendMessage(ctx, "chat", chat.Message{ID: "second", Role: "assistant"}); err != nil {
		t.Fatal(err)
	}
	second, err := h.agentChatSettlements.acquireTurn(h, "chat", "second")
	if err != nil {
		t.Fatal(err)
	}
	if first.dispatcher != second.dispatcher {
		t.Fatal("lost activity lease")
	}
	a.Status = "completed"
	a.ArtifactPreview = "late"
	first.scopedActivity("scope", a)
	first.scopedActivityClosed("scope")
	session, err := second.currentSession(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	second.finish()
	if got := session.Messages[0].Activities; len(got) != 1 || got[0].ArtifactPreview != "late" || len(session.Messages[1].Activities) != 0 {
		t.Fatal("late activity went to wrong row")
	}
	if err := h.agentChatSettlements.shutdown(ctx); err != nil {
		t.Fatal(err)
	}
}
