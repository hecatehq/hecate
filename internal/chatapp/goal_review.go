package chatapp

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/pkg/types"
)

type AcceptGoalCommand struct {
	Session                chat.Session
	GoalID, ExpectedTurnID string
}

var errGoalReviewChanged = errors.New("this result is no longer ready for review; refresh the conversation")

// AcceptGoal runs under exclusive session admission after reloading the
// conversation and checking for active backing Runs. It needs no live
// membership or provider: the operator is recording a decision, not a launch.
func (app *Application) AcceptGoal(ctx context.Context, cmd AcceptGoalCommand) (*SessionResult, error) {
	if app == nil || app.messages == nil {
		return nil, ErrStoreNotConfigured
	}
	s := cmd.Session
	g := CurrentGoal(s)
	if isExternalSession(s) || g == nil || g.ID != cmd.GoalID || g.TurnID != cmd.ExpectedTurnID ||
		g.ReportMessageID == "" || strings.TrimSpace(g.Report) == "" ||
		(g.Status != "review" && g.Status != "accepted") || chat.IsPotentialWorkspaceOwnerStatus(s.Status) {
		return nil, Conflict(errGoalReviewChanged)
	}
	for i := range s.Messages {
		if chat.IsPotentialWorkspaceOwnerStatus(s.Messages[i].Status) {
			return nil, Conflict(errGoalReviewChanged)
		}
	}
	if g.Status == "accepted" {
		return &SessionResult{Session: s}, nil
	}

	// Keep the report, its original outcome and the Task/Run evidence intact.
	// Retrying a response lost after commit must not change the review time.
	updated, err := app.messages.UpdateMessage(ctx, s.ID, g.ReportMessageID, func(m *chat.Message) {
		if m.Role == "assistant" && m.TurnID == g.TurnID && m.Status == "completed" &&
			m.Context.GoalOutcome == types.GoalProgressCompleted && m.Context.GoalAcceptedAt == "" {
			m.Context.GoalAcceptedAt = time.Now().UTC().Format(time.RFC3339Nano)
		}
	})
	if err != nil {
		return nil, err
	}
	if after := CurrentGoal(updated); after == nil || after.ID != g.ID || after.TurnID != g.TurnID || after.Status != "accepted" {
		return nil, Conflict(errGoalReviewChanged)
	}
	return &SessionResult{Session: updated}, nil
}
