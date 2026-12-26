package api

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/teammateactivity"
)

type teammateActivityResponse struct {
	Object    string                 `json:"object"`
	Scope     string                 `json:"scope"`
	ProjectID string                 `json:"project_id,omitempty"`
	Data      []teammateActivityItem `json:"data"`
	HasMore   bool                   `json:"has_more"`
}

type teammateActivityItem struct {
	TeammateID         string                 `json:"teammate_id"`
	MembershipRevision string                 `json:"membership_revision,omitempty"`
	Status             string                 `json:"status"`
	Goals              []teammateActivityGoal `json:"goals"`
}

type teammateActivityGoal struct {
	SessionID   string    `json:"session_id"`
	GoalID      string    `json:"goal_id"`
	TurnID      string    `json:"turn_id"`
	Status      string    `json:"status"`
	LaunchSteps int       `json:"launch_steps"`
	UpdatedAt   time.Time `json:"updated_at"`
}

func (h *Handler) HandleTeammateActivity(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	q, err := url.ParseQuery(r.URL.RawQuery)
	scope, id := q.Get("scope"), q.Get("project_id")
	personal := scope == "personal" && len(q) == 1
	project := scope == "project" && len(q) == 2 && len(q["project_id"]) == 1 && id != "" && strings.TrimSpace(id) == id
	if err != nil || len(q["scope"]) != 1 || (!personal && !project) {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "Choose personal scope or one project.")
		return
	}
	runs, runOK := h.taskStore.(teammateactivity.Runs)
	goals, goalOK := h.agentChat.(chat.ProjectGoalReader)
	if !runOK || h.projectRuntime == nil || (project && (!goalOK || h.agentChatLive == nil || (h.projects == nil && !h.requiresEmbeddedCairnlineProjectReads()))) {
		WriteError(w, http.StatusServiceUnavailable, errCodeGatewayError, "Teammate status unavailable.")
		return
	}
	ctx, span := h.startTeammateSpan(r, "teammates.activity")
	defer span.End()
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	ctx, release, err := h.beginTeammateExperience(ctx, id)
	if err != nil {
		writeTeammateError(w, err)
		return
	}
	rows, more, err := teammateactivity.List(ctx, id, h.projectRoster(), runs, goals, h.agentChatLive.overlayGoal)
	release()
	if err != nil {
		writeTeammateError(w, err)
		return
	}
	data := make([]teammateActivityItem, 0, len(rows))
	for _, row := range rows {
		item := teammateActivityItem{TeammateID: row.TeammateID, MembershipRevision: row.MembershipRevision, Status: row.Status, Goals: make([]teammateActivityGoal, 0, len(row.Goals))}
		for _, g := range row.Goals {
			item.Goals = append(item.Goals, teammateActivityGoal{SessionID: g.SessionID, GoalID: g.GoalID, TurnID: g.TurnID, Status: g.Status, LaunchSteps: g.LaunchSteps, UpdatedAt: g.UpdatedAt})
		}
		data = append(data, item)
	}
	WriteJSON(w, http.StatusOK, teammateActivityResponse{Object: "teammate_activity", Scope: scope, ProjectID: id, Data: data, HasMore: more})
}
