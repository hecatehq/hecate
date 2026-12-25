package projectapp

import (
	"context"
	"strings"

	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

// ExperienceScope requires an explicit personal or current-membership scope.
// Neither the initial contact of a project chat nor a display name can select it.
type ExperienceScope struct {
	TeammateID, ProjectID, MembershipRevision string
}

func (r Roster) ResolveExperience(ctx context.Context, scope ExperienceScope) (projectruntime.RosterMember, error) {
	var zero projectruntime.RosterMember
	id := scope.TeammateID
	if id == "" || strings.TrimSpace(id) != id ||
		(scope.ProjectID == "") != (scope.MembershipRevision == "") ||
		strings.TrimSpace(scope.ProjectID) != scope.ProjectID ||
		strings.TrimSpace(scope.MembershipRevision) != scope.MembershipRevision {
		return zero, projectruntime.ErrInvalid
	}
	if scope.ProjectID == "" {
		if id != types.PersonalTeammateID {
			_, ok, err := r.Store.GetTeammate(ctx, id)
			if err != nil {
				return zero, err
			}
			if !ok {
				return zero, projectruntime.ErrNotFound
			}
		}
		return projectruntime.RosterMember{TeammateID: id}, nil
	}
	if id == types.PersonalTeammateID {
		return zero, projectruntime.ErrInvalid
	}
	members, err := r.List(ctx, scope.ProjectID)
	if err != nil {
		return zero, err
	}
	for _, m := range members {
		if m.ProjectID == scope.ProjectID && m.TeammateID == id &&
			m.MembershipRevision == scope.MembershipRevision && m.Removal == nil {
			return m, nil
		}
	}
	return zero, projectruntime.ErrRosterChanged
}

const OutcomeSampleLimit = 20

type OutcomeReader interface {
	ListTeammateOutcomes(context.Context, taskstate.TeammateOutcomeScope, int) ([]taskstate.TeammateOutcome, error)
}

func (r Roster) Outcomes(ctx context.Context, scope ExperienceScope, reader OutcomeReader) ([]taskstate.TeammateOutcome, error) {
	member, err := r.ResolveExperience(ctx, scope)
	if err != nil {
		return nil, err
	}
	return reader.ListTeammateOutcomes(ctx, taskstate.TeammateOutcomeScope{
		TeammateID: member.TeammateID, ProjectID: member.ProjectID,
		RoleID: member.RoleID, MembershipRevision: member.MembershipRevision,
	}, OutcomeSampleLimit)
}
