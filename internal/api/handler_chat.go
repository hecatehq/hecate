package api

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"log/slog"
	"mime"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/agentadapters"
	"github.com/hecatehq/hecate/internal/agentprofiles"
	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/chatapp"
	"github.com/hecatehq/hecate/internal/chatattachments"
	"github.com/hecatehq/hecate/internal/chatcontext"
	"github.com/hecatehq/hecate/internal/gitrunner"
	"github.com/hecatehq/hecate/internal/modelcaps"
	"github.com/hecatehq/hecate/internal/projects"
	"github.com/hecatehq/hecate/internal/providerdispatch"
	"github.com/hecatehq/hecate/internal/requestscope"
	"github.com/hecatehq/hecate/internal/taskapp"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/internal/telemetry"
	"github.com/hecatehq/hecate/internal/workspaceskills"
	"github.com/hecatehq/hecate/pkg/types"
)

const (
	agentChatTimeout              = 30 * time.Minute
	agentChatPrepareTimeout       = 10 * time.Second
	agentChatConfigOptionTimeout  = 10 * time.Second
	agentChatTerminalWriteTimeout = 10 * time.Second
	agentChatMaxOutputBytes       = 4 * 1024 * 1024
	agentChatMaxImageHistoryBytes = chatapp.MaxMessageAttachmentBytes
)

// newAgentChatPersistenceContext gives already-admitted transcript work a
// short, server-owned window to settle independently of the caller's
// cancellation boundary. Callers create a fresh context for each immediate or
// terminal persistence window; never hold one across a long-running turn.
func newAgentChatPersistenceContext(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(ctx), agentChatTerminalWriteTimeout)
}

// newAgentChatTurnPersistenceContext bounds an in-flight write while preserving
// the admitted turn's Stop/close/delete cancellation. The turn context is
// already independent of the HTTP request after durable admission.
func newAgentChatTurnPersistenceContext(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(ctx, agentChatTerminalWriteTimeout)
}

const (
	agentChatManualCompactRetainMessages = chat.DefaultCompactRetainMessages
	agentChatAutoCompactRetainMessages   = chat.DefaultCompactRetainMessages
	agentChatAutoCompactMinMessages      = chat.DefaultCompactMinMessages
)

func (h *Handler) HandleChatSessions(w http.ResponseWriter, r *http.Request) {
	result, err := h.chatApplication().ListSessions(r.Context())
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	data := make([]ChatSessionSummaryItem, 0, len(result.Sessions))
	for _, item := range result.Sessions {
		if h.mayHaveDetachedTask(item) {
			// SQL list rows omit messages. Only inspect the transcript of a
			// linked, active personal turn without a live watcher.
			if read, readErr := h.readLiveChatSession(r.Context(), item.ID); readErr == nil {
				item = read.session
			}
		}
		data = append(data, renderChatSessionSummary(h.liveChatSession(item)))
	}
	WriteJSON(w, http.StatusOK, ChatSessionsResponse{Object: "chat_sessions", Data: data, UnlistedSessionIDs: result.UnlistedSessionIDs})
}

func (h *Handler) HandleCreateChatSession(w http.ResponseWriter, r *http.Request) {
	requestMutationEpoch := h.stateMutationGate.snapshot()
	var req CreateChatSessionRequest
	if !decodeChatSubmission(w, r, &req) {
		return
	}
	agentID := normalizeChatAgentID(req.AgentID)
	isExternalAgent := agentID != chat.DefaultAgentID
	var externalAdapter agentadapters.Adapter
	if isExternalAgent {
		var ok bool
		externalAdapter, ok = agentadapters.FindAdapterForRequest(r.Context(), agentID)
		if !ok {
			writeChatAgentIDInvalid(w)
			return
		}
	}
	projectID := strings.TrimSpace(req.ProjectID)
	workspace := strings.TrimSpace(req.Workspace)
	var workspaceFrom *chatapp.WorkspaceSource
	if ref := req.WorkspaceFrom; ref != nil {
		if req.TeammateID == nil || workspace != "" {
			WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "workspace_from requires a teammate instead of a source folder")
			return
		}
		workspaceFrom = &chatapp.WorkspaceSource{SessionID: ref.SessionID, RunID: ref.RunID}
		if err := workspaceFrom.Validate(); err != nil {
			writeChatAppError(w, err)
			return
		}
	}
	if req.TeammateID != nil || req.ExpectedMembershipRevision != nil || req.ExpectedExecutionRevision != nil {
		selection := chatapp.ProjectRecipient{ID: req.TeammateID, ExpectedMembershipRevision: req.ExpectedMembershipRevision}
		if err := chatapp.ValidateTeammateScope(isExternalAgent, projectID, workspace, selection); err != nil {
			writeChatAppError(w, err)
			return
		}
		if strings.TrimSpace(req.WorkspaceMode) == "" {
			req.WorkspaceMode = chat.WorkspaceModePersistent
		}
	}
	presetID := strings.TrimSpace(req.AgentPresetID)
	if isExternalAgent && presetID != "" {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "agent_preset_id is only supported for Hecate Chat sessions")
		return
	}
	var agentPreset *chat.AgentPresetSnapshot
	if presetID != "" {
		if h.agentProfiles == nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "agent preset store is not configured")
			return
		}
		profile, found, err := h.agentProfiles.Get(r.Context(), presetID)
		if err != nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
			return
		}
		if !found {
			WriteError(w, http.StatusNotFound, errCodeNotFound, "agent preset not found")
			return
		}
		if !agentprofiles.SupportsSurface(profile, agentprofiles.SurfaceHecateChat) {
			WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "agent preset is not available for Hecate Chat")
			return
		}
		agentPreset = chatAgentPresetSnapshot(profile)
	}
	workspaceMode, err := chatapp.NormalizeWorkspaceMode(req.WorkspaceMode)
	if err != nil {
		writeChatAppError(w, err)
		return
	}
	if isExternalAgent && workspaceMode != chat.WorkspaceModeInPlace {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "external-agent sessions require workspace_mode=in_place")
		return
	}
	if isExternalAgent {
		if workspace == "" {
			writeAgentChatWorkspaceRequired(w, chat.ExecutionModeExternalAgent)
			return
		}
		var err error
		workspace, err = agentadapters.ValidateWorkspace(workspace)
		if err != nil {
			WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, err.Error())
			return
		}
	} else if workspace != "" {
		if req.TeammateID != nil {
			if err := h.projectConversationRoot(r.Context(), projectID, workspace, false); err != nil {
				writeChatAppError(w, err)
				return
			}
		}
		resolved, err := agentadapters.ValidateWorkspace(workspace)
		if err != nil {
			WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, err.Error())
			return
		}
		workspace = resolved
	}
	workspaceBranch := workspaceGitBranch(workspace)
	title := strings.TrimSpace(req.Title)
	var mcpServers []types.MCPServerConfig
	if len(req.MCPServers) > 0 {
		if !isExternalAgent {
			WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "chat session mcp_servers are only supported for external agents; pass mcp_servers on Hecate tool turns")
			return
		}
		var err error
		mcpServers, err = taskapp.NormalizeMCPServerConfigs(taskMCPServerCommandsFromRequest(req.MCPServers), h.secretCipher, h.config.Server.TaskMaxMCPServersPerTask)
		if err != nil {
			WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, err.Error())
			return
		}
	}

	session := chat.Session{
		ID:              newChatID("chat"),
		Title:           title,
		ProjectID:       projectID,
		AgentID:         agentID,
		Workspace:       workspace,
		WorkspaceMode:   workspaceMode,
		WorkspaceBranch: workspaceBranch,
		AgentPreset:     agentPreset,
		RTKEnabled:      req.RTKEnabled,
		MCPServers:      mcpServers,
	}
	switch {
	case agentID == chat.DefaultAgentID:
		provider := strings.TrimSpace(req.Provider)
		model := strings.TrimSpace(req.Model)
		if agentPreset != nil {
			if provider == "" {
				provider = agentPreset.ProviderHint
			}
			if model == "" {
				model = agentPreset.ModelHint
			}
		}
		if session.Title == "" {
			session.Title = "Hecate Chat"
		}
		session.Provider = provider
		session.Model = model
	default:
		if h.agentChatRunner == nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "agent chat runner is not configured")
			return
		}
		if session.Title == "" {
			session.Title = externalAdapter.Name + " chat"
		}
		session.DriverKind = agentadapters.DriverKindACP
		session.ConfigOptions = req.ConfigOptions
	}
	releaseChatCreate, err := h.stateMutationGate.beginChatCreate(requestMutationEpoch)
	if err != nil {
		WriteError(w, http.StatusConflict, errCodeSessionCreateConflict, "chat session creation conflicts with project deletion")
		return
	}
	defer releaseChatCreate()
	if projectID != "" {
		if ok, err := h.chatSessionProjectExists(r.Context(), projectID); err != nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
			return
		} else if !ok {
			WriteError(w, http.StatusNotFound, errCodeNotFound, "project not found")
			return
		}
	}
	if workspaceFrom != nil {
		source := h.agentChatLive.snapshotLifecycle(workspaceFrom.SessionID)
		defer source.release()
		release, state := h.agentChatLive.beginExclusiveMutation(source)
		if state != agentChatTurnAccepted {
			WriteError(w, http.StatusConflict, errCodeConflict, "the source conversation is busy; wait for it to finish")
			return
		}
		defer release()
		if projectID != "" {
			lock := h.projectMutationGate.rosterLock(projectID)
			lock.RLock()
			defer lock.RUnlock()
		}
	}
	result, err := h.chatApplication().CreateSession(r.Context(), chatapp.CreateSessionCommand{
		WorkspaceFrom:              workspaceFrom,
		ResolveCapabilities:        h.resolveModelCapabilities,
		ExpectedExecutionRevision:  req.ExpectedExecutionRevision,
		ExpectedMembershipRevision: req.ExpectedMembershipRevision,
		TeammateID:                 req.TeammateID,
		Session:                    session,
		PrepareExternal:            isExternalAgent,
		WorkspaceSkills:            req.WorkspaceSkills,
	})
	if err != nil {
		var modelErr chatapp.ModelResolutionError
		if errors.As(err, &modelErr) {
			writeAgentChatModelResolutionError(w, modelErr.Unwrap())
			return
		}
		var prepareErr chatapp.ExternalPrepareError
		if errors.As(err, &prepareErr) {
			writeAgentChatPrepareError(w, externalAdapter.Name, prepareErr.Unwrap())
			return
		}
		if writeChatAppError(w, err) {
			return
		}
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	if workspaceFrom != nil && result.Session.WorkspaceOrigin() == workspaceFrom.SessionID {
		// The source also became shared. A notification failure cannot
		// roll back the committed link or justify retrying creation.
		if source, found, err := h.agentChat.Get(r.Context(), workspaceFrom.SessionID); err == nil && found {
			h.agentChatLive.publishSession(source)
		}
	}
	WriteJSON(w, http.StatusOK, ChatSessionResponse{Object: "chat_session", Data: renderChatSession(result.Session, h.agentChatSnapshotConfig())})
}

func chatAgentPresetSnapshot(profile agentprofiles.Profile) *chat.AgentPresetSnapshot {
	return chatapp.AgentPresetSnapshot(profile)
}

func (h *Handler) chatSessionProjectExists(ctx context.Context, projectID string) (bool, error) {
	projectID = strings.TrimSpace(projectID)
	if projectID == "" {
		return true, nil
	}
	if h.requiresEmbeddedCairnlineProjectReads() {
		view, err := h.cairnlineEmbeddedProjectWorkView(ctx, projectID)
		if err != nil {
			if errors.Is(err, projects.ErrNotFound) {
				return false, nil
			}
			return false, err
		}
		if view != nil {
			_ = view.Close()
		}
		return true, nil
	}
	if h == nil || h.projects == nil {
		return false, errors.New("project store is not configured")
	}
	_, ok, err := h.projects.Get(ctx, projectID)
	return ok, err
}

func normalizeChatAgentID(agentID string) string {
	if agentID = strings.TrimSpace(agentID); agentID != "" {
		return agentID
	}
	return chat.DefaultAgentID
}

func (h *Handler) handleAgentChatAvailableCommandsUpdate(update agentadapters.AvailableCommandsUpdate) {
	if h == nil || h.agentChat == nil {
		return
	}
	sessionID := strings.TrimSpace(update.SessionID)
	if sessionID == "" {
		return
	}
	commands := slices.Clone(update.Commands)
	ctx, cancel := context.WithTimeout(context.Background(), agentChatConfigOptionTimeout)
	defer cancel()
	session, ok, err := h.agentChat.Get(ctx, sessionID)
	if err != nil {
		telemetry.Warn(h.logger, ctx, "agent chat available commands load failed", slog.String("session_id", sessionID), slog.Any("error", err))
		return
	}
	if !ok {
		return
	}
	if update.AdapterID != "" && session.AgentID != update.AdapterID {
		return
	}
	if session.AvailableCommandsAuthoritative && slices.Equal(session.AvailableCommands, commands) {
		return
	}
	updated, err := h.agentChat.UpdateSession(ctx, sessionID, func(item *chat.Session) {
		chat.ApplyAvailableCommandsLive(item, commands)
	})
	if err != nil {
		telemetry.Warn(h.logger, ctx, "agent chat available commands update failed", slog.String("session_id", sessionID), slog.Any("error", err))
		return
	}
	if h.agentChatLive != nil {
		// The manager holds its identity fence through this callback. Render
		// with the publishing peer's stops, even when it has none.
		h.agentChatLive.publishSessionSnapshot(updated, "", update.ActivityStops)
	}
}

