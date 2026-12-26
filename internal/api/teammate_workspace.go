package api

import (
	"context"
	"errors"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/chatapp"
	"github.com/hecatehq/hecate/internal/localfs"
)

// Hold the family reservation across model calls and handoffs, including
// gaps between Run writer leases. The normal writer registry must remain
// open to the Task runner itself once the durable owner check is complete.
func (h *Handler) reserveSharedTeammateTurn(ctx context.Context, session chat.Session) (func(), error) {
	busy := chatapp.Conflict(errors.New("this shared workspace is busy; wait for other conversations, tasks and terminals to finish"))
	key := session.WorkspaceOrigin()
	if _, taken := h.sharedTeammateTurns.LoadOrStore(key, session.ID); taken {
		return nil, busy
	}
	release := func() { h.sharedTeammateTurns.CompareAndDelete(key, session.ID) }
	// A stopped watcher is not proof of executor exit. Include durable
	// queued and approval-blocked Runs, even after a gateway restart.
	check, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	lease, err := h.workspaceCoordinator.TryClose(check, session.Workspace)
	if err != nil {
		release()
		return nil, chatapp.Conflict(errors.New("shared workspace is busy or missing; check the files and active terminals"))
	}
	defer lease.Release()
	if lease.Workspace() != session.Workspace {
		release()
		return nil, chatapp.Conflict(chat.ErrWorkspaceSourceChanged)
	}
	// Unlike discard, turn admission already excludes sibling watchers.
	// A stale transcript after restart must not outlive the actual Run.
	inspector, err := localfs.NewInspector()
	if err != nil {
		release()
		return nil, chatapp.Conflict(errors.New("could not inspect the shared workspace"))
	}
	_, active, err := h.taskWorkspaceDurableOwner(check, lease.Workspace(), inspector)
	if err != nil || active {
		release()
		if err != nil {
			return nil, chatapp.Conflict(errors.New("could not verify whether the shared workspace is idle"))
		}
		return nil, busy
	}
	return release, nil
}
