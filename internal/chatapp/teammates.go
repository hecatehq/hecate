package chatapp

import (
	"context"
	"errors"
	"strings"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/pkg/types"
)

// PersonalTeammateID names the built-in personal contact. It is not a
// project membership and requires no synthetic project or directory row.
const PersonalTeammateID = types.PersonalTeammateID

var (
	ErrPersonalConversationTurnRequired = errors.New("send a new message in the personal conversation to continue in its managed workspace")
	ErrTeammateNotFound                 = errors.New("teammate not found")
	ErrTeammateRemoved                  = errors.New("this teammate was removed from the directory; start a conversation with another teammate")
	ErrTeammateTools                    = errors.New("teammate conversations require tools; choose a tool-capable model and preset")
	ErrTeammateWorkspace                = errors.New("teammate conversations use their own persistent workspace")
	errTeammateDirectory                = errors.New("could not check the teammate directory")
)

// TeammateContact supplies a display name and an optional preset reference.
// Only the preset store may supply instructions and permissions.
type TeammateContact struct {
	Name, AgentPresetID string
}

type TeammateLookup func(context.Context, string) (TeammateContact, bool, error)

func (app *Application) resolveTeammate(ctx context.Context, id string) (*chat.TeammateSnapshot, error) {
	if id == PersonalTeammateID {
		return &chat.TeammateSnapshot{ID: id, Name: "Hecate"}, nil
	}
	if id == "" || strings.TrimSpace(id) != id {
		return nil, Validation(errors.New("teammate_id must be a non-empty ID"))
	}
	if app.teammateLookup == nil {
		return nil, errTeammateDirectory
	}
	contact, found, err := app.teammateLookup(ctx, id)
	if err != nil {
		return nil, errTeammateDirectory
	}
	if !found {
		return nil, ErrTeammateNotFound
	}
	return &chat.TeammateSnapshot{ID: id, Name: contact.Name, AgentPresetID: contact.AgentPresetID}, nil
}

// ValidateTeammateScope can run before resolving a project, probing a
// supplied directory or preparing an external adapter.
func ValidateTeammateScope(external bool, projectID, workspace string, selection ProjectRecipient) error {
	if external {
		return Validation(errors.New("teammate conversations require native Hecate"))
	}
	if projectID != "" {
		return selection.Validate(true)
	}
	if selection.ID == nil || selection.ExpectedMembershipRevision != nil {
		return Validation(errors.New("expected_membership_revision is only valid for a project teammate"))
	}
	if workspace != "" {
		return Validation(ErrTeammateWorkspace)
	}
	return nil
}

func (app *Application) bindTeammate(ctx context.Context, cmd *CreateSessionCommand) error {
	session := &cmd.Session
	selection := ProjectRecipient{ID: cmd.TeammateID, ExpectedMembershipRevision: cmd.ExpectedMembershipRevision}
	if err := ValidateTeammateScope(cmd.PrepareExternal || isExternalSession(*session), session.ProjectID, session.Workspace, selection); err != nil {
		return err
	}
	if len(cmd.WorkspaceSkills) != 0 ||
		session.WorkspaceMode != "" && session.WorkspaceMode != chat.WorkspaceModePersistent {
		return Validation(ErrTeammateWorkspace)
	}
	if session.AgentPreset != nil && !session.AgentPreset.ToolsEnabled {
		return Validation(ErrTeammateTools)
	}
	var snapshot *chat.TeammateSnapshot
	var err error
	if session.ProjectID != "" {
		snapshot, err = app.resolveProjectRecipient(ctx, session.ProjectID, selection)
	} else {
		snapshot, err = app.resolveTeammate(ctx, *cmd.TeammateID)
	}
	if err != nil {
		return err
	}
	preset, err := app.selectTeammateExecution(ctx, *session, snapshot, cmd.ExpectedExecutionRevision)
	if err != nil {
		return err
	}
	if preset != nil {
		// Personal sessions keep the frozen policy. A project conversation
		// must never lend its first recipient's grants to the next one.
		if session.ProjectID == "" {
			session.AgentPreset = preset
		}
		if session.Provider == "" {
			session.Provider = preset.ProviderHint
		}
		if session.Model == "" {
			if preset.ModelHint != "" && preset.ProviderHint != "" && session.Provider != preset.ProviderHint {
				return Validation(errors.New("select a model for the chosen provider; the teammate's model hint belongs to a different provider"))
			}
			session.Model = preset.ModelHint
		}
	}
	session.Teammate = snapshot
	session.WorkspaceMode = chat.WorkspaceModePersistent
	return nil
}

// Check the identity on new turns without rewriting attribution after a
// rename. A replay of an already committed turn never needs this lookup.
func (app *Application) admitTeammateTurn(ctx context.Context, cmd AdmitMessageCommand) error {
	if cmd.ToolsEnabled != nil && !*cmd.ToolsEnabled {
		return Validation(ErrTeammateTools)
	}
	if cmd.Workspace != "" || cmd.Session.WorkspaceMode != chat.WorkspaceModePersistent {
		return Validation(ErrTeammateWorkspace)
	}
	if cmd.Session.ProjectID != "" {
		// Check the addressed member under the roster lease before commit.
		return nil
	}
	err := app.CheckSessionTeammate(ctx, cmd.Session)
	if errors.Is(err, ErrTeammateRemoved) {
		return Conflict(ErrTeammateRemoved)
	}
	if err != nil || cmd.Session.TaskID == "" {
		return err
	}
	_, err = app.teammateBackingTask(ctx, cmd.Session)
	return err
}

func (app *Application) teammateBackingTask(ctx context.Context, session chat.Session) (types.Task, error) {
	// A completed backing task can be deleted separately. Never silently
	// reprovision its workspace or append a turn that cannot continue.
	if app.taskStore == nil {
		return types.Task{}, ErrStoreNotConfigured
	}
	task, found, err := app.taskStore.GetTask(ctx, session.TaskID)
	if err != nil {
		return types.Task{}, err
	}
	if !found || task.OriginKind != "chat" || task.OriginID != session.ID || task.ProjectID != session.ProjectID {
		return types.Task{}, Conflict(errors.New("this conversation's backing task is unavailable; start a new teammate conversation"))
	}
	return task, nil
}

// CheckTeammateLink runs after exclusive live-turn registration. A different
// message may have finished while this request was decoding or resolving its
// model. Never provision from a stale empty workspace or fork an old run.
func (app *Application) CheckTeammateLink(ctx context.Context, expected chat.Session) error {
	current, err := app.GetSession(ctx, expected.ID)
	if err != nil {
		return err
	}
	s := current.Session
	if s.Teammate == nil || expected.Teammate == nil || *s.Teammate != *expected.Teammate ||
		s.TaskID != expected.TaskID || s.LatestRunID != expected.LatestRunID ||
		s.Workspace != expected.Workspace || s.TurnsUsed != expected.TurnsUsed {
		return Conflict(errors.New("this conversation changed while preparing your message; reopen it and try again"))
	}
	return nil
}

// CheckSessionTeammate applies to both new messages and new attempts on
// the backing task. Already admitted runs keep their original identity.
func (app *Application) CheckSessionTeammate(ctx context.Context, session chat.Session) error {
	// Each project task has its own recipient checked by the runner. The
	// thread's original contact may no longer be on the roster.
	if session.Teammate == nil || session.ProjectID != "" {
		return nil
	}
	_, err := app.resolveTeammate(ctx, session.Teammate.ID)
	if errors.Is(err, ErrTeammateNotFound) {
		return ErrTeammateRemoved
	}
	return err
}
