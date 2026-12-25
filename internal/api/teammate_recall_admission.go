package api

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/chatapp"
	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/internal/projectworkapp"
	"github.com/hecatehq/hecate/pkg/types"
)

func writeRecallConflict(w http.ResponseWriter) {
	const message = "The reviewed lessons are no longer valid for this task, destination or context limit. Start fresh or review again."
	WriteErrorDetails(w, http.StatusConflict, "teammate.recall_stale", message, ErrorDetails{
		UserMessage: message, OperatorAction: "Start fresh in the conversation or launch a new assignment.",
	})
}

func writeRecallAdmissionError(w http.ResponseWriter, err error) {
	if errors.Is(err, types.ErrTeammateRecallStale) {
		writeRecallConflict(w)
		return
	}
	WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "could not verify private lessons")
}

// Review is explicit. Never select new lessons on a continuation or copy a
// grant onto a replacement task. Resolve the same prompt we budget against.
func (h *Handler) teammateTurnContext(ctx context.Context, session chat.Session, turn chatapp.ProjectTurn, req CreateChatMessageRequest, newTask bool) (*types.TeammateRecall, string, error) {
	if expected := req.ExpectedRecallTaskID; expected != nil && (*expected == "" || *expected != session.TaskID || (newTask && !turn.NewSegment)) {
		return nil, "", types.ErrTeammateRecallStale
	}
	if req.TeammateRecallToken != nil {
		member := session.Teammate
		if session.ProjectID != "" {
			member = turn.Recipient
		}
		if member == nil {
			return nil, "", types.ErrTeammateRecallStale
		}
		plan := h.projectChatWorkflowPromptPlan(ctx, session)
		scope := projectapp.ExperienceScope{TeammateID: member.ID, ProjectID: session.ProjectID, MembershipRevision: member.MembershipRevision}
		grant, err := h.admitTeammateRecall(ctx, scope, session.Provider, session.Model, *req.TeammateRecallToken,
			projectChatPromptMaxBytes-len(plan.Text), projectChatPromptMemoryMaxItems-len(plan.IncludedMemoryIDs))
		return grant, composeChatSystemPrompt(session, req.SystemPrompt, plan.Text), err
	}
	if session.Teammate != nil && !newTask && session.TaskID != "" {
		task, found, err := h.taskStore.GetTask(ctx, session.TaskID)
		if err != nil {
			return nil, "", err
		}
		if !found {
			return nil, "", types.ErrTeammateRecallStale
		}
		// Previously queued messages and stale tabs must not silently acquire
		// permission to use a task's private selection.
		if (task.TeammateRecall != nil) != (req.ExpectedRecallTaskID != nil) {
			return nil, "", types.ErrTeammateRecallStale
		}
		if task.TeammateRecall != nil {
			route, err := h.recallRoute(ctx, session.Provider, session.Model)
			if err != nil {
				return nil, "", err
			}
			if _, err := h.projectRoster().ResolveRecall(ctx, task, route); err != nil {
				return nil, "", err
			}
		}
		return task.TeammateRecall, strings.TrimSpace(task.SystemPrompt), nil
	}
	return nil, h.hecateChatTaskSystemPrompt(ctx, session, req.SystemPrompt, newTask), nil
}

func (h *Handler) assignmentTeammateRecall(ctx context.Context, projectID string, plan projectworkapp.TaskAssignmentLaunchPlan, token string) (*types.TeammateRecall, error) {
	scope := projectapp.ExperienceScope{TeammateID: plan.Teammate.TeammateID, ProjectID: projectID, MembershipRevision: plan.Teammate.MembershipRevision}
	remaining, items := plan.PrivateLessonBudget(projectChatPromptMaxBytes, projectChatPromptMemoryMaxItems)
	return h.admitTeammateRecall(ctx, scope, plan.RequestedProvider, plan.RequestedModel, token, remaining, items)
}
