package api

import (
	"context"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/chatapp"
	"github.com/hecatehq/hecate/pkg/types"
)

func (req CreateChatMessageRequest) delegationRecipients() []chatapp.ProjectRecipient {
	targets := make([]chatapp.ProjectRecipient, 0, len(req.DelegationTargets))
	for _, t := range req.DelegationTargets {
		targets = append(targets, chatapp.ProjectRecipient{ID: &t.TeammateID, ExpectedMembershipRevision: &t.ExpectedMembershipRevision, ExpectedExecutionRevision: t.ExpectedExecutionRevision})
	}
	return targets
}

func (h *Handler) nextCoordinatedStep(ctx context.Context, d *chatapp.Delegation, g *chatapp.GoalLaunch, prior hecateChatSegment, session chat.Session, run types.TaskRun, operatorPrompt string) (hecateChatSegment, bool, error) {
	var zero hecateChatSegment
	if run.ID != session.LatestRunID || run.TaskID != session.TaskID || run.DelegationProviderInstance != prior.cmd.DelegationProviderInstance ||
		run.GoalProviderInstance != prior.cmd.GoalProviderInstance || run.GoalRole != prior.cmd.GoalRole ||
		run.DelegationTargets != prior.cmd.DelegationTargets || run.Number != 1 {
		return zero, false, chatapp.ErrDelegationChanged
	}
	// Use only the final answer. Chat may supplement it with shell output,
	// which must not become a colleague's prompt.
	answer := ""
	if run.GoalRole == types.GoalRoleHelper || (d != nil && prior.cmd.DelegationTargets == ([2]string{})) {
		answer = h.finalHecateAgentAnswer(ctx, session.TaskID, run.ID)
	}
	var next chat.TeammateSnapshot
	var more bool
	var err error
	if g != nil {
		next, more, err = g.Next(*prior.projectTurn.Recipient, run, answer)
		d = g.Participants()
	} else {
		next, more, err = d.Next(*prior.projectTurn.Recipient, run.DelegationRequest, answer)
	}
	if err != nil || !more {
		return zero, false, err
	}
	return h.nextChatStep(ctx, prior, session, run, next, d, g, operatorPrompt)
}

func (h *Handler) nextChatStep(ctx context.Context, prior hecateChatSegment, session chat.Session, run types.TaskRun, next chat.TeammateSnapshot, d *chatapp.Delegation, g *chatapp.GoalLaunch, operatorPrompt string) (hecateChatSegment, bool, error) {
	var zero hecateChatSegment
	if err := h.taskRunner.WaitRunExit(ctx, run.ID); err != nil {
		return zero, false, err
	}
	if err := h.chatApplication().CheckTeammateLink(ctx, session); err != nil {
		return zero, false, err
	}
	if max := h.agentChatSnapshotConfig().MaxSessionDuration; max > 0 && !session.CreatedAt.IsZero() && time.Since(session.CreatedAt) >= max {
		return zero, false, chatapp.ErrDelegationChanged
	}
	route, err := h.recallRoute(ctx, session.Provider, session.Model)
	instance := run.DelegationProviderInstance
	if g != nil {
		instance = run.GoalProviderInstance
	}
	if err != nil || route.Instance != instance || route.Provider != prior.cmd.Session.Provider || route.Model != prior.cmd.Session.Model {
		return zero, false, chatapp.ErrDelegationChanged
	}
	turn, release, err := h.prepareProjectChatTurn(ctx, session, chatapp.DelegatedRecipient(next))
	if err != nil {
		return zero, false, err
	}
	if d != nil {
		if err := h.chatApplication().CheckDelegation(ctx, session, d, turn, next); err != nil {
			release()
			return zero, false, err
		}
	} else if turn.Recipient == nil || *turn.Recipient != next {
		release()
		return zero, false, chatapp.ErrGoalChanged
	}
	session.AgentPreset = turn.Preset
	var prompt string
	var targets [2]string
	if g != nil {
		prompt = g.Prompt()
	} else {
		prompt, targets = d.Prompt(), d.Targets()
	}
	// Preset instructions are actor-specific. Rebuild them on either side
	// of a handoff, never passing a teammate's system prompt to a colleague.
	system := prior.cmd.SystemPrompt
	if d != nil {
		system = h.hecateChatTaskSystemPrompt(ctx, session, operatorPrompt, true)
	}
	message := hecateAgentMessageSnapshot(session, prior.messageSnapshot.Capabilities, newChatID("segment"))
	message.TaskID = ""
	return hecateChatSegment{
		additional: true, projectTurn: turn, releaseRoster: release, assistantID: newChatID("msg"),
		messageSnapshot: message, boundary: prior.boundary,
		cmd: hecateAgentTaskRunCommand{
			Session: session, Teammate: turn.TaskTeammate(), Prompt: prompt, ForceNewTask: true,
			SystemPrompt: system, AutomaticHandoff: d != nil, GoalProviderInstance: run.GoalProviderInstance, GoalRole: g.Role(),
			DelegationTargets: targets, DelegationProviderInstance: run.DelegationProviderInstance, ToolCallingVerification: prior.cmd.ToolCallingVerification,
		},
	}, true, nil
}

func (h *Handler) stopChatSteps(ctx context.Context, session chat.Session, messageID string, cancelled, goal bool) chat.Session {
	persist, cancel := newAgentChatPersistenceContext(ctx)
	defer cancel()
	updated, err := h.agentChat.UpdateMessage(persist, session.ID, messageID, func(m *chat.Message) {
		m.Status = "failed"
		m.Error = "Delegation stopped. Check the roster, work policies and provider before sending another message."
		if goal {
			m.Error = "Goal stopped. Review the owner, work policy and provider before continuing."
		}
		if cancelled {
			m.Status = "cancelled"
			m.Error = "Delegation cancelled."
			if goal {
				m.Error = "Goal cancelled."
			}
		}
		// If a later launch was denied, keep the already-completed
		// checkpoint separate from the coordinator error.
		if !goal || m.Context.GoalOutcome != types.GoalProgressContinue {
			m.Content = strings.TrimSpace(m.Content + "\n\n" + m.Error)
		}
	})
	if err != nil {
		h.logger.WarnContext(persist, "chat.steps.stop_failed", "session_id", session.ID)
		return session
	}
	return updated
}
