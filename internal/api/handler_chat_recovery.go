package api

import (
	"context"
	"errors"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

func (h *Handler) mayHaveDetachedTask(s chat.Session) bool {
	return h.taskStore != nil && activePersonalTask(s) &&
		(h.agentChatLive == nil || !h.agentChatLive.hasTurn(s.ID))
}

func personalReplySession(s chat.Session) bool {
	return s.AgentID == chat.DefaultAgentID && s.NativeSessionID == "" &&
		s.ProjectID == "" && s.Teammate != nil && s.Teammate.ID != "" && s.ID != ""
}

func activePersonalTask(s chat.Session) bool {
	return personalReplySession(s) && s.TaskID != "" && s.LatestRunID != "" && chat.IsActiveWorkStatus(s.Status)
}

// Older Tasks lack outcome attribution. Their immutable conversation binding
// can identify the reply owner, but must never confer tool or account access.
func ownsPersonalReply(s chat.Session, task types.Task) bool {
	return personalReplySession(s) && task.OriginKind == "chat" && task.OriginID == s.ID &&
		task.ExecutionKind == "agent_loop" && task.ProjectID == "" && task.Teammate == (types.TaskTeammate{}) &&
		(task.PersonalTeammateID == "" || task.PersonalTeammateID == s.Teammate.ID)
}

// Only an ordinary, fully linked user/assistant pair can be settled from
// Task evidence. Goals and handoffs have their own completion contracts.
func personalTaskPair(s chat.Session) (chat.Message, chat.Message, bool) {
	n := len(s.Messages)
	if n < 2 || !activePersonalTask(s) {
		return chat.Message{}, chat.Message{}, false
	}
	user, assistant := s.Messages[n-2], s.Messages[n-1]
	ok := user.ID != "" && assistant.ID != "" && user.Role == "user" && assistant.Role == "assistant" &&
		user.TurnID != "" && user.TurnID == assistant.TurnID && user.Context.GoalID == "" && assistant.Context.GoalID == "" &&
		user.ToolsEnabled && assistant.ToolsEnabled && user.ExecutionMode == chat.ExecutionModeHecateTask &&
		assistant.ExecutionMode == chat.ExecutionModeHecateTask && chat.IsActiveWorkStatus(assistant.Status) &&
		hecateTaskRunLinkMatches(s, user.ID, assistant.ID, s.TaskID, s.LatestRunID, s.Workspace, false)
	return user, assistant, ok
}

func (h *Handler) detachedTeammateRun(ctx context.Context, s chat.Session) (types.TaskRun, bool, error) {
	if !h.mayHaveDetachedTask(s) {
		return types.TaskRun{}, false, nil
	}
	user, _, ok := personalTaskPair(s)
	if !ok {
		return types.TaskRun{}, false, nil
	}
	task, found, err := h.taskStore.GetTask(ctx, s.TaskID)
	if err != nil || !found || task.ID != s.TaskID || !ownsPersonalReply(s, task) {
		return types.TaskRun{}, false, err
	}
	run, found, err := h.taskStore.GetRun(ctx, s.TaskID, s.LatestRunID)
	if err != nil || !found || run.TaskID != s.TaskID || run.ID != s.LatestRunID || run.ProjectID != "" ||
		run.GoalRole != "" || run.GoalProviderInstance.Valid() || run.ScheduleID != "" || run.DelegationRequest.TeammateID != "" ||
		(run.InputRef != "" && run.InputRef != user.ID) {
		return types.TaskRun{}, false, err
	}
	return run, true, nil
}

// Deleting the Task would also remove the only durable source of a
// detached reply. Let the conversation commit it before allowing deletion.
func (h *Handler) pendingTeammateReply(ctx context.Context, task types.Task) (bool, error) {
	if h.agentChat == nil {
		return false, errTeammateResult
	}
	s, found, err := h.agentChat.Get(ctx, task.OriginID)
	if err != nil {
		return false, errTeammateResult
	}
	if !found || !ownsPersonalReply(s, task) {
		return false, nil
	}
	// Even a terminal Task can be waiting for its initial transcript link.
	return chat.IsActiveWorkStatus(s.Status) || h.agentChatLive != nil && h.agentChatLive.hasTurn(s.ID), nil
}

var errTeammateResult = errors.New("could not load the linked teammate task result")

// A worker can finish after the gateway that started the turn exits.
// Observe its durable result without starting a watcher or repeating work.
func (h *Handler) restoreTeammateResult(ctx context.Context, s chat.Session) (chat.Session, error) {
	run, found, err := h.detachedTeammateRun(ctx, s)
	if err != nil {
		return s, errTeammateResult
	}
	if !found {
		return s, nil
	}
	steps, err := h.taskStore.ListSteps(ctx, run.ID)
	if err != nil {
		return s, errTeammateResult
	}
	artifacts, err := h.taskStore.ListArtifacts(ctx, taskstate.ArtifactFilter{TaskID: run.TaskID, RunID: run.ID})
	if err != nil {
		return s, errTeammateResult
	}
	approvals, err := h.taskStore.ListApprovals(ctx, run.TaskID)
	if err != nil {
		return s, errTeammateResult
	}
	state := renderTaskRunState(run, steps, artifacts, approvals)
	activities := agentChatActivitiesFromTaskActivity(state.Activity)
	activities = append(activities, newHecateAgentRunActivity(run.TaskID, run.ID, run.Status))
	if !types.IsTerminalTaskRunStatus(run.Status) {
		assistant := &s.Messages[len(s.Messages)-1]
		s.Status = agentChatStatusFromTaskRun(run.Status)
		assistant.Status = s.Status
		if text, ok := hecateConversationAnswer(artifacts); ok {
			assistant.Content = text
		}
		for _, activity := range activities {
			assistant.Activities = mergeChatActivity(assistant.Activities, activity)
		}
		return s, nil
	}
	output := ""
	if run.Status == "completed" {
		output = hecateReplyFromArtifacts(s, artifacts)
	}
	if output == "" {
		output = hecateAgentFallbackOutput(run.Status, run.TaskID, run.ID, run.LastError)
	}
	assistant := s.Messages[len(s.Messages)-1]
	completed := run.FinishedAt
	if completed.IsZero() {
		completed = time.Now().UTC()
	}
	events, _ := h.taskStore.ListRunEvents(ctx, run.TaskID, run.ID, 0, 1000)
	timing := hecateAgentTimingFromRunState(run, steps, approvals, events, assistant.StartedAt, completed)
	return h.commitPersonalTaskResult(ctx, s, run, func(reply *chat.Message) {
		applyHecateAgentResult(reply, activities, run.Status, output, run.LastError, assistant.StartedAt, completed, &run, timing)
	})
}

// The live watcher and recovery on another gateway can observe the same
// terminal Task. Serialize the reply and counter in one transaction.
func (h *Handler) commitPersonalTaskResult(ctx context.Context, s chat.Session, run types.TaskRun, finish func(*chat.Message)) (chat.Session, error) {
	user, assistant, ok := personalTaskPair(s)
	if !ok || s.TaskID != run.TaskID || s.LatestRunID != run.ID {
		return s, errTeammateResult
	}
	conflict := false
	updated, err := h.agentChat.LinkTaskRun(ctx, s.ID, user.ID, assistant.ID, func(current *chat.Session, input, reply *chat.Message) {
		u, a, ok := personalTaskPair(*current)
		if !ok || u.ID != user.ID || a.ID != assistant.ID || a.TurnID != assistant.TurnID ||
			current.TaskID != run.TaskID || current.LatestRunID != run.ID || current.Workspace != s.Workspace ||
			current.Teammate.ID != s.Teammate.ID {
			return
		}
		if run.InputRef != "" && run.InputProviderDisclosedInstance.Valid() && !applyHecateInputRoute(input, run) {
			conflict = true
			return
		}
		finish(reply)
		current.Status = reply.Status
		current.TurnsUsed++
	})
	if err != nil || conflict {
		return s, errTeammateResult
	}
	return updated, nil
}
