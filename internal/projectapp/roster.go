package projectapp

import (
	"context"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/pkg/types"
)

var (
	ErrTeammateName        = errors.New("teammate name must be a single line of 1–80 characters")
	ErrTeammateDescription = errors.New("teammate description must be at most 400 characters")
	ErrRosterRole          = errors.New("choose a responsibility from this project")
)

// Roster binds runtime identities to existing project references. It has no
// write access to coordination, execution, or policy.
type Roster struct {
	Store      projectruntime.TeammateStore
	HasProject func(context.Context, string) (bool, error)
	HasRole    func(context.Context, string, string) (bool, error)
}

func NormalizeTeammate(id, name, description string) (projectruntime.Teammate, error) {
	name = strings.TrimSpace(name)
	description = strings.TrimSpace(description)
	if name == "" || utf8.RuneCountInString(name) > 80 || strings.ContainsFunc(name, func(r rune) bool {
		return unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) || r == '\u2028' || r == '\u2029'
	}) {
		return projectruntime.Teammate{}, ErrTeammateName
	}
	if utf8.RuneCountInString(description) > 400 || strings.ContainsRune(description, 0) {
		return projectruntime.Teammate{}, ErrTeammateDescription
	}
	return projectruntime.Teammate{ID: id, Name: name, Description: description}, nil
}

func (r Roster) requireProject(ctx context.Context, id string) error {
	found, err := r.HasProject(ctx, id)
	if err != nil {
		return err
	}
	if !found {
		return ErrProjectNotFound
	}
	return nil
}

func (r Roster) List(ctx context.Context, projectID string) ([]projectruntime.RosterMember, error) {
	if err := r.requireProject(ctx, projectID); err != nil {
		return nil, err
	}
	return r.Store.ListRoster(ctx, projectID)
}

// ResponsibilityOwner resolves an explicit current membership, not a role
// default or a Chat profile. A member can own work without a project role.
func (r Roster) ResponsibilityOwner(ctx context.Context, scope ExperienceScope) (types.TaskTeammate, error) {
	var zero types.TaskTeammate
	if scope.ProjectID == "" {
		return zero, projectruntime.ErrInvalid
	}
	member, err := r.ResolveExperience(ctx, scope)
	if err != nil {
		return zero, err
	}
	t, found, err := r.Store.GetTeammate(ctx, member.TeammateID)
	if err != nil {
		return zero, err
	}
	if !found || t.ID != member.TeammateID {
		return zero, projectruntime.ErrRosterChanged
	}
	return types.TaskTeammate{TeammateID: t.ID, Name: t.Name, MembershipRevision: member.MembershipRevision, RoleID: member.RoleID}, nil
}

func (r Roster) Set(ctx context.Context, member projectruntime.RosterMember) (projectruntime.RosterMember, error) {
	if err := r.requireProject(ctx, member.ProjectID); err != nil {
		return projectruntime.RosterMember{}, err
	}
	member.RoleID = strings.TrimSpace(member.RoleID)
	if member.RoleID != "" {
		found, err := r.HasRole(ctx, member.ProjectID, member.RoleID)
		if err != nil {
			return projectruntime.RosterMember{}, err
		}
		if !found {
			return projectruntime.RosterMember{}, ErrRosterRole
		}
	}
	return r.Store.UpsertRosterMember(ctx, member)
}
