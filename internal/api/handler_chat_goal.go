package api

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/chatapp"
	"github.com/hecatehq/hecate/pkg/types"
)

type ChatGoalRequest struct {
	Action         string `json:"action"`
	GoalID         string `json:"goal_id,omitempty"`
	ExpectedTurnID string `json:"expected_turn_id,omitempty"`
}

type ChatGoalItem struct {
	ID        string            `json:"id"`
	TurnID    string            `json:"turn_id"`
	Objective string            `json:"objective"`
	Teammate  *ChatTeammateItem `json:"teammate"`
	Status    string            `json:"status"`
	Steps     int               `json:"steps"`
	Report    string            `json:"report,omitempty"`
}

type ChatGoalReviewItem struct {
	GoalID    string `json:"goal_id"`
	TurnID    string `json:"turn_id"`
	MessageID string `json:"message_id"`
	Action    string `json:"action"`
	CreatedAt string `json:"created_at"`
}

func renderChatGoal(session chat.Session) (*ChatGoalItem, []ChatGoalReviewItem) {
	g := chatapp.CurrentGoal(session)
	if g == nil {
		return nil, nil
	}
	var reviews []ChatGoalReviewItem
	for _, entry := range g.Reviews {
		reviews = append(reviews, ChatGoalReviewItem{GoalID: entry.GoalID, TurnID: entry.TurnID, MessageID: entry.MessageID, Action: entry.Action, CreatedAt: formatOptionalTime(entry.CreatedAt)})
	}
	return &ChatGoalItem{ID: g.ID, TurnID: g.TurnID, Objective: g.Objective, Teammate: renderChatTeammate(&g.Teammate), Status: g.Status, Steps: g.Steps, Report: g.Report}, reviews
}

func (h *Handler) HandleAcceptChatGoal(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4096))
	req, valid := parseGoalFields(raw)
	if err != nil || !valid || req.Action != "" || req.GoalID == "" {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "expected goal_id and expected_turn_id only")
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	lifecycle := h.agentChatLive.snapshotLifecycle(id)
	defer lifecycle.release()
	release, admission := h.agentChatLive.beginExclusiveMutation(lifecycle)
	switch admission {
	case agentChatTurnAdmissionClosed:
		writeChatSessionStopping(w)
		return
	case agentChatTurnBusy:
		WriteError(w, http.StatusConflict, errCodeAgentSessionBusy, "wait for the active turn to finish before accepting a goal")
		return
	}
	defer release()

	app := h.chatApplication()
	result, err := app.GetSession(r.Context(), id)
	if err == nil {
		if busy, status := h.hecateAgentSessionBusy(r.Context(), result.Session); busy {
			writeHecateAgentBusy(w, result.Session, status)
			return
		}
		result, err = app.AcceptGoal(r.Context(), chatapp.AcceptGoalCommand{Session: result.Session, GoalID: req.GoalID, ExpectedTurnID: req.ExpectedTurnID})
	}
	if err != nil {
		if !writeChatAppError(w, err) {
			h.logger.ErrorContext(r.Context(), "chat.goal.accept_failed", "session_id", id, "error", err)
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "could not record goal acceptance")
		}
		return
	}
	h.agentChatLive.publishSession(result.Session)
	WriteJSON(w, http.StatusOK, ChatSessionResponse{Object: "chat_session", Data: renderChatSession(result.Session, h.agentChatSnapshotConfig())})
}

func (h *Handler) prepareGoal(ctx context.Context, session *chat.Session, turn chatapp.ProjectTurn, request ChatGoalRequest, turnID, content string) (*chatapp.GoalLaunch, types.ProviderInstanceIdentity, error) {
	route, err := h.recallRoute(ctx, session.Provider, session.Model)
	if err != nil {
		return nil, types.ProviderInstanceIdentity{}, chatapp.Validation(errors.New("choose an explicit provider and model for a background goal"))
	}
	launch, err := chatapp.PrepareGoal(*session, turn, chatapp.GoalCommand(request), turnID, content)
	if err != nil {
		return nil, types.ProviderInstanceIdentity{}, err
	}
	session.Provider = route.Provider
	return launch, route.Instance, nil
}

// No HTTP objects, client contexts or reserved request leases cross into
// the worker. Shutdown and destructive operations drain the registered turn.
func (h *Handler) runBackgroundGoal(ctx context.Context, exec hecateChatExecution, first hecateChatSegment, goal *chatapp.GoalLaunch) {
	id := first.cmd.Session.ID
	updated, err := h.runChatSteps(ctx, exec, first, nil, goal, "")
	h.agentChatLive.setGoal(id, "")
	if err != nil {
		// The message write may have succeeded. Publish only what is
		// durable; never resubmit a step on an ambiguous write failure.
		h.logger.ErrorContext(ctx, "chat.goal.step_failed", "session_id", id, "turn_id", exec.turnID)
		persist, cancel := newAgentChatPersistenceContext(ctx)
		defer cancel()
		var found bool
		updated, found, err = h.agentChat.Get(persist, id)
		if err != nil || !found {
			return
		}
	}
	h.agentChatLive.publishSession(updated)
}

// Goals and delegation share the same ordered task admission, stop fence
// and workspace. Neither may reconstruct authority from a transcript.
func (h *Handler) runChatSteps(ctx context.Context, exec hecateChatExecution, segment hecateChatSegment, d *chatapp.Delegation, g *chatapp.GoalLaunch, operatorPrompt string) (chat.Session, error) {
	for {
		updated, run, err := h.runHecateChatSegment(ctx, exec, segment)
		if err != nil {
			return chat.Session{}, err
		}
		var next hecateChatSegment
		var more bool
		if run.Status == "completed" {
			switch {
			case g != nil:
				if run.ID != updated.LatestRunID || run.TaskID != updated.TaskID || run.GoalProviderInstance != segment.cmd.GoalProviderInstance || run.Number != 1 {
					err = chatapp.ErrGoalChanged
				} else if g.Next(run.GoalProgress) {
					next, more, err = h.nextChatStep(ctx, segment, updated, run, g.Owner(), nil, g, "")
				}
			case d != nil:
				next, more, err = h.nextDelegation(ctx, d, segment, updated, run, operatorPrompt)
			}
		}
		if err != nil {
			updated = h.stopChatSteps(ctx, updated, segment.assistantID, ctx.Err() != nil, g != nil)
		} else if more {
			release, ok := h.agentChatLive.beginLifecycleOperation(exec.lifecycle)
			if ok {
				next.releaseLaunch = release
				segment = next
				continue
			}
			next.releaseRoster()
			updated = h.stopChatSteps(ctx, updated, segment.assistantID, true, g != nil)
		}
		if g == nil {
			if d != nil {
				h.agentChatLive.setDelegating(updated.ID, false)
			}
			h.agentChatLive.publishSession(updated)
		}
		return updated, nil
	}
}
