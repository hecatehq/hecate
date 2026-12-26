package chatapp

import (
	"testing"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/pkg/types"
)

func delegatedGoalSession() chat.Session {
	owner := &chat.TeammateSnapshot{ID: "owner", ProjectID: "project", MembershipRevision: "one"}
	helper := &chat.TeammateSnapshot{ID: "helper", ProjectID: "project", MembershipRevision: "two"}
	return chat.Session{ProjectID: "project", Teammate: owner, Messages: []chat.Message{
		{Role: "user", TurnID: "goal", Teammate: owner, Context: chat.ContextPacket{GoalID: "goal"}},
		{Role: "assistant", TurnID: "goal", Teammate: owner, Status: "completed", TaskID: "first", RunID: "one",
			Context: chat.ContextPacket{GoalOutcome: chat.GoalOutcomeDelegated, GoalDelegateID: helper.ID}},
		{Role: "assistant", TurnID: "goal", Teammate: helper, Status: "completed", TaskID: "second", RunID: "two", Content: "Completed!"},
		{Role: "assistant", TurnID: "goal", Teammate: owner, Status: "completed", TaskID: "third", RunID: "three",
			ID: "final", Content: "Verified", Context: chat.ContextPacket{GoalOutcome: types.GoalProgressCompleted}},
	}}
}

func TestGoal_OnlyOwnerCanSubmitDelegatedWorkForReview(t *testing.T) {
	t.Parallel()
	s := delegatedGoalSession()
	check := func(status string, steps int, actor string) {
		t.Helper()
		g := CurrentGoal(s)
		if g == nil || g.Status != status || g.Steps != steps || g.Teammate.ID != "owner" || g.StepTeammate.ID != actor {
			t.Fatalf("want %s after %d steps by %s: %+v", status, steps, actor, g)
		}
		if g.Report != "" || g.ReportMessageID != "" || len(g.Reviews) != 0 {
			t.Fatalf("unverified work became a checkpoint: %+v", g)
		}
	}
	s.Messages = s.Messages[:2]
	check("interrupted", 1, "owner")
	s.Messages = s.Messages[:3]
	check("interrupted", 2, "helper")
	s.LiveGoalTurnID = "goal"
	check("running", 2, "helper")
	s.Messages[2].Status = "awaiting_approval"
	check("awaiting_approval", 2, "helper")
	s.LiveGoalTurnID = ""
	for _, status := range []string{"cancelled", "failed"} {
		s.Messages[2].Status = status
		check(status, 2, "helper")
	}
	s.Messages[2].Status, s.Messages[2].Context.GoalOutcome = "cancelled", "interrupted"
	check("interrupted", 2, "helper")

	s = delegatedGoalSession()
	if g := CurrentGoal(s); g == nil || g.Status != "review" || g.Steps != 3 || g.StepTeammate != g.Teammate ||
		g.Report != "Verified" || g.ReportMessageID != "final" {
		t.Fatalf("missing owner review: %+v", g)
	}
	s.Messages[3].Context.GoalAcceptedAt = "2026-01-01T00:00:00Z"
	if g := CurrentGoal(s); g == nil || g.Status != "accepted" || len(g.Reviews) != 1 || g.Reviews[0].MessageID != "final" {
		t.Fatalf("wrong report accepted: %+v", g)
	}
}

func TestGoal_RejectsInvalidDelegationLinks(t *testing.T) {
	t.Parallel()
	for name, change := range map[string]func([]chat.Message){
		"wrong helper":      func(m []chat.Message) { m[1].Context.GoalDelegateID = "other" },
		"self delegation":   func(m []chat.Message) { m[1].Context.GoalDelegateID = "owner"; m[2].Teammate = m[0].Teammate },
		"other project":     func(m []chat.Message) { m[2].Teammate.ProjectID = "other" },
		"unsettled request": func(m []chat.Message) { m[1].Status = "running" },
		"no request":        func(m []chat.Message) { m[1].Context = chat.ContextPacket{} },
		"helper progress":   func(m []chat.Message) { m[2].Context.GoalOutcome = types.GoalProgressCompleted },
		"failed helper":     func(m []chat.Message) { m[2].Status = "failed" },
		"no owner return":   func(m []chat.Message) { m[3].Teammate = m[2].Teammate },
		"second delegation": func(m []chat.Message) { m[3].Context = m[1].Context },
		"new owner revision": func(m []chat.Message) {
			m[3].Teammate = &chat.TeammateSnapshot{ID: "owner", ProjectID: "project", MembershipRevision: "changed"}
		},
	} {
		t.Run(name, func(t *testing.T) {
			s := delegatedGoalSession()
			change(s.Messages)
			if g := CurrentGoal(s); g != nil {
				t.Fatalf("accepted malformed goal: %+v", g)
			}
		})
	}
	s := delegatedGoalSession()
	s.Messages = append(s.Messages, s.Messages[3])
	if g := CurrentGoal(s); g != nil {
		t.Fatalf("accepted a fourth step: %+v", g)
	}
}
