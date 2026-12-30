package api

import (
	"context"
	"net/http"
	"time"

	"github.com/hecatehq/hecate/internal/approvalinbox"
	"go.opentelemetry.io/otel"
)

type pendingApprovalItem struct {
	ID        string    `json:"id"`
	Source    string    `json:"source"`
	Kind      string    `json:"kind"`
	AppAction string    `json:"app_action,omitempty"`
	TaskID    string    `json:"task_id,omitempty"`
	RunID     string    `json:"run_id,omitempty"`
	SessionID string    `json:"session_id,omitempty"`
	AdapterID string    `json:"adapter_id,omitempty"`
	CreatedAt time.Time `json:"created_at"`
}

type pendingApprovalsResponse struct {
	Object  string                `json:"object"`
	Data    []pendingApprovalItem `json:"data"`
	HasMore bool                  `json:"has_more"`
}

func (h *Handler) HandlePendingApprovals(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	ctx, span := otel.Tracer("hecate.api").Start(ctx, "approvals.pending")
	defer span.End()
	coord := h.agentApprovalCoordinator()
	if h.taskStore == nil || coord == nil {
		WriteError(w, http.StatusServiceUnavailable, errCodeGatewayError, "Approval inbox unavailable.")
		return
	}
	rows, more, err := approvalinbox.List(ctx, h.taskStore, coord)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "Could not load pending approvals.")
		return
	}
	items := make([]pendingApprovalItem, 0, len(rows))
	local := !h.config.Server.RemoteRuntimeMode && isLoopbackRemoteAddr(r.RemoteAddr) && !hasForwardedClientHeaders(r)
	for _, row := range rows {
		item := pendingApprovalItem{
			ID: row.ID, Source: row.Source, Kind: row.Kind, TaskID: row.TaskID, RunID: row.RunID,
			SessionID: row.SessionID, AdapterID: row.AdapterID, CreatedAt: row.CreatedAt,
		}
		if local {
			item.AppAction = row.AppAction
		}
		items = append(items, item)
	}
	WriteJSON(w, http.StatusOK, pendingApprovalsResponse{Object: "pending_approvals", Data: items, HasMore: more})
}
