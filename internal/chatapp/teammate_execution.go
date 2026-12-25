package chatapp

import (
	"context"
	"errors"
	"strings"

	"github.com/hecatehq/hecate/internal/agentprofiles"
	"github.com/hecatehq/hecate/internal/chat"
)

type PresetReader interface {
	Get(context.Context, string) (agentprofiles.Profile, bool, error)
}

// AgentPresetSnapshot is the common Chat policy projection for explicit
// session presets and teammate bindings. No assignment or adapter settings.
func AgentPresetSnapshot(profile agentprofiles.Profile) *chat.AgentPresetSnapshot {
	approvalPolicy := strings.TrimSpace(profile.ApprovalPolicy)
	if approvalPolicy == "" {
		approvalPolicy = agentprofiles.ApprovalInherit
	}
	browserAllowed := profile.BrowserAllowed
	browserInteractionsAllowed := profile.BrowserInteractionsAllowed
	browserTextEntryAllowed := profile.BrowserTextEntryAllowed
	return &chat.AgentPresetSnapshot{
		ID:                         strings.TrimSpace(profile.ID),
		Name:                       strings.TrimSpace(profile.Name),
		ProviderHint:               strings.TrimSpace(profile.ProviderHint),
		ModelHint:                  strings.TrimSpace(profile.ModelHint),
		Instructions:               strings.TrimSpace(profile.Instructions),
		ExecutionProfile:           strings.TrimSpace(profile.ExecutionProfile),
		ToolsEnabled:               profile.ToolsEnabled,
		WritesAllowed:              profile.WritesAllowed,
		NetworkAllowed:             profile.NetworkAllowed,
		BrowserAllowed:             &browserAllowed,
		BrowserInteractionsAllowed: &browserInteractionsAllowed,
		BrowserTextEntryAllowed:    &browserTextEntryAllowed,
		BrowserAllowedOrigins:      append([]string(nil), profile.BrowserAllowedOrigins...),
		ApprovalPolicy:             approvalPolicy,
	}
}

// TeammateExecution is resolved from the preset store, never from a role,
// directory description, or a client-supplied snapshot.
type TeammateExecution struct {
	Preset   *chat.AgentPresetSnapshot
	Revision string
}

func TeammateProfile(profile agentprofiles.Profile) TeammateExecution {
	if !profile.ToolsEnabled || !agentprofiles.SupportsSurface(profile, agentprofiles.SurfaceHecateChat) {
		return TeammateExecution{}
	}
	snapshot := AgentPresetSnapshot(profile)
	revision := snapshot.ExecutionRevision()
	if revision == "" {
		return TeammateExecution{}
	}
	return TeammateExecution{Preset: snapshot, Revision: revision}
}

var (
	ErrTeammatePresetUnavailable = errors.New("choose an available tools-enabled Chat preset for this teammate")
	ErrTeammatePresetChanged     = errors.New("this teammate's execution profile changed; refresh and select the teammate again")
)

func (app *Application) TeammateExecution(ctx context.Context, id string) (TeammateExecution, error) {
	if id == "" {
		return TeammateExecution{}, nil
	}
	if app.presets == nil {
		return TeammateExecution{}, ErrStoreNotConfigured
	}
	profile, found, err := app.presets.Get(ctx, id)
	if err != nil {
		return TeammateExecution{}, errors.New("could not check the teammate execution profile")
	}
	if found && profile.ID == id {
		if execution := TeammateProfile(profile); execution.Preset != nil {
			return execution, nil
		}
	}
	return TeammateExecution{}, ErrTeammatePresetUnavailable
}

func (app *Application) selectTeammateExecution(ctx context.Context, session chat.Session, contact *chat.TeammateSnapshot, expected *string) (*chat.AgentPresetSnapshot, error) {
	if expected != nil && (*expected == "" || *expected != strings.TrimSpace(*expected)) {
		return nil, Validation(errors.New("expected_execution_revision must be a non-empty revision"))
	}
	execution, err := app.TeammateExecution(ctx, contact.AgentPresetID)
	if errors.Is(err, ErrTeammatePresetUnavailable) {
		return nil, Conflict(err)
	}
	if err != nil {
		return nil, err
	}
	if (expected == nil && execution.Preset != nil) || (expected != nil && *expected != execution.Revision) {
		return nil, Conflict(ErrTeammatePresetChanged)
	}
	if execution.Preset == nil {
		return nil, nil
	}
	if !session.AgentPreset.Empty() {
		return nil, Conflict(errors.New("this teammate has a work policy; start a conversation without a separate session preset"))
	}
	contact.AgentPresetName = execution.Preset.Name
	contact.ExecutionRevision = execution.Revision
	return execution.Preset, nil
}

// Match the committed run, not a rejected or half-linked follow-up.
// A missing snapshot must not keep an older task's policy in force.
func linkedProfileMatches(session chat.Session, contact *chat.TeammateSnapshot) bool {
	for i := len(session.Messages) - 1; i >= 0; i-- {
		m := session.Messages[i]
		if m.Role == "user" && m.TaskID == session.TaskID && m.RunID == session.LatestRunID {
			return m.Teammate != nil && m.Teammate.AgentPresetID == contact.AgentPresetID &&
				m.Teammate.ExecutionRevision == contact.ExecutionRevision
		}
	}
	return false
}
