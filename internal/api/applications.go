package api

import (
	"context"
	"errors"
	"fmt"

	"github.com/hecatehq/hecate/internal/chatapp"
	"github.com/hecatehq/hecate/internal/dictationapp"
	"github.com/hecatehq/hecate/internal/modelapp"
	"github.com/hecatehq/hecate/internal/pluginregistryapp"
	"github.com/hecatehq/hecate/internal/projectapp"
	"github.com/hecatehq/hecate/internal/projectassistantapp"
	"github.com/hecatehq/hecate/internal/projectworkapp"
	"github.com/hecatehq/hecate/internal/providerapp"
	"github.com/hecatehq/hecate/internal/taskapp"
	"github.com/hecatehq/hecate/internal/taskruncoord"
	"github.com/hecatehq/hecate/internal/taskschedule"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

func (h *Handler) dictationApplication() *dictationapp.Application {
	if h == nil {
		return dictationapp.New(dictationapp.Options{})
	}
	return dictationapp.New(dictationapp.Options{Registry: h.dictationRegistry})
}

func (h *Handler) taskApplication() *taskapp.Application {
	if h == nil {
		return taskapp.New(taskapp.Options{})
	}
	var runner taskapp.Runner
	if h.taskRunner != nil {
		runner = h.taskRunner
	}
	return taskapp.New(taskapp.Options{
		Store:         h.taskStore,
		Runner:        runner,
		Projects:      h.taskProjectStore(),
		AgentPresets:  h.agentProfiles,
		SecretCipher:  h.secretCipher,
		MaxMCPServers: h.config.Server.TaskMaxMCPServersPerTask,
		IDGenerator:   newOpaqueTaskResourceID,
		OriginRunGate: h.taskRunOriginGate(),

		ManagedRoot:                  h.managedRoot,
		BeginScheduledResponsibility: h.beginTeammateExperience,
		PendingTeammateReply:         h.pendingTeammateReply,
	})
}

func (h *Handler) taskscheduleApplication() *taskschedule.Application {
	if h == nil {
		return taskschedule.New(taskschedule.Options{})
	}
	scheduleStore, _ := h.taskStore.(taskstate.ScheduleStore)
	return taskschedule.New(taskschedule.Options{
		Store:         scheduleStore,
		Tasks:         h.taskStore,
		IDGenerator:   newOpaqueTaskResourceID,
		BeginTeammate: h.beginTaskScheduleTeammate,
	})
}

func (h *Handler) taskRunOriginGate() *taskruncoord.Gate {
	if h == nil {
		return taskruncoord.NewOriginGate()
	}
	h.taskOriginRunGateMu.Lock()
	defer h.taskOriginRunGateMu.Unlock()
	if h.taskOriginRunGate == nil {
		h.taskOriginRunGate = taskruncoord.NewOriginGate()
		h.taskOriginRunGate.SetValidator("chat", h.validateTaskRunOrigin)
		h.taskOriginRunGate.SetTeammateValidator(h.validateTaskTeammate)
		h.taskOriginRunGate.SetTeammateTerminalHook(h.finishRosterRemoval)
		if h.taskRunner != nil {
			h.taskRunner.SetOriginRunGate(h.taskOriginRunGate)
		}
	}
	return h.taskOriginRunGate
}

// Only the first admission carries the launch handler's read lease. Subsequent
// attempts always recheck durable membership independently.
type rosterAdmissionReleaseKey struct{}

func (h *Handler) validateResponsibilitySource(ctx context.Context, task types.Task) error {
	return taskapp.CheckResponsibilitySource(ctx, h.taskProjectStore(), task, h.managedRoot)
}

func (h *Handler) validateTaskTeammate(ctx context.Context, task types.Task, runID string) error {
	if release, ok := ctx.Value(rosterAdmissionReleaseKey{}).(func()); ok {
		defer release()
	}
	err := h.projectWorkApplication().CheckTaskTeammate(ctx, task, runID)
	if err == nil && runID == "" && (task.IsTeammateResponsibility() || task.OriginKind == types.ParallelTaskOrigin) {
		err = h.validateResponsibilitySource(ctx, task)
	}
	if errors.Is(err, projectworkapp.ErrTeammateChanged) || errors.Is(err, taskapp.ErrResponsibilitySource) {
		return fmt.Errorf("%w: %w", taskruncoord.ErrOriginNotFound, err)
	}
	return err
}

// Only a turn holding this teammate conversation's exclusive admission may
// start a new attempt in its workspace. Existing runs have a run ID.
type teammateChatTurnKey struct{}

func (h *Handler) validateTaskRunOrigin(ctx context.Context, origin taskruncoord.Origin, runID string) error {
	if origin.Kind != "chat" {
		return nil
	}
	if h == nil || h.agentChat == nil {
		return chatapp.ErrStoreNotConfigured
	}
	session, found, err := h.agentChat.Get(ctx, origin.ID)
	if err != nil {
		return err
	}
	if !found {
		return fmt.Errorf("%w: %w", taskruncoord.ErrOriginNotFound, chatapp.ErrSessionNotFound)
	}
	if runID == "" && session.Teammate != nil {
		err := h.chatApplication().CheckSessionTeammate(ctx, session)
		if errors.Is(err, chatapp.ErrTeammateRemoved) {
			return fmt.Errorf("%w: %w", taskruncoord.ErrOriginNotFound, err)
		}
		if err != nil {
			return err
		}
		if ctx.Value(teammateChatTurnKey{}) != session.ID {
			reason := chatapp.ErrPersonalConversationTurnRequired
			if session.ProjectID != "" {
				reason = chatapp.ErrProjectConversationTurnRequired
			}
			return fmt.Errorf("%w: %w", taskruncoord.ErrOriginNotFound, reason)
		}
	}
	return nil
}

func (h *Handler) chatApplication() *chatapp.Application {
	if h == nil {
		return chatapp.New(chatapp.Options{})
	}
	return chatapp.New(chatapp.Options{
		ProjectRoster: h.projectRuntime,
		Store:         h.agentChat,
		Presets:       h.agentProfiles,
		TeammateLookup: func(ctx context.Context, id string) (chatapp.TeammateContact, bool, error) {
			if h.projectRuntime == nil {
				return chatapp.TeammateContact{}, false, chatapp.ErrStoreNotConfigured
			}
			t, found, err := h.projectRuntime.GetTeammate(ctx, id)
			return chatapp.TeammateContact{Name: t.Name, AgentPresetID: t.AgentPresetID}, found, err
		},
		Messages:            h.agentChat,
		Attachments:         h.chatAttachments,
		TaskStore:           h.taskStore,
		Runner:              h.agentChatRunner,
		PrepareTimeout:      agentChatPrepareTimeout,
		ConfigOptionTimeout: agentChatConfigOptionTimeout,
	})
}

func (h *Handler) providerApplication() *providerapp.Application {
	if h == nil {
		return providerapp.New(providerapp.Options{})
	}
	return providerapp.New(providerapp.Options{
		ControlPlane: h.controlPlane,
		Runtime:      h.providerRuntime,
		Config:       h.config,
	})
}

func (h *Handler) projectApplication() *projectapp.Application {
	if h == nil {
		return projectapp.New(projectapp.Options{})
	}
	return projectapp.New(projectapp.Options{
		Projects:                     h.projects,
		Chats:                        h.agentChat,
		DeleteChat:                   h.deleteProjectChatSession,
		SweepOrphanedChatAttachments: h.chatApplication().SweepOrphanedAttachments,
		ProjectWork:                  h.projectWork,
		ProjectRuntime:               h.projectRuntime,
		ProjectSkills:                h.projectSkills,
		ProjectAssistantProposals:    h.projectAssistantProposals,
		Memory:                       h.memory,
		MemoryCandidates:             h.memoryCandidates,
	})
}

func (h *Handler) projectWorkApplication() *projectworkapp.Application {
	if h == nil {
		return projectworkapp.New(projectworkapp.Options{})
	}
	return projectworkapp.New(projectworkapp.Options{
		Store:               h.projectWork,
		TaskStore:           h.taskStore,
		Runner:              h.taskRunner,
		ChatStore:           h.agentChat,
		AgentRunner:         h.agentChatRunner,
		ProfileStore:        h.agentProfiles,
		MemoryStore:         h.memory,
		SkillStore:          h.projectSkills,
		RuntimeStore:        h.projectRuntime,
		PrepareTimeout:      agentChatPrepareTimeout,
		RuntimeDefaultModel: h.config.Router.DefaultModel,
		IDGenerator:         newOpaqueTaskResourceID,
	})
}

func (h *Handler) projectAssistantApplication() *projectassistantapp.Application {
	if h == nil {
		return projectassistantapp.New(projectassistantapp.Options{})
	}
	h.projectAssistantMu.Lock()
	defer h.projectAssistantMu.Unlock()
	if h.projectAssistant == nil {
		h.projectAssistant = projectassistantapp.New(projectassistantapp.Options{
			Projects:                 h.projects,
			ProjectAuthority:         h.projectAssistantProjectAuthorityForApplication(),
			Chats:                    h.agentChat,
			Work:                     h.projectAssistantWorkStoreForApplication(),
			WorkAuthority:            h.projectAssistantWorkAuthorityForApplication(),
			WorkApplication:          h.projectWorkApplication(),
			ProjectSkills:            h.projectSkills,
			Memory:                   h.memory,
			MemoryCandidates:         h.memoryCandidates,
			MemoryCandidateAuthority: h.projectAssistantMemoryCandidateAuthorityForApplication(),
			Proposals:                h.projectAssistantProposalStoreForApplication(),
			LLM:                      gatewayAgentLLMClient{service: h.service},
			IDGenerator:              newOpaqueTaskResourceID,
		})
	}
	return h.projectAssistant
}

func (h *Handler) pluginRegistryApplication() *pluginregistryapp.Application {
	if h == nil {
		return pluginregistryapp.New(pluginregistryapp.Options{})
	}
	return pluginregistryapp.New(pluginregistryapp.Options{Store: h.pluginRegistry})
}

func (h *Handler) modelApplication() *modelapp.Application {
	if h == nil {
		return modelapp.New(modelapp.Options{})
	}
	return modelapp.New(modelapp.Options{
		Service:              h.service,
		ToolProbeStore:       h.modelToolProbeStore,
		ToolProbeCoordinator: h.modelToolProbeCoordinator,
	})
}
