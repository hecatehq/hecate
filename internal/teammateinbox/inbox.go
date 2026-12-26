// Package teammateinbox projects attention signals and reports from their owners.
// Reading the inbox must not reconcile, resume or acknowledge work.
package teammateinbox

import (
	"cmp"
	"context"
	"slices"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/chatapp"
	"github.com/hecatehq/hecate/internal/taskstate"
)

const (
	limit       = 50
	reportLimit = 20
	// Bound candidate reads even if every recent goal is still running.
	goalWindow = 200
)

type Tasks interface {
	taskstate.ResponsibilityUpdatesReader
	ListTeammateReviews(context.Context, int) ([]taskstate.TeammateReviewStatus, error)
	ActiveGoalSessions(context.Context, []string) (map[string]bool, error)
}

type Item struct {
	Source, Status, ProjectID, TeammateID, TeammateName string
	UpdatedAt                                           time.Time
	SessionID, GoalID, TurnID                           string
	TaskID, Title, OccurrenceID, RunID                  string
}

// Reports have their own budget: successful work must never displace a
// request for attention or change the meaning of HasMore.
type Snapshot struct {
	Items           []Item
	HasMore         bool
	Reports         []taskstate.ResponsibilityUpdate
	ReportsHaveMore bool
	Reviews         []taskstate.TeammateReviewStatus
	ReviewsHaveMore bool
}

// Use the same typed goal reducer and live overlay as a conversation. A
// continuation, other chat traffic or an operator rename must never create
// a second alert for the same goal.
func candidate(session chat.Session) (Item, bool) {
	g := chatapp.CurrentGoal(session)
	if g == nil || g.Teammate.ID == "" || g.Teammate.MembershipRevision == "" {
		return Item{}, false
	}
	switch g.Status {
	case "blocked", "paused", "review", "failed", "interrupted":
	default:
		return Item{}, false
	}
	return Item{Source: "goal", Status: g.Status, ProjectID: session.ProjectID, TeammateID: g.Teammate.ID,
		TeammateName: g.Teammate.Name, UpdatedAt: session.UpdatedAt.UTC(), SessionID: session.ID, GoalID: g.ID, TurnID: g.TurnID}, true
}

func List(ctx context.Context, chats chat.GoalInboxReader, tasks Tasks, overlay func(chat.Session) chat.Session) (Snapshot, error) {
	sessions, err := chats.ListGoalInbox(ctx, goalWindow+1)
	if err != nil {
		return Snapshot{}, err
	}
	more := len(sessions) > goalWindow
	var goals []Item
	var ids []string
	for _, s := range sessions[:min(goalWindow, len(sessions))] {
		if c, ok := candidate(overlay(s)); ok {
			goals = append(goals, c)
			ids = append(ids, c.SessionID)
		}
	}
	var active map[string]bool
	if len(ids) > 0 {
		active, err = tasks.ActiveGoalSessions(ctx, ids)
		if err != nil {
			return Snapshot{}, err
		}
	}
	reviews, err := tasks.ListTeammateReviews(ctx, reportLimit+1)
	if err != nil {
		return Snapshot{}, err
	}
	updates, err := tasks.ListResponsibilityUpdates(ctx, limit+1, reportLimit+1)
	if err != nil {
		return Snapshot{}, err
	}
	var items []Item
	for _, c := range goals {
		if active[c.SessionID] {
			continue
		}
		items = append(items, c)
	}
	for _, row := range updates.Attention {
		items = append(items, Item{Source: "responsibility", Status: row.Status, ProjectID: row.ProjectID, TeammateID: row.TeammateID,
			TeammateName: row.TeammateName, UpdatedAt: row.UpdatedAt.UTC(), TaskID: row.TaskID, Title: row.Title, OccurrenceID: row.OccurrenceID, RunID: row.RunID})
	}
	slices.SortFunc(items, func(a, b Item) int {
		return cmp.Or(b.UpdatedAt.Compare(a.UpdatedAt), cmp.Compare(a.Source, b.Source), cmp.Compare(a.SessionID, b.SessionID), cmp.Compare(a.TaskID, b.TaskID))
	})
	return Snapshot{
		Items:           items[:min(len(items), limit)],
		HasMore:         more || len(items) > limit,
		Reports:         updates.Reports[:min(len(updates.Reports), reportLimit)],
		ReportsHaveMore: len(updates.Reports) > reportLimit,
		Reviews:         reviews[:min(len(reviews), reportLimit)],
		ReviewsHaveMore: len(reviews) > reportLimit,
	}, nil
}