// Each participant has its own terminal task. Keep the enclosing turn
// live across handoffs on both reconnects and the stream. Never persist
// this projection: a restarted process cannot continue a delegation.
func (h *Handler) liveChatSession(session chat.Session) chat.Session {
	if h.agentChatLive != nil {
		session = h.agentChatLive.overlayGoal(session)
	}
	if isTerminalAgentChatStatus(session.Status) && h.agentChatLive != nil && h.agentChatLive.delegating(session.ID) {
		session.Status = "running"
	}
	return session
}

type liveChatRead struct {
	session      chat.Session
	observedTurn bool
}

// A task can look terminal before its goal or delegation writes the final
// checkpoint. Don't pair a row from that window with a later, inactive turn.
// Retry only when coordination changed across the read and its projection.
func (h *Handler) readLiveChatSession(ctx context.Context, id string) (liveChatRead, error) {
	app := h.chatApplication()
	id = strings.TrimSpace(id)
	lease := h.agentChatLive.snapshotLifecycle(id)
	defer lease.release()
	revision := lease.coordinationRevision()
	var read liveChatRead
	for {
		if err := ctx.Err(); err != nil {
			return liveChatRead{}, err
		}
		result, err := app.GetListedSession(ctx, id)
		if err != nil {
			return liveChatRead{}, err
		}
		// A retry can replace the stream's only observation of a running
		// turn. Retain the observation, never the stale payload.
		// After a restart a queued or approval-pending turn can go directly
		// to cancelled. Remember the active pair before settling the read.
		_, _, linked := personalTaskPair(result.Session)
		read.observedTurn = read.observedTurn || linked || result.Session.Status == "running"
		session, err := h.restoreTeammateResult(ctx, result.Session)
		if err != nil {
			return liveChatRead{}, err
		}
		read.session = h.liveChatSession(session)
		current := lease.coordinationRevision()
		if current == revision {
			return read, nil
		}
		revision = current
	}
}

func (h *Handler) listedChatSession(w http.ResponseWriter, r *http.Request) (chat.Session, bool) {
	result, err := h.chatApplication().GetListedSession(r.Context(), r.PathValue("id"))
	if !chatSessionReadOK(w, err) {
		return chat.Session{}, false
	}
	return result.Session, true
}

func chatSessionReadOK(w http.ResponseWriter, err error) bool {
	if err != nil && !writeChatAppError(w, err) {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
	}
	return err == nil
}

func (h *Handler) HandleChatSession(w http.ResponseWriter, r *http.Request) {
	read, err := h.readLiveChatSession(r.Context(), r.PathValue("id"))
	if !chatSessionReadOK(w, err) {
		return
	}
	WriteJSON(w, http.StatusOK, ChatSessionResponse{Object: "chat_session", Data: renderChatSession(read.session, h.agentChatSnapshotConfig())})
}

func (h *Handler) HandleUpdateChatSession(w http.ResponseWriter, r *http.Request) {
	var req UpdateChatSessionRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	result, err := h.chatApplication().RenameSession(r.Context(), chatapp.RenameSessionCommand{
		ID:    r.PathValue("id"),
		Title: req.Title,
	})
	if err != nil {
		if writeChatAppError(w, err) {
			return
		}
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	h.agentChatLive.publishSession(result.Session)
	WriteJSON(w, http.StatusOK, ChatSessionResponse{Object: "chat_session", Data: renderChatSession(h.liveChatSession(result.Session), h.agentChatSnapshotConfig())})
}

func (h *Handler) HandleCompactChatSession(w http.ResponseWriter, r *http.Request) {
	session, err := h.compactChatSession(r.Context(), r.PathValue("id"), compactChatSessionOptions{
		RetainMessages:   agentChatManualCompactRetainMessages,
		RequireCompacted: true,
		Now:              time.Now().UTC(),
	})
	if err != nil {
		if writeChatAppError(w, err) {
			return
		}
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	h.agentChatLive.publishSession(session)
	WriteJSON(w, http.StatusOK, ChatSessionResponse{Object: "chat_session", Data: renderChatSession(h.liveChatSession(session), h.agentChatSnapshotConfig())})
}

func (h *Handler) HandleChatSessionStream(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "streaming not supported by server")
		return
	}
	sessionID := r.PathValue("id")
	// Subscribe before loading the authoritative snapshot. Every live publisher
	// commits its store mutation before publishing, so a transition that wins
	// before this subscription is visible in Get, while a transition that wins
	// after it is queued for the projector. Reversing those operations leaves a
	// gap where a terminal turn can be missed and a stale running stream can
	// heartbeat forever.
	updates, observedLiveTurn, unsubscribe := h.agentChatLive.subscribeWithTurnState(sessionID)
	defer unsubscribe()

	initialRead, err := h.readLiveChatSession(r.Context(), sessionID)
	if !chatSessionReadOK(w, err) {
		return
	}
	session := initialRead.session
	// Admission can begin after subscribeWithTurnState snapshots the registry
	// but before the durable read observes the appended user row. Recheck only
	// in the positive direction so that window is live, while a trailing user
	// with no turn at either boundary is authoritative orphan evidence.
	observedLiveTurn = observedLiveTurn || h.agentChatLive.hasTurn(sessionID)
	if isExternalChatSession(session) && chatSessionHasTrailingUserMessage(session) && !observedLiveTurn {
		WriteErrorDetails(w, http.StatusConflict, errCodeSessionNotRunning, "external agent turn is no longer active", ErrorDetails{
			UserMessage:    "The coding agent did not finish starting this turn.",
			OperatorAction: "Retry the message after reviewing the last user entry.",
		})
		return
	}

	writeSSEHeaders(w)
	snapshotConfig := h.agentChatSnapshotConfig()
	projector := newAgentChatStreamProjector(session, snapshotConfig)
	if observedLiveTurn || initialRead.observedTurn {
		projector.observeTurn()
	}
	externalSettlementPending := isExternalChatSession(session) && observedLiveTurn
	if !(externalSettlementPending && isTerminalAgentChatStatus(session.Status)) {
		initial := projector.initialFrame(session)
		sendAgentChatSSE(w, flusher, initial.Event, initial.Data)
	}
	projectAndSend := func(payload AgentChatLiveEvent) bool {
		for _, frame := range projector.project(payload) {
			sendAgentChatSSE(w, flusher, frame.Event, frame.Data)
			if frame.Done {
				return true
			}
		}
		return false
	}
	readAuthoritativeUpdate := func(payload AgentChatLiveEvent) (AgentChatLiveEvent, bool) {
		authoritative, reconcileErr := h.readLiveChatSession(r.Context(), sessionID)
		if errors.Is(reconcileErr, chatapp.ErrSessionNotFound) || errors.Is(reconcileErr, chatapp.ErrSessionUnlisted) {
			sendAgentChatSSE(w, flusher, "error", map[string]any{
				"error": map[string]any{
					"type":    errCodeNotFound,
					"message": "chat session no longer exists",
				},
			})
			return AgentChatLiveEvent{}, false
		}
		if reconcileErr != nil {
			if r.Context().Err() != nil {
				return AgentChatLiveEvent{}, false
			}
			if h.logger != nil {
				h.logger.WarnContext(r.Context(), "chat.session_stream_reconcile_failed",
					"session_id", sessionID,
					"error", reconcileErr,
				)
			}
			sendAgentChatSSE(w, flusher, "error", map[string]any{
				"error": map[string]any{
					"type":    errCodeGatewayError,
					"message": "failed to reconcile chat session",
				},
			})
			return AgentChatLiveEvent{}, false
		}
		if authoritative.observedTurn {
			projector.observeTurn()
		}
		reconciled := ChatSessionResponse{
			Object: "chat_session",
			Data:   renderChatSession(authoritative.session, snapshotConfig),
		}
		payload.Type = AgentChatLiveEventSessionUpdate
		payload.SessionUpdate = &reconciled
		return payload, true
	}

	heartbeatC := h.agentChatStreamHeartbeatC
	var heartbeat *time.Ticker
	if heartbeatC == nil {
		heartbeat = time.NewTicker(15 * time.Second)
		heartbeatC = heartbeat.C
		defer heartbeat.Stop()
	}

	for {
		select {
		case <-r.Context().Done():
			return
		case payload, ok := <-updates:
			if !ok {
				return
			}
			if payload.Type == AgentChatLiveEventSessionUpdate && payload.SessionUpdate != nil {
				hintStatus := payload.SessionUpdate.Data.Status
				reconciled, read := readAuthoritativeUpdate(payload)
				if !read {
					return
				}
				payload = reconciled
				status := payload.SessionUpdate.Data.Status
				settledCurrentTurn := payload.turnSettled &&
					payload.settledMessageID != "" &&
					payload.settledMessageID == chatSessionTerminalAssistantMessageID(payload.SessionUpdate.Data)
				if isExternalChatSession(session) &&
					(hintStatus == "running" || status == "running" || settledCurrentTurn || h.agentChatLive.hasTurn(sessionID)) {
					externalSettlementPending = true
					projector.observeTurn()
				}
				if externalSettlementPending && isTerminalAgentChatStatus(status) && !settledCurrentTurn {
					continue
				}
				if settledCurrentTurn && isTerminalAgentChatStatus(status) {
					externalSettlementPending = false
				}
			}
			if projectAndSend(payload) {
				return
			}
		case <-heartbeatC:
			// The live bus is a low-latency hint, not the durability
			// authority. Re-read on every bounded heartbeat so a committed
			// terminal state still closes the stream if its final publish was
			// dropped or the publishing handler lost its post-commit read.
			reconciled, read := readAuthoritativeUpdate(AgentChatLiveEvent{
				Type: AgentChatLiveEventSessionUpdate,
			})
			if !read {
				return
			}
			rendered := reconciled.SessionUpdate.Data
			if isExternalChatSession(session) && rendered.Status == "running" {
				externalSettlementPending = true
				projector.observeTurn()
			}
			if externalSettlementPending &&
				isTerminalAgentChatStatus(rendered.Status) &&
				h.agentChatLive.hasTurn(sessionID) {
				// The assistant terminal row is committed before session-level
				// metadata and turn counters finish settling. Its normal live
				// publication is deliberately delayed until those writes are
				// complete; a heartbeat must preserve the same boundary.
				fmt.Fprint(w, ": heartbeat\n\n")
				flusher.Flush()
				continue
			}
			if externalSettlementPending && isTerminalAgentChatStatus(rendered.Status) {
				externalSettlementPending = false
			}
			if projectAndSend(reconciled) {
				return
			}
			fmt.Fprint(w, ": heartbeat\n\n")
			flusher.Flush()
		}
	}
}

