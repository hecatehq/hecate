package api

import (
	"net/url"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/agentadapters"
	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/chatattachments"
	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/pkg/types"
)

// agentChatSnapshotConfig captures the per-snapshot guardrail values
// that need to flow into the API response so clients can render the
// session's turn / wall-clock / idle-timeout limits without a second
// round-trip. Built once per handler request from the live ServerConfig.
type agentChatSnapshotConfig struct {
	activities         agentChatActivityController
	MaxTurnsPerSession int
	MaxSessionDuration time.Duration
	IdleTimeout        time.Duration
}

func agentChatSnapshotConfigFromServer(cfg config.ServerConfig) agentChatSnapshotConfig {
	return agentChatSnapshotConfig{
		MaxTurnsPerSession: cfg.ChatMaxTurnsPerSession,
		MaxSessionDuration: cfg.ChatMaxSessionDuration,
		IdleTimeout:        cfg.ChatIdleTimeout,
	}
}

func (h *Handler) agentChatSnapshotConfig() agentChatSnapshotConfig {
	snapshot := agentChatSnapshotConfigFromServer(h.config.Server)
	snapshot.activities, _ = h.agentChatRunner.(agentChatActivityController)
	return snapshot
}

func renderChatTeammate(t *chat.TeammateSnapshot) *ChatTeammateItem {
	if t == nil {
		return nil
	}
	return &ChatTeammateItem{
		WorkspaceOriginID: t.WorkspaceOriginID, WorkspaceSourceRunID: t.WorkspaceSourceRunID,
		AgentPresetID: t.AgentPresetID, AgentPresetName: t.AgentPresetName, ExecutionRevision: t.ExecutionRevision,
		ID: t.ID, Name: t.Name, ProjectID: t.ProjectID,
		RoleID: t.RoleID, MembershipRevision: t.MembershipRevision,
	}
}

func renderChatSessionSummary(session chat.Session) ChatSessionSummaryItem {
	return ChatSessionSummaryItem{
		Teammate:        renderChatTeammate(session.Teammate),
		ID:              session.ID,
		Title:           session.Title,
		ProjectID:       session.ProjectID,
		AgentID:         renderChatAgentID(session),
		DriverKind:      session.DriverKind,
		NativeSessionID: session.NativeSessionID,
		AgentInfo:       session.AgentInfo,
		TaskID:          session.TaskID,
		LatestRunID:     session.LatestRunID,
		Provider:        session.Provider,
		Model:           session.Model,
		Capabilities:    session.Capabilities,
		AgentPreset:     renderChatAgentPresetSnapshot(session.AgentPreset),
		WorkspaceSkills: types.WorkspaceSkillMetadata(session.WorkspaceSkills),
		RTKEnabled:      session.RTKEnabled,
		Workspace:       session.Workspace,
		WorkspaceMode:   chat.EffectiveWorkspaceMode(session.WorkspaceMode),
		WorkspaceBranch: session.WorkspaceBranch,
		Status:          session.Status,
		MCPServers:      renderMCPServerConfigs(session.MCPServers),
		MessageCount:    len(session.Messages),
		CreatedAt:       formatOptionalTime(session.CreatedAt),
		UpdatedAt:       formatOptionalTime(session.UpdatedAt),
	}
}

func (cfg agentChatSnapshotConfig) activityStops(session chat.Session) map[agentadapters.ActivityTarget]string {
	if cfg.activities != nil && isExternalChatSession(session) {
		return cfg.activities.ActivityStops(session.ID)
	}
	return nil
}

func renderChatSession(session chat.Session, limits agentChatSnapshotConfig) ChatSessionItem {
	return renderChatSessionWithStops(session, limits, limits.activityStops(session))
}

