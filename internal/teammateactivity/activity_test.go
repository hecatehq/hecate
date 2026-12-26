package teammateactivity

import (
	"context"
	"testing"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/internal/taskstate"
)

func TestProfile_SeparatesDurableGoalRunsFromOtherWork(t *testing.T) {
	member := projectruntime.RosterMember{TeammateID: "owner", ProjectID: "project", MembershipRevision: "current", RoleID: "role"}
	recipient := &chat.TeammateSnapshot{ID: "owner", ProjectID: "project", MembershipRevision: "current", RoleID: "role"}
	session := chat.Session{ID: "session", ProjectID: "project", Teammate: &chat.TeammateSnapshot{ID: "starter"}, Messages: []chat.Message{
		{Role: "user", TurnID: "turn", Context: chat.ContextPacket{GoalID: "turn"}, Teammate: recipient},
	}}
	active := taskstate.TeammateActivityRun{ProjectID: "project", TeammateID: "owner", MembershipRevision: "current", RoleID: "role", SessionID: "session", TurnID: "turn", Goal: true, Status: "awaiting_approval"}
	for _, tc := range []struct {
		name                  string
		change                func(*taskstate.TeammateActivityRun)
		wantProfile, wantGoal string
	}{
		{"after restart", func(*taskstate.TeammateActivityRun) {}, "awaiting_approval", "awaiting_approval"},
		{"ordinary chat", func(r *taskstate.TeammateActivityRun) { r.Goal = false }, "awaiting_approval", "interrupted"},
		{"previous launch", func(r *taskstate.TeammateActivityRun) { r.TurnID = "previous" }, "awaiting_approval", "interrupted"},
		{"missing launch", func(r *taskstate.TeammateActivityRun) { r.TurnID = "" }, "awaiting_approval", "interrupted"},
		{"different conversation", func(r *taskstate.TeammateActivityRun) { r.SessionID = "another" }, "awaiting_approval", "interrupted"},
		{"earlier membership", func(r *taskstate.TeammateActivityRun) { r.MembershipRevision = "old" }, "interrupted", "interrupted"},
		{"other project", func(r *taskstate.TeammateActivityRun) { r.ProjectID = "another" }, "interrupted", "interrupted"},
		{"different role", func(r *taskstate.TeammateActivityRun) { r.RoleID = "" }, "interrupted", "interrupted"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			run := active
			tc.change(&run)
			got := project("project", []projectruntime.RosterMember{member}, []taskstate.TeammateActivityRun{run}, []chat.Session{session}, func(s chat.Session) chat.Session { return s })
			if len(got) != 1 || got[0].Status != tc.wantProfile || len(got[0].Goals) != 1 || got[0].Goals[0].Status != tc.wantGoal {
				t.Fatalf("profile: %+v", got)
			}
		})
	}
}

func TestProfile_InterruptedGoalTracksOnlyItsHelpersApproval(t *testing.T) {
	t.Parallel()
	owner := &chat.TeammateSnapshot{ID: "owner", ProjectID: "project", MembershipRevision: "one"}
	helper := &chat.TeammateSnapshot{ID: "helper", ProjectID: "project", MembershipRevision: "two", RoleID: "role"}
	s := chat.Session{ID: "session", ProjectID: "project", Teammate: owner, Messages: []chat.Message{
		{Role: "user", TurnID: "turn", Teammate: owner, Context: chat.ContextPacket{GoalID: "turn"}},
		{Role: "assistant", TurnID: "turn", Teammate: owner, TaskID: "first", RunID: "one", Status: "completed",
			Context: chat.ContextPacket{GoalOutcome: chat.GoalOutcomeDelegated, GoalDelegateID: helper.ID}},
		{Role: "assistant", TurnID: "turn", Teammate: helper, TaskID: "second", RunID: "two", Status: "cancelled", Context: chat.ContextPacket{GoalOutcome: "interrupted"}},
	}}
	members := []projectruntime.RosterMember{
		{ProjectID: "project", TeammateID: "owner", MembershipRevision: "one"},
		{ProjectID: "project", TeammateID: "helper", MembershipRevision: "two", RoleID: "role"},
	}
	run := taskstate.TeammateActivityRun{ProjectID: "project", TeammateID: "helper", MembershipRevision: "two", RoleID: "role",
		SessionID: "session", TurnID: "turn", TaskID: "second", RunID: "two", Goal: true, Status: "awaiting_approval"}
	projectRun := func() []Profile {
		return project("project", members, []taskstate.TeammateActivityRun{run}, []chat.Session{s}, func(s chat.Session) chat.Session { return s })
	}
	profiles := projectRun()
	if len(profiles) != 2 || profiles[0].Status != "awaiting_approval" || len(profiles[0].Goals) != 1 ||
		profiles[0].Goals[0].Status != "awaiting_approval" || profiles[1].Status != "awaiting_approval" || len(profiles[1].Goals) != 0 {
		t.Fatalf("approval transferred goal ownership: %+v", profiles)
	}
	members[1].MembershipRevision = "rejoined"
	if got := projectRun(); got[0].Status != "awaiting_approval" || got[1].Status != "idle" {
		t.Fatalf("lost pending approval or reassigned it to new membership: %+v", got)
	}
	run.MembershipRevision = "rejoined"
	if got := projectRun(); got[0].Status != "interrupted" || got[1].Status != "awaiting_approval" {
		t.Fatalf("approval from another membership linked to goal: %+v", got)
	}
}

type fullWindow struct{}

func (fullWindow) ListTeammateActivity(_ context.Context, _ string, limit int) ([]taskstate.TeammateActivityRun, error) {
	return make([]taskstate.TeammateActivityRun, limit), nil
}

func TestProfile_TruncationDoesNotClaimIdle(t *testing.T) {
	roster := projectapp.Roster{Store: projectruntime.NewMemoryStore()}
	got, more, err := List(t.Context(), "", roster, fullWindow{}, nil, nil)
	if err != nil || !more || len(got) != 1 || got[0].Status != "unknown" {
		t.Fatalf("profiles: %+v, more: %t, error: %v", got, more, err)
	}
}

func TestProfile_ApprovalOutranksOtherActiveWork(t *testing.T) {
	var p Profile
	for _, status := range []string{"blocked", "running", "awaiting_approval", "running", "queued", "review"} {
		p.observe(status)
	}
	if p.Status != "awaiting_approval" {
		t.Fatalf("profile status: %s", p.Status)
	}
}