func (h *Handler) HandleDeleteChatSession(w http.ResponseWriter, r *http.Request) {
	sessionID := strings.TrimSpace(r.PathValue("id"))
	session, ok, err := h.agentChat.Get(r.Context(), sessionID)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	if !ok {
		// Re-enter the idempotent application delete so already-missing sessions
		// still reconcile any independently persisted attachment bodies.
		if err := h.chatApplication().DeleteSession(r.Context(), chatapp.DeleteSessionCommand{SessionID: sessionID}); err != nil {
			writeChatSessionDeleteError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if isExternalChatSession(session) && agentadapters.RemoteAdapterBlocked(r.Context(), session.AgentID) {
		WriteError(w, http.StatusNotFound, errCodeNotFound, "agent chat session not found")
		return
	}
	stopping, err := h.deleteExistingChatSession(r.Context(), session)
	if errors.Is(err, errChatSessionDeleteConflict) {
		WriteError(w, http.StatusConflict, errCodeConflict, err.Error())
		return
	}
	if err != nil {
		writeChatSessionDeleteError(w, err)
		return
	}
	if stopping {
		writeChatSessionStopping(w)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func writeChatSessionDeleteError(w http.ResponseWriter, err error) {
	if errors.Is(err, chatapp.ErrAttachmentSessionCleanup) {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, chatapp.ErrAttachmentSessionCleanup.Error())
		return
	}
	WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
}

var errChatSessionDeleteConflict = errors.New("chat session delete conflict")

func (h *Handler) deleteExistingChatSession(ctx context.Context, session chat.Session) (bool, error) {
	sessionID := session.ID
	lifecycleClosure := h.agentChatLive.closeSessionLifecycle(sessionID)
	releaseLifecycle := true
	var settlementClaim *agentChatSettlementClaim
	claimNeedsRelease := false
	defer func() {
		if claimNeedsRelease {
			settlementClaim.releaseLifecycleAfterRelinquish(lifecycleClosure)
			return
		}
		if releaseLifecycle {
			lifecycleClosure.release()
		}
	}()

	operationCtx, operationCancel := context.WithTimeout(ctx, 3*time.Second)
	operationsDrained := lifecycleClosure.waitForOperations(operationCtx)
	operationCancel()
	if !operationsDrained {
		return true, nil
	}
	latest, ok, err := h.agentChat.Get(ctx, sessionID)
	if err != nil {
		return false, err
	}
	if !ok {
		// A serialized delete that won first already removed the transcript.
		// Re-enter idempotent cleanup without dispatching through stale task or
		// native-session fields captured before this lifecycle closure.
		if err := h.chatApplication().DeleteSession(ctx, chatapp.DeleteSessionCommand{
			SessionID:    sessionID,
			DeleteNative: isExternalChatSession(session),
		}); err != nil {
			return false, err
		}
		return false, nil
	}
	session = latest
	if isHecateChatSession(session) {
		if _, _, err := h.cancelHecateChatTaskRun(ctx, session); err != nil {
			return false, fmt.Errorf("%w: %v", errChatSessionDeleteConflict, err)
		}
	}
	settlementClaim = h.agentChatSettlements.claimSession(sessionID, lifecycleClosure)
	claimNeedsRelease = true
	cancelCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	settled := h.agentChatLive.cancelTurnAndWait(cancelCtx, sessionID)
	cancel()
	if !settled {
		return true, nil
	}
	var originSettlement *taskapp.OriginRunSettlement
	if isHecateChatSession(session) {
		_, settlement, err := h.taskApplication().CancelNonTerminalRunsByOrigin(ctx, taskapp.CancelRunsByOriginCommand{
			OriginKind: "chat",
			OriginID:   sessionID,
			Reason:     "operator",
		})
		originSettlement = settlement
		if originSettlement != nil {
			defer originSettlement.Release()
		}
		if err != nil {
			return false, fmt.Errorf("%w: cancel task runs owned by chat %q: %v", errChatSessionDeleteConflict, sessionID, err)
		}
	}
	if isExternalChatSession(session) && h.agentChatRunner != nil {
		// Close while the destructive owner is installed. ACP terminal finals
		// enqueue under that owner even though closeSessionLifecycle already
		// advanced the ordinary admission epoch.
		_ = h.agentChatRunner.DeleteSession(ctx, sessionID)
	}
	drainCtx, drainCancel := context.WithTimeout(ctx, 3*time.Second)
	drained := settlementClaim.sealAndDrain(drainCtx)
	drainCancel()
	if !drained {
		settlementClaim.releaseLifecycleAfterDrain(lifecycleClosure)
		claimNeedsRelease = false
		releaseLifecycle = false
		return true, nil
	}
	claimNeedsRelease = false
	if err := h.chatApplication().DeleteSession(ctx, chatapp.DeleteSessionCommand{
		SessionID:    session.ID,
		DeleteNative: false,
	}); err != nil {
		return false, err
	}
	if originSettlement != nil {
		originSettlement.Commit()
	}
	return false, nil
}

func (h *Handler) HandleCancelChatSession(w http.ResponseWriter, r *http.Request) {
	session, ok := h.listedChatSession(w, r)
	if !ok {
		return
	}
	projectTeammate := session.Teammate != nil && session.ProjectID != ""
	if isHecateChatSession(session) || projectTeammate {
		// The watcher can finish while CancelRun is draining its executor.
		// A second tab may already have the next prompt queued. Keep its
		// watcher out until this session-scoped cancellation has finished.
		closure := h.agentChatLive.closeSessionLifecycle(session.ID)
		defer closure.release()
		// Only project handoffs need to wait for an already-starting
		// delegate to link. Personal Stop must not wait on a settings edit.
		if projectTeammate && !closure.waitForOperations(r.Context()) {
			writeChatSessionStopping(w)
			return
		}
	}
	if run, found, err := h.cancelHecateChatTaskRun(r.Context(), session); err != nil {
		WriteError(w, http.StatusConflict, errCodeConflict, err.Error())
		return
	} else if found {
		// The task cancellation and the chat watcher are separate ownership
		// boundaries. Stamp the operator reason and wake the detached watcher so
		// its terminal metric cannot misclassify this as a request disconnect.
		if h.agentChatLive.cancelTurn(session.ID) {
			// Acknowledge the stop without closing observers in other tabs.
			// The watcher owns the final assistant and session snapshot.
			WriteJSON(w, http.StatusAccepted, ChatSessionResponse{Object: "chat_session", Data: renderChatSession(session, h.agentChatSnapshotConfig())})
			return
		}
		var updated chat.Session
		var updateErr error
		if h.mayHaveDetachedTask(session) && session.TaskID == run.TaskID && session.LatestRunID == run.ID {
			// A bare session status would strand the assistant at approval.
			updated, updateErr = h.restoreTeammateResult(r.Context(), session)
		} else {
			updated, updateErr = h.agentChat.UpdateSession(r.Context(), session.ID, func(item *chat.Session) {
				item.Status = run.Status
			})
		}
		if updateErr == nil {
			h.agentChatLive.publishSession(updated)
			WriteJSON(w, http.StatusAccepted, ChatSessionResponse{Object: "chat_session", Data: renderChatSession(updated, h.agentChatSnapshotConfig())})
			return
		}
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, updateErr.Error())
		return
	}
	if !h.agentChatLive.cancelTurn(session.ID) {
		writeChatSessionNotRunning(w)
		return
	}
	WriteJSON(w, http.StatusAccepted, ChatSessionResponse{Object: "chat_session", Data: renderChatSession(session, h.agentChatSnapshotConfig())})
}

func (h *Handler) HandleCloseChatSession(w http.ResponseWriter, r *http.Request) {
	session, ok := h.listedChatSession(w, r)
	if !ok {
		return
	}
	lifecycleClosure := h.agentChatLive.closeSessionLifecycle(session.ID)
	releaseLifecycle := true
	var settlementClaim *agentChatSettlementClaim
	claimNeedsRelease := false
	defer func() {
		if claimNeedsRelease {
			settlementClaim.releaseLifecycleAfterRelinquish(lifecycleClosure)
			return
		}
		if releaseLifecycle {
			lifecycleClosure.release()
		}
	}()

	cancelCtx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	if !lifecycleClosure.waitForOperations(cancelCtx) {
		cancel()
		writeChatSessionStopping(w)
		return
	}
	settlementClaim = h.agentChatSettlements.claimSession(session.ID, lifecycleClosure)
	claimNeedsRelease = true
	settled := h.agentChatLive.cancelTurnAndWait(cancelCtx, session.ID)
	cancel()
	if !settled {
		writeChatSessionStopping(w)
		return
	}
	latest, ok, err := h.agentChat.Get(r.Context(), session.ID)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	if !ok {
		WriteError(w, http.StatusNotFound, errCodeNotFound, "agent chat session not found")
		return
	}
	session = latest
	if h.agentChatRunner != nil {
		_ = h.agentChatRunner.CloseSession(r.Context(), session.ID)
	}
	drainCtx, drainCancel := context.WithTimeout(r.Context(), 3*time.Second)
	drained := settlementClaim.sealAndDrain(drainCtx)
	drainCancel()
	if !drained {
		settlementClaim.releaseLifecycleAfterDrain(lifecycleClosure)
		claimNeedsRelease = false
		releaseLifecycle = false
		writeChatSessionStopping(w)
		return
	}
	claimNeedsRelease = false
	result, err := h.chatApplication().CloseNativeSession(r.Context(), chatapp.CloseNativeSessionCommand{
		Session:             session,
		NativeAlreadyClosed: true,
	})
	if err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	WriteJSON(w, http.StatusOK, ChatSessionResponse{Object: "chat_session", Data: renderChatSession(result.Session, h.agentChatSnapshotConfig())})
}

func (h *Handler) HandleSetAgentChatConfigOption(w http.ResponseWriter, r *http.Request) {
	sessionID := strings.TrimSpace(r.PathValue("id"))
	configID := strings.TrimSpace(r.PathValue("config_id"))
	lifecycle := h.agentChatLive.snapshotLifecycle(sessionID)
	defer lifecycle.release()
	session, ok := h.listedChatSession(w, r)
	if !ok {
		return
	}
	if !isExternalChatSession(session) {
		WriteError(w, http.StatusConflict, errCodeRuntimeMismatch, "agent chat config options are only available for external-agent sessions")
		return
	}
	var req SetAgentChatConfigOptionRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	releaseOperation, accepted := h.agentChatLive.beginLifecycleOperation(lifecycle)
	if !accepted {
		writeChatSessionStopping(w)
		return
	}
	defer releaseOperation()
	result, err := h.chatApplication().SetConfigOption(r.Context(), chatapp.SetConfigOptionCommand{
		Session:  session,
		ConfigID: configID,
		Value:    req.Value,
	})
	if err != nil {
		if errors.Is(err, chatapp.ErrStoreNotConfigured) || errors.Is(err, chatapp.ErrRunnerNotConfigured) {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
			return
		}
		if writeChatAppError(w, err) {
			return
		}
		writeAgentChatConfigOptionError(w, session, err)
		return
	}
	h.agentChatLive.publishSession(result.Session)
	WriteJSON(w, http.StatusOK, ChatSessionResponse{Object: "chat_session", Data: renderChatSession(result.Session, h.agentChatSnapshotConfig())})
}

func (h *Handler) HandleSetAgentChatSettings(w http.ResponseWriter, r *http.Request) {
	sessionID := strings.TrimSpace(r.PathValue("id"))
	lifecycle := h.agentChatLive.snapshotLifecycle(sessionID)
	defer lifecycle.release()
	session, ok := h.listedChatSession(w, r)
	if !ok {
		return
	}
	if isExternalChatSession(session) {
		WriteError(w, http.StatusConflict, errCodeRuntimeMismatch, "Hecate Chat settings are not available for external-agent sessions")
		return
	}
	var req SetAgentChatSettingsRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	settingsCtx := r.Context()
	if req.WorkspaceMode != nil || req.RTKEnabled != nil {
		releaseMutation, admission := h.agentChatLive.beginExclusiveMutation(lifecycle)
		switch admission {
		case agentChatTurnAdmissionClosed:
			writeChatSessionStopping(w)
			return
		case agentChatTurnBusy:
			WriteErrorDetails(w, http.StatusConflict, errCodeAgentSessionBusy, "chat session is busy", ErrorDetails{
				UserMessage:    "This chat is busy.",
				OperatorAction: "Wait for the active turn to finish before changing chat settings.",
			})
			return
		}
		defer releaseMutation()

		// Winning exclusive admission only proves no turn can start now. Reload
		// after admission so a task linked by the previous winner cannot be
		// missed by the immutable-workspace-mode check.
		var err error
		session, ok, err = h.agentChat.Get(settingsCtx, sessionID)
		if err != nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
			return
		}
		if !ok {
			WriteError(w, http.StatusNotFound, errCodeNotFound, "agent chat session not found")
			return
		}
		// A task is created before the transcript link is committed. If that
		// atomic link ever exhausts its retries, the task's durable chat origin
		// remains the fail-closed authority for the immutable mode boundary.
		if req.WorkspaceMode != nil && strings.TrimSpace(session.TaskID) == "" {
			originTask, taskExists, taskErr := h.hecateChatOriginTask(settingsCtx, session.ID)
			if taskErr != nil {
				h.logger.ErrorContext(context.WithoutCancel(settingsCtx), "chat.hecate.origin_task_lookup_failed", "session_id", session.ID, "error", taskErr)
				WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "failed to verify chat task linkage")
				return
			}
			if taskExists {
				session.TaskID = originTask.ID
			}
		}
	}
	result, err := h.chatApplication().SetHecateSettings(settingsCtx, chatapp.SetHecateSettingsCommand{
		Session:       session,
		RTKEnabled:    req.RTKEnabled,
		WorkspaceMode: req.WorkspaceMode,
	})
	if err != nil {
		if errors.Is(err, chatapp.ErrStoreNotConfigured) {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
			return
		}
		if writeChatAppError(w, err) {
			return
		}
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	h.agentChatLive.publishSession(result.Session)
	WriteJSON(w, http.StatusOK, ChatSessionResponse{Object: "chat_session", Data: renderChatSession(result.Session, h.agentChatSnapshotConfig())})
}

func (h *Handler) hecateChatOriginTask(ctx context.Context, sessionID string) (types.Task, bool, error) {
	if h.taskStore == nil || strings.TrimSpace(sessionID) == "" {
		return types.Task{}, false, nil
	}
	tasks, err := h.taskStore.ListTasks(ctx, taskstate.TaskFilter{})
	if err != nil {
		return types.Task{}, false, fmt.Errorf("list chat-origin tasks: %w", err)
	}
	for _, task := range tasks {
		if task.OriginKind == "chat" && task.OriginID == sessionID {
			return task, true, nil
		}
	}
	return types.Task{}, false, nil
}

func writeAgentChatPrepareError(w http.ResponseWriter, adapterName string, err error) {
	if writeAgentExecutableTrustError(w, err) {
		return
	}
	if errors.Is(err, agentadapters.ErrLaunchModelRequired) {
		WriteErrorDetails(w, http.StatusBadRequest, errCodeModelRequired, err.Error(), ErrorDetails{
			UserMessage:    "Choose a model for this coding agent before starting the conversation.",
			OperatorAction: "Use the model picker in the composer, then start the chat again.",
		})
		return
	}
	if errors.Is(err, agentadapters.ErrRemoteCredentialRequired) {
		WriteErrorDetails(w, http.StatusForbidden, errCodeForbidden, err.Error(), ErrorDetails{
			UserMessage:    "This hosted runtime needs remote-safe credentials for the selected coding agent.",
			OperatorAction: "Set a scoped API key or enterprise token for this runtime instead of using local CLI login files.",
		})
		return
	}
	if errors.Is(err, context.DeadlineExceeded) {
		WriteErrorDetails(w, http.StatusGatewayTimeout, errCodeAgentAdapterUnavailable, err.Error(), ErrorDetails{
			UserMessage:    "The coding agent did not respond while starting the session.",
			OperatorAction: "Try starting the conversation again. If the problem persists, use Check in Connections.",
		})
		return
	}
	WriteError(w, http.StatusBadGateway, errCodeAgentAdapterUnavailable, agentadapters.NormalizeError(adapterName, err))
}

func writeAgentChatConfigOptionError(w http.ResponseWriter, session chat.Session, err error) {
	if writeAgentExecutableTrustError(w, err) {
		return
	}
	switch {
	case errors.Is(err, agentadapters.ErrSessionNotActive):
		WriteErrorDetails(w, http.StatusConflict, errCodeSessionNotRunning, err.Error(), ErrorDetails{
			UserMessage:    "This coding agent session is no longer active.",
			OperatorAction: "Start a new conversation with the coding agent before changing its settings.",
		})
	case errors.Is(err, context.DeadlineExceeded):
		WriteErrorDetails(w, http.StatusGatewayTimeout, errCodeAgentAdapterUnavailable, err.Error(), ErrorDetails{
			UserMessage:    "The coding agent did not respond while changing that control.",
			OperatorAction: "Try again, or restart the adapter if it stays stuck.",
		})
	default:
		WriteErrorDetails(w, http.StatusBadGateway, errCodeAgentAdapterUnavailable, agentadapters.NormalizeError(agentChatAdapterName(session.AgentID), err), ErrorDetails{
			UserMessage:    "The coding agent could not change that control.",
			OperatorAction: "Check the adapter status, then retry the control change.",
		})
	}
}

func agentChatAdapterName(adapterID string) string {
	adapter, ok := agentadapters.BuiltInByID(adapterID)
	if !ok || adapter.Name == "" {
		return "Agent adapter"
	}
	return adapter.Name
}

func isExternalChatSession(session chat.Session) bool {
	return session.AgentID != "" && session.AgentID != chat.DefaultAgentID
}

func isHecateChatSession(session chat.Session) bool {
	return !isExternalChatSession(session)
}

func chatSessionHasTrailingUserMessage(session chat.Session) bool {
	for index := len(session.Messages) - 1; index >= 0; index-- {
		switch session.Messages[index].Role {
		case "assistant":
			return false
		case "user":
			return true
		}
	}
	return false
}

func chatSessionTerminalAssistantMessageID(session ChatSessionItem) string {
	for index := len(session.Messages) - 1; index >= 0; index-- {
		switch session.Messages[index].Role {
		case "user":
			return ""
		case "assistant":
			if isTerminalAgentChatStatus(session.Messages[index].Status) {
				return session.Messages[index].ID
			}
			return ""
		}
	}
	return ""
}

func (h *Handler) cancelHecateChatTaskRun(ctx context.Context, session chat.Session) (types.TaskRun, bool, error) {
	if !isHecateChatSession(session) || h.taskStore == nil || h.taskRunner == nil {
		return types.TaskRun{}, false, nil
	}
	task, activeRun, found, err := h.activeHecateChatTaskRun(ctx, session)
	if err != nil {
		return types.TaskRun{}, false, err
	}
	if !found {
		return types.TaskRun{}, false, nil
	}
	run, err := h.taskRunner.CancelRun(ctx, task, activeRun.ID, "operator")
	if err != nil {
		if strings.Contains(err.Error(), "already terminal") {
			return types.TaskRun{}, false, nil
		}
		return types.TaskRun{}, true, err
	}
	return run, true, nil
}

func (h *Handler) activeHecateChatTaskRun(ctx context.Context, session chat.Session) (types.Task, types.TaskRun, bool, error) {
	if h.taskStore == nil || strings.TrimSpace(session.ID) == "" {
		return types.Task{}, types.TaskRun{}, false, nil
	}
	taskID := strings.TrimSpace(session.TaskID)
	runID := strings.TrimSpace(session.LatestRunID)
	if taskID != "" && runID != "" {
		task, found, err := h.taskStore.GetTask(ctx, taskID)
		if err != nil {
			return types.Task{}, types.TaskRun{}, false, err
		}
		if found {
			run, runFound, err := h.taskStore.GetRun(ctx, taskID, runID)
			if err != nil {
				return types.Task{}, types.TaskRun{}, false, err
			}
			if runFound && !types.IsTerminalTaskRunStatus(run.Status) {
				return task, run, true, nil
			}
		}
	}

	// A task exists before the atomic chat link commits. Keep it authoritative
	// for admission and cancellation when the first or a later segment leaves
	// the transcript pointing at no task or an older terminal task.
	tasks, err := h.taskStore.ListTasks(ctx, taskstate.TaskFilter{})
	if err != nil {
		return types.Task{}, types.TaskRun{}, false, err
	}
	for _, candidate := range tasks {
		candidateRunID := strings.TrimSpace(candidate.LatestRunID)
		if candidate.OriginKind != "chat" || candidate.OriginID != session.ID || candidateRunID == "" {
			continue
		}
		candidateRun, found, err := h.taskStore.GetRun(ctx, candidate.ID, candidateRunID)
		if err != nil {
			return types.Task{}, types.TaskRun{}, false, err
		}
		// If a handoff's atomic link failed, the previous task can still
		// be the session's latest link. Its successor may own these files
		// even after cancellation has become durable.
		unlinkedWorker := found && candidateRunID != runID && session.Teammate != nil &&
			h.taskRunner != nil && h.taskRunner.RunExecutorActive(candidateRunID)
		if found && (!types.IsTerminalTaskRunStatus(candidateRun.Status) || unlinkedWorker) {
			return candidate, candidateRun, true, nil
		}
	}
	return types.Task{}, types.TaskRun{}, false, nil
}

func (h *Handler) HandleCreateChatMessage(w http.ResponseWriter, r *http.Request) {
	sessionID := strings.TrimSpace(r.PathValue("id"))
	lifecycle := h.agentChatLive.snapshotLifecycle(sessionID)
	defer lifecycle.release()
	session, ok := h.listedChatSession(w, r)
	if !ok {
		return
	}
	var req CreateChatMessageRequest
	if !decodeChatSubmission(w, r, &req) {
		return
	}
	if req.Goal != nil && strings.TrimSpace(req.ClientRequestID) == "" {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "a background goal requires a client request ID")
		return
	}
	if (req.Goal != nil || len(req.DelegationTargets) > 0) && (session.Teammate == nil || session.ProjectID == "" || !isHecateChatSession(session) ||
		req.TeammateRecallToken != nil || req.ExpectedRecallTaskID != nil || len(req.AttachmentIDs) > 0 || len(req.MCPServers) > 0 ||
		(req.ToolsEnabled != nil && !*req.ToolsEnabled) || !session.AgentPreset.Empty()) {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "goals and delegation require a tools-enabled project teammate message without private lessons, attachments, session presets or MCP servers")
		return
	}
	if (req.TeammateRecallToken != nil || req.StartFresh != nil || req.ExpectedRecallTaskID != nil) && (session.Teammate == nil || !isHecateChatSession(session)) {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "private lessons and fresh starts require a native teammate conversation")
		return
	}
	if req.TeammateRecallToken != nil && strings.TrimSpace(*req.TeammateRecallToken) == "" {
		WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "a private lesson review token cannot be empty")
		return
	}
	if isHecateChatSession(session) && !session.AgentPreset.Empty() && !session.AgentPreset.ToolsEnabled {
		if req.ToolsEnabled != nil && *req.ToolsEnabled {
			WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "the selected agent preset disables tools for this chat")
			return
		}
		// Older clients omit tools_enabled and historically default to tools
		// on. A frozen tools-off preset is stricter, so its session contract
		// supplies the default rather than silently starting an agent_loop.
		if req.ToolsEnabled == nil {
			toolsDisabled := false
			req.ToolsEnabled = &toolsDisabled
		}
	}
	requestGuard, requestResult, err := beginChatMessageRequest(r.Context(), h.chatApplication(), session.ID, req)
	if err != nil {
		if writeChatMessageRequestError(w, err) {
			return
		}
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "failed to reserve chat message request")
		return
	}
	defer func() {
		if releaseErr := requestGuard.release(r.Context()); releaseErr != nil {
			h.logger.WarnContext(context.WithoutCancel(r.Context()), "chat.message_request_release_failed", "session_id", session.ID, "error", releaseErr)
		}
	}()
	if requestResult != nil {
		session = requestResult.Session
	}
	// A claim may have waited for a concurrent request to commit. Recover
	// the resulting snapshot before replaying or admitting the next prompt.
	session, restoreErr := h.restoreTeammateResult(r.Context(), session)
	if !chatSessionReadOK(w, restoreErr) {
		return
	}
	if requestResult != nil && requestResult.Replay {
		if len(req.AttachmentIDs) > 0 {
			releaseOperation, accepted := h.agentChatLive.beginLifecycleOperation(lifecycle)
			if !accepted {
				writeChatSessionStopping(w)
				return
			}
			defer releaseOperation()
			repairCtx, repairCancel := context.WithTimeout(context.WithoutCancel(r.Context()), 3*time.Second)
			repairErr := h.chatApplication().ResolveAttachmentClaim(repairCtx, chatattachments.ClaimRef{
				SessionID:     session.ID,
				MessageID:     requestResult.CommittedMessageID,
				AttachmentIDs: req.AttachmentIDs,
			}, chatattachments.ClaimLinked)
			repairCancel()
			if repairErr != nil {
				WriteError(w, http.StatusInternalServerError, errCodeGatewayError, chatAttachmentFinalizeFailureMessage)
				return
			}
		}
		WriteJSON(w, http.StatusOK, ChatSessionResponse{
			Object:         "chat_session",
			Data:           renderChatSession(h.liveChatSession(session), h.agentChatSnapshotConfig()),
			MessageRequest: requestGuard.responseMetadata(true, requestResult.CommittedMessageID),
		})
		return
	}
	limits := h.agentChatSnapshotConfig()
	admission, err := h.chatApplication().AdmitMessage(r.Context(), chatapp.AdmitMessageCommand{
		Recipient:       req.projectRecipient(),
		Workspace:       strings.TrimSpace(req.Workspace),
		Session:         session,
		Content:         req.Content,
		ExecutionMode:   req.ExecutionMode,
		ToolsEnabled:    req.ToolsEnabled,
		AttachmentCount: len(req.AttachmentIDs),
		Limits: chatapp.MessageLimits{
			MaxTurnsPerSession: limits.MaxTurnsPerSession,
			MaxSessionDuration: limits.MaxSessionDuration,
			IdleTimeout:        limits.IdleTimeout,
		},
		Now: time.Now(),
	})
	if err != nil {
		h.writeChatTurnAdmissionFailure(w, r, session.ID, err)
		return
	}
	if !isExternalChatSession(session) {
		if busy, runStatus := h.hecateAgentSessionBusy(r.Context(), session); busy {
			writeHecateAgentBusy(w, session, runStatus)
			return
		}
	}
	hecateToolsUnavailable := false
	if session.Teammate == nil && admission.ToolsEnabled && admission.ExecutionMode == chat.ExecutionModeHecateTask && !isExternalChatSession(session) {
		// Capability-driven downgrade lets a Hecate turn with tools on fall
		// back to the direct model path without changing its runtime owner.
		hecateToolsUnavailable = h.hecateTaskShouldFallbackToDirectModel(r.Context(), session, req)
	}
	plan := chatapp.ResolveMessageDispatch(session, *admission, hecateToolsUnavailable)
	switch plan.Route {
	case chatapp.MessageDispatchHecateTask, chatapp.MessageDispatchDirectModel:
		// One unified entry point for every Hecate-side turn,
		// regardless of tools_enabled. handleCreateHecateChatMessage
		// branches at the top: tools-off delegates to
		// `handleDirectModelTurn`; tools-on runs the existing
		// agent_loop task-creation path.
		h.handleCreateHecateChatMessage(w, r, session, req, plan.ToolsEnabled, lifecycle, requestGuard)
		return
	case chatapp.MessageDispatchExternalAgent:
		h.handleCreateExternalAgentChatMessage(w, r, session, req, plan, lifecycle, requestGuard)
		return
	}
	writeChatExecutionModeInvalid(w)
}

