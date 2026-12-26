package chatapp

import (
	"context"
	"errors"
	"strings"

	"github.com/hecatehq/hecate/internal/apperrors"
	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/workspacecoord"
)

type WorkspaceSource struct {
	SessionID string
	RunID     string
}

func (ref WorkspaceSource) Validate() error {
	for _, id := range []string{ref.SessionID, ref.RunID} {
		if id == "" || len(id) > 256 || strings.TrimSpace(id) != id || strings.ContainsRune(id, 0) {
			return Validation(errors.New("workspace_from requires a conversation ID and its latest completed run ID"))
		}
	}
	return nil
}

// Only a previously provisioned managed root is shareable. In particular,
// an unsent project conversation's Workspace can still be the source checkout.
func (app *Application) createChat(ctx context.Context, cmd CreateSessionCommand) (chat.Session, error) {
	ref, next := cmd.WorkspaceFrom, cmd.Session
	if ref == nil {
		return app.store.Create(ctx, next)
	}
	if err := ref.Validate(); err != nil {
		return chat.Session{}, err
	}
	if next.Teammate == nil || next.Workspace != "" {
		return chat.Session{}, Validation(errors.New("workspace_from requires a teammate instead of a source folder"))
	}
	if app.taskStore == nil {
		return chat.Session{}, ErrStoreNotConfigured
	}
	unavailable := Conflict(chat.ErrWorkspaceSourceChanged)
	lookupFailed := errors.New("could not verify the teammate workspace")
	source, found, err := app.store.Get(ctx, ref.SessionID)
	if err != nil {
		return chat.Session{}, lookupFailed
	}
	if !found || source.Teammate == nil || source.Teammate.ID != next.Teammate.ID ||
		source.ProjectID != next.ProjectID || source.Teammate.MembershipRevision != next.Teammate.MembershipRevision ||
		source.TaskID == "" || source.LatestRunID != ref.RunID || source.Status != "completed" ||
		source.WorkspaceMode != chat.WorkspaceModePersistent || source.Workspace == "" {
		return chat.Session{}, unavailable
	}
	task, err := app.teammateBackingTask(ctx, source)
	if err != nil {
		if apperrors.IsConflictError(err) {
			return chat.Session{}, unavailable
		}
		return chat.Session{}, lookupFailed
	}
	run, found, err := app.taskStore.GetRun(ctx, source.TaskID, ref.RunID)
	if err != nil {
		return chat.Session{}, lookupFailed
	}
	if !found || task.ID != source.TaskID || task.WorkspaceMode != chat.WorkspaceModePersistent ||
		run.TaskID != task.ID || run.ID != ref.RunID || run.ProjectID != next.ProjectID ||
		run.WorkspacePath != source.Workspace || run.Status != "completed" {
		return chat.Session{}, unavailable
	}
	if root, err := workspacecoord.CanonicalWorkspace(source.Workspace); err != nil || root != source.Workspace {
		return chat.Session{}, unavailable
	}
	next.Workspace, next.WorkspaceBranch = source.Workspace, source.WorkspaceBranch
	next.Teammate.WorkspaceOriginID = source.WorkspaceOrigin()
	next.Teammate.WorkspaceSourceRunID = ref.RunID
	created, err := app.store.CreateWithWorkspace(ctx, next, source.ID)
	if errors.Is(err, chat.ErrWorkspaceSourceChanged) {
		return chat.Session{}, unavailable
	}
	if err != nil {
		return chat.Session{}, errors.New("could not save the shared workspace conversation")
	}
	return created, nil
}
