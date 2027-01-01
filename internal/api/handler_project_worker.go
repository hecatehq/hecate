package api

import (
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"time"

	"github.com/hecatehq/cairnline"
	"github.com/hecatehq/hecate/internal/version"
)

var projectWorkerID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`)

// All worker and attempt handlers run under the project mutation gate. Never seed a missing
// project, including when a worker reconnects after project deletion.
func (h *Handler) projectWorkerService(w http.ResponseWriter, r *http.Request) (*cairnline.Service, func()) {
	if !h.projectAssignmentWritesUseCairnlineAuthority() {
		WriteError(w, http.StatusConflict, errCodeConflict, "Cairnline assignment authority is required")
		return nil, nil
	}
	_, svc, store, err := h.openCairnlineEmbeddedService(r.Context())
	if !writeProjectWorkError(w, err) {
		return nil, nil
	}
	if _, err = svc.GetProject(r.Context(), r.PathValue("id")); !writeProjectWorkError(w, err) {
		store.Close()
		return nil, nil
	}
	return svc, func() { store.Close() }
}

func (h *Handler) HandleProjectWorkerMCP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !requireLoopbackClient(w, r, "Project worker") {
		return
	}
	project, worker := r.PathValue("id"), r.PathValue("worker_id")
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	var req struct {
		ID json.RawMessage `json:"id"`
	}
	if err != nil || !projectWorkerID.MatchString(project) || !projectWorkerID.MatchString(worker) || json.Unmarshal(raw, &req) != nil || len(req.ID) == 0 {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "Expected one scoped MCP request with an ID")
		return
	}
	svc, closeStore := h.projectWorkerService(w, r)
	if svc == nil {
		return
	}
	defer closeStore()
	server, err := cairnline.NewScopedMCPServer(svc, version.Version, "worker", project, worker)
	if err != nil {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "Invalid worker scope")
		return
	}
	response, ok := server.HandleMessage(r.Context(), raw)
	if !ok {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "Expected MCP request")
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"object": "project_worker_mcp", "data": json.RawMessage(response)})
}

func (h *Handler) HandleRecoverProjectWorkerClaim(w http.ResponseWriter, r *http.Request) {
	if !requireLoopbackClient(w, r, "Recover worker claim") {
		return
	}
	h.changeProjectAssignmentAttempt(w, r, true)
}

func (h *Handler) HandleReplaceProjectWorkAssignment(w http.ResponseWriter, r *http.Request) {
	h.changeProjectAssignmentAttempt(w, r, false)
}

func (h *Handler) changeProjectAssignmentAttempt(w http.ResponseWriter, r *http.Request, recoverClaim bool) {
	var req struct {
		Reason   string    `json:"reason"`
		Expected time.Time `json:"expected_updated_at"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	svc, closeStore := h.projectWorkerService(w, r)
	if svc == nil {
		return
	}
	defer closeStore()
	project, id := r.PathValue("id"), r.PathValue("assignment_id")
	prev, err := svc.GetAssignment(r.Context(), project, id)
	if !writeProjectWorkError(w, err) {
		return
	}
	if prev.WorkItemID != r.PathValue("work_item_id") {
		writeProjectWorkError(w, cairnline.ErrNotFound)
		return
	}
	var next cairnline.Assignment
	if recoverClaim {
		if prev.ExecutionMode != cairnline.ExecutionMCPPull || prev.Status != cairnline.AssignmentClaimed || prev.Claim == nil || !prev.UpdatedAt.Equal(req.Expected) {
			writeProjectWorkError(w, cairnline.ErrConflict)
			return
		}
		next, err = svc.RecoverAssignmentClaim(r.Context(), project, id, prev.Claim.ID)
	} else {
		next, err = svc.ReplaceAssignment(r.Context(), project, id, req.Reason, req.Expected)
	}
	if !writeProjectWorkError(w, err) {
		return
	}
	item := renderProjectWorkAssignment(projectWorkAssignmentFromCairnline(next))
	item.ReadBackend = "cairnline"
	WriteJSON(w, http.StatusOK, ProjectWorkAssignmentEnvelope{Object: "project_assignment", Data: item})
}