func (h *Handler) handleCreateExternalAgentChatMessage(w http.ResponseWriter, r *http.Request, session chat.Session, req CreateChatMessageRequest, plan chatapp.MessageDispatchPlan, lifecycle agentChatLifecycleSnapshot, requestGuard *chatMessageRequestGuard) {
	adapter, ok := agentadapters.FindAdapterForRequest(r.Context(), session.AgentID)
	if !ok {
		writeAgentChatAdapterNotFound(w, session.AgentID)
		return
	}
	assistantID := newChatID("msg")
	turnID := newChatID("turn")
	trace, traceCtx := h.startAgentChatTrace(w, r)
	defer trace.Finalize()

	turnDeadline := time.Now().Add(agentChatTimeout)
	admissionCtx, admissionCancel := context.WithDeadline(traceCtx, turnDeadline)
	runCtx, runCancel := context.WithDeadline(context.WithoutCancel(traceCtx), turnDeadline)
	cancelTurn := func() {
		admissionCancel()
		runCancel()
	}
	switch h.agentChatLive.registerTurn(lifecycle, cancelTurn) {
	case agentChatTurnAdmissionClosed:
		cancelTurn()
		writeChatSessionStopping(w)
		return
	case agentChatTurnBusy:
		cancelTurn()
		WriteErrorDetails(w, http.StatusConflict, errCodeAgentSessionBusy, "agent chat session is already running", ErrorDetails{
			UserMessage:    "This chat is already running.",
			OperatorAction: "Wait for the active turn to finish or stop it before sending another message.",
		})
		return
	}
	defer h.agentChatLive.clearTurn(session.ID)
	defer cancelTurn()
	settlementTurn, settlementErr := h.agentChatSettlements.acquireTurn(h, session.ID, assistantID)
	if settlementErr != nil {
		if r.Context().Err() == nil {
			WriteError(w, http.StatusServiceUnavailable, errCodeGatewayError, settlementErr.Error())
		}
		return
	}
	defer settlementTurn.finish()
	workspaceLease, admitted := h.acquireWorkspaceWriter(w, admissionCtx, session.Workspace)
	if !admitted {
		return
	}
	defer workspaceLease.Release()
	externalFileTurnPermitHeld := false
	if len(req.AttachmentIDs) > 0 {
		if h.chatExternalFileTurnAdmission == nil || !h.chatExternalFileTurnAdmission.TryAcquire() {
			writeChatExternalFileTurnBusy(w)
			return
		}
		externalFileTurnPermitHeld = true
		defer func() {
			if externalFileTurnPermitHeld {
				h.chatExternalFileTurnAdmission.Release()
			}
		}()
	}

	userID := newChatID("msg")
	claimRef := chatattachments.ClaimRef{
		SessionID:     session.ID,
		MessageID:     userID,
		AttachmentIDs: req.AttachmentIDs,
	}
	var resolvedAttachments []chatattachments.StoredAttachment
	var err error
	attachmentClaimPending := false
	appendAttempted := false
	if len(req.AttachmentIDs) > 0 {
		resolvedAttachments, err = h.chatApplication().ClaimAttachments(r.Context(), claimRef)
		if err != nil {
			writeChatAttachmentAppError(w, err, chatAttachmentClaimFailureMessage)
			return
		}
		claimRef.AttachmentIDs = make([]string, 0, len(resolvedAttachments))
		for _, attachment := range resolvedAttachments {
			claimRef.AttachmentIDs = append(claimRef.AttachmentIDs, attachment.ID)
		}
		attachmentClaimPending = true
		defer func() {
			if !attachmentClaimPending || appendAttempted {
				return
			}
			cleanupCtx, cleanupCancel := context.WithTimeout(context.WithoutCancel(r.Context()), 3*time.Second)
			defer cleanupCancel()
			if err := h.chatApplication().ResolveAttachmentClaim(cleanupCtx, claimRef, chatattachments.ClaimReleased); err != nil {
				h.logger.WarnContext(cleanupCtx, "chat.attachment_claim_release_failed",
					"session_id", session.ID,
					"message_id", userID,
					"error", err,
				)
			}
		}()
		for _, attachment := range resolvedAttachments {
			if err := validateStoredChatAttachment(attachment); err != nil {
				WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "stored chat attachment failed integrity validation")
				return
			}
		}
	}
	appendAttempted = true
	updated, err := requestGuard.appendUserMessage(r.Context(), session.ID, chat.Message{
		ID:            userID,
		TurnID:        turnID,
		ExecutionMode: chat.ExecutionModeExternalAgent,
		Role:          "user",
		Content:       plan.Content,
		Attachments:   chatMessageAttachments(resolvedAttachments),
		CreatedAt:     time.Now().UTC(),
	})
	if err != nil {
		if attachmentClaimPending {
			if reconcileErr := h.reconcileChatAttachmentClaim(r.Context(), claimRef, resolvedAttachments); reconcileErr != nil {
				h.logger.WarnContext(r.Context(), "chat.attachment_claim_reconcile_failed",
					"session_id", session.ID,
					"message_id", userID,
					"error", reconcileErr,
				)
			} else {
				attachmentClaimPending = false
			}
		}
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	finalizeCtx, finalizeCancel := context.WithTimeout(context.WithoutCancel(r.Context()), 3*time.Second)
	finalizeErr := h.chatApplication().ResolveAttachmentClaim(finalizeCtx, claimRef, chatattachments.ClaimLinked)
	finalizeCancel()
	if finalizeErr != nil {
		if reconcileErr := h.reconcileChatAttachmentClaim(r.Context(), claimRef, resolvedAttachments); reconcileErr != nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, chatAttachmentFinalizeFailureMessage)
			return
		}
	}
	attachmentClaimPending = false
	h.agentChatLive.publishSession(updated)
	startedAt := time.Now().UTC()
	trace.Record(telemetry.EventAgentChatTurnStarted, agentChatTraceAttrs(session, adapter, turnID, assistantID, map[string]any{
		telemetry.AttrHecateChatTurnStatus: "running",
	}))
	initialWriteCtx, initialWriteCancel := newAgentChatPersistenceContext(r.Context())
	contextPacket := h.externalAgentContextPacket(initialWriteCtx, session, adapter.Name)
	contextPacket.ID = newChatID("ctx")
	contextPacket = chatcontext.Normalize(contextPacket, chatcontext.ChatMessageRefs(session.ID, turnID, assistantID, session.ProjectID))
	updated, err = h.agentChat.AppendMessage(initialWriteCtx, session.ID, chat.Message{
		ID:            assistantID,
		TurnID:        turnID,
		ExecutionMode: chat.ExecutionModeExternalAgent,
		RequestID:     RequestIDFromContext(r.Context()),
		TraceID:       trace.TraceID,
		SpanID:        trace.RootSpanID(),
		Role:          "assistant",
		Content:       "",
		AgentID:       adapter.ID,
		AgentName:     adapter.Name,
		DriverKind:    agentadapters.DriverKindACP,
		Status:        "running",
		CostMode:      adapter.CostMode,
		Workspace:     session.Workspace,
		Context:       contextPacket,
		CreatedAt:     time.Now().UTC(),
		StartedAt:     startedAt,
		Activities: []chat.Activity{
			newChatActivity("running", "running", "Running", "Waiting for ACP output"),
		},
	})
	initialWriteCancel()
	if err != nil {
		if r.Context().Err() == nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		}
		return
	}
	h.agentChatLive.publishSession(updated)
	// Admission and durable-running persistence are complete. Release the
	// request-bound timer; the live turn's composite cancel hook still owns the
	// server-bound run context for Stop, close, and delete paths.
	admissionCancel()

	outputSeen := false
	nativeSessionReplaced := false
	runner := h.agentChatRunner
	if runner == nil {
		// Defensive: the constructor in NewHandler always sets
		// agentChatRunner. This branch only fires for programmer error
		// (e.g. a test handler built without it). The fallback runner
		// has no approval coordinator installed and falls back to
		// auto-approve. Tighten in a follow-up if the fallback remains
		// in use.
		fallback := agentadapters.NewSessionManager()
		fallback.SetSecretCipher(h.secretCipher)
		runner = fallback
	}
	// streamFlush persists a coalesced batch of streamed updates in a
	// single chat.UpdateMessage and publishes once. Content is
	// last-write-wins (the full accumulated transcript); activities are
	// applied in arrival order via the same per-record merge the
	// adapter callbacks used to do inline.
	//
	// Every flush gets its own bounded persistence context. The admitted ACP
	// turn is server-owned after the running assistant row is durable, so a
	// browser disconnect cannot stop streaming persistence or the runner.
	streamFlush := func(writeCtx context.Context, display string, haveContent bool, activities []agentadapters.Activity) {
		_, updateErr := settlementTurn.updateMessage(writeCtx, true, func(message *chat.Message) {
			if haveContent {
				message.Content = display
				if strings.TrimSpace(display) != "" && !outputSeen {
					message.Activities = append(message.Activities, newChatActivity("output", "running", "ACP output", "Streaming normalized transcript"))
					trace.Record(telemetry.EventAgentChatOutputStarted, agentChatTraceAttrs(session, adapter, turnID, assistantID, map[string]any{
						telemetry.AttrHecateChatTurnStatus:   "running",
						telemetry.AttrHecateAgentOutputBytes: int64(len(display)),
					}))
					outputSeen = true
				}
			}
			for _, activity := range activities {
				message.Activities = mergeChatActivity(message.Activities, agentChatActivityFromAdapter(activity))
			}
		})
		if updateErr != nil && writeCtx.Err() == nil {
			h.logger.WarnContext(writeCtx, "chat.external_agent.stream_update_failed",
				"session_id", session.ID,
				"message_id", assistantID,
				"error", updateErr,
			)
		}
	}
	// ACP terminals can outlive the prompt turn that created them. Give each
	// terminal an immutable, message-owned persistence sink instead of routing
	// its eventual exit through the stream coalescer (which deliberately closes
	// when Run returns) or whichever session turn happens to be current later.
	terminalActivitySink := func(activity agentadapters.Activity) {
		settlementTurn.terminalActivity(activity)
	}
	// Coalesce the per-token OnOutput/OnActivity callbacks into at most
	// one persist+publish per window. close() after Run flushes the
	// trailing batch so buffered activities land before the finalize.
	streamCoalescer := newChatStreamCoalescer(agentChatStreamCoalesceInterval, func(display string, haveContent bool, activities []agentadapters.Activity) {
		persistCtx, persistCancel := newAgentChatTurnPersistenceContext(runCtx)
		defer persistCancel()
		streamFlush(persistCtx, display, haveContent, activities)
	})
	result, runErr := runner.Run(runCtx, agentadapters.RunRequest{
		SessionID:               session.ID,
		AdapterID:               adapter.ID,
		Workspace:               session.Workspace,
		PreviousNativeSessionID: session.NativeSessionID,
		ConfigOptions:           session.ConfigOptions,
		MCPServers:              session.MCPServers,
		Prompt:                  chatapp.BuildExternalPromptInput(plan.Content, resolvedAttachments),
		Timeout:                 agentChatTimeout,
		MaxOutputBytes:          agentChatMaxOutputBytes,
		OnOutput: func(display string) {
			streamCoalescer.output(display)
		},
		OnActivity: func(activity agentadapters.Activity) {
			streamCoalescer.activity(activity)
		},
		ActivityMessageID:             assistantID,
		OnScopedActivity:              settlementTurn.scopedActivity,
		OnScopedActivityClosed:        settlementTurn.scopedActivityClosed,
		OnTerminalActivity:            terminalActivitySink,
		OnTerminalClosed:              settlementTurn.terminalClosed,
		AllowNativeSessionReplacement: h.chatApplication().AuthorizeNativeSessionReplacement(session),
		OnNativeSessionReplaced: func(replacement agentadapters.NativeSessionReplacement) error {
			persistCtx, persistCancel := newAgentChatTurnPersistenceContext(runCtx)
			defer persistCancel()
			replaced, persistErr := settlementTurn.replaceNativeSession(persistCtx, chatapp.ReplaceNativeSessionCommand{
				SessionID:               session.ID,
				PreviousNativeSessionID: replacement.PreviousNativeSessionID,
				NativeSessionID:         replacement.NativeSessionID,
			})
			if persistErr != nil {
				return persistErr
			}
			nativeSessionReplaced = true
			h.agentChatLive.publishSession(replaced)
			h.logger.InfoContext(persistCtx, "chat.external_agent.native_session_replaced",
				"session_id", session.ID,
				"previous_native_session_id", replacement.PreviousNativeSessionID,
				"native_session_id", replacement.NativeSessionID,
			)
			trace.Record(telemetry.EventAgentChatSessionReplaced, agentChatTraceAttrs(session, adapter, turnID, assistantID, map[string]any{
				telemetry.AttrHecateAgentNativeSessionID:       replacement.NativeSessionID,
				telemetry.AttrHecateAgentNativeSessionReplaced: true,
			}))
			return nil
		},
	})
	// Classify the execution at the instant the runner returns. Cleanup and
	// terminal persistence have their own bounded windows and must not turn a
	// just-completed run into a timeout merely because the turn deadline passes
	// while those writes settle.
	runCtxErr := runCtx.Err()
	// Drop Hecate's hydrated body references before another External file turn
	// is admitted. The synchronous runner owns any private copies it retains.
	resolvedAttachments = nil
	if externalFileTurnPermitHeld {
		h.chatExternalFileTurnAdmission.Release()
		externalFileTurnPermitHeld = false
	}
	terminalCtx, terminalCancel := newAgentChatPersistenceContext(runCtx)
	defer terminalCancel()
	streamCoalescer.closeWithFlush(func(display string, haveContent bool, activities []agentadapters.Activity) {
		streamFlush(terminalCtx, display, haveContent, activities)
	})
	outcome := newExternalAgentTurnOutcome(adapter.Name, result, runErr, runCtxErr, startedAt, time.Now().UTC())
	status := outcome.Status
	output := outcome.Output
	errorText := outcome.ErrorText
	startedAt = outcome.StartedAt
	completedAt := outcome.CompletedAt
	if result.DiffStat != "" {
		trace.Record(telemetry.EventAgentChatFilesChanged, agentChatTraceAttrs(session, adapter, turnID, assistantID, map[string]any{
			telemetry.AttrHecateChatTurnStatus:    status,
			telemetry.AttrHecateAgentDiffCaptured: true,
		}))
	}
	terminalAttrs := agentChatTraceAttrs(session, adapter, turnID, assistantID, map[string]any{
		telemetry.AttrHecateChatTurnStatus:       status,
		telemetry.AttrHecateChatTurnDurationMS:   outcome.DurationMS,
		telemetry.AttrHecateAgentOutputBytes:     int64(len(output)),
		telemetry.AttrHecateAgentRawOutputBytes:  int64(len(result.RawOutput)),
		telemetry.AttrHecateAgentDiffCaptured:    result.Diff != "",
		telemetry.AttrHecateAgentDriverKind:      result.DriverKind,
		telemetry.AttrHecateAgentNativeSessionID: result.NativeSessionID,
		"process.exit.code":                      result.ExitCode,
	})
	if strings.TrimSpace(result.StopReason) != "" {
		terminalAttrs["hecate.agent.stop_reason"] = result.StopReason
	}
	if nativeSessionReplaced {
		terminalAttrs[telemetry.AttrHecateAgentNativeSessionReplaced] = true
	}
	terminalAttrs[telemetry.AttrHecateResult] = outcome.ResultLabel
	if outcome.DisplayErr != "" {
		terminalAttrs[telemetry.AttrHecateErrorKind] = telemetry.ErrorKindOther
		terminalAttrs[telemetry.AttrErrorType] = "agent_adapter_failed"
		terminalAttrs[telemetry.AttrErrorMessage] = outcome.DisplayErr
	}
	trace.Record(agentChatTerminalEvent(status), terminalAttrs)
	driverKind := result.DriverKind
	if driverKind == "" {
		driverKind = adapter.Kind
	}
	h.agentChatMetrics.RecordTurn(terminalCtx, telemetry.AgentChatTurnMetricsRecord{
		AdapterID:  adapter.ID,
		DriverKind: driverKind,
		Status:     status,
		Result:     outcome.ResultLabel,
		DurationMS: outcome.DurationMS,
	})
	if status == "cancelled" {
		// Reason classification: cancelTurn / cancelTurnAndWait stamp
		// "operator" before tripping the cancel func. HTTP disconnects no
		// longer cancel an admitted ACP turn. Handler shutdown stamps
		// "shutdown" through cancelAllTurns before draining the adapter
		// runtime, so the same terminal path emits exactly one attributed
		// cancellation.
		reason := h.agentChatLive.turnCancelReason(session.ID)
		if reason == "" {
			reason = "request_cancelled"
		}
		h.agentChatMetrics.RecordChatCancelled(terminalCtx, telemetry.AgentChatCancelledRecord{
			AdapterID: adapter.ID,
			Reason:    reason,
		})
	}

	updated, err = settlementTurn.updateMessage(terminalCtx, false, func(message *chat.Message) {
		if output != "" {
			message.Content = output
		}
		message.RawOutput = result.RawOutput
		if strings.TrimSpace(message.RawOutput) == "" && runErr != nil {
			message.RawOutput = runErr.Error()
		}
		message.DriverKind = result.DriverKind
		message.NativeSessionID = result.NativeSessionID
		message.AgentInfo = result.AgentInfo
		message.Status = status
		message.ExitCode = result.ExitCode
		message.DiffStat = result.DiffStat
		message.Diff = result.Diff
		message.StartedAt = startedAt
		message.CompletedAt = completedAt
		message.Error = errorText
		message.AgentFailureKind = outcome.FailureKind
		message.Usage = agentChatUsageFromResult(result.Usage)
		if result.SessionResumed {
			message.Activities = append([]chat.Activity{newChatActivity("resumed", "completed", "Resumed coding agent session", adapter.Name+" restored "+result.NativeSessionID)}, message.Activities...)
		} else if result.SessionStarted {
			activities := []chat.Activity{newChatActivity("started", "completed", "Starting coding agent", adapter.Name+" in "+session.Workspace)}
			if result.SessionRecovery != "" && !chatActivitiesContainType(message.Activities, "session_recovery") {
				activities = append(activities, newChatActivity("session_recovery", "completed", "Started a new coding agent session", result.SessionRecovery))
			}
			message.Activities = append(activities, message.Activities...)
		}
		if result.DiffStat != "" {
			message.Activities = append(message.Activities, newChatActivity("files_changed", "completed", "Files changed", result.DiffStat))
		}
		if activity, ok := externalAgentStopReasonActivity(result.StopReason); ok {
			message.Activities = append(message.Activities, activity)
		}
		message.Context = chatcontext.Normalize(message.Context, chatcontext.ChatMessageRefs(session.ID, message.TurnID, assistantID, session.ProjectID))
		message.Activities = append(message.Activities, newChatActivity(status, status, finalChatActivityTitle(status), errorText))
	})
	if err != nil {
		h.logger.ErrorContext(terminalCtx, "chat.external_agent.assistant_terminal_update_failed",
			"session_id", session.ID,
			"message_id", assistantID,
			"status", status,
			"error", err,
		)
		if r.Context().Err() == nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		}
		return
	}
	// A new peer replaces the previous handshake even if it reported no metadata.
	replaceAgentInfo := result.AgentInfo != nil || result.SessionStarted || result.SessionResumed
	if result.DriverKind != "" || result.NativeSessionID != "" || replaceAgentInfo || result.ConfigOptions != nil || result.AvailableCommandsKnown {
		updated, err = settlementTurn.updateSession(terminalCtx, func(item *chat.Session) {
			if result.DriverKind != "" {
				item.DriverKind = result.DriverKind
			}
			if result.NativeSessionID != "" {
				item.NativeSessionID = result.NativeSessionID
			}
			if replaceAgentInfo {
				item.AgentInfo = result.AgentInfo
			}
			if result.ConfigOptions != nil {
				item.ConfigOptions = result.ConfigOptions
			}
			chat.ApplyAvailableCommandsBootstrap(item, result.AvailableCommands, result.AvailableCommandsKnown)
		})
		if err != nil {
			if r.Context().Err() == nil {
				WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
			}
			return
		}
	}
	// Increment after every completed round-trip, even when no ceiling is set.
	// Best-effort: the turn result itself was already committed above.
	if inc, incErr := settlementTurn.updateSession(terminalCtx, func(item *chat.Session) {
		item.TurnsUsed++
	}); incErr == nil {
		updated = inc
	} else {
		h.logger.WarnContext(terminalCtx, "chat.turn_counter_increment_failed", "session_id", session.ID, "error", incErr)
	}
	h.reconcileProjectAssignmentsForChat(terminalCtx, updated)
	if current, publishErr := settlementTurn.settledSession(terminalCtx); publishErr == nil {
		updated = current
	} else if terminalCtx.Err() == nil {
		h.logger.WarnContext(terminalCtx, "chat.external_agent.final_publish_failed", "session_id", session.ID, "error", publishErr)
	}
	if r.Context().Err() != nil {
		return
	}
	WriteJSON(w, http.StatusOK, ChatSessionResponse{
		Object:         "chat_session",
		Data:           renderChatSession(updated, h.agentChatSnapshotConfig()),
		MessageRequest: requestGuard.responseMetadata(false, ""),
	})
}

