// Package teammateactivity projects a read-only snapshot for Profiles.
// Unlike the inbox, it includes active work, even between goal steps.
package teammateactivity

import (
	"context"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/chatapp"
	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

// Bound the two independent windows after filtering to one scope.
const window = 200

type Runs interface {
	ListTeammateActivity(context.Context, string, int) ([]taskstate.TeammateActivityRun, error)
}

type Profile struct {
	TeammateID, MembershipRevision, Status string
	Goals                                  []Goal
}

type Goal struct {
	SessionID, GoalID, TurnID, Status string
	LaunchSteps                       int
	UpdatedAt                         time.Time
}

// An approval is actionable even when another run is progressing. Historical
// checkpoints should not make a busy teammate look stopped.
var priority = map[string]int{
	"idle": 0, "interrupted": 1, "failed": 2, "paused": 3, "review": 4, "blocked": 5,
	"queued": 6, "running": 7, "awaiting_approval": 8,
}

func (p *Profile) observe(status string) {
	if priority[status] > priority[p.Status] {
		p.Status = status
	}
}

func owners(ctx context.Context, roster projectapp.Roster, projectID string) ([]projectruntime.RosterMember, error) {
	if projectID != "" {
		return roster.List(ctx, projectID)
	}
	directory, err := roster.Store.ListTeammates(ctx)
	if err != nil {
		return nil, err
	}
	members := []projectruntime.RosterMember{{TeammateID: types.PersonalTeammateID}}
	for _, item := range directory {
		members = append(members, projectruntime.RosterMember{TeammateID: item.ID})
	}
	return members, nil
}

func List(ctx context.Context, projectID string, roster projectapp.Roster, runs Runs, chats chat.ProjectGoalReader, overlay func(chat.Session) chat.Session) ([]Profile, bool, error) {
	members, err := owners(ctx, roster, projectID)
	if err != nil {
		return nil, false, err
	}
	active, err := runs.ListTeammateActivity(ctx, projectID, window+1)
	if err != nil {
		return nil, false, err
	}
	var sessions []chat.Session
	if projectID != "" {
		sessions, err = chats.ListProjectGoals(ctx, projectID, window+1)
		if err != nil {
			return nil, false, err
		}
	}
	more := len(active) > window || len(sessions) > window
	profiles := project(projectID, members, active[:min(len(active), window)], sessions[:min(len(sessions), window)], overlay)
	if more {
		for i := range profiles {
			if profiles[i].Status == "idle" {
				profiles[i].Status = "unknown"
			}
		}
	}
	return profiles, more, nil
}

type owner struct{ id, revision, role string }

func project(projectID string, members []projectruntime.RosterMember, runs []taskstate.TeammateActivityRun, sessions []chat.Session, overlay func(chat.Session) chat.Session) []Profile {
	profiles := make([]Profile, 0, len(members))
	byOwner := make(map[owner]*Profile, len(members))
	for _, m := range members {
		if m.ProjectID != projectID || m.Removal != nil || m.TeammateID == "" ||
			(projectID != "" && (m.MembershipRevision == "" || m.TeammateID == types.PersonalTeammateID)) {
			continue
		}
		profiles = append(profiles, Profile{TeammateID: m.TeammateID, MembershipRevision: m.MembershipRevision, Status: "idle"})
		byOwner[owner{m.TeammateID, m.MembershipRevision, m.RoleID}] = &profiles[len(profiles)-1]
	}
	// A durable goal run can outlive its watcher. These stores are read
	// independently: an approval for a previous launch must not attach to
	// its replacement, even for the same recipient and conversation.
	type goalKey struct {
		session, turn string
		owner         owner
	}
	live := make(map[goalKey]string)
	for _, run := range runs {
		key := owner{run.TeammateID, run.MembershipRevision, run.RoleID}
		if run.ProjectID != projectID {
			continue
		}
		if p := byOwner[key]; p != nil {
			p.observe(run.Status)
		}
		if run.Goal && run.SessionID != "" && run.TurnID != "" {
			k := goalKey{run.SessionID, run.TurnID, key}
			if priority[run.Status] > priority[live[k]] {
				live[k] = run.Status
			}
		}
	}
	for _, s := range sessions {
		if s.ProjectID != projectID || s.ID == "" {
			continue
		}
		g := chatapp.CurrentGoal(overlay(s))
		if g == nil {
			continue
		}
		key := owner{g.Teammate.ID, g.Teammate.MembershipRevision, g.Teammate.RoleID}
		p := byOwner[key]
		if p == nil {
			continue
		}
		status := g.Status
		// A colleague's approval still blocks the owner's goal, even if
		// that colleague has since left the roster. Never reassign the Run.
		actor := owner{g.StepTeammate.ID, g.StepTeammate.MembershipRevision, g.StepTeammate.RoleID}
		if current := live[goalKey{s.ID, g.TurnID, actor}]; current != "" && (status == "interrupted" || status == "running" || status == "awaiting_approval") {
			status = current
		}
		if status == "cancelled" || status == "accepted" {
			continue
		}
		p.observe(status)
		p.Goals = append(p.Goals, Goal{SessionID: s.ID, GoalID: g.ID, TurnID: g.TurnID, Status: status, LaunchSteps: g.Steps, UpdatedAt: s.UpdatedAt})
	}
	return profiles
}
