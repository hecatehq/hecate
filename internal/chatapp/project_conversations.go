package chatapp

import (
	"context"
	"errors"
	"strings"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/pkg/types"
)

type ProjectRoster interface {
	ListRoster(context.Context, string) ([]projectruntime.RosterMember, error)
}

// ProjectRecipient is explicit request data, never inferred from message
// text. A queued send must target the exact membership the operator saw.
type ProjectRecipient struct {
	ID, ExpectedMembershipRevision *string
	ExpectedExecutionRevision      *string
}

func (r ProjectRecipient) Validate(required bool) error {
	if !required {
		if r.ID != nil || r.ExpectedMembershipRevision != nil || r.ExpectedExecutionRevision != nil {
			return Validation(errors.New("only project teammate conversations accept a recipient"))
		}
		return nil
	}
	if r.ID == nil || r.ExpectedMembershipRevision == nil || *r.ID == PersonalTeammateID ||
		*r.ID == "" || strings.TrimSpace(*r.ID) != *r.ID || *r.ExpectedMembershipRevision == "" ||
		strings.TrimSpace(*r.ExpectedMembershipRevision) != *r.ExpectedMembershipRevision {
		return Validation(errors.New("select a project teammate and their expected_membership_revision"))
	}
	return nil
}

var (
	ErrProjectConversationTurnRequired = errors.New("send a new message in the project conversation to choose a teammate and reuse its managed workspace")
	errProjectRecipientChanged         = errors.New("this project teammate is no longer available; refresh the roster and choose a current recipient")
)

func (app *Application) resolveProjectRecipient(ctx context.Context, projectID string, selection ProjectRecipient) (*chat.TeammateSnapshot, error) {
	if err := selection.Validate(true); err != nil {
		return nil, err
	}
	if app.projectRoster == nil {
		return nil, errTeammateDirectory
	}
	members, err := app.projectRoster.ListRoster(ctx, projectID)
	if err != nil {
		return nil, errTeammateDirectory
	}
	for _, m := range members {
		if m.ProjectID != projectID || m.TeammateID != *selection.ID || m.Removal != nil ||
			m.MembershipRevision != *selection.ExpectedMembershipRevision {
			continue
		}
		contact, err := app.resolveTeammate(ctx, m.TeammateID)
		if errors.Is(err, ErrTeammateNotFound) {
			break
		}
		if err != nil {
			return nil, err
		}
		contact.ProjectID, contact.RoleID, contact.MembershipRevision = projectID, m.RoleID, m.MembershipRevision
		return contact, nil
	}
	return nil, Conflict(errProjectRecipientChanged)
}

type ProjectTurn struct {
	Preset     *chat.AgentPresetSnapshot
	Recipient  *chat.TeammateSnapshot
	NewSegment bool
}

func (turn ProjectTurn) TaskTeammate() types.TaskTeammate {
	t := turn.Recipient
	if t == nil {
		return types.TaskTeammate{}
	}
	return types.TaskTeammate{
		TeammateID: t.ID, Name: t.Name, RoleID: t.RoleID, MembershipRevision: t.MembershipRevision,
	}
}

// PrepareProjectTurn runs with the session and roster held through admission.
// Compare the actual linked task, not the last attempted or failed message.
func (app *Application) PrepareProjectTurn(ctx context.Context, session chat.Session, selection ProjectRecipient) (ProjectTurn, error) {
	if session.ProjectID == "" || session.Teammate == nil {
		return ProjectTurn{}, Validation(errors.New("expected a project teammate conversation"))
	}
	contact, err := app.resolveProjectRecipient(ctx, session.ProjectID, selection)
	if err != nil {
		return ProjectTurn{}, err
	}
	preset, err := app.selectTeammateExecution(ctx, session, contact, selection.ExpectedExecutionRevision)
	if err != nil {
		return ProjectTurn{}, err
	}
	turn := ProjectTurn{Recipient: contact, Preset: preset}
	if session.TaskID == "" {
		return turn, nil
	}
	task, err := app.teammateBackingTask(ctx, session)
	if err != nil {
		return ProjectTurn{}, err
	}
	previous := task.Teammate
	turn.NewSegment = previous.TeammateID != contact.ID || previous.RoleID != contact.RoleID ||
		previous.MembershipRevision != contact.MembershipRevision || !linkedProfileMatches(session, contact)
	return turn, nil
}