func (h *Handler) hecateTaskShouldFallbackToDirectModel(ctx context.Context, session chat.Session, req CreateChatMessageRequest) bool {
	provider := strings.TrimSpace(req.Provider)
	if provider == "" {
		provider = session.Provider
	}
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = session.Model
	}
	if model == "" {
		return false
	}
	caps, err := h.resolveModelCapabilities(ctx, provider, model)
	if err != nil {
		return false
	}
	return !modelcaps.ToolCapable(caps)
}

// handleDirectModelTurn runs the tools-off sub-path of
// handleCreateHecateChatMessage. Called only from inside that
// handler when toolsEnabled is false (either because the client
// asked for tools off or because the capability-downgrade flipped
// it). Not invoked directly by the dispatcher.
func (h *Handler) handleDirectModelTurn(w http.ResponseWriter, r *http.Request, session chat.Session, req CreateChatMessageRequest, lifecycle agentChatLifecycleSnapshot, requestGuard *chatMessageRequestGuard) {
	if busy, runStatus := h.hecateAgentSessionBusy(r.Context(), session); busy {
		writeHecateAgentBusy(w, session, runStatus)
		return
	}

	requestedProvider := strings.TrimSpace(req.Provider)
	if requestedProvider == "" {
		requestedProvider = session.Provider
	}
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = session.Model
	}
	if model == "" {
		writeAgentChatModelRequired(w, "model")
		return
	}
	// Routing accepts stable control-plane ids and preset aliases, but direct
	// turn snapshots and every subsequent admission check use the configured
	// runtime name. Canonicalize first so a live alias reload cannot split
	// capability admission, history hydration, and dispatch across providers.
	provider := requestedProvider
	historicalProvider := ""
	providerInstance := types.ProviderInstanceIdentity{}
	if requestedProvider != "" {
		resolvedRoute, resolveErr := h.modelApplication().ResolveProviderRoute(r.Context(), requestedProvider, model)
		if resolveErr != nil {
			writeAgentChatModelResolutionError(w, resolveErr)
			return
		}
		if resolvedRoute.Name != "" {
			provider = resolvedRoute.Name
			historicalProvider = resolvedRoute.Name
			providerInstance = resolvedRoute.Instance
		}
	}
	caps, err := h.resolveModelCapabilities(r.Context(), provider, model)
	if err != nil {
		writeAgentChatModelResolutionError(w, err)
		return
	}
	imageCapable := false
	if len(req.AttachmentIDs) > 0 || chatSessionHasAttachments(session) {
		imageCapable, err = h.modelApplication().SupportsImageInput(r.Context(), provider, model)
		if err != nil {
			writeAgentChatModelResolutionError(w, err)
			return
		}
	}
	imageTurnPermitHeld := false
	if directModelTurnMayUseImageBodies(session, req.AttachmentIDs, imageCapable, historicalProvider, providerInstance) {
		if h.chatImageTurnAdmission == nil || !h.chatImageTurnAdmission.TryAcquire() {
			writeChatImageTurnBusy(w)
			return
		}
		imageTurnPermitHeld = true
		defer func() {
			if imageTurnPermitHeld {
				h.chatImageTurnAdmission.Release()
			}
		}()
	}
	userID := newChatID("msg")
	assistantID := newChatID("msg")
	turnID := newChatID("turn")
	startedAt := time.Now().UTC()
	traceSession := session
	traceSession.Provider = provider
	traceSession.Model = model
	trace, traceCtx := h.startAgentChatTrace(w, r)
	defer trace.Finalize()
	runCtx, cancel := context.WithTimeout(traceCtx, agentChatTimeout)
	switch h.agentChatLive.registerTurn(lifecycle, cancel) {
	case agentChatTurnAdmissionClosed:
		cancel()
		writeChatSessionStopping(w)
		return
	case agentChatTurnBusy:
		cancel()
		WriteErrorDetails(w, http.StatusConflict, errCodeAgentSessionBusy, "chat session is already running", ErrorDetails{
			UserMessage:    "This chat is already running.",
			OperatorAction: "Wait for the active turn to finish or stop it before sending another message.",
		})
		return
	}
	defer h.agentChatLive.clearTurn(session.ID)
	defer cancel()

	claimRef := chatattachments.ClaimRef{
		SessionID:     session.ID,
		MessageID:     userID,
		AttachmentIDs: req.AttachmentIDs,
	}
	var resolvedAttachments []chatattachments.StoredAttachment
	attachmentClaimPending := false
	appendAttempted := false
	if len(req.AttachmentIDs) > 0 {
		resolvedAttachments, err = h.chatApplication().ClaimAttachments(r.Context(), claimRef)
		if err != nil {
			writeChatAttachmentAppError(w, err, chatAttachmentClaimFailureMessage)
			return
		}
		claimRef.AttachmentIDs = make([]string, 0, len(resolvedAttachments))
		for _, attachment := range resolvedAttachments {
			claimRef.AttachmentIDs = append(claimRef.AttachmentIDs, attachment.ID)
		}
		attachmentClaimPending = true
		defer func() {
			if !attachmentClaimPending || appendAttempted {
				return
			}
			cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 3*time.Second)
			defer cancel()
			if err := h.chatApplication().ResolveAttachmentClaim(cleanupCtx, claimRef, chatattachments.ClaimReleased); err != nil {
				h.logger.WarnContext(cleanupCtx, "chat.attachment_claim_release_failed",
					"session_id", session.ID,
					"message_id", userID,
					"error", err,
				)
			}
		}()
	}
	currentHasImages, validationErr := validateStoredNativeChatAttachments(resolvedAttachments)
	if validationErr != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "stored chat attachment failed integrity validation")
		return
	}
	if currentHasImages && !imageCapable {
		writeAgentChatImageCapabilityRequired(w)
		return
	}
	if err := workspaceskills.ValidateFrozen(session.WorkspaceSkills); err != nil {
		WriteError(w, http.StatusConflict, errCodeInvalidRequest, "Frozen workspace skills could not be validated; start a new chat and select them again.")
		return
	}
	content := strings.TrimSpace(req.Content)
	if compacted, err := h.compactChatSessionForModelTurn(r.Context(), session, provider, model); err != nil {
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	} else if compacted.ID != "" {
		if compacted.ContextSummary.ThroughMessageID != session.ContextSummary.ThroughMessageID || compacted.ContextSummary.Content != session.ContextSummary.Content {
			h.agentChatLive.publishSession(compacted)
		}
		session = compacted
	}
	effectiveSystemPrompt := h.hecateChatEffectiveSystemPrompt(r.Context(), session, req.SystemPrompt)
	imageCount := 0
	for _, attachment := range resolvedAttachments {
		if attachment.MediaType != "text/plain" {
			imageCount++
		}
	}
	textBudget := nativeChatInlineTextBudget(caps, workspaceskills.Messages(agentChatModelHistory(session, effectiveSystemPrompt, content), session.WorkspaceSkills), imageCount)
	history, requiresImageInput, err := h.agentChatModelHistoryWithAttachments(
		r.Context(), session, effectiveSystemPrompt, content, resolvedAttachments, imageCapable, historicalProvider, providerInstance, textBudget,
	)
	if err != nil {
		if errors.Is(err, chatapp.ErrNativeTextContextTooLarge) {
			writeNativeTextContextTooLarge(w, textBudget)
		} else {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, "failed to prepare chat attachment context")
		}
		return
	}
	// Selection uses metadata estimates. Recheck the prepared context, including
	// omission notices and escaped filenames, before committing the user row.
	history = workspaceskills.Messages(history, session.WorkspaceSkills)
	ordinaryBytes, inlineTextBytes := nativeInlineAttachmentCosts(history)
	preparedTextBudget := chatapp.NativeTextContextBudget(caps.MaxContextTokens, ordinaryBytes)
	if inlineTextBytes > preparedTextBudget {
		writeNativeTextContextTooLarge(w, preparedTextBudget)
		return
	}
	segmentID := modelSegmentID(session, provider, model)
	persistedUserProviderInstance := providerInstance
	if len(resolvedAttachments) > 0 {
		// Historical image hydration treats the user row's provider instance as
		// evidence of the disclosure boundary. Admission alone is not enough: an
		// assistant-row write, governor, route, or final dispatch fence can still
		// fail before any provider call. Stamp the attempted instance only after
		// the gateway returns call metadata below.
		persistedUserProviderInstance = types.ProviderInstanceIdentity{}
	}
	appendAttempted = true
	updated, err := requestGuard.appendUserMessage(r.Context(), session.ID, chat.Message{
		ID:            userID,
		TurnID:        turnID,
		ExecutionMode: chat.ExecutionModeHecateTask,
		// The model-chat handler dispatches when the operator submitted
		// with tools off (or when the runtime downgraded a hecate_task
		// turn because the model can't run tools). Either way, the
		// persisted Message records ToolsEnabled=false so a future
		// read against this row recovers the original intent without
		// having to parse the execution_mode string.
		ToolsEnabled:     false,
		SegmentID:        segmentID,
		Provider:         provider,
		ProviderInstance: persistedUserProviderInstance,
		Model:            model,
		Capabilities:     caps,
		Role:             "user",
		Content:          content,
		Attachments:      chatMessageAttachments(resolvedAttachments),
		CreatedAt:        startedAt,
	})
	if err != nil {
		if attachmentClaimPending {
			if reconcileErr := h.reconcileChatAttachmentClaim(r.Context(), claimRef, resolvedAttachments); reconcileErr != nil {
				h.logger.WarnContext(r.Context(), "chat.attachment_claim_reconcile_failed",
					"session_id", session.ID,
					"message_id", userID,
					"error", reconcileErr,
				)
			} else {
				attachmentClaimPending = false
			}
		}
		WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		return
	}
	// Once the transcript owns the immutable metadata, a failed lifecycle
	// finalize must fail closed with the body retained rather than making the
	// image deletable again.
	finalizeCtx, finalizeCancel := context.WithTimeout(context.WithoutCancel(r.Context()), 3*time.Second)
	finalizeErr := h.chatApplication().ResolveAttachmentClaim(finalizeCtx, claimRef, chatattachments.ClaimLinked)
	finalizeCancel()
	if finalizeErr != nil {
		if reconcileErr := h.reconcileChatAttachmentClaim(r.Context(), claimRef, resolvedAttachments); reconcileErr != nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, chatAttachmentFinalizeFailureMessage)
			return
		}
	}
	attachmentClaimPending = false
	h.agentChatLive.publishSession(updated)
	trace.Record(telemetry.EventAgentChatTurnStarted, hecateAgentChatTraceAttrs(traceSession, turnID, "", "", assistantID, map[string]any{
		telemetry.AttrHecateChatTurnStatus: "running",
	}))

	initialWriteCtx, initialWriteCancel := newAgentChatPersistenceContext(r.Context())
	contextPacket := h.directModelContextPacket(initialWriteCtx, session, provider, model, effectiveSystemPrompt)
	contextPacket.ID = newChatID("ctx")
	contextPacket = chatcontext.Normalize(contextPacket, chatcontext.ChatMessageRefs(session.ID, turnID, assistantID, session.ProjectID))
	updated, err = h.agentChat.AppendMessage(initialWriteCtx, session.ID, chat.Message{
		ID:               assistantID,
		TurnID:           turnID,
		ExecutionMode:    chat.ExecutionModeHecateTask,
		ToolsEnabled:     false,
		SegmentID:        segmentID,
		RequestID:        RequestIDFromContext(r.Context()),
		TraceID:          trace.TraceID,
		SpanID:           trace.RootSpanID(),
		Provider:         provider,
		ProviderInstance: providerInstance,
		Model:            model,
		Capabilities:     caps,
		Role:             "assistant",
		Content:          "",
		Status:           "running",
		CostMode:         "hecate",
		Workspace:        session.Workspace,
		Context:          contextPacket,
		CreatedAt:        startedAt,
		StartedAt:        startedAt,
		Activities: []chat.Activity{
			newChatActivity("model_request", "running", "Model request", "Waiting for provider response"),
		},
	})
	initialWriteCancel()
	if err != nil {
		if r.Context().Err() == nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		}
		return
	}
	h.agentChatLive.publishSession(updated)

	routeProvider := requestedProvider
	if provider != "" {
		// Admission used this canonical provider boundary. Pin dispatch to the
		// same identity so a concurrent runtime reload cannot reassign the
		// requested alias; this is mandatory once image bytes exist and keeps
		// ordinary direct turns consistent with their durable route snapshot.
		routeProvider = provider
	}
	requestProviderInstance := types.ProviderInstanceIdentity{}
	requiresAttachmentFence := chatMessagesHaveAttachmentBodies(history)
	if requiresAttachmentFence {
		requestProviderInstance = providerInstance
	}
	chatReq := types.ChatRequest{
		RequestID: RequestIDFromContext(r.Context()),
		Model:     model,
		Messages:  history,
		Requirements: types.ChatRequestRequirements{
			ImageInput:         requiresImageInput,
			NoProviderFailover: requiresAttachmentFence,
			ExactProvider:      requiresAttachmentFence && routeProvider != "",
			ProviderInstance:   requestProviderInstance,
		},
		Scope: requestscope.Build(routeProvider),
	}
	dispatchCtx := providerdispatch.WithAttemptRecorder(runCtx, h.nativeTextDispatchBudgetCheck(runCtx, history))
	result, runErr := h.service.HandleChatWithTrace(dispatchCtx, chatReq, trace)
	// Drop the handler's references to both binary and expanded image bodies
	// before admitting another image turn. Providers own any copies they retain
	// after their synchronous call returns.
	chatReq.Messages = nil
	history = nil
	resolvedAttachments = nil
	if imageTurnPermitHeld {
		h.chatImageTurnAdmission.Release()
		imageTurnPermitHeld = false
	}
	completedAt := time.Now().UTC()
	outcome := newDirectModelTurnOutcome(result, runErr, runCtx.Err())
	status := outcome.Status
	output := outcome.Output
	errorText := outcome.ErrorText
	durationMS := completedAt.Sub(startedAt).Milliseconds()
	resultLabel := telemetry.ResultSuccess
	if status == "failed" || status == "cancelled" {
		resultLabel = telemetry.ResultError
	}
	terminalAttrs := hecateAgentChatTraceAttrs(traceSession, turnID, "", "", assistantID, map[string]any{
		telemetry.AttrHecateChatTurnStatus:     status,
		telemetry.AttrHecateChatTurnDurationMS: durationMS,
		telemetry.AttrHecateAgentOutputBytes:   int64(len(output)),
		telemetry.AttrHecateResult:             resultLabel,
	})
	if runErr != nil {
		terminalAttrs[telemetry.AttrHecateErrorKind] = telemetry.ErrorKindOther
		terminalAttrs[telemetry.AttrErrorType] = "model_request_failed"
		terminalAttrs[telemetry.AttrErrorMessage] = errorText
	}
	trace.Record(agentChatTerminalEvent(status), terminalAttrs)
	h.agentChatMetrics.RecordTurn(traceCtx, telemetry.AgentChatTurnMetricsRecord{
		AdapterID:  "hecate",
		DriverKind: "hecate",
		Status:     status,
		Result:     resultLabel,
		DurationMS: durationMS,
	})
	if status == "cancelled" {
		reason := h.agentChatLive.turnCancelReason(session.ID)
		if reason == "" {
			reason = "request_cancelled"
		}
		h.agentChatMetrics.RecordChatCancelled(traceCtx, telemetry.AgentChatCancelledRecord{
			AdapterID: "hecate",
			Reason:    reason,
		})
	}
	// Provider execution remains tied to the request through runCtx, but once it
	// returns the transcript's terminal state is authoritative. Give those
	// bounded writes enough time to finish even when the browser disconnects and
	// cancels r.Context(), otherwise the durable assistant row can remain running.
	terminalCtx, terminalCancel := newAgentChatPersistenceContext(r.Context())
	defer terminalCancel()
	routeSnapshot := h.directModelResultRouteSnapshot(terminalCtx, provider, providerInstance, model, caps, result)
	if result != nil && (routeSnapshot.Provider != provider || routeSnapshot.ProviderInstance != persistedUserProviderInstance || routeSnapshot.Model != model || routeSnapshot.Capabilities != caps) {
		_, routeUpdateErr := h.agentChat.UpdateMessage(terminalCtx, session.ID, userID, func(message *chat.Message) {
			message.Provider = routeSnapshot.Provider
			message.ProviderInstance = routeSnapshot.ProviderInstance
			message.Model = routeSnapshot.Model
			message.Capabilities = routeSnapshot.Capabilities
		})
		if routeUpdateErr != nil {
			// The assistant terminal row is authoritative for turn completion. A
			// stale user-route annotation must not strand that row in "running".
			h.logger.WarnContext(terminalCtx, "chat.direct_model.user_route_snapshot_update_failed",
				"session_id", session.ID,
				"message_id", userID,
				"error", routeUpdateErr,
			)
		}
	}
	updated, err = h.agentChat.UpdateMessage(terminalCtx, session.ID, assistantID, func(message *chat.Message) {
		message.Status = status
		message.Content = output
		message.Error = errorText
		message.StartedAt = startedAt
		message.CompletedAt = completedAt
		message.Provider = routeSnapshot.Provider
		message.ProviderInstance = routeSnapshot.ProviderInstance
		message.Model = routeSnapshot.Model
		message.Capabilities = routeSnapshot.Capabilities
		if result != nil {
			message.Usage = chat.Usage{
				ContextUsed: result.Metadata.TotalTokens,
			}
		}
		message.Context.Provider = routeSnapshot.Provider
		message.Context.Model = routeSnapshot.Model
		message.Context = chatcontext.Normalize(message.Context, chatcontext.ChatMessageRefs(session.ID, message.TurnID, assistantID, session.ProjectID))
		message.Activities = append(message.Activities, newChatActivity(status, status, finalChatActivityTitle(status), errorText))
	})
	if err != nil {
		h.logger.ErrorContext(terminalCtx, "chat.direct_model.assistant_terminal_update_failed",
			"session_id", session.ID,
			"message_id", assistantID,
			"status", status,
			"error", err,
		)
		if r.Context().Err() == nil {
			WriteError(w, http.StatusInternalServerError, errCodeGatewayError, err.Error())
		}
		return
	}
	if inc, incErr := h.agentChat.UpdateSession(terminalCtx, session.ID, func(item *chat.Session) {
		item.Provider = routeSnapshot.Provider
		item.Model = routeSnapshot.Model
		item.Capabilities = routeSnapshot.Capabilities
		item.TurnsUsed++
	}); incErr == nil {
		updated = inc
	} else {
		h.logger.WarnContext(terminalCtx, "chat.turn_snapshot_update_failed", "session_id", session.ID, "error", incErr)
	}
	h.agentChatLive.publishSession(updated)
	// A disconnected caller has nowhere to receive the terminal snapshot. Live
	// subscribers were notified above and a later GET reads the durable state.
	if r.Context().Err() != nil {
		return
	}
	WriteJSON(w, http.StatusOK, ChatSessionResponse{
		Object:         "chat_session",
		Data:           renderChatSession(updated, h.agentChatSnapshotConfig()),
		MessageRequest: requestGuard.responseMetadata(false, ""),
	})
}

