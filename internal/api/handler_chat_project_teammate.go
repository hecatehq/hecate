package api

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/hecatehq/hecate/internal/agentadapters"
	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/chatapp"
	"github.com/hecatehq/hecate/pkg/types"
)

func (req CreateChatMessageRequest) projectRecipient() chatapp.ProjectRecipient {
	return chatapp.ProjectRecipient{
		ID: req.TeammateID, ExpectedMembershipRevision: req.ExpectedMembershipRevision,
		ExpectedExecutionRevision: req.ExpectedExecutionRevision,
	}
}

// Only an explicitly selected project root may seed a conversation. Check
// again before provisioning: a root can be detached after session creation.
func (h *Handler) projectConversationRoot(ctx context.Context, projectID, workspace string, canonical bool) error {
	project := h.projectSummary(ctx, projectID)
	if project == nil {
		return chatapp.Conflict(errors.New("this project is no longer available"))
	}
	for _, root := range project.Roots {
		path := strings.TrimSpace(root.Path)
		// Relative portable roots have no runtime-local base directory.
		if !filepath.IsAbs(path) {
			continue
		}
		if canonical {
			resolved, err := agentadapters.ValidateWorkspace(path)
			if err != nil {
				continue
			}
			path = resolved
		}
		if path == workspace {
			return nil
		}
	}
	return chatapp.Validation(errors.New("select an absolute project folder or start with an empty workspace"))
}

// A durable cancellation precedes executor shutdown. Drain before taking
// the roster lease or committing any messages into the shared workspace.
// An interrupted run may have no conversation artifact to continue.
func (h *Handler) teammateChatRestart(ctx context.Context, session chat.Session) (bool, error) {
	if session.TaskID == "" {
		return false, nil
	}
	if h.taskStore == nil || h.taskRunner == nil {
		return false, errors.New("task runtime is not configured")
	}
	run, found, err := h.taskStore.GetRun(ctx, session.TaskID, session.LatestRunID)
	if err != nil {
		return false, errors.New("could not check the previous teammate run")
	}
	if !found || !types.IsTerminalTaskRunStatus(run.Status) {
		return false, chatapp.Conflict(errors.New("the previous teammate run is not ready; check the task before sending again"))
	}
	drainCtx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
	defer cancel()
	interrupted := run.Status != "completed"
	if interrupted {
		if err := h.taskRunner.WaitRunExit(drainCtx, run.ID); err != nil {
			return false, chatapp.Conflict(errors.New("the previous teammate is still stopping; retry after it exits"))
		}
	}
	// Even a completed link may precede an unlinked, cancelled handoff.
	// The conversation owns admission, but a terminal can outlive its executor.
	if err := h.workspaceCoordinator.WaitIdle(drainCtx, session.Workspace); err != nil {
		return false, chatapp.Conflict(errors.New("the teammate workspace is not ready; check the files and wait for active terminals to stop before retrying"))
	}
	// A delegation grant and its coordination prompt end with the
	// operator turn, even when the lead chose to work alone.
	if session.SharedWorkspace() && session.WorkspaceOrigin() == session.ID {
		// Once another conversation can edit the files, the old Task's
		// workspace instructions are no longer trusted. Start a new segment
		// with workspace prompt loading disabled, even for the original chat.
		task, found, err := h.taskStore.GetTask(ctx, session.TaskID)
		if err != nil || !found {
			return false, chatapp.Conflict(chat.ErrWorkspaceSourceChanged)
		}
		if task.WorkspaceSystemPromptPolicy != types.WorkspaceSystemPromptExclude {
			return true, nil
		}
	}
	return interrupted || run.DelegationProviderInstance.Valid() || run.GoalProviderInstance.Valid(), nil
}

// Hold the same roster read lease as assignment launches until the runner
// takes over membership admission. Do not retain it while the task executes.
func (h *Handler) prepareProjectChatTurn(ctx context.Context, session chat.Session, selection chatapp.ProjectRecipient) (chatapp.ProjectTurn, func(), error) {
	restart, err := h.teammateChatRestart(ctx, session)
	if err != nil {
		return chatapp.ProjectTurn{}, nil, err
	}
	ctx, unpin, err := h.projectMutationGate.begin(ctx, session.ProjectID)
	if err != nil {
		return chatapp.ProjectTurn{}, nil, chatapp.Conflict(errors.New("project is being deleted"))
	}
	if session.TaskID == "" && session.Workspace != "" && !session.SharedWorkspace() {
		err = h.projectConversationRoot(ctx, session.ProjectID, session.Workspace, true)
	} else if ok, lookupErr := h.chatSessionProjectExists(ctx, session.ProjectID); lookupErr != nil {
		err = errors.New("could not check the conversation's project")
	} else if !ok {
		err = chatapp.Conflict(errors.New("this project is no longer available"))
	}
	if err != nil {
		unpin()
		return chatapp.ProjectTurn{}, nil, err
	}
	lock := h.projectMutationGate.rosterLock(session.ProjectID)
	lock.RLock()
	release := sync.OnceFunc(func() {
		lock.RUnlock()
		unpin()
	})
	turn, err := h.chatApplication().PrepareProjectTurn(ctx, session, selection)
	if err != nil {
		release()
		return chatapp.ProjectTurn{}, nil, err
	}
	turn.NewSegment = turn.NewSegment || restart
	return turn, release, nil
}