func renderChatSessionWithStops(session chat.Session, limits agentChatSnapshotConfig, stops map[agentadapters.ActivityTarget]string) ChatSessionItem {
	messages := make([]ChatMessageItem, 0, len(session.Messages))
	for _, message := range session.Messages {
		activities := renderAgentChatActivities(message.Activities)
		if len(stops) > 0 && message.Role == "assistant" {
			for i, a := range activities {
				activities[i].CancelToken, activities[i].Live = stops[agentadapters.ActivityTarget{MessageID: message.ID, ActivityID: a.ID}]
			}
		}
		messages = append(messages, ChatMessageItem{
			Teammate:        renderChatTeammate(message.Teammate),
			ID:              message.ID,
			TurnID:          message.TurnID,
			TurnKind:        chat.MessageTurnKind(session, message),
			ExecutionMode:   message.ExecutionMode,
			ToolsEnabled:    message.ToolsEnabled,
			SegmentID:       message.SegmentID,
			TaskID:          message.TaskID,
			RunID:           chatMessageTaskRunID(message),
			RequestID:       message.RequestID,
			TraceID:         message.TraceID,
			SpanID:          message.SpanID,
			Role:            message.Role,
			Content:         message.Content,
			Attachments:     renderChatAttachments(session.ID, message.Attachments),
			RawOutput:       message.RawOutput,
			AgentID:         message.AgentID,
			AgentName:       message.AgentName,
			DriverKind:      message.DriverKind,
			NativeSessionID: message.NativeSessionID,
			AgentInfo:       message.AgentInfo,
			Status:          message.Status,
			ExitCode:        message.ExitCode,
			CostMode:        message.CostMode,
			Provider:        message.Provider,
			Model:           message.Model,
			Capabilities:    message.Capabilities,
			Workspace:       message.Workspace,
			DiffStat:        message.DiffStat,
			Diff:            message.Diff,
			CreatedAt:       formatOptionalTime(message.CreatedAt),
			StartedAt:       formatOptionalTime(message.StartedAt),
			CompletedAt:     formatOptionalTime(message.CompletedAt),
			DurationMS:      durationMillis(message.StartedAt, message.CompletedAt),
			Error:           message.Error,
			Activities:      activities,
			Usage:           renderChatUsage(message.Usage),
			Timing:          renderChatTiming(message.Timing),
			ContextPacket:   renderChatContextPacket(message.Context),

			AgentFailureKind: message.AgentFailureKind,
		})
	}
	goal, reviews := renderChatGoal(session)
	return ChatSessionItem{
		Goal:                 goal,
		GoalReviews:          reviews,
		Teammate:             renderChatTeammate(session.Teammate),
		ID:                   session.ID,
		Title:                session.Title,
		ProjectID:            session.ProjectID,
		AgentID:              renderChatAgentID(session),
		DriverKind:           session.DriverKind,
		NativeSessionID:      session.NativeSessionID,
		AgentInfo:            session.AgentInfo,
		TaskID:               session.TaskID,
		LatestRunID:          session.LatestRunID,
		Provider:             session.Provider,
		Model:                session.Model,
		Capabilities:         session.Capabilities,
		AgentPreset:          renderChatAgentPresetSnapshot(session.AgentPreset),
		WorkspaceSkills:      types.WorkspaceSkillMetadata(session.WorkspaceSkills),
		RTKEnabled:           session.RTKEnabled,
		Workspace:            session.Workspace,
		WorkspaceMode:        chat.EffectiveWorkspaceMode(session.WorkspaceMode),
		WorkspaceBranch:      session.WorkspaceBranch,
		Status:               session.Status,
		TurnsUsed:            session.TurnsUsed,
		MaxTurnsPerSession:   limits.MaxTurnsPerSession,
		SessionStartedAt:     formatOptionalTime(session.CreatedAt),
		MaxSessionDurationMS: limits.MaxSessionDuration.Milliseconds(),
		IdleTimeoutMS:        limits.IdleTimeout.Milliseconds(),
		ConfigOptions:        session.ConfigOptions,
		AvailableCommands:    session.AvailableCommands,
		MCPServers:           renderMCPServerConfigs(session.MCPServers),
		ContextSummary:       renderChatContextSummary(session.ContextSummary),
		CreatedAt:            formatOptionalTime(session.CreatedAt),
		UpdatedAt:            formatOptionalTime(session.UpdatedAt),
		Segments:             renderChatSegments(session),
		Messages:             messages,
	}
}