func (h *Handler) compactChatSessionForModelTurn(ctx context.Context, session chat.Session, provider, model string) (chat.Session, error) {
	return h.compactChatSession(ctx, session.ID, compactChatSessionOptions{
		RetainMessages: agentChatAutoCompactRetainMessages,
		MinMessages:    agentChatAutoCompactMinMessages,
		Provider:       provider,
		Model:          model,
		Now:            time.Now().UTC(),
	})
}

func agentChatModelHistory(session chat.Session, systemPrompt, content string) []types.Message {
	messages := make([]types.Message, 0, len(session.Messages))
	if systemPrompt = strings.TrimSpace(systemPrompt); systemPrompt != "" {
		messages = append(messages, types.Message{Role: "system", Content: systemPrompt})
	}
	skipThroughIndex := compactedTranscriptMessageIndex(session.Messages, session.ContextSummary.ThroughMessageID)
	if compacted := chat.TranscriptSummaryPrompt(session.ContextSummary); compacted != "" && skipThroughIndex >= 0 {
		messages = append(messages, types.Message{Role: "system", Content: compacted})
	}
	for i, message := range session.Messages {
		if skipThroughIndex >= 0 && i <= skipThroughIndex {
			continue
		}
		if message.Role != "user" && message.Role != "assistant" {
			continue
		}
		if message.Role == "assistant" && !isTerminalAgentChatStatus(message.Status) {
			continue
		}
		text := strings.TrimSpace(message.Content)
		if text == "" {
			continue
		}
		messages = append(messages, types.Message{Role: message.Role, Content: text})
	}
	messages = append(messages, types.Message{Role: "user", Content: content})
	return messages
}

