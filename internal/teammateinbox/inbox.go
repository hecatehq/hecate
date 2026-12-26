// Package teammateinbox projects attention signals from their current owners.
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
	limit = 50
	// Bound candidate reads even if every recent goal is still running.
	goalWindow = 200
)

type Tasks interface {
	taskstate.ResponsibilityAttentionReader
	ActiveGoalSessions(context.Context, []string) (map[string]bool, error)
}

type Item struct {
	Source, Status, ProjectID, TeammateID, TeammateName string
	UpdatedAt                                           time.Time
	SessionID, GoalID, TurnID                           string
	TaskID, Title, OccurrenceID, RunID                  string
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

func List(ctx context.Context, chats chat.GoalInboxReader, tasks Tasks, overlay func(chat.Session) chat.Session) ([]Item, bool, error) {
	sessions, err := chats.ListGoalInbox(ctx, goalWindow+1)
	if err != nil {
		return nil, false, err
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
			return nil, false, err
		}
	}
	failures, err := tasks.ListResponsibilityAttention(ctx, limit+1)
	if err != nil {
		return nil, false, err
	}
	var items []Item
	for _, c := range goals {
		if active[c.SessionID] {
			continue
		}
		items = append(items, c)
	}
	for _, row := range failures {
		items = append(items, Item{Source: "responsibility", Status: row.Status, ProjectID: row.ProjectID, TeammateID: row.TeammateID,
			TeammateName: row.TeammateName, UpdatedAt: row.UpdatedAt.UTC(), TaskID: row.TaskID, Title: row.Title, OccurrenceID: row.OccurrenceID, RunID: row.RunID})
	}
	slices.SortFunc(items, func(a, b Item) int {
		return cmp.Or(b.UpdatedAt.Compare(a.UpdatedAt), cmp.Compare(a.Source, b.Source), cmp.Compare(a.SessionID, b.SessionID), cmp.Compare(a.TaskID, b.TaskID))
	})
	return items[:min(len(items), limit)], more || len(items) > limit, nil
}