func renderChatAgentPresetSnapshot(snapshot *chat.AgentPresetSnapshot) *ChatAgentPresetSnapshotItem {
	if snapshot.Empty() {
		return nil
	}
	return &ChatAgentPresetSnapshotItem{
		ID:                         snapshot.ID,
		Name:                       snapshot.Name,
		ProviderHint:               snapshot.ProviderHint,
		ModelHint:                  snapshot.ModelHint,
		Instructions:               snapshot.Instructions,
		ExecutionProfile:           snapshot.ExecutionProfile,
		ToolsEnabled:               snapshot.ToolsEnabled,
		WritesAllowed:              snapshot.WritesAllowed,
		NetworkAllowed:             snapshot.NetworkAllowed,
		BrowserAllowed:             cloneBool(snapshot.BrowserAllowed),
		BrowserInteractionsAllowed: cloneBool(snapshot.BrowserInteractionsAllowed),
		BrowserTextEntryAllowed:    cloneBool(snapshot.BrowserTextEntryAllowed),
		BrowserAllowedOrigins:      append([]string(nil), snapshot.BrowserAllowedOrigins...),
		ApprovalPolicy:             snapshot.ApprovalPolicy,
	}
}

func renderChatAttachments(sessionID string, attachments []chat.MessageAttachment) []ChatAttachmentItem {
	if len(attachments) == 0 {
		return nil
	}
	items := make([]ChatAttachmentItem, 0, len(attachments))
	for _, attachment := range attachments {
		items = append(items, ChatAttachmentItem{
			ID:         attachment.ID,
			SessionID:  sessionID,
			Filename:   attachment.Filename,
			MediaType:  attachment.MediaType,
			SizeBytes:  attachment.SizeBytes,
			SHA256:     attachment.SHA256,
			CreatedAt:  formatOptionalTime(attachment.CreatedAt),
			ContentURL: chatAttachmentContentURL(sessionID, attachment.ID),
		})
	}
	return items
}

func renderChatAttachment(attachment chatattachments.Attachment) ChatAttachmentItem {
	return ChatAttachmentItem{
		ID:         attachment.ID,
		SessionID:  attachment.SessionID,
		Filename:   attachment.Filename,
		MediaType:  attachment.MediaType,
		SizeBytes:  attachment.SizeBytes,
		SHA256:     attachment.SHA256,
		CreatedAt:  formatOptionalTime(attachment.CreatedAt),
		ContentURL: chatAttachmentContentURL(attachment.SessionID, attachment.ID),
	}
}

func chatAttachmentContentURL(sessionID, attachmentID string) string {
	return "/hecate/v1/chat/sessions/" + url.PathEscape(sessionID) + "/attachments/" + url.PathEscape(attachmentID) + "/content"
}

func renderChatContextSummary(summary chat.ContextSummary) *ChatContextSummaryItem {
	if summary.Empty() {
		return nil
	}
	return &ChatContextSummaryItem{
		Content:          summary.Content,
		MessageCount:     summary.MessageCount,
		ThroughMessageID: summary.ThroughMessageID,
		Strategy:         summary.Strategy,
		CompactedAt:      formatOptionalTime(summary.CompactedAt),
	}
}