func (h *Handler) agentChatModelHistoryWithAttachments(
	ctx context.Context,
	session chat.Session,
	systemPrompt string,
	content string,
	current []chatattachments.StoredAttachment,
	includeHistoricalImages bool,
	historicalProvider string,
	historicalProviderInstance types.ProviderInstanceIdentity,
	textBudgetOpt ...int,
) ([]types.Message, bool, error) {
	if len(current) == 0 && !chatSessionHasAttachments(session) {
		return agentChatModelHistory(session, systemPrompt, content), false, nil
	}

	selected := make(map[string]struct{})
	omissionReasons := make(map[string]string)
	remaining := agentChatMaxImageHistoryBytes
	textBudget := chatapp.DefaultNativeTextContextBytes
	if len(textBudgetOpt) > 0 {
		textBudget = max(0, textBudgetOpt[0])
	}
	remainingText := int64(textBudget)
	requiresImages := false
	hasCurrentText := false
	for _, attachment := range current {
		if err := validateStoredNativeChatAttachment(attachment); err != nil {
			return nil, false, err
		}
		if attachment.MediaType == "text/plain" {
			hasCurrentText = true
			remainingText -= int64(len(attachment.Data) + 256)
		} else {
			requiresImages = true
		}
		remaining -= int64(len(attachment.Data))
	}
	if remainingText < 0 {
		return nil, false, chatapp.ErrNativeTextContextTooLarge
	}
	if remaining < 0 {
		return nil, false, errors.New("current image attachments exceed the model history limit")
	}

	skipThroughIndex := compactedTranscriptMessageIndex(session.Messages, session.ContextSummary.ThroughMessageID)
	historicalProvider = strings.TrimSpace(historicalProvider)
	// Current files have priority. Account for eligible historical images before
	// selecting any historical text, regardless of transcript order. Image-only
	// history keeps its existing byte envelope; the inline allowance limits older
	// images only when needed to preserve the current text's reserved context.
	for _, selectText := range []bool{false, true} {
		for i := len(session.Messages) - 1; i > skipThroughIndex; i-- {
			message := session.Messages[i]
			if message.Role != "user" {
				continue
			}
			for j := len(message.Attachments) - 1; j >= 0; j-- {
				attachment := message.Attachments[j]
				isText := attachment.MediaType == "text/plain"
				if isText != selectText {
					continue
				}
				key := chatAttachmentSelectionKey(message.ID, attachment.ID)
				switch {
				case !isText && !includeHistoricalImages:
					omissionReasons[key] = "the active route does not support image input"
				case historicalProvider == "" || !historicalProviderInstance.Valid() || strings.TrimSpace(message.Provider) != historicalProvider || message.ProviderInstance != historicalProviderInstance:
					omissionReasons[key] = "the active provider differs from the route that previously received it"
				case isText && (attachment.SizeBytes <= 0 || attachment.SizeBytes > chatapp.MaxNativeTextAttachmentBytes || attachment.SizeBytes+256 > remainingText):
					omissionReasons[key] = "the selected model's inline text context budget was reached"
				case !isText && hasCurrentText && remainingText < nativeChatImageContextBytes:
					omissionReasons[key] = "the selected model's inline attachment context budget was reached"
				case attachment.SizeBytes <= 0 || attachment.SizeBytes > remaining:
					omissionReasons[key] = fmt.Sprintf("the %d MiB image-history limit was reached", agentChatMaxImageHistoryBytes>>20)
				default:
					selected[key] = struct{}{}
					remaining -= attachment.SizeBytes
					if isText {
						remainingText -= attachment.SizeBytes + 256
					} else {
						remainingText = max(0, remainingText-nativeChatImageContextBytes)
					}
				}
			}
		}
	}

	messages := make([]types.Message, 0, len(session.Messages)+2)
	if systemPrompt = strings.TrimSpace(systemPrompt); systemPrompt != "" {
		messages = append(messages, types.Message{Role: "system", Content: systemPrompt})
	}
	if compacted := chat.TranscriptSummaryPrompt(session.ContextSummary); compacted != "" && skipThroughIndex >= 0 {
		messages = append(messages, types.Message{Role: "system", Content: compacted})
	}
	for i, message := range session.Messages {
		if skipThroughIndex >= 0 && i <= skipThroughIndex {
			continue
		}
		if message.Role != "user" && message.Role != "assistant" {
			continue
		}
		if message.Role == "assistant" && !isTerminalAgentChatStatus(message.Status) {
			continue
		}
		text := strings.TrimSpace(message.Content)
		if message.Role != "user" || len(message.Attachments) == 0 {
			if text != "" {
				messages = append(messages, types.Message{Role: message.Role, Content: text})
			}
			continue
		}

		stored := make([]chatattachments.StoredAttachment, 0, len(message.Attachments))
		omitted := make([]nativeAttachmentOmission, 0, len(message.Attachments))
		for _, attachment := range message.Attachments {
			key := chatAttachmentSelectionKey(message.ID, attachment.ID)
			if _, ok := selected[key]; !ok {
				reason := omissionReasons[key]
				if reason == "" {
					reason = "it was not selected by the image-history safety policy"
				}
				omitted = append(omitted, nativeAttachmentOmission{MediaType: attachment.MediaType, Reason: reason})
				continue
			}
			item, err := h.chatApplication().GetAttachment(ctx, chatapp.AttachmentCommand{
				SessionID:    session.ID,
				AttachmentID: attachment.ID,
			})
			if err != nil {
				return nil, false, err
			}
			if err := validateStoredChatAttachmentTranscript(session.ID, attachment, item); err != nil {
				delete(selected, key)
				omitted = append(omitted, nativeAttachmentOmission{MediaType: attachment.MediaType, Reason: err.Error()})
				continue
			}
			if err := validateStoredNativeChatAttachment(item); err != nil {
				return nil, false, err
			}
			if item.MediaType != "text/plain" {
				requiresImages = true
			}
			stored = append(stored, item)
		}
		messages = append(messages, chatModelMessageWithAttachments(text, stored, omitted))
	}
	messages = append(messages, chatModelMessageWithAttachments(content, current, nil))
	return messages, requiresImages, nil
}

