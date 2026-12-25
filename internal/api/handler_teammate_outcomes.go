package api

import (
	"context"
	"net/http"
	"net/url"
	"time"

	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/internal/taskstate"
)

type teammateOutcomeItem struct {
	TaskID           string    `json:"task_id"`
	RunID            string    `json:"run_id"`
	Kind             string    `json:"kind"`
	Status           string    `json:"status"`
	StartedAt        time.Time `json:"started_at"`
	ElapsedMS        *int64    `json:"elapsed_ms"`
	Provider         *string   `json:"provider"`
	Model            *string   `json:"model"`
	ExecutionProfile string    `json:"execution_profile"`
	CostMicrosUSD    *int64    `json:"cost_micros_usd"`
	TotalTokens      *int64    `json:"total_tokens"`
	Reattempts       int       `json:"reattempts"`
	LessonDelivery   string    `json:"lesson_delivery"`
	ToolGroup        *int      `json:"tool_group"`
}

type teammateOutcomesResponse struct {
	TeammateID         string                `json:"teammate_id"`
	Scope              string                `json:"scope"`
	ProjectID          string                `json:"project_id,omitempty"`
	MembershipRevision string                `json:"membership_revision,omitempty"`
	SampleLimit        int                   `json:"sample_limit"`
	Outcomes           []teammateOutcomeItem `json:"outcomes"`
}

func renderTeammateOutcome(v taskstate.TeammateOutcome) teammateOutcomeItem {
	item := teammateOutcomeItem{
		TaskID: v.TaskID, RunID: v.RunID, Kind: "conversation", Status: v.Status,
		StartedAt: v.StartedAt, ExecutionProfile: v.ExecutionProfile, Reattempts: v.Reattempts,
		LessonDelivery: "none",
	}
	if v.HasRecall {
		item.LessonDelivery = lessonDeliveryStatus(v.Delivery, true)
	}
	if v.ToolGroup > 0 {
		item.ToolGroup = &v.ToolGroup
	}
	if v.OriginKind == "project_work_item" {
		item.Kind = "assignment"
	}
	if !v.StartedAt.IsZero() && !v.FinishedAt.Before(v.StartedAt) {
		ms := v.FinishedAt.Sub(v.StartedAt).Milliseconds()
		item.ElapsedMS = &ms
	}
	// A run starts with requested route hints. Don't present them as an
	// observed model call on a cancellation or pre-dispatch failure.
	if v.ModelCallCount > 0 {
		if v.Provider != "" {
			item.Provider = &v.Provider
		}
		if v.Model != "" {
			item.Model = &v.Model
		}
	}
	if v.TotalCostMicrosUSD > 0 {
		item.CostMicrosUSD = &v.TotalCostMicrosUSD
	}
	if v.TotalTokens > 0 {
		item.TotalTokens = &v.TotalTokens
	}
	return item
}

func teammateExperienceScope(r *http.Request) (projectapp.ExperienceScope, bool) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	scope := projectapp.ExperienceScope{TeammateID: r.PathValue("teammate_id")}
	if err != nil || len(q["scope"]) != 1 {
		return scope, false
	}
	if q.Get("scope") == "personal" {
		return scope, len(q) == 1
	}
	scope.ProjectID, scope.MembershipRevision = q.Get("project_id"), q.Get("expected_membership_revision")
	return scope, q.Get("scope") == "project" && len(q) == 3 &&
		len(q["project_id"]) == 1 && len(q["expected_membership_revision"]) == 1 &&
		scope.ProjectID != "" && scope.MembershipRevision != ""
}

func (h *Handler) beginTeammateExperience(ctx context.Context, projectID string) (context.Context, func(), error) {
	if projectID == "" {
		return ctx, func() {}, nil
	}
	ctx, release, err := h.projectMutationGate.begin(ctx, projectID)
	if err != nil {
		return ctx, nil, projectruntime.ErrRosterChanged
	}
	lock := h.projectMutationGate.rosterLock(projectID)
	lock.RLock()
	return ctx, func() {
		lock.RUnlock()
		release()
	}, nil
}

func (h *Handler) HandleTeammateOutcomes(w http.ResponseWriter, r *http.Request) {
	ctx, span := h.startTeammateSpan(r, "teammates.outcomes")
	defer span.End()
	w.Header().Set("Cache-Control", "private, no-store")
	scope, ok := teammateExperienceScope(r)
	if !ok {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "choose personal scope or a project and current membership revision")
		return
	}
	ctx, release, err := h.beginTeammateExperience(ctx, scope.ProjectID)
	if err != nil {
		writeTeammateError(w, err)
		return
	}
	defer release()
	rows, err := h.projectRoster().Outcomes(ctx, scope, h.taskStore)
	if err != nil {
		writeTeammateError(w, err)
		return
	}
	data := teammateOutcomesResponse{
		TeammateID: scope.TeammateID, Scope: "personal", ProjectID: scope.ProjectID,
		MembershipRevision: scope.MembershipRevision, SampleLimit: projectapp.OutcomeSampleLimit,
		Outcomes: make([]teammateOutcomeItem, 0, len(rows)),
	}
	if scope.ProjectID != "" {
		data.Scope = "project"
	}
	for _, row := range rows {
		data.Outcomes = append(data.Outcomes, renderTeammateOutcome(row))
	}
	writeTeammateResponse(w, http.StatusOK, "teammate_outcomes", data)
}
