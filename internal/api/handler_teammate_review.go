package api

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"sync"
	"time"

	"github.com/go-json-experiment/json"
	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/internal/taskapp"
	"github.com/hecatehq/hecate/internal/taskstate"
)

type teammateReviewItem struct {
	TaskID       string    `json:"task_id"`
	RunID        string    `json:"run_id,omitempty"`
	ProjectID    string    `json:"project_id"`
	TeammateID   string    `json:"teammate_id"`
	TeammateName string    `json:"teammate_name"`
	Status       string    `json:"status"`
	SourceTaskID string    `json:"source_task_id"`
	SourceRunID  string    `json:"source_run_id"`
	UpdatedAt    time.Time `json:"updated_at"`
}

func renderTeammateReview(s taskstate.TeammateReviewStatus) teammateReviewItem {
	return teammateReviewItem{TaskID: s.TaskID, RunID: s.RunID, ProjectID: s.ProjectID, TeammateID: s.TeammateID, TeammateName: s.TeammateName,
		Status: s.Status, SourceTaskID: s.SourceTaskID, SourceRunID: s.SourceRunID, UpdatedAt: s.UpdatedAt}
}

func (h *Handler) HandleRequestTeammateReview(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	ctx, span := h.startTeammateSpan(r, "teammates.review.request")
	defer span.End()
	if h.projectRuntime == nil || h.taskStore == nil || h.taskRunner == nil || h.agentProfiles == nil {
		WriteError(w, http.StatusServiceUnavailable, errCodeGatewayError, "Teammate reviews unavailable.")
		return
	}
	q, err := url.ParseQuery(r.URL.RawQuery)
	scope := projectapp.ExperienceScope{ProjectID: r.PathValue("id"), TeammateID: r.PathValue("teammate_id"), MembershipRevision: q.Get("expected_membership_revision")}
	if err != nil || len(q) != 1 || len(q["expected_membership_revision"]) != 1 || scope.MembershipRevision == "" {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "provide the current recipient membership revision")
		return
	}
	var req struct {
		SenderID       string `json:"sender_id"`
		SenderRevision string `json:"sender_revision"`
		TaskID         string `json:"task_id"`
		RunID          string `json:"run_id"`
		Digest         string `json:"preview_digest"`
		Provider       string `json:"requested_provider"`
		Model          string `json:"requested_model"`
		Budget         int64  `json:"budget_micros_usd"`
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 8192))
	if err != nil || json.Unmarshal(body, &req, json.RejectUnknownMembers(true)) != nil || req.SenderRevision == "" {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "provide a valid review request")
		return
	}
	ctx, unlock, err := h.beginTeammateExperience(ctx, scope.ProjectID)
	if err != nil {
		writeTeammateError(w, err)
		return
	}
	release := sync.OnceFunc(unlock)
	defer release()
	ctx = context.WithValue(ctx, rosterAdmissionReleaseKey{}, release)
	result, err := h.taskApplication().RequestTeammateReview(ctx, h.projectRoster(), taskapp.TeammateReviewCommand{
		Source:        projectapp.MessageRequest{Recipient: scope, SenderID: req.SenderID, SenderRevision: req.SenderRevision, TaskID: req.TaskID, RunID: req.RunID},
		PreviewDigest: req.Digest, Provider: req.Provider, Model: req.Model, BudgetMicrosUSD: req.Budget,
	})
	release()
	switch {
	case err == nil:
		writeTeammateResponse(w, http.StatusCreated, "teammate_review", renderTeammateReview(result))
	case errors.Is(err, projectapp.ErrMessageUnavailable), errors.Is(err, taskstate.ErrReviewRequested):
		WriteError(w, http.StatusConflict, errCodeConflict, err.Error())
	case !writeTaskAppError(w, err):
		writeTeammateError(w, err)
	}
}