func renderChatContextPacket(packet chat.ContextPacket) *ChatContextPacketItem {
	if packet.Empty() {
		return nil
	}
	sources := make([]ChatContextSourceItem, 0, len(packet.Sources))
	for _, source := range packet.Sources {
		sources = append(sources, ChatContextSourceItem{
			Kind:   source.Kind,
			Label:  source.Label,
			Detail: source.Detail,
			Trust:  source.Trust,
		})
	}
	items := make([]ChatContextItem, 0, len(packet.Items))
	for _, item := range packet.Items {
		items = append(items, ChatContextItem{
			Section:         item.Section,
			Kind:            item.Kind,
			TrustLevel:      item.TrustLevel,
			Origin:          item.Origin,
			Title:           item.Title,
			Body:            item.Body,
			BodyRef:         item.BodyRef,
			Included:        item.Included,
			InclusionReason: item.InclusionReason,
			Metadata:        cloneContextItemMetadata(item.Metadata),
		})
	}
	var refs *ChatContextRefsItem
	if packet.Refs != nil {
		refs = &ChatContextRefsItem{
			SessionID:    packet.Refs.SessionID,
			TurnID:       packet.Refs.TurnID,
			MessageID:    packet.Refs.MessageID,
			TaskID:       packet.Refs.TaskID,
			RunID:        chatContextTaskRunID(*packet.Refs),
			ProjectID:    packet.Refs.ProjectID,
			WorkItemID:   packet.Refs.WorkItemID,
			AssignmentID: packet.Refs.AssignmentID,
			RoleID:       packet.Refs.RoleID,
		}
	}
	return &ChatContextPacketItem{
		ID:                   packet.ID,
		Version:              packet.Version,
		ExecutionMode:        packet.ExecutionMode,
		Provider:             packet.Provider,
		Model:                packet.Model,
		ExecutionProfile:     packet.ExecutionProfile,
		Workspace:            packet.Workspace,
		SystemPromptIncluded: packet.SystemPromptIncluded,
		MessageCount:         packet.MessageCount,
		Refs:                 refs,
		Sources:              sources,
		Items:                items,
	}
}

func cloneContextItemMetadata(metadata map[string]string) map[string]string {
	if len(metadata) == 0 {
		return nil
	}
	out := make(map[string]string, len(metadata))
	for key, value := range metadata {
		out[key] = value
	}
	return out
}

type agentChatSegmentBuilder struct {
	item      ChatSegmentItem
	startedAt time.Time
	updatedAt time.Time
}

func renderChatSegments(session chat.Session) []ChatSegmentItem {
	if len(session.Messages) == 0 {
		return nil
	}
	builders := make([]agentChatSegmentBuilder, 0, len(session.Messages)/2+1)
	positions := make(map[string]int)
	for _, message := range session.Messages {
		segmentID := agentChatMessageSegmentID(session, message)
		if segmentID == "" {
			continue
		}
		idx, ok := positions[segmentID]
		if !ok {
			idx = len(builders)
			positions[segmentID] = idx
			builders = append(builders, agentChatSegmentBuilder{
				item: ChatSegmentItem{
					ID:            segmentID,
					TurnKind:      chat.MessageTurnKind(session, message),
					ExecutionMode: firstNonEmpty(message.ExecutionMode, defaultMessageExecutionModeForRender(session)),
					ToolsEnabled:  message.ToolsEnabled,
					Provider:      firstNonEmpty(message.Provider, session.Provider),
					Model:         firstNonEmpty(message.Model, session.Model),
					TaskID:        message.TaskID,
					Workspace:     firstNonEmpty(message.Workspace, session.Workspace),
				},
			})
		}
		builder := &builders[idx]
		builder.item.MessageCount++
		if builder.item.ExecutionMode == "" {
			builder.item.ExecutionMode = firstNonEmpty(message.ExecutionMode, defaultMessageExecutionModeForRender(session))
		}
		if builder.item.TurnKind == "" {
			builder.item.TurnKind = chat.MessageTurnKind(session, message)
		}
		if message.ToolsEnabled {
			builder.item.ToolsEnabled = true
		}
		if builder.item.Provider == "" {
			builder.item.Provider = message.Provider
		}
		if builder.item.Model == "" {
			builder.item.Model = message.Model
		}
		if builder.item.TaskID == "" {
			builder.item.TaskID = message.TaskID
		}
		if builder.item.Workspace == "" {
			builder.item.Workspace = message.Workspace
		}
		if runID := chatMessageTaskRunID(message); runID != "" {
			builder.item.LatestRunID = runID
		}
		if message.Status != "" {
			builder.item.Status = message.Status
		}
		if t := agentChatMessageSegmentTime(message); !t.IsZero() {
			if builder.startedAt.IsZero() || t.Before(builder.startedAt) {
				builder.startedAt = t
			}
			if builder.updatedAt.IsZero() || t.After(builder.updatedAt) {
				builder.updatedAt = t
			}
		}
	}
	segments := make([]ChatSegmentItem, 0, len(builders))
	for _, builder := range builders {
		item := builder.item
		item.StartedAt = formatOptionalTime(builder.startedAt)
		item.UpdatedAt = formatOptionalTime(builder.updatedAt)
		segments = append(segments, item)
	}
	return segments
}

