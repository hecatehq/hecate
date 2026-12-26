package chatapp

import (
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestGoalContinuationUsesOnlyReviewedContext(t *testing.T) {
	t.Parallel()
	owner := chat.TeammateSnapshot{ID: "owner", ProjectID: "project", MembershipRevision: "member-v1", ExecutionRevision: "policy-v1"}
	other := chat.TeammateSnapshot{ID: "other", ProjectID: "project", MembershipRevision: "other-v1"}
	s := chat.Session{ProjectID: "project", Teammate: &owner, WorkspaceMode: chat.WorkspaceModePersistent, TaskID: "latest",
		Messages: []chat.Message{
			{Role: "user", TurnID: "start", Teammate: &owner, Content: "Original objective", Context: chat.ContextPacket{GoalID: "start"}, HistoryBoundary: true},
			{Role: "assistant", TurnID: "start", Teammate: &owner, Content: "Need approval", TaskID: "first", RunID: "run1", Status: "completed", Context: chat.ContextPacket{GoalOutcome: types.GoalProgressBlocked}, HistoryBoundary: true},
			{Role: "user", TurnID: "aside", Teammate: &other, Content: "Private aside"},
			{Role: "assistant", TurnID: "aside", Teammate: &other, Content: "Private reply", TaskID: "latest", RunID: "run2", Status: "completed"},
		},
	}
	cmd := GoalCommand{Action: "continue", GoalID: "start", ExpectedTurnID: "start"}
	rejoined := owner
	rejoined.MembershipRevision = "member-v2"
	for _, recipient := range []*chat.TeammateSnapshot{&other, &rejoined} {
		if _, err := PrepareGoal(s, ProjectTurn{Recipient: recipient}, cmd, "next", "Proceed", nil); err == nil {
			t.Fatal("goal transferred to another membership")
		}
	}
	reviewed := owner
	reviewed.ExecutionRevision = "policy-v2"
	g, err := PrepareGoal(s, ProjectTurn{Recipient: &reviewed}, cmd, "next", "Proceed", nil)
	if err != nil {
		t.Fatal(err)
	}
	if g.ReviewTurnID != "" {
		t.Fatal("answering a blocker is not a request for changes")
	}
	if prompt := g.Prompt(); g.owner != reviewed || !strings.Contains(prompt, "Original objective") || !strings.Contains(prompt, "Need approval") || !strings.Contains(prompt, "Proceed") || strings.Contains(prompt, "Private") {
		t.Fatal("continuation did not isolate goal context under the reviewed profile")
	}
	if strings.Contains((ProjectTurn{Recipient: &other}).Prompt(s, "next", true), "Original objective") {
		t.Fatal("goal surfaced in ordinary handoff history")
	}
}

func TestGoalReviewRequiresExplicitMatchingTurn(t *testing.T) {
	t.Parallel()
	member := &chat.TeammateSnapshot{ID: "owner", ProjectID: "p", MembershipRevision: "rev"}
	s := chat.Session{ProjectID: "p", Teammate: member, Messages: []chat.Message{
		{Role: "user", TurnID: "first", Teammate: member, Context: chat.ContextPacket{GoalID: "first"}},
		{ID: "answer", Role: "assistant", TurnID: "first", Teammate: member, Content: "Ready", TaskID: "task", RunID: "run", Status: "completed", Context: chat.ContextPacket{GoalOutcome: types.GoalProgressCompleted}},
		{Role: "user", TurnID: "second", Teammate: member, Context: chat.ContextPacket{GoalID: "first"}},
	}}
	for _, prior := range []string{"", "wrong", "first"} {
		s.Messages[2].Context.GoalReviewTurnID = prior
		g := CurrentGoal(s)
		if g == nil || g.Status != "interrupted" || (len(g.Reviews) == 1) != (prior == "first") {
			t.Fatalf("unexpected review for prior %q: %+v", prior, g)
		}
	}
}

func TestGoalRestartNeverInfersProgressFromAnswer(t *testing.T) {
	t.Parallel()
	member := &chat.TeammateSnapshot{ID: "owner", ProjectID: "p", MembershipRevision: "rev"}
	s := chat.Session{ProjectID: "p", Teammate: member, Messages: []chat.Message{
		{Role: "user", TurnID: "turn", Teammate: member, Content: "Work", Context: chat.ContextPacket{GoalID: "turn"}},
		{Role: "assistant", TurnID: "turn", Teammate: member, Content: "completed", TaskID: "task", RunID: "run", Status: "completed"},
	}}
	for _, item := range []struct{ status, outcome string }{
		{"completed", ""}, {"cancelled", "interrupted"}, {"completed", types.GoalProgressContinue},
	} {
		s.Messages[1].Status = item.status
		s.Messages[1].Context.GoalOutcome = item.outcome
		if goal := CurrentGoal(s); goal == nil || goal.Status != "interrupted" || (item.outcome == "" && goal.Report != "") {
			t.Fatalf("unexpected recovery for %+v: %+v", item, goal)
		}
	}
}
