package projectworkapp

import (
	"context"
	"errors"
	"slices"
	"strings"

	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/internal/projectwork"
	"github.com/hecatehq/hecate/pkg/types"
)

var (
	ErrTeammateSelection = errors.New("select a teammate and membership revision together for a native task assignment")
	ErrTeammateChanged   = errors.New("teammate is no longer eligible for this assignment; reopen the launch review and select a teammate")
)

// CheckTaskTeammate is used at run admission, including retry and queue
// recovery. A rename is harmless; a new membership is not the old one.
func (app *Application) CheckTaskTeammate(ctx context.Context, task types.Task, runID string) error {
	if app.runtimeStore == nil {
		return ErrStoreNotConfigured
	}
	t := task.Teammate
	members, err := app.runtimeStore.ListRoster(ctx, task.ProjectID)
	if err != nil {
		return err
	}
	for _, m := range members {
		if m.TeammateID == t.TeammateID && m.RoleID == t.RoleID && m.MembershipRevision == t.MembershipRevision && t.MembershipRevision != "" {
			ref := projectruntime.RosterRunRef{TaskID: task.ID, RunID: runID}
			if m.Removal != nil && (m.Removal.Mode != projectruntime.RosterRemovalFinish || !slices.Contains(m.Removal.Runs, ref)) {
				return ErrTeammateChanged
			}
			return nil
		}
	}
	return ErrTeammateChanged
}

type TeammateSelection struct {
	ID                         string
	ExpectedMembershipRevision string
}

// EligibleTeammates joins runtime identities to this exact project role.
// Neither a project-wide member without a role nor a shared preset implies a match.
func (app *Application) EligibleTeammates(ctx context.Context, assignment projectwork.Assignment) ([]types.TaskTeammate, error) {
	if app.runtimeStore == nil || assignment.RoleID == "" || assignment.DriverKind != projectwork.AssignmentDriverHecateTask {
		return nil, nil
	}
	members, err := app.runtimeStore.ListRoster(ctx, assignment.ProjectID)
	if err != nil {
		return nil, err
	}
	revisions := make(map[string]string)
	for _, m := range members {
		if m.Removal == nil && m.RoleID == assignment.RoleID && m.MembershipRevision != "" {
			revisions[m.TeammateID] = m.MembershipRevision
		}
	}
	if len(revisions) == 0 {
		return nil, nil
	}
	directory, err := app.runtimeStore.ListTeammates(ctx)
	if err != nil {
		return nil, err
	}
	var eligible []types.TaskTeammate
	for _, t := range directory {
		if rev, ok := revisions[t.ID]; ok {
			eligible = append(eligible, types.TaskTeammate{
				TeammateID: t.ID, Name: t.Name, RoleID: assignment.RoleID, MembershipRevision: rev,
			})
		}
	}
	return eligible, nil
}

func (app *Application) ResolveAssignmentTeammate(ctx context.Context, assignment projectwork.Assignment, selection TeammateSelection) (types.TaskTeammate, error) {
	if assignment.DriverKind != projectwork.AssignmentDriverHecateTask ||
		strings.TrimSpace(selection.ID) == "" || strings.TrimSpace(selection.ExpectedMembershipRevision) == "" {
		return types.TaskTeammate{}, ErrTeammateSelection
	}
	eligible, err := app.EligibleTeammates(ctx, assignment)
	if err != nil {
		return types.TaskTeammate{}, err
	}
	for _, t := range eligible {
		if t.TeammateID == selection.ID && t.MembershipRevision == selection.ExpectedMembershipRevision {
			return t, nil
		}
	}
	return types.TaskTeammate{}, ErrTeammateChanged
}