func chatMessageTaskRunID(message chat.Message) string {
	if strings.TrimSpace(message.TaskID) == "" || !strings.HasPrefix(strings.TrimSpace(message.SegmentID), "task:") {
		return ""
	}
	return message.RunID
}

func chatContextTaskRunID(refs chat.ContextRefs) string {
	if refs.TaskID == "" {
		return ""
	}
	return refs.RunID
}

func agentChatMessageSegmentID(session chat.Session, message chat.Message) string {
	if message.SegmentID != "" {
		return message.SegmentID
	}
	if message.TaskID != "" {
		return "task:" + message.TaskID
	}
	if session.NativeSessionID != "" {
		return "external:" + session.NativeSessionID
	}
	if session.ID != "" {
		return "session:" + session.ID
	}
	return ""
}

func agentChatMessageSegmentTime(message chat.Message) time.Time {
	switch {
	case !message.CreatedAt.IsZero():
		return message.CreatedAt
	case !message.StartedAt.IsZero():
		return message.StartedAt
	case !message.CompletedAt.IsZero():
		return message.CompletedAt
	default:
		return time.Time{}
	}
}

func renderChatAgentID(session chat.Session) string {
	if session.AgentID != "" {
		return session.AgentID
	}
	return chat.DefaultAgentID
}

func defaultMessageExecutionModeForRender(session chat.Session) string {
	if session.AgentID != "" && session.AgentID != chat.DefaultAgentID {
		return chat.ExecutionModeExternalAgent
	}
	// Every Hecate-side render fallback is `hecate_task` now —
	// regardless of whether a backing task exists. Tools-on/off is
	// recorded on the per-message ToolsEnabled field, not on the
	// execution_mode string.
	return chat.ExecutionModeHecateTask
}

func agentChatUsageFromResult(usage agentadapters.Usage) chat.Usage {
	return chat.Usage{
		ContextSize:          usage.ContextSize,
		ContextUsed:          usage.ContextUsed,
		ReportedCostAmount:   usage.ReportedCostAmount,
		ReportedCostCurrency: usage.ReportedCostCurrency,
	}
}

func renderChatUsage(usage chat.Usage) *ChatUsageItem {
	if usage.Empty() {
		return nil
	}
	return &ChatUsageItem{
		ContextSize:          usage.ContextSize,
		ContextUsed:          usage.ContextUsed,
		ReportedCostAmount:   usage.ReportedCostAmount,
		ReportedCostCurrency: usage.ReportedCostCurrency,
	}
}

func renderChatTiming(timing chat.Timing) *ChatTimingItem {
	if timing.Empty() {
		return nil
	}
	return &ChatTimingItem{
		TotalMS:        timing.TotalMS,
		QueueMS:        timing.QueueMS,
		ModelMS:        timing.ModelMS,
		ToolMS:         timing.ToolMS,
		ApprovalWaitMS: timing.ApprovalWaitMS,
		OverheadMS:     timing.OverheadMS,
		ModelCallCount: timing.ModelCallCount,
		ToolCount:      timing.ToolCount,
		Bottleneck:     timing.Bottleneck,
		BottleneckMS:   timing.BottleneckMS,
	}
}

func durationMillis(startedAt, completedAt time.Time) int64 {
	if startedAt.IsZero() || completedAt.IsZero() || completedAt.Before(startedAt) {
		return 0
	}
	return completedAt.Sub(startedAt).Milliseconds()
}
