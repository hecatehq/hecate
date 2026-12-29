package api

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/agentadapters"
)

type agentChatActivityController interface {
	ActivityStops(string) map[agentadapters.ActivityTarget]string
	CancelActivity(context.Context, string, agentadapters.ActivityTarget, string) error
}

// HandleCancelChatActivity sends a narrow stop signal to the live owner of
// an activity. The next session snapshot, not this response, proves its outcome.
func (h *Handler) HandleCancelChatActivity(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	lifecycle := h.agentChatLive.snapshotLifecycle(id)
	defer lifecycle.release()
	var req struct {
		MessageID  string `json:"message_id"`
		ActivityID string `json:"activity_id"`
		Token      string `json:"cancel_token"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.MessageID == "" || req.ActivityID == "" || req.Token == "" {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "message_id, activity_id and cancel_token are required")
		return
	}
	session, found, err := h.agentChat.Get(r.Context(), id)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "chat session lookup failed")
		return
	}
	if !found || (isExternalChatSession(session) && agentadapters.RemoteAdapterBlocked(r.Context(), session.AgentID)) {
		WriteError(w, http.StatusNotFound, errCodeNotFound, "chat session not found")
		return
	}
	runner, ok := h.agentChatRunner.(agentChatActivityController)
	if !ok || !isExternalChatSession(session) {
		WriteError(w, http.StatusConflict, errCodeRuntimeMismatch, "activity cancellation requires a live external agent")
		return
	}
	release, ok := h.agentChatLive.beginLifecycleOperation(lifecycle)
	if !ok {
		writeChatSessionStopping(w)
		return
	}
	defer release()
	target := agentadapters.ActivityTarget{MessageID: req.MessageID, ActivityID: req.ActivityID}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	if err := runner.CancelActivity(ctx, id, target, req.Token); err != nil {
		WriteError(w, http.StatusConflict, errCodeConflict, "Could not confirm the stop request. Check the latest activity.")
		return
	}
	WriteJSON(w, http.StatusAccepted, map[string]bool{"accepted": true})
}
