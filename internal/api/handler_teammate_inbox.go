package api

import (
	"context"
	"net/http"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/teammateinbox"
	"go.opentelemetry.io/otel"
)

type teammateInboxItem struct {
	Source       string    `json:"source"`
	Status       string    `json:"status"`
	ProjectID    string    `json:"project_id"`
	TeammateID   string    `json:"teammate_id"`
	TeammateName string    `json:"teammate_name"`
	UpdatedAt    time.Time `json:"updated_at"`
	SessionID    string    `json:"session_id,omitempty"`
	GoalID       string    `json:"goal_id,omitempty"`
	TurnID       string    `json:"turn_id,omitempty"`
	TaskID       string    `json:"task_id,omitempty"`
	Title        string    `json:"title,omitempty"`
	OccurrenceID string    `json:"occurrence_id,omitempty"`
	RunID        string    `json:"run_id,omitempty"`
}

type teammateInboxReport struct {
	teammateInboxItem
	StepCount     int `json:"step_count"`
	ArtifactCount int `json:"artifact_count"`
}

type teammateInboxResponse struct {
	Object          string                `json:"object"`
	Data            []teammateInboxItem   `json:"data"`
	HasMore         bool                  `json:"has_more"`
	Reports         []teammateInboxReport `json:"reports"`
	ReportsHaveMore bool                  `json:"reports_have_more"`
	Reviews         []teammateReviewItem  `json:"reviews"`
	ReviewsHaveMore bool                  `json:"reviews_have_more"`
}

func (h *Handler) HandleTeammateInbox(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	ctx, span := otel.Tracer("hecate.api").Start(r.Context(), "teammates.inbox")
	defer span.End()
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	chats, chatOK := h.agentChat.(chat.GoalInboxReader)
	tasks, taskOK := h.taskStore.(teammateinbox.Tasks)
	if !chatOK || !taskOK || h.agentChatLive == nil {
		WriteError(w, http.StatusServiceUnavailable, errCodeGatewayError, "Teammate inbox unavailable.")
		return
	}
	inbox, err := teammateinbox.List(ctx, chats, tasks, h.agentChatLive.overlayGoal)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "Could not load teammate inbox.")
		return
	}
	items := make([]teammateInboxItem, 0, len(inbox.Items))
	for _, row := range inbox.Items {
		items = append(items, teammateInboxItem{
			Source: row.Source, Status: row.Status, ProjectID: row.ProjectID,
			TeammateID: row.TeammateID, TeammateName: row.TeammateName, UpdatedAt: row.UpdatedAt,
			SessionID: row.SessionID, GoalID: row.GoalID, TurnID: row.TurnID,
			TaskID: row.TaskID, Title: row.Title, OccurrenceID: row.OccurrenceID, RunID: row.RunID,
		})
	}
	reports := make([]teammateInboxReport, 0, len(inbox.Reports))
	for _, row := range inbox.Reports {
		reports = append(reports, teammateInboxReport{
			teammateInboxItem: teammateInboxItem{
				Source: "responsibility", Status: row.Status, ProjectID: row.ProjectID,
				TeammateID: row.TeammateID, TeammateName: row.TeammateName, UpdatedAt: row.UpdatedAt.UTC(),
				TaskID: row.TaskID, Title: row.Title, OccurrenceID: row.OccurrenceID, RunID: row.RunID,
			},
			StepCount: row.StepCount, ArtifactCount: row.ArtifactCount,
		})
	}
	reviews := make([]teammateReviewItem, len(inbox.Reviews))
	for i, row := range inbox.Reviews {
		reviews[i] = renderTeammateReview(row)
	}
	WriteJSON(w, http.StatusOK, teammateInboxResponse{
		Reviews: reviews, ReviewsHaveMore: inbox.ReviewsHaveMore,
		Object: "teammate_inbox", Data: items, HasMore: inbox.HasMore,
		Reports: reports, ReportsHaveMore: inbox.ReportsHaveMore,
	})
}
