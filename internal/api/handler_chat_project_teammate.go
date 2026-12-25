package api

import (
	"context"
	"errors"
	"strings"
	"sync"

	"github.com/hecatehq/hecate/internal/agentadapters"
	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/chatapp"
)

// Only a turn holding this conversation's exclusive Chat admission may
// start a new attempt in its shared workspace. Existing runs have a run ID.
type projectChatTurnKey struct{}

func (req CreateChatMessageRequest) projectRecipient() chatapp.ProjectRecipient {
	return chatapp.ProjectRecipient{ID: req.TeammateID, ExpectedMembershipRevision: req.ExpectedMembershipRevision}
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
	return chatapp.Validation(errors.New("select a current project folder or start with an empty workspace"))
}

// Hold the same roster read lease as assignment launches until the runner
// takes over membership admission. Do not retain it while the task executes.
func (h *Handler) prepareProjectChatTurn(ctx context.Context, session chat.Session, selection chatapp.ProjectRecipient) (chatapp.ProjectTurn, func(), error) {
	ctx, unpin, err := h.projectMutationGate.begin(ctx, session.ProjectID)
	if err != nil {
		return chatapp.ProjectTurn{}, nil, chatapp.Conflict(errors.New("project is being deleted"))
	}
	if session.TaskID == "" && session.Workspace != "" {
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
	return turn, release, nil
}