func chatSessionHasAttachments(session chat.Session) bool {
	for _, message := range session.Messages {
		if len(message.Attachments) > 0 {
			return true
		}
	}
	return false
}

func chatAttachmentSelectionKey(messageID, attachmentID string) string {
	return messageID + "\x00" + attachmentID
}

func chatModelMessageWithAttachments(text string, attachments []chatattachments.StoredAttachment, omissionReasons []nativeAttachmentOmission) types.Message {
	text = strings.TrimSpace(text)
	if len(omissionReasons) > 0 {
		markers := make([]string, 0, len(omissionReasons))
		for _, omission := range omissionReasons {
			subject := "image"
			if omission.MediaType == "text/plain" {
				subject = "text attachment"
			}
			markers = append(markers, "[Earlier "+subject+" omitted from model context because "+omission.Reason+".]")
		}
		if text != "" {
			text += "\n\n"
		}
		text += strings.Join(markers, "\n")
	}
	message := types.Message{Role: "user", Content: text}
	if len(attachments) == 0 {
		return message
	}
	message.ContentBlocks = make([]types.ContentBlock, 0, len(attachments)+1)
	if text != "" {
		message.ContentBlocks = append(message.ContentBlocks, types.ContentBlock{Type: "text", Text: text})
	}
	for _, attachment := range attachments {
		if attachment.MediaType == "text/plain" {
			message.ContentBlocks = append(message.ContentBlocks, nativeTextAttachmentBlock(attachment))
			continue
		}
		config, _, _ := image.DecodeConfig(bytes.NewReader(attachment.Data))
		message.ContentBlocks = append(message.ContentBlocks, types.ContentBlock{
			Type: "image_url",
			Image: &types.ContentImage{
				URL:       "data:" + attachment.MediaType + ";base64," + base64.StdEncoding.EncodeToString(attachment.Data),
				MediaType: attachment.MediaType,
				Width:     config.Width,
				Height:    config.Height,
			},
		})
	}
	return message
}

func validateStoredChatAttachment(attachment chatattachments.StoredAttachment) error {
	if attachment.SizeBytes <= 0 || attachment.SizeBytes > maxChatImageAttachmentBytes {
		return errors.New("stored chat attachment has invalid size metadata")
	}
	mediaType, _, err := mime.ParseMediaType(attachment.MediaType)
	if err != nil || mediaType == "" || mediaType != attachment.MediaType {
		return errors.New("stored chat attachment has invalid media type metadata")
	}
	if attachment.Filename == "" || attachment.Filename != normalizeChatAttachmentFilename(attachment.Filename, attachment.MediaType) {
		return errors.New("stored chat attachment has invalid filename metadata")
	}
	if int64(len(attachment.Data)) != attachment.SizeBytes {
		return errors.New("stored chat attachment size does not match its metadata")
	}
	digest := sha256.Sum256(attachment.Data)
	if hex.EncodeToString(digest[:]) != attachment.SHA256 {
		return errors.New("stored chat attachment digest does not match its metadata")
	}
	return nil
}

func validateStoredChatImageAttachment(attachment chatattachments.StoredAttachment) error {
	if _, ok := supportedChatImageFormats[attachment.MediaType]; !ok {
		return errors.New("stored chat attachment has an unsupported image media type")
	}
	return validateStoredChatAttachment(attachment)
}

var errStoredChatAttachmentTranscriptMismatch = errors.New("its stored metadata no longer matches the immutable transcript record")

func validateStoredChatAttachmentTranscript(
	sessionID string,
	transcript chat.MessageAttachment,
	stored chatattachments.StoredAttachment,
) error {
	if stored.SessionID != sessionID ||
		stored.ID != transcript.ID ||
		stored.Filename != transcript.Filename ||
		stored.MediaType != transcript.MediaType ||
		stored.SizeBytes != transcript.SizeBytes ||
		stored.SHA256 != transcript.SHA256 ||
		!stored.CreatedAt.Equal(transcript.CreatedAt) {
		return errStoredChatAttachmentTranscriptMismatch
	}
	return nil
}

func chatMessageAttachments(attachments []chatattachments.StoredAttachment) []chat.MessageAttachment {
	if len(attachments) == 0 {
		return nil
	}
	items := make([]chat.MessageAttachment, 0, len(attachments))
	for _, attachment := range attachments {
		items = append(items, chat.MessageAttachment{
			ID:        attachment.ID,
			Filename:  attachment.Filename,
			MediaType: attachment.MediaType,
			SizeBytes: attachment.SizeBytes,
			SHA256:    attachment.SHA256,
			CreatedAt: attachment.CreatedAt,
		})
	}
	return items
}

func (h *Handler) reconcileChatAttachmentClaim(
	ctx context.Context,
	ref chatattachments.ClaimRef,
	attachments []chatattachments.StoredAttachment,
) error {
	if len(ref.AttachmentIDs) == 0 {
		return nil
	}
	metadata := make([]chatattachments.Attachment, 0, len(attachments))
	for _, attachment := range attachments {
		metadata = append(metadata, attachment.Attachment)
	}
	reconcileCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	result, err := chatapp.ReconcileAttachmentClaim(
		reconcileCtx,
		h.agentChat,
		h.chatAttachments,
		chatattachments.PendingClaim{Ref: ref, Attachments: metadata},
	)
	if err != nil {
		return err
	}
	if result.Conflict {
		return errors.New("chat attachment claim conflicts with transcript metadata")
	}
	return nil
}

func writeAgentChatImageCapabilityRequired(w http.ResponseWriter) {
	WriteErrorDetails(w, http.StatusUnprocessableEntity, errCodeImageCapability, "selected model route does not declare image-input support", ErrorDetails{
		UserMessage:    "The selected model is not marked as image-capable.",
		OperatorAction: "Choose a model with image-input support, or remove the images.",
	})
}

func compactedTranscriptMessageIndex(messages []chat.Message, throughMessageID string) int {
	throughMessageID = strings.TrimSpace(throughMessageID)
	if throughMessageID == "" {
		return -1
	}
	for i, message := range messages {
		if message.ID == throughMessageID {
			return i
		}
	}
	return -1
}

func modelSegmentID(session chat.Session, provider, model string) string {
	for i := len(session.Messages) - 1; i >= 0; i-- {
		message := session.Messages[i]
		if message.ExecutionMode != chat.ExecutionModeHecateTask || message.ToolsEnabled {
			break
		}
		if message.Provider == provider && message.Model == model && message.SegmentID != "" {
			return message.SegmentID
		}
	}
	return newChatID("segment")
}

func isTerminalAgentChatStatus(status string) bool {
	switch status {
	case "completed", "failed", "cancelled":
		return true
	default:
		return false
	}
}

func workspaceGitBranch(workspace string) string {
	workspace = strings.TrimSpace(workspace)
	if workspace == "" {
		return ""
	}
	return gitrunner.NewLocalRunner().CurrentRef(context.Background(), workspace)
}

func newChatID(prefix string) string {
	prefix = strings.TrimSpace(prefix)
	if prefix == "" {
		prefix = "id"
	}
	buf := make([]byte, 12)
	if _, err := rand.Read(buf); err != nil {
		return prefix + "_" + strings.ToLower(fmt.Sprintf("%x", time.Now().UTC().UnixNano()))
	}
	return prefix + "_" + hex.EncodeToString(buf)
}
