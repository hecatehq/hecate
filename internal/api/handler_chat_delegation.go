package api

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/chatapp"
	"github.com/hecatehq/hecate/pkg/types"
)

func (h *Handler) prepareDelegation(ctx context.Context, session *chat.Session, lead chatapp.ProjectTurn, req CreateChatMessageRequest, content string) (*chatapp.Delegation, types.ProviderInstanceIdentity, error) {
	var zero types.ProviderInstanceIdentity
	route, err := h.recallRoute(ctx, session.Provider, session.Model)
	if err != nil {
		return nil, zero, chatapp.Validation(errors.New("choose an explicit provider and model for delegation"))
	}
	targets := make([]chatapp.ProjectRecipient, 0, len(req.DelegationTargets))
	for _, t := range req.DelegationTargets {
		targets = append(targets, chatapp.ProjectRecipient{ID: &t.TeammateID, ExpectedMembershipRevision: &t.ExpectedMembershipRevision, ExpectedExecutionRevision: t.ExpectedExecutionRevision})
	}
	plan, err := h.chatApplication().PrepareDelegation(ctx, *session, lead, targets, content)
	if err != nil {
		return nil, zero, err
	}
	session.Provider = route.Provider
	return plan, route.Instance, nil
}

func (h *Handler) nextDelegation(ctx context.Context, d *chatapp.Delegation, prior hecateChatSegment, session chat.Session, run types.TaskRun, operatorPrompt string) (hecateChatSegment, bool, error) {
	var zero hecateChatSegment
	if run.ID != session.LatestRunID || run.TaskID != session.TaskID || run.DelegationProviderInstance != prior.cmd.DelegationProviderInstance ||
		run.DelegationTargets != prior.cmd.DelegationTargets || run.Number != 1 {
		return zero, false, chatapp.ErrDelegationChanged
	}
	// Use only the final answer. Chat may supplement it with shell output,
	// which must not become a colleague's prompt.
	answer := ""
	if prior.cmd.DelegationTargets == ([2]string{}) {
		answer = h.finalHecateAgentAnswer(ctx, session.TaskID, run.ID)
	}
	next, more, err := d.Next(*prior.projectTurn.Recipient, run.DelegationRequest, answer)
	if err != nil || !more {
		return zero, false, err
	}
	return h.nextChatStep(ctx, prior, session, run, next, d, nil, operatorPrompt)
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
	var prompt, system string
	if g != nil {
		if turn.Recipient == nil || *turn.Recipient != next {
			release()
			return zero, false, chatapp.ErrGoalChanged
		}
		session.AgentPreset = turn.Preset
		prompt, system = g.Prompt(), prior.cmd.SystemPrompt
	} else {
		if err := h.chatApplication().CheckDelegation(ctx, session, d, turn, next); err != nil {
			release()
			return zero, false, err
		}
		session.AgentPreset = turn.Preset
		prompt, system = d.Prompt(), h.hecateChatTaskSystemPrompt(ctx, session, operatorPrompt, true)
	}
	message := hecateAgentMessageSnapshot(session, prior.messageSnapshot.Capabilities, newChatID("segment"))
	message.TaskID = ""
	return hecateChatSegment{
		additional: true, projectTurn: turn, releaseRoster: release, assistantID: newChatID("msg"),
		messageSnapshot: message, boundary: prior.boundary,
		cmd: hecateAgentTaskRunCommand{
			Session: session, Teammate: turn.TaskTeammate(), Prompt: prompt, ForceNewTask: true,
			SystemPrompt: system, GoalProviderInstance: run.GoalProviderInstance,
			DelegationTargets: d.Targets(), DelegationProviderInstance: run.DelegationProviderInstance, ToolCallingVerification: prior.cmd.ToolCallingVerification,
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
