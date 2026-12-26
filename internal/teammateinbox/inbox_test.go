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
	failures, reports        []taskstate.ResponsibilityUpdate
	ids                      []string
	active                   map[string]bool
	chatErr, taskErr, runErr error
}

func (s *sources) ListGoalInbox(_ context.Context, n int) ([]chat.Session, error) {
	return s.sessions[:min(n, len(s.sessions))], s.chatErr
}

func (s *sources) ListTeammateReviews(context.Context, int) ([]taskstate.TeammateReviewStatus, error) {
	return nil, nil
}

func (s *sources) ListResponsibilityUpdates(_ context.Context, n, reports int) (taskstate.ResponsibilityUpdates, error) {
	return taskstate.ResponsibilityUpdates{
		Attention: s.failures[:min(n, len(s.failures))],
		Reports:   s.reports[:min(reports, len(s.reports))],
	}, s.taskErr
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
		failures: []taskstate.ResponsibilityUpdate{
			{TaskID: "z", OccurrenceID: "occ", Status: "trigger_failed", UpdatedAt: time.Unix(2, 0)},
			{TaskID: "a", OccurrenceID: "last", RunID: "run", Status: "run_failed", UpdatedAt: time.Unix(3, 0)},
		},
	}
	inbox, err := List(t.Context(), store, store, live)
	items, more := inbox.Items, inbox.HasMore
	if err != nil || more || len(items) != 5 || !slices.Contains(store.ids, "orphan") ||
		items[0].Source != "responsibility" || items[0].RunID != "run" || items[0].OccurrenceID != "last" ||
		items[1].Status != "failed" || items[2].Status != "interrupted" || items[3].Status != "paused" || items[4].Status != "trigger_failed" {
		t.Fatalf("inbox %+v more=%v err=%v runs=%q", items, more, err, store.ids)
	}
}

func TestReportsNeverCrowdOutAttention(t *testing.T) {
	t.Parallel()
	store := &sources{sessions: []chat.Session{goal("review", "completed", "completed")}}
	for i := range reportLimit + 1 {
		store.reports = append(store.reports, taskstate.ResponsibilityUpdate{
			Status: "completed", RunID: fmt.Sprint(i), UpdatedAt: time.Unix(int64(100-i), 0),
		})
	}
	inbox, err := List(t.Context(), store, store, live)
	if err != nil || len(inbox.Items) != 1 || inbox.Items[0].Status != "review" || inbox.HasMore ||
		!inbox.ReportsHaveMore || !slices.Equal(inbox.Reports, store.reports[:reportLimit]) {
		t.Fatalf("separate reports: %+v, %v", inbox, err)
	}
}

func TestInboxLimitsAndReadErrors(t *testing.T) {
	t.Parallel()
	store := &sources{}
	for i := range goalWindow + 1 {
		store.sessions = append(store.sessions, goal(fmt.Sprint(i), "awaiting_approval", ""))
	}
	if got, err := List(t.Context(), store, store, live); err != nil || len(got.Items) != 0 || !got.HasMore || got.ReportsHaveMore {
		t.Fatalf("truncated candidate window: %+v %v", got, err)
	}
	store.sessions = []chat.Session{goal("one", "cancelled", "interrupted")}
	for i := range limit {
		store.failures = append(store.failures, taskstate.ResponsibilityUpdate{TaskID: fmt.Sprint(i), UpdatedAt: time.Unix(int64(3+i), 0)})
	}
	if got, err := List(t.Context(), store, store, live); err != nil || len(got.Items) != limit || !got.HasMore || got.Items[limit-1].TaskID != "0" {
		t.Fatalf("merged page: %+v %v", got, err)
	}
	sentinel := errors.New("source failed")
	for _, target := range []*error{&store.chatErr, &store.runErr, &store.taskErr} {
		*target = sentinel
		if got, err := List(t.Context(), store, store, live); !errors.Is(err, sentinel) || got.Items != nil || got.Reports != nil {
			t.Fatalf("expected no partial inbox: %v %v", got, err)
		}
		*target = nil
	}
}
