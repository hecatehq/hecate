package api

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-json-experiment/json"
	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/pkg/types"
)

type rosterRunResponse struct {
	TaskID string `json:"task_id"`
	RunID  string `json:"run_id"`
	Title  string `json:"title"`
	Status string `json:"status"`
}

func (h *Handler) rosterDepartures() projectapp.RosterDepartures {
	return projectapp.RosterDepartures{Store: h.projectRuntime, Tasks: h.taskStore, Runner: h.taskRunner, Gate: h.taskRunOriginGate()}
}

func (h *Handler) finishRosterRemoval(ctx context.Context, task types.Task) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := h.reconcileRosterDepartures(ctx, task.ProjectID, task.Teammate.MembershipRevision); err != nil {
		h.logger.Warn("teammate removal cleanup deferred until roster refresh")
	}
}

// Cleanup is a mutation even when triggered by a roster read. Defer it
// rather than racing a project deletion or its rollback.
func (h *Handler) reconcileRosterDepartures(ctx context.Context, projectID, revision string) error {
	mutationCtx, release, admitted, err := h.projectMutationGate.tryBegin(ctx, projectID)
	if err != nil || !admitted {
		return err
	}
	defer release()
	return h.rosterDepartures().Reconcile(mutationCtx, projectID, revision)
}

func decodeRosterRemoval(w http.ResponseWriter, r *http.Request) (projectapp.RemovalRequest, bool) {
	req := projectapp.RemovalRequest{ProjectID: r.PathValue("id"), TeammateID: r.PathValue("teammate_id")}
	if r.Body == nil || r.Body == http.NoBody {
		return req, true
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<10))
	if err == nil && len(body) == 0 {
		return req, true
	}
	var fields map[string]string
	if err != nil || json.Unmarshal(body, &fields) != nil || fields == nil {
		return req, false
	}
	for k, v := range fields {
		if strings.TrimSpace(v) == "" {
			return req, false
		}
		switch k {
		case "expected_membership_revision":
			req.ExpectedRevision = v
		case "mode":
			req.Mode = v
		case "review_token":
			req.ReviewToken = v
		default:
			return req, false
		}
	}
	return req, true
}

func (h *Handler) HandleRemoveRosterMember(w http.ResponseWriter, r *http.Request) {
	ctx, span := h.startTeammateSpan(r, "project.roster.remove")
	defer span.End()
	w.Header().Set("Cache-Control", "private, no-store")
	req, ok := decodeRosterRemoval(w, r)
	if !ok {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "invalid roster removal request")
		return
	}
	// A project removed by another Cairnline client must not pin this link.
	result, err := h.rosterDepartures().Remove(ctx, h.projectMutationGate.rosterLock(req.ProjectID), req)
	switch {
	case errors.Is(err, projectapp.ErrRosterBusy):
		active := make([]rosterRunResponse, 0, len(result.Active))
		for _, run := range result.Active {
			active = append(active, rosterRunResponse{TaskID: run.TaskID, RunID: run.RunID, Title: run.Title, Status: run.Status})
		}
		fields := map[string]any{"review_token": result.ReviewToken, "active_runs": active}
		if pending := result.Member.Removal; pending != nil {
			fields["removal_mode"] = pending.Mode
		}
		WriteErrorDetails(w, http.StatusConflict, "roster.busy", err.Error(), ErrorDetails{
			UserMessage: "Review this teammate's current work before removing them.",
			Fields:      fields,
		})
	case errors.Is(err, projectapp.ErrRosterStopFailed):
		WriteErrorDetails(w, http.StatusServiceUnavailable, "roster.stop_failed", err.Error(), ErrorDetails{
			UserMessage: "Could not confirm all work stopped. Refresh the roster and retry removal.",
		})
	case err != nil:
		writeTeammateError(w, err)
	case result.Deleted:
		writeTeammateResponse(w, http.StatusOK, "project_roster_member.deleted", teammateDeletion{ID: req.TeammateID, Deleted: true})
	default:
		writeTeammateResponse(w, http.StatusAccepted, "project_roster_member", renderRosterMember(result.Member))
	}
}
