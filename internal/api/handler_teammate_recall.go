package api

import (
	"context"
	"io"
	"net/http"
	"strings"
	"unicode"

	"github.com/go-json-experiment/json"
	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/pkg/types"
)

type teammateRecallLessonResponse struct {
	ID       string `json:"id"`
	Scope    string `json:"scope"`
	Version  int    `json:"version"`
	Selected bool   `json:"selected"`
	Reason   string `json:"reason"`
	Text     string `json:"text,omitempty"`
}

type teammateRecallResponse struct {
	TeammateID         string                         `json:"teammate_id"`
	Scope              string                         `json:"scope"`
	ProjectID          string                         `json:"project_id,omitempty"`
	MembershipRevision string                         `json:"membership_revision,omitempty"`
	Provider           string                         `json:"provider"`
	Model              string                         `json:"model"`
	ReviewToken        string                         `json:"review_token,omitempty"`
	Lessons            []teammateRecallLessonResponse `json:"lessons"`
}

func explicitRecallTarget(value string) bool {
	return value != "" && value == strings.TrimSpace(value) && !strings.EqualFold(value, "auto") &&
		!strings.ContainsFunc(value, unicode.IsControl)
}

func (h *Handler) recallRoute(ctx context.Context, provider, model string) (projectapp.RecallRoute, error) {
	if h.service == nil || !explicitRecallTarget(provider) || !explicitRecallTarget(model) {
		return projectapp.RecallRoute{}, types.ErrTeammateRecallStale
	}
	route, err := h.modelApplication().ResolveProviderRoute(ctx, provider, model)
	if err != nil || !explicitRecallTarget(route.Name) || !route.Instance.Valid() {
		return projectapp.RecallRoute{}, types.ErrTeammateRecallStale
	}
	return projectapp.RecallRoute{Provider: route.Name, Model: model, Instance: route.Instance}, nil
}

func (h *Handler) HandleTeammateRecall(w http.ResponseWriter, r *http.Request) {
	ctx, span := h.startTeammateSpan(r, "teammates.memory.recall")
	defer span.End()
	w.Header().Set("Cache-Control", "private, no-store")
	scope, ok := teammateExperienceScope(r)
	if !ok {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "choose personal scope or a project and current membership revision")
		return
	}
	var req struct {
		Provider string `json:"provider"`
		Model    string `json:"model"`
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<10))
	if err != nil || json.Unmarshal(raw, &req, json.RejectUnknownMembers(true)) != nil ||
		!explicitRecallTarget(req.Provider) || !explicitRecallTarget(req.Model) {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "choose an explicit provider and model for private lessons")
		return
	}
	route, err := h.recallRoute(ctx, req.Provider, req.Model)
	if err != nil {
		WriteError(w, http.StatusUnprocessableEntity, errCodeModelNotConfigured, "choose an available provider and model for private lessons")
		return
	}
	ctx, release, err := h.beginTeammateExperience(ctx, scope.ProjectID)
	if err != nil {
		writeTeammateError(w, err)
		return
	}
	defer release()
	review, err := h.projectRoster().ReviewRecall(ctx, scope, route)
	if err != nil {
		writeTeammateError(w, err)
		return
	}
	lessons, token := review.Preview()
	writeTeammateResponse(w, http.StatusOK, "teammate_recall", renderRecallPreview(scope, route, lessons, token))
}

func renderRecallPreview(scope projectapp.ExperienceScope, route projectapp.RecallRoute, lessons []projectapp.RecallLesson, token string) teammateRecallResponse {
	data := teammateRecallResponse{
		TeammateID: scope.TeammateID, Scope: "personal", ProjectID: scope.ProjectID, MembershipRevision: scope.MembershipRevision,
		Provider: route.Provider, Model: route.Model, ReviewToken: token, Lessons: make([]teammateRecallLessonResponse, 0, len(lessons)),
	}
	if scope.ProjectID != "" {
		data.Scope = "project"
	}
	for _, l := range lessons {
		data.Lessons = append(data.Lessons, teammateRecallLessonResponse{
			ID: l.ID, Scope: l.Scope, Version: l.Version, Selected: l.Selected, Reason: l.Reason, Text: l.Text,
		})
	}
	return data
}

// Chat and assignment admission already hold their membership read lease.
func (h *Handler) admitTeammateRecall(ctx context.Context, scope projectapp.ExperienceScope, provider, model, token string, maxBytes, maxItems int) (*types.TeammateRecall, error) {
	route, err := h.recallRoute(ctx, provider, model)
	if err != nil {
		return nil, err
	}
	return h.projectRoster().AdmitRecall(ctx, scope, route, token, maxBytes, maxItems)
}

func (h *Handler) resolveTeammateRecall(ctx context.Context, task types.Task) (string, error) {
	route, err := h.recallRoute(ctx, task.RequestedProvider, task.RequestedModel)
	if err != nil {
		return "", err
	}
	return h.projectRoster().ResolveRecall(ctx, task, route)
}
