package teammateinbox

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/taskstate"
)

type sources struct {
	sessions                 []chat.Session
	failures                 []taskstate.ResponsibilityAttention
	ids                      []string
	active                   map[string]bool
	chatErr, taskErr, runErr error
}

func (s *sources) ListGoalInbox(_ context.Context, n int) ([]chat.Session, error) {
	return s.sessions[:min(n, len(s.sessions))], s.chatErr
}

func (s *sources) ListResponsibilityAttention(_ context.Context, n int) ([]taskstate.ResponsibilityAttention, error) {
	return s.failures[:min(n, len(s.failures))], s.taskErr
}

func (s *sources) ActiveGoalSessions(_ context.Context, ids []string) (map[string]bool, error) {
	s.ids = ids
	return s.active, s.runErr
}

func goal(id, status, outcome string) chat.Session {
	m := &chat.TeammateSnapshot{ID: "lead", Name: "Lead", ProjectID: "project", MembershipRevision: "member"}
	return chat.Session{ID: id, ProjectID: m.ProjectID, Teammate: m, UpdatedAt: time.Unix(2, 0), Messages: []chat.Message{
		{Role: "user", TurnID: id, Context: chat.ContextPacket{GoalID: id}, Teammate: m},
		{Role: "assistant", TurnID: id, Context: chat.ContextPacket{GoalOutcome: outcome}, Teammate: m, TaskID: "task", RunID: "run-" + id, Status: status},
	}}
}

func live(s chat.Session) chat.Session {
	if s.ID == "live" {
		s.LiveGoalTurnID = s.ID
	}
	return s
}

func TestInboxCurrentSignals(t *testing.T) {
	t.Parallel()
	orphan := goal("orphan", "cancelled", "interrupted")
	orphan.Messages[1].TaskID, orphan.Messages[1].RunID = "", ""
	invalid := goal("invalid", "failed", "")
	invalid.Messages[1].Teammate = nil
	store := &sources{
		sessions: []chat.Session{
			goal("live", "completed", "blocked"), goal("approval", "awaiting_approval", ""),
			goal("cancelled", "cancelled", ""), invalid, orphan,
			goal("paused", "completed", "paused"), goal("interrupted", "running", ""), goal("failed", "failed", ""),
		},
		active: map[string]bool{"orphan": true},
		failures: []taskstate.ResponsibilityAttention{
			{TaskID: "z", OccurrenceID: "occ", Status: "trigger_failed", UpdatedAt: time.Unix(2, 0)},
			{TaskID: "a", OccurrenceID: "last", RunID: "run", Status: "run_failed", UpdatedAt: time.Unix(3, 0)},
		},
	}
	items, more, err := List(t.Context(), store, store, live)
	if err != nil || more || len(items) != 5 || !slices.Contains(store.ids, "orphan") ||
		items[0].Source != "responsibility" || items[0].RunID != "run" || items[0].OccurrenceID != "last" ||
		items[1].Status != "failed" || items[2].Status != "interrupted" || items[3].Status != "paused" || items[4].Status != "trigger_failed" {
		t.Fatalf("inbox %+v more=%v err=%v runs=%q", items, more, err, store.ids)
	}
}

func TestInboxLimitsAndReadErrors(t *testing.T) {
	t.Parallel()
	store := &sources{}
	for i := range goalWindow + 1 {
		store.sessions = append(store.sessions, goal(fmt.Sprint(i), "awaiting_approval", ""))
	}
	if got, more, err := List(t.Context(), store, store, live); err != nil || len(got) != 0 || !more {
		t.Fatalf("truncated candidate window: %d %v %v", len(got), more, err)
	}
	store.sessions = []chat.Session{goal("one", "cancelled", "interrupted")}
	for i := range limit {
		store.failures = append(store.failures, taskstate.ResponsibilityAttention{TaskID: fmt.Sprint(i), UpdatedAt: time.Unix(int64(3+i), 0)})
	}
	if got, more, err := List(t.Context(), store, store, live); err != nil || len(got) != limit || !more || got[limit-1].TaskID != "0" {
		t.Fatalf("merged page: %d %v %v", len(got), more, err)
	}
	sentinel := errors.New("source failed")
	for _, target := range []*error{&store.chatErr, &store.runErr, &store.taskErr} {
		*target = sentinel
		if got, _, err := List(t.Context(), store, store, live); !errors.Is(err, sentinel) || got != nil {
			t.Fatalf("expected no partial inbox: %v %v", got, err)
		}
		*target = nil
	}
}
