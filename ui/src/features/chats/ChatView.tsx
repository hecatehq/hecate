import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ProjectNavigationDestination } from "../../app/navigation";
import { useApprovals } from "../../app/state/approvals";
import { useChat } from "../../app/state/chat";
import { pendingChatAttachmentKind } from "../../app/state/_shared";
import { useProvidersAndModels } from "../../app/state/providersAndModels";
import { ConversationProjectScope, useProjects } from "../../app/state/projects";
import { useRuntime } from "../../app/state/runtime";
import { useSettings } from "../../app/state/settings";
import { useChatActions } from "../../app/state/coordinators/chat";
import { useAgentAdapterActions } from "../../app/state/coordinators/agentAdapters";
import {
  useChatTarget,
  useChatToolsEnabled,
  useNewChatAgentID,
  useRuntimeDerivedState,
} from "../../app/state/derived";
import {
  useWiredProviderActions,
  useWiredSettingsActions,
} from "../../app/state/coordinators/wired";
import {
  discoverLocalProviders,
  draftChatProjectAssistant,
  getPendingApprovals,
} from "../../lib/api";
import { writeProjectAssistantChatHandoff } from "../../lib/project-assistant-chat-handoff";
import { withConfiguredDefaultModels } from "../../app/runtimeConsoleChatHelpers";
import {
  modelSelectionImageInputCapability,
  modelSelectionHasNoToolCalling,
  modelSelectionSupportsTaskMode,
  normalizeImageInputCapability,
  resolveChatSetupRepairState,
  toolCallingSupportsTaskMode,
  type ChatSetupRepairState,
  type ImageInputCapability,
} from "../../lib/chat-setup-readiness";
import { describeGatewayError } from "../../lib/error-diagnostics";
import { resolveExternalAgentReadiness } from "../../lib/external-agent-readiness";
import { buildSelectedModelIssue } from "../../lib/provider-issues";
import {
  configuredProviderForKey,
  configuredProviderRouteKey,
  providerAliasesForKey,
  providerDisplayName,
  providerKeyMatches,
  runtimeProviderForKey,
} from "../../lib/provider-utils";
import {
  projectByID,
  projectDefaultChatWorkspaceMode,
  projectDefaultWorkspace,
} from "../../lib/project-workspace";
import { isRemoteRuntimeSession, localAppHostID } from "../../lib/runtime-utils";
import { isMobileTauriRuntime } from "../../lib/tauri";
import { chatTeammateLabeler } from "../../lib/teammate-labels";
import type { TeammateOutcomeTarget } from "../../types/teammate";
import { teammateMemoryRequest } from "../../lib/teammate-memory-request";
import { activeGoal } from "../../lib/project-chat-recipient";
import type { AgentAdapterRecord } from "../../types/agent-adapter";
import type {
  ChatConfigOptionRecord,
  ChatSessionRecord,
  ChatUsageRecord,
  ChatWorkspaceMode,
} from "../../types/chat";
import type { LocalProviderDiscoveryRecord } from "../../types/provider";
import { AgentApprovalAutoModeBanner, AgentApprovalsBanner } from "./AgentApprovalBanner";
import { AgentApprovalModal } from "./AgentApprovalModal";
import { AddProviderModal } from "../providers/AddProviderModal";
import { EntityDetailPane, MasterDetailWorkspace } from "../shared/EntityWorkspace";
import { Modal } from "../shared/ui";
import { useMediaQuery } from "../shared/useMediaQuery";
import { ChatComposer } from "./ChatComposer";
import { ChatEmptyState } from "./ChatEmptyState";
import { ChatHeader } from "./ChatHeader";
import { ChatRightPanel } from "./ChatRightPanel";
import { ChatSettingsPanel } from "./ChatSettingsPanel";
import { ConversationRoster, useChatTeammates } from "./useChatTeammates";
import { ChatSidebar, sidebarSessionAgentLabel, sidebarSessionBrand } from "./ChatSidebar";
import {
  ChatTranscript,
  buildTranscriptItems,
  projectVisibleMessage,
  type VisibleChatMessage,
} from "./ChatTranscript";
import { ChatWorkspaceChangesPanel } from "./ChatWorkspaceChangesPanel";
import type { WorkspaceReviewMarks } from "./workspaceReviewProgress";
import { externalAgentRequiresModelSelection, mergeAgentConfigOptions } from "./agentConfigOptions";
import { chatAgentOption } from "./ChatAgentControls";
import { toChatSegmentViewModel } from "./chatTurnViewModels";
import {
  HecateTaskApprovalsBanner,
  activeTaskBackedHecateSegment,
  pendingHecateTaskApprovals,
} from "./HecateTaskApprovalsBanner";

export type ChatFocusRequest = {
  chatID: string;
  messageID: string;
  nonce: number;
  goal?: { id: string; turnID: string };
  approval?: { id: string; adapterID: string };
};

type Props = {
  focusMessageID?: string | null;
  focusRequest?: ChatFocusRequest | null;
  onNavigate?: (
    workspace: "connections" | "tasks" | "overview" | "settings" | "projects",
    project?: ProjectNavigationDestination,
  ) => void;
  onOpenTask?: (taskID: string, runID?: string) => void;
  onOpenTrace?: (requestID: string) => void;
  onMessageFocusUnavailable?: (sessionID: string, messageID: string) => void;
  onFocusRequestHandled?: (nonce: number) => void;
  onSelectChat?: (sessionID: string, mode?: "push" | "replace") => void;
  onSelectChatIntent?: (sessionID: string) => void;
  workspaceDiscardPending?: boolean;
  onWorkspaceDiscardPendingChange?: (pending: boolean) => void;
};

const RIGHT_PANEL_WIDTH_KEY = "hecate.chat.rightPanelWidth";
const DEFAULT_RIGHT_PANEL_WIDTH = 380;
const CHAT_RIGHT_PANEL_ID = "chat-right-panel";
const WORKSPACE_DISCARD_PENDING_MESSAGE =
  "Wait for the workspace discard to finish before leaving this review or starting other workspace work.";
const PHONE_MASTER_DETAIL_QUERY =
  "(max-width: 720px), (max-width: 960px) and (max-height: 520px) and (hover: none) and (pointer: coarse)";

function chatAttachmentsDisabledReason({
  ownershipMutationInFlight,
  workspaceModePending,
  isExternalAgentChat,
  externalAgentReady,
  agentBusy,
  requiresImageInput,
  capability,
  model,
}: {
  ownershipMutationInFlight: boolean;
  workspaceModePending: boolean;
  isExternalAgentChat: boolean;
  externalAgentReady: boolean;
  agentBusy: boolean;
  requiresImageInput: boolean;
  capability: ImageInputCapability;
  model: string;
}): string {
  if (ownershipMutationInFlight) {
    return "Wait for the current chat ownership change to finish before attaching files.";
  }
  if (workspaceModePending) {
    return "Wait for Hecate to confirm workspace execution before attaching files.";
  }
  if (agentBusy) return "Wait for the current response; messages with files cannot be queued.";
  if (isExternalAgentChat) {
    return externalAgentReady ? "" : "Complete coding agent setup before attaching files.";
  }
  if (requiresImageInput) return chatImageInputDisabledReason(capability, model);
  return "";
}

function chatImageInputDisabledReason(capability: ImageInputCapability, model: string): string {
  if (capability === "none") return `${model || "This model"} does not support image input.`;
  if (capability !== "supported") {
    return `Image input has not been confirmed for ${model || "the selected model"}.`;
  }
  return "";
}

export function ChatView(props: Props) {
  const { activeChatSession, activeChatSessionID } = useChat().state;
  // An empty ID means No project. Only a confirmed conversation owns the
  // selection. Otherwise follow the current project while navigation settles.
  const projectID =
    activeChatSessionID && activeChatSession?.id === activeChatSessionID
      ? (activeChatSession.project_id?.trim() ?? "")
      : undefined;
  const roster = useChatTeammates(activeChatSession?.teammate ? projectID : undefined);
  return (
    <ConversationProjectScope projectID={projectID}>
      <ConversationRoster value={roster}>
        <ChatWorkspace {...props} />
      </ConversationRoster>
    </ConversationProjectScope>
  );
}

function ChatWorkspace({
  focusMessageID,
  focusRequest,
  onNavigate,
  onOpenTask,
  onOpenTrace,
  onMessageFocusUnavailable,
  onFocusRequestHandled,
  onSelectChat,
  onSelectChatIntent,
  workspaceDiscardPending: controlledWorkspaceDiscardPending,
  onWorkspaceDiscardPendingChange,
}: Props) {
  const runtime = useRuntime();
  const chat = useChat();
  const providersAndModels = useProvidersAndModels();
  const projects = useProjects();
  const approvals = useApprovals();
  const settings = useSettings();
  const chatTarget = useChatTarget();
  const hecateChatToolsEnabled = useChatToolsEnabled();
  const newChatAgentID = useNewChatAgentID();
  const derived = useRuntimeDerivedState();
  const phoneMasterDetailLayout = useMediaQuery(PHONE_MASTER_DETAIL_QUERY);
  const { actions: settingsActions } = useWiredSettingsActions();
  const chatActions = useChatActions({
    chatTarget,
    setNoticeMessage: settingsActions.setNoticeMessage,
  });
  const agentAdapterActions = useAgentAdapterActions({
    setNoticeMessage: settingsActions.setNoticeMessage,
  });
  const providerActions = useWiredProviderActions();
  const activeProjectWorkspace = projectDefaultWorkspace(projects.activeProject);
  const newProjectAgent =
    chatTarget === "external_agent" &&
    !chat.state.activeChatSessionID &&
    Boolean(projects.activeProjectID);
  const agentWorkspace = newProjectAgent
    ? activeProjectWorkspace
    : chat.state.agentWorkspace || activeProjectWorkspace;
  const isRemoteRuntime = isRemoteRuntimeSession(runtime.state.sessionInfo);
  const requiresTypedWorkspacePath = isRemoteRuntime || isMobileTauriRuntime();
  const runtimeLabel = runtime.state.sessionInfo?.runtime_host.label?.trim() || "selected runtime";
  const workspaceSuggestions = useMemo(() => {
    const suggestions: Array<{ label: string; path: string }> = [];
    const seen = new Set<string>();
    const add = (path: string | undefined, label: string) => {
      const normalized = path?.trim() ?? "";
      if (!normalized || seen.has(normalized)) return;
      seen.add(normalized);
      suggestions.push({ label, path: normalized });
    };

    add(activeProjectWorkspace, projects.activeProject?.name || "Selected project");
    for (const project of projects.state.projects) {
      if (!Array.isArray(project.roots)) continue;
      add(projectDefaultWorkspace(project), project.name || "Project folder");
    }
    add(chat.state.agentWorkspace, "Last used folder");
    for (const session of chat.state.chatSessions) {
      if ((session.workspace_mode ?? "in_place") !== "in_place") continue;
      add(session.workspace, session.title || "Recent chat folder");
    }
    return suggestions.slice(0, 8);
  }, [
    activeProjectWorkspace,
    chat.state.agentWorkspace,
    chat.state.chatSessions,
    projects.activeProject?.name,
    projects.state.projects,
  ]);
  // Compose the legacy `state` and `actions` lookalikes so the JSX
  // below stays close to the pre-migration shape. Each field is read
  // off the slice (or computed via a derived hook) the field used to
  // live on; coordinator actions stay on `chatActions` / `providerActions`
  // / `agentAdapterActions` so the call sites read the intent clearly.
  const state = {
    activeChatSession: chat.state.activeChatSession,
    activeChatSessionID: chat.state.activeChatSessionID,
    agentAdapterID: chat.state.agentAdapterID,
    agentConfigOptions: chat.state.agentConfigOptions,
    agentAdapters: providersAndModels.state.agentAdapters,
    agentAdapterApprovalMode: providersAndModels.state.agentAdapterApprovalMode,
    agentAdapterHealthByID: providersAndModels.state.agentAdapterHealthByID,
    agentAdapterHealthLoadingByID: providersAndModels.state.agentAdapterHealthLoadingByID,
    agentWorkspace,
    agentWorkspaceMode: chat.state.agentWorkspaceMode,
    workspaceModeMutationsBySessionID: chat.state.workspaceModeMutationsBySessionID,
    chatCancelling: chat.state.chatCancelling,
    chatError: chat.state.chatError,
    chatErrorCode: chat.state.chatErrorCode,
    chatErrorStatus: chat.state.chatErrorStatus,
    chatCreating: chat.state.chatCreating,
    chatTurnSessionID: chat.state.chatTurnSessionID,
    chatTurnActive: chat.state.chatTurnActive,
    chatLoading: chat.state.chatLoading,
    chatSessions: chat.state.chatSessions,
    savedComposerDraftsBySessionID: chat.state.savedComposerDraftsBySessionID,
    chatTarget,
    hecateRTKAvailable: runtime.state.hecateRTKAvailable,
    hecateRTKEnabled: runtime.state.hecateRTKEnabled,
    hecateRTKPath: runtime.state.hecateRTKPath,
    loading: runtime.state.loading,
    message: runtime.state.message,
    model: chat.state.model,
    newChatAgentID,
    pendingApprovalsBySessionID: approvals.state.pendingBySessionID,
    pendingToolCalls: chat.state.pendingToolCalls,
    providerFilter: chat.state.providerFilter,
    providerPresets: providersAndModels.state.providerPresets,
    providers: providersAndModels.state.providers,
    providerScopedModels: derived.providerScopedModels,
    queuedChatMessages: chat.state.queuedChatMessages,
    settingsConfig: settings.state.config,
    streamingContent: chat.state.streamingContent,
    systemPrompt: chat.state.systemPrompt,
  };
  const actions = {
    cancelAgentChat: chatActions.cancelAgentChat,
    chooseAgentWorkspace: chatActions.chooseAgentWorkspace,
    createChatSession: chatActions.createChatSession,
    copyCommand: runtime.actions.copyCommand,
    createProvider: providerActions.createProvider,
    getChatApproval: chatActions.getChatApproval,
    probeAgentAdapter: agentAdapterActions.probeAgentAdapter,
    resolveChatApproval: chatActions.resolveChatApproval,
    resolveTaskApproval: chatActions.resolveTaskApproval,
    restoreSavedComposerDraft: chatActions.restoreSavedComposerDraft,
    cancelChatApproval: chatActions.cancelChatApproval,
    selectChatSession: chatActions.selectChatSession,
    setAgentWorkspace: chatActions.updateAgentWorkspace,
    setChatConfigOption: chatActions.setChatConfigOption,
    setChatToolsEnabled: chatActions.setChatToolsEnabled,
    setHecateRTKEnabled: chatActions.setHecateRTKEnabled,
    setHecateWorkspaceMode: chatActions.setHecateWorkspaceMode,
    setModel: chatActions.selectChatModel,
    setProviderFilter: chatActions.selectProviderRoute,
    setSystemPrompt: chat.actions.setSystemPrompt,
  };
  const [sidebarOpen, setSidebarOpen] = useState(
    () => !phoneMasterDetailLayout || !state.activeChatSessionID,
  );
  // The phone drawer unmounts while reading. Retain navigation hints only
  // for this view, and re-check them against current membership on every use.
  const [sidebarSearch, setSidebarSearch] = useState({ projectID: "", query: "" });
  const [expandedRoster, setExpandedRoster] = useState<string>();
  const sidebarPosition = useRef({ projectID: "", top: 0 });
  const sidebarListRef = useCallback(
    (list: HTMLDivElement | null) => {
      if (!list) return;
      const projectID = projects.activeProjectID;
      const saved = sidebarPosition.current;
      list.scrollTop = saved.projectID === projectID ? saved.top : 0;
      return () => {
        sidebarPosition.current = { projectID, top: list.scrollTop };
      };
    },
    [projects.activeProjectID],
  );
  const [recentSessionIDs, setRecentSessionIDs] = useState<string[]>([]);
  const phoneAutoCollapsedSessionRef = useRef("");
  const setupHeading = useRef<HTMLHeadingElement>(null);
  const sidebarCloseButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarOpenButtonRef = useRef<HTMLButtonElement>(null);
  const draftNavigationButtonRef = useRef<HTMLButtonElement>(null);
  const draftNavigationFocusTransferRef = useRef(false);
  const sidebarReturnFocusRef = useRef<HTMLElement | null>(null);
  const sidebarFocusedAsReplacementRef = useRef(false);
  // Bind modal intent to the session that surfaced the approval. A later
  // navigation must never reinterpret an approval id against another chat.
  const [approvalModal, setApprovalModal] = useState<{
    sessionID: string;
    approvalID: string;
    adapterID?: string;
  } | null>(null);
  const inboxReview = useRef<AbortController | null>(null);
  const [workspaceEntryOpen, setWorkspaceEntryOpen] = useState(false);
  const [workspaceDialogOpen, setWorkspaceDialogOpen] = useState(false);
  const workspaceDialogOpenRef = useRef(false);
  const [chatSettingsOpen, setChatSettingsOpen] = useState(false);
  const [notebookGeneration, setNotebookGeneration] = useState(0);
  const [profileMemoryChange, setProfileMemoryChange] = useState<TeammateOutcomeTarget>();
  const [workspaceChangesOpen, setWorkspaceChangesOpen] = useState(false);
  const [localWorkspaceDiscardPending, setLocalWorkspaceDiscardPending] = useState(false);
  const workspaceDiscardPending = controlledWorkspaceDiscardPending ?? localWorkspaceDiscardPending;
  const rightPanelRef = useRef<HTMLElement>(null);
  const rightPanelReturnFocusRef = useRef<HTMLElement | null>(null);
  const rightPanelFocusedAsReplacementRef = useRef(false);
  const [workspaceRefreshSignal, setWorkspaceRefreshSignal] = useState(0);
  const [rightPanelWidth, setRightPanelWidth] = useState(() => readStoredRightPanelWidth());
  const [draftChatStarted, setDraftChatStarted] = useState(false);
  const [startingTeammate, setStartingTeammate] = useState(false);
  const [providerSetup, setProviderSetup] = useState<"cloud" | "local" | null>(null);
  const [workspacePathValue, setWorkspacePathValue] = useState("");
  const workspacePathInputRef = useRef<HTMLInputElement>(null);
  const [quickLocalProviders, setQuickLocalProviders] = useState<LocalProviderDiscoveryRecord[]>(
    [],
  );
  const [projectProposalDrafting, setProjectProposalDrafting] = useState(false);
  const [savedDraftRestoreAnnouncement, setSavedDraftRestoreAnnouncement] = useState<{
    id: number;
    text: string;
  } | null>(null);

  function updateRightPanelWidth(width: number) {
    setRightPanelWidth(width);
    rememberRightPanelWidth(width);
  }
  const [quickLocalLoading, setQuickLocalLoading] = useState(false);
  const [quickLocalError, setQuickLocalError] = useState("");
  const [quickAddingProviders, setQuickAddingProviders] = useState(false);
  const [taskApprovalBusyID, setTaskApprovalBusyID] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const goalDetailsRef = useRef<HTMLDetailsElement>(null);
  const focusComposerAfterNewChatRef = useRef(false);
  const focusAfterModelSetup = useRef(false);
  const createdChatNavigationPendingRef = useRef(false);
  const workspaceRefreshStateRef = useRef({ agentBusy: false, sessionID: "" });

  const activeSessionIsExternal = Boolean(
    state.activeChatSession?.agent_id && state.activeChatSession.agent_id !== "hecate",
  );
  const activeSessionIsHecate = Boolean(state.activeChatSession && !activeSessionIsExternal);
  const isHecateChat =
    activeSessionIsHecate || (!activeSessionIsExternal && state.chatTarget === "agent");
  const isAgentChat = isHecateChat || state.chatTarget === "external_agent";
  // "Hecate-agent chat" semantically means: the user wants the *next
  // turn* to run through the Hecate agent path with tools enabled.
  // Three orthogonal facts must all hold:
  //   1. The user isn't routing the turn to an external agent
  //      (`chatTarget === "agent"`) — even when the active session is
  //      Hecate-backed, switching the target to external_agent should
  //      flip downstream "agent instructions" copy back to the generic
  //      "instructions" label.
  //   2. The session is on a Hecate-shaped path overall (`isHecateChat`).
  //   3. The user has tools turned on for this session
  //      (`hecateChatToolsEnabled`).
  const newNative = isHecateChat && !state.activeChatSessionID && !state.activeChatSession;
  const needsRoster = newNative && Boolean(projects.activeProjectID);
  const isHecateAgentChat =
    isHecateChat && state.chatTarget === "agent" && (newNative || hecateChatToolsEnabled);
  const isExternalAgentChat =
    activeSessionIsExternal || (!activeSessionIsHecate && state.chatTarget === "external_agent");
  const isTeammate = Boolean(state.activeChatSession?.teammate);
  const isProjectTeammate = isTeammate && Boolean(state.activeChatSession?.project_id);
  const instructionsAvailable = isHecateChat && !isTeammate && !newNative;
  const activeSessionID = state.activeChatSessionID;
  const selectedChatCancelling =
    chat.state.chatCancelling && chat.state.chatCancellingSessionID === activeSessionID;
  const selectedChatReady = Boolean(
    activeSessionID && state.activeChatSession?.id === activeSessionID,
  );
  const selectedChatLoading = Boolean(activeSessionID && !selectedChatReady);
  const activeQueuedChatMessages = activeSessionID
    ? state.queuedChatMessages.filter((queued) => queued.session_id === activeSessionID)
    : [];
  const activeTitle = state.activeChatSession?.title;
  // Project + derive through useMemo so a streamed snapshot only rebuilds
  // these lists when the underlying messages/segments actually change.
  // projectVisibleMessage preserves per-message reference identity (keyed
  // on the reconciled record), so the memoized transcript rows downstream
  // skip re-rendering every row that did not change.
  const messages: VisibleChatMessage[] = useMemo(
    () =>
      (state.activeChatSession?.messages ?? []).map((m, index) => projectVisibleMessage(m, index)),
    [state.activeChatSession?.messages],
  );
  const pendingTaskApprovals = isHecateChat
    ? pendingHecateTaskApprovals(state.activeChatSession)
    : [];
  // Hide system messages and any assistant placeholder that is still
  // waiting for content — the streaming-content block below renders
  // the live text instead.
  const visibleMessages = useMemo(
    () =>
      messages.filter((m) => {
        if (m.role === "system") return false;
        if (m.role === "assistant" && m.content === null) return false;
        return true;
      }),
    [messages],
  );
  useEffect(() => {
    if (!focusMessageID || !selectedChatReady) return;
    if (visibleMessages.some((message) => message.id === focusMessageID)) return;
    onMessageFocusUnavailable?.(activeSessionID, focusMessageID);
  }, [
    activeSessionID,
    focusMessageID,
    onMessageFocusUnavailable,
    selectedChatReady,
    visibleMessages,
  ]);
  const messageHistory = useMemo(
    () =>
      visibleMessages
        .filter((m) => m.role === "user" && typeof m.content === "string" && m.content.trim())
        .map((m) => (m.content ?? "").trimEnd())
        .filter((text) => !isTeammate || !teammateMemoryRequest(text)),
    [visibleMessages, isTeammate],
  );
  const transcriptItems = useMemo(
    () => buildTranscriptItems(visibleMessages, state.activeChatSession?.segments, isHecateChat),
    [visibleMessages, state.activeChatSession?.segments, isHecateChat],
  );
  // Session preparation and live turns have independent ownership and may
  // overlap. Project transcript/Stop/queue state only for the selected turn;
  // chatCreating independently guards Send and New chat.
  const unknownTurnOwnsDetachedComposer = Boolean(
    state.chatTurnActive && !state.chatTurnSessionID && !activeSessionID,
  );
  const selectedTurnLoading = Boolean(
    state.chatTurnActive &&
    ((state.chatTurnSessionID && state.chatTurnSessionID === activeSessionID) ||
      unknownTurnOwnsDetachedComposer),
  );
  const streaming =
    state.chatLoading && (selectedTurnLoading || (!state.chatTurnActive && !state.chatCreating));
  const anotherChatTurnActive = Boolean(
    state.chatLoading &&
    state.chatTurnActive &&
    !selectedTurnLoading &&
    !unknownTurnOwnsDetachedComposer,
  );
  const chatDiagnostic = describeGatewayError(
    state.chatErrorCode,
    state.chatErrorStatus ?? undefined,
  );
  const activeAgentAdapterID =
    state.activeChatSession?.agent_id && state.activeChatSession.agent_id !== "hecate"
      ? state.activeChatSession.agent_id
      : state.agentAdapterID;
  const selectedAgent = state.agentAdapters.find((adapter) => adapter.id === activeAgentAdapterID);
  const unregisteredAgentSession = activeSessionIsExternal && !selectedAgent;
  const externalAgentConfigOptions: ChatConfigOptionRecord[] =
    isExternalAgentChat && selectedAgent
      ? mergeAgentConfigOptions(
          selectedAgent.config_options ?? [],
          state.activeChatSession
            ? (state.activeChatSession.config_options ?? [])
            : state.agentConfigOptions,
        )
      : [];
  const externalAgentHasConfigControls = externalAgentConfigOptions.length > 0;
  const selectedAgentHealth = activeAgentAdapterID
    ? (state.agentAdapterHealthByID.get(activeAgentAdapterID) ?? null)
    : null;

  const selectedAgentReadiness = resolveExternalAgentReadiness(selectedAgent, selectedAgentHealth);
  const externalAgentLaunchBlocked = selectedAgentReadiness.launchBlocked;
  const availableAgents = state.agentAdapters.filter((adapter) => adapter.available);
  const configuredProviders = state.settingsConfig?.providers ?? [];
  const providerConfigLoaded = state.settingsConfig !== null;
  const selectableModels = (() => {
    // Scope the model list to providers the operator has explicitly
    // configured. The /v1/models endpoint may return models from
    // env-driven providers too, but those aren't routable from Teammates
    // unless the settings store knows about them.
    if (!providerConfigLoaded) return state.providerScopedModels;
    if (configuredProviders.length === 0) return [];
    const ids = new Set(
      configuredProviders.flatMap((entry) => [
        ...providerAliasesForKey(entry.id, configuredProviders),
      ]),
    );
    const filteredModels = state.providerScopedModels.filter((m) => {
      const provider = m.metadata?.provider;
      return !provider || providerKeyMatches(provider, ids);
    });
    return withConfiguredDefaultModels(
      filteredModels,
      state.providerFilter,
      configuredProviders,
      state.providerPresets,
    );
  })();
  const modelRouteUnavailable = providerConfigLoaded && selectableModels.length === 0;
  const hasConfiguredProviders = configuredProviders.length > 0;
  const selectedConfiguredProvider =
    state.providerFilter === "auto"
      ? configuredProviders.length === 1
        ? configuredProviders[0]
        : undefined
      : configuredProviderForKey(state.providerFilter, configuredProviders);
  const selectedRuntimeProvider =
    state.providerFilter === "auto"
      ? state.providers.length === 1
        ? state.providers[0]
        : undefined
      : runtimeProviderForKey(state.providerFilter, state.providers, configuredProviders);
  const selectedProviderRouteKey =
    state.providerFilter === "auto"
      ? "auto"
      : selectedConfiguredProvider
        ? configuredProviderRouteKey(selectedConfiguredProvider)
        : state.providerFilter;
  const selectedProviderName =
    state.providerFilter === "auto"
      ? "Select provider"
      : providerDisplayName(
          selectedProviderRouteKey,
          configuredProviders,
          state.providerPresets,
          state.providers,
        );
  const hecateProviderOptions = (() => {
    // Source the picker from the operator's configured providers
    // (the CP store), not the runtime status list. Health is not
    // a filter — a temporarily-down provider is still a valid
    // selection.
    const configured = state.settingsConfig?.providers ?? [];
    const source =
      configured.length > 0
        ? configured.map((c) => ({
            id: configuredProviderRouteKey(c),
            name: c.name,
            kind: c.kind,
          }))
        : state.providers
            .filter((p) => p.name)
            .map((p) => ({
              id: p.name,
              name: p.name,
              kind: state.providerPresets.find((pr) => pr.id === p.name)?.kind,
            }));

    return source.map((p) => {
      const cfg = configuredProviderForKey(p.id, configured);
      // Cloud-with-no-credentials is the only "disabled"
      // reason left now that the toggle is gone — we surface it as a
      // tooltip + key icon rather than hiding the row, so the operator
      // sees why the provider isn't usable and where to fix it.
      const cloudUnconfigured = !!cfg && cfg.kind === "cloud" && !cfg.credential_configured;
      return {
        id: p.id,
        brand: cfg?.preset_id,
        name: providerDisplayName(p.id, configured, state.providerPresets, state.providers),
        healthy: true,
        kind: p.kind,
        configured: cfg ? cfg.credential_configured : undefined,
        disabledReason: cloudUnconfigured
          ? `Add an API key for ${providerDisplayName(p.id, configured, state.providerPresets, state.providers)} in Connections`
          : undefined,
      };
    });
  })();
  const hecateDisabledProviderReasons = (() => {
    const out = new Map<string, string>();
    for (const cfg of state.settingsConfig?.providers ?? []) {
      if (cfg.kind === "cloud" && !cfg.credential_configured) {
        const routeKey = configuredProviderRouteKey(cfg);
        out.set(
          routeKey,
          `Add an API key for ${providerDisplayName(routeKey, configuredProviders, state.providerPresets, state.providers)} in Connections`,
        );
      }
    }
    return out;
  })();
  const agentRouteUnavailable = !state.agentAdapters.some(
    (adapter) => adapter.available || adapter.remote_credential_ok === false,
  );
  const selectedAgentUnavailable =
    isExternalAgentChat &&
    Boolean(selectedAgent) &&
    !selectedAgent?.available &&
    selectedAgent?.remote_credential_ok !== false;
  const personalSetup =
    newNative && !needsRoster && !state.loading && modelRouteUnavailable && !hasConfiguredProviders;
  const needsFirstConnection =
    isHecateChat &&
    !state.loading &&
    !hasConfiguredProviders &&
    modelRouteUnavailable &&
    agentRouteUnavailable;
  const activeHecateAgentSegment = activeTaskBackedHecateSegment(state.activeChatSession);
  const hecateAgentBusy =
    isHecateChat &&
    (Boolean(activeHecateAgentSegment) || activeGoal(state.activeChatSession?.goal));
  const externalAgentBusy =
    isExternalAgentChat && agentSessionHasActiveWork(state.activeChatSession);
  const activeHecateTaskID = activeHecateAgentSegment?.task_id || "";
  const activeHecateRunID = activeHecateAgentSegment?.latest_run_id || "";
  const hecateAgentModelLocked = hecateAgentBusy;
  // A saved transcript can arrive before the first catalog. A missing model
  // during that interval is not evidence that the connection needs repair.
  const loadingTeammateModel =
    selectedChatReady &&
    isTeammate &&
    isHecateChat &&
    !hecateAgentModelLocked &&
    providersAndModels.state.modelCatalogLoading &&
    providersAndModels.state.models.length === 0;
  const hecateChatProviderValue = hecateAgentModelLocked
    ? activeHecateAgentSegment?.provider || state.activeChatSession?.provider || "auto"
    : selectedProviderRouteKey;
  const hecateChatModelValue = hecateAgentModelLocked
    ? activeHecateAgentSegment?.model || state.activeChatSession?.model || ""
    : state.model;
  const activeHeaderBrand = isAgentChat
    ? state.activeChatSession
      ? sidebarSessionBrand(state.activeChatSession)
      : newChatAgentID
    : selectedConfiguredProvider
      ? selectedConfiguredProvider.preset_id ||
        configuredProviderRouteKey(selectedConfiguredProvider)
      : selectedRuntimeProvider?.name || state.providerFilter;
  const activeTeammate = state.activeChatSession?.teammate;
  const labelTeammate = useMemo(
    () => chatTeammateLabeler(state.chatSessions, activeTeammate),
    [state.chatSessions, activeTeammate],
  );
  const activeHeaderFallback = isAgentChat
    ? state.activeChatSession
      ? sidebarSessionAgentLabel(state.activeChatSession, state.agentAdapters, labelTeammate)
      : chatAgentOption(newChatAgentID, state.agentAdapters).label
    : selectedProviderName;
  const latestChatUsage = isAgentChat ? findLatestAgentUsage(state.activeChatSession) : null;
  const pendingAttachments = chat.state.pendingChatAttachments;
  const pendingAttachmentsRequireImageInput = pendingAttachments.some(
    (attachment) => pendingChatAttachmentKind(attachment) === "image",
  );
  const selectedModelIssue =
    isHecateChat &&
    !loadingTeammateModel &&
    !hecateAgentModelLocked &&
    providerConfigLoaded &&
    state.model &&
    selectableModels.length > 0
      ? buildSelectedModelIssue({
          model: state.model,
          providerFilter: state.providerFilter,
          selectableModels,
          visibleModels: derived.visibleModels,
          runtimeProviders: state.providers,
          needsImage: pendingAttachmentsRequireImageInput,
          configuredProvider: selectedConfiguredProvider,
          configuredProviders,
          runtimeProvider: selectedRuntimeProvider,
        })
      : null;
  const modelSelection = {
    models: selectableModels,
    providerFilter: state.providerFilter,
    model: state.model,
    configuredProviders,
  };
  const hecateAgentToolsDisabledForModel = hecateAgentModelLocked
    ? !toolCallingSupportsTaskMode(state.activeChatSession?.capabilities?.tool_calling)
    : newNative || isTeammate
      ? !modelSelectionSupportsTaskMode({
          ...modelSelection,
          // A picker filter cannot narrow the runtime's Auto route candidates.
          models: providersAndModels.state.models,
        })
      : modelSelectionHasNoToolCalling(modelSelection);
  const hecateTaskToolsAvailable = isHecateAgentChat && !hecateAgentToolsDisabledForModel;
  // Until the first Task is linked this path names the source, not a managed
  // checkout. Never offer the source for review, discard, or Open in editor.
  const activeWorkspacePath =
    isProjectTeammate && !state.activeChatSession?.task_id
      ? ""
      : state.activeChatSession?.workspace || (isTeammate ? "" : state.agentWorkspace);
  // Switching project scopes resets the new-session folder. An existing
  // external session still sends from its own workspace.
  const workspaceForTurn =
    isExternalAgentChat && selectedChatReady ? activeWorkspacePath : state.agentWorkspace;
  // Keep marks when closing the inspector, but never carry them into another chat.
  const workspaceReviewMarks = useRef<WorkspaceReviewMarks>(new Map());
  useLayoutEffect(() => {
    workspaceReviewMarks.current = new Map();
  }, [activeSessionID, activeWorkspacePath]);
  const activeSessionProjectID = state.activeChatSession?.project_id?.trim() ?? "";
  const activeSessionProject = projectByID(projects.state.projects, activeSessionProjectID);
  const linkedProjectName = activeSessionProject?.name?.trim() || activeSessionProjectID;
  const persistedWorkspaceMode: ChatWorkspaceMode = state.activeChatSession
    ? (state.activeChatSession.workspace_mode ?? "in_place")
    : activeSessionProjectID
      ? projectDefaultChatWorkspaceMode(activeSessionProject)
      : state.agentWorkspaceMode;
  const workspaceModeMutation = state.activeChatSession?.id
    ? (state.workspaceModeMutationsBySessionID.get(state.activeChatSession.id) ?? null)
    : null;
  const workspaceMode: ChatWorkspaceMode =
    workspaceModeMutation?.requestedMode ?? persistedWorkspaceMode;
  const workspaceModePending = Boolean(workspaceModeMutation);
  const workspaceModeLocked = Boolean(state.activeChatSession?.task_id);
  const workspaceModeStartedFromProject = Boolean(
    state.activeChatSession && activeSessionProjectID && !state.activeChatSession.task_id,
  );
  const workspaceChangesPanelOpen =
    selectedChatReady && isAgentChat && workspaceChangesOpen && Boolean(activeWorkspacePath.trim());
  const chatSettingsPanelOpen = selectedChatReady && isAgentChat && chatSettingsOpen;
  const rightPanelOpen = chatSettingsPanelOpen || workspaceChangesPanelOpen;
  const rightPanelLabel = chatSettingsPanelOpen ? "Chat settings panel" : "Workspace changes panel";
  const chatSetupRepairTarget = state.chatTarget;
  const hecateChatModelReady =
    isHecateAgentChat && hecateAgentModelLocked
      ? Boolean(hecateChatModelValue)
      : !loadingTeammateModel &&
        Boolean(state.model) &&
        !modelRouteUnavailable &&
        !selectedModelIssue;
  const workspaceRequired =
    isExternalAgentChat || (hecateTaskToolsAvailable && !isTeammate && !newNative);
  const activeHeaderSubline = buildActiveChatHeaderSubline({
    linkedProjectName,
    teammateLabel: activeHeaderFallback,
    isAgentChat,
    isExternalAgentChat,
    isHecateAgentChat,
    hecateTaskToolsAvailable,
    loadingTeammateModel,
    activeSession: state.activeChatSession,
    selectedAgent,
    newChatAgentID,
    adapters: state.agentAdapters,
  });
  const chatSetupRepair = resolveChatSetupRepairState({
    target: chatSetupRepairTarget,
    workspaceRequired,
    teammateToolsUnavailable:
      (isTeammate || newNative) && !hecateAgentModelLocked && hecateAgentToolsDisabledForModel,
    providerFilter: state.providerFilter,
    hasConfiguredProviders,
    modelRouteUnavailable,
    selectedModelIssue,
    workspace: workspaceForTurn,
    selectedAgentID: selectedAgent?.id,
    selectedAgentName: unregisteredAgentSession ? activeHeaderFallback : selectedAgent?.name,
    selectedAgentAvailable: Boolean(selectedAgent?.available),
    anyAgentAvailable: availableAgents.length > 0,
    externalAgentSetupRequired: externalAgentLaunchBlocked,
    selectedAgentReadiness,
    newAgentProject: newProjectAgent ? projects.activeProject : undefined,
  });
  const externalAgentModelRequired = externalAgentRequiresModelSelection(
    externalAgentConfigOptions,
  );
  const draftHecateReadyForComposer =
    isHecateChat &&
    !needsRoster &&
    (draftChatStarted || newNative) &&
    !selectedChatReady &&
    hecateChatModelReady &&
    !selectedModelIssue;
  // The first coding agent draft has no model connection or session. A folder
  // enables composing, but only Send or New conversation starts the agent.
  const agentSetup =
    isExternalAgentChat &&
    !activeSessionID &&
    !state.activeChatSession &&
    !projects.activeProjectID &&
    !hasConfiguredProviders &&
    !state.loading &&
    Boolean(selectedAgent?.available) &&
    !externalAgentLaunchBlocked;
  const draftExternalAgentReadyForComposer =
    isExternalAgentChat &&
    (agentSetup ||
      draftChatStarted ||
      (!activeSessionID &&
        (state.chatCreating || Boolean(state.message) || pendingAttachments.length > 0))) &&
    !selectedChatReady &&
    Boolean(selectedAgent?.available) &&
    !externalAgentLaunchBlocked &&
    Boolean(state.agentWorkspace.trim());
  const composerVisible =
    isAgentChat &&
    (selectedChatReady || draftHecateReadyForComposer || draftExternalAgentReadyForComposer);
  const hecateHasMessageControls =
    isHecateChat &&
    (hecateAgentModelLocked || hasConfiguredProviders || selectableModels.length > 0);
  const externalMessageControlsVisible =
    isExternalAgentChat &&
    externalAgentHasConfigControls &&
    (selectedChatReady || draftExternalAgentReadyForComposer);
  // An old selection may still exist in the runtime catalog but have no
  // matching saved connection. Keep a way to choose the configured one.
  const canChangeProvider =
    configuredProviders.length > 1 || (hasConfiguredProviders && !selectedConfiguredProvider);
  const messageControlsVisible =
    externalMessageControlsVisible ||
    ((selectedChatReady ||
      draftHecateReadyForComposer ||
      (newNative && !needsRoster && (selectableModels.length > 0 || canChangeProvider))) &&
      hecateHasMessageControls);
  // Until the server confirms the teammate, there is no safe owner for a draft.
  const confirmingTeammate = startingTeammate && state.chatCreating && !activeSessionID;
  const composerShellVisible =
    !selectedChatLoading &&
    (selectedChatReady ||
      ((messageControlsVisible || draftExternalAgentReadyForComposer) && !confirmingTeammate));
  // Setup and repair live in the same detail pane as the composer. On phones
  // keep it reachable while a newly added provider is still waiting for models.
  const draftDetailAvailable =
    composerShellVisible || agentSetup || (newNative && !needsRoster && modelRouteUnavailable);
  const personalWelcome =
    newNative &&
    composerVisible &&
    composerShellVisible &&
    !chatSetupRepair &&
    !streaming &&
    !state.pendingToolCalls.length &&
    !visibleMessages.length &&
    !state.chatError;
  const showInitialSetup =
    (newNative || agentSetup) &&
    !needsRoster &&
    !state.loading &&
    draftDetailAvailable &&
    state.chatSessions.length === 0;
  const composerRepair =
    !loadingTeammateModel &&
    composerVisible &&
    !emptyStateAlreadyShowsRepair(chatSetupRepair, visibleMessages.length)
      ? composerVisibleRepair(
          chatSetupRepair,
          isTeammate && isHecateChat && !hecateAgentModelLocked,
        )
      : null;
  const emptyStateExplainsModelRoute =
    visibleMessages.length === 0 &&
    (emptyStateAlreadyShowsModelRepair(chatSetupRepair, visibleMessages.length) ||
      (state.chatErrorCode === "model_not_configured" && modelRouteUnavailable));
  const emptyStateExplainsSetupRepair =
    emptyStateAlreadyShowsRepair(chatSetupRepair, visibleMessages.length) &&
    (state.chatErrorCode === "chat.workspace_required" ||
      state.chatErrorCode === "chat.model_required");
  const suppressComposerChatError =
    (state.chatErrorCode === "model_not_configured" ||
      emptyStateExplainsSetupRepair ||
      (state.chatErrorCode === "chat.model_required" &&
        (emptyStateExplainsModelRoute || externalAgentModelRequired))) &&
    !streaming &&
    state.pendingToolCalls.length === 0 &&
    (emptyStateExplainsModelRoute || emptyStateExplainsSetupRepair || externalAgentModelRequired);
  const agentBusy = isAgentChat && (streaming || hecateAgentBusy || externalAgentBusy);
  const workspaceRevertBusy =
    isAgentChat &&
    (agentBusy ||
      agentSessionHasActiveWork(state.activeChatSession) ||
      activeQueuedChatMessages.length > 0);
  const attachmentTurnInFlight = chat.state.chatAttachmentTurnDraftCount > 0;
  const selectedCancellingTurnKind = selectedChatCancelling
    ? chat.state.chatCancellingTurnKind
    : "";
  const activeTurnKind = selectedCancellingTurnKind
    ? selectedCancellingTurnKind
    : state.chatTurnActive && selectedTurnLoading && chat.state.chatTurnKind
      ? chat.state.chatTurnKind
      : isExternalAgentChat
        ? "external_agent"
        : hecateAgentBusy || hecateTaskToolsAvailable
          ? "hecate_task"
          : "direct_model";
  const activeTurnCancellationAvailable = selectedTurnLoading
    ? chat.state.chatTurnCancellationAvailable
    : state.chatTurnActive
      ? selectedChatReady && activeGoal(state.activeChatSession?.goal)
      : agentBusy;
  const chatCreationPending = state.chatCreating;
  const canChangeSetup =
    !state.message &&
    !pendingAttachments.length &&
    !attachmentTurnInFlight &&
    !state.chatCreating &&
    !chat.state.chatOwnershipMutationInFlight &&
    !workspaceDiscardPending &&
    !workspaceDialogOpen &&
    !workspaceEntryOpen;
  const implicitSessionAllocation = state.chatCreating && unknownTurnOwnsDetachedComposer;
  const detachedCreationPending = state.chatCreating && !activeSessionID;
  const savedComposerDrafts = activeSessionID
    ? state.savedComposerDraftsBySessionID.get(activeSessionID)
    : undefined;
  const savedComposerDraftCount = savedComposerDrafts?.length ?? 0;
  const restoreBlockedReason =
    typeof savedComposerDrafts?.[0] !== "object"
      ? ""
      : attachmentTurnInFlight
        ? "Wait for the attachment response before restoring this message."
        : pendingAttachments.length > 0
          ? "Remove attached files before restoring this message."
          : "";
  const queueingMessage =
    !attachmentTurnInFlight &&
    (agentBusy || anotherChatTurnActive) &&
    Boolean(activeSessionID) &&
    Boolean(state.message.trim());
  const catalogImageInputCapability = modelSelectionImageInputCapability({
    models: selectableModels,
    providerFilter: state.providerFilter,
    model: hecateChatModelValue,
    configuredProviders,
  });
  const activeSessionMatchesSelectedImageRoute =
    state.providerFilter !== "auto" &&
    state.activeChatSession?.model === hecateChatModelValue &&
    Boolean(state.activeChatSession.provider) &&
    (selectedConfiguredProvider
      ? configuredProviderForKey(state.activeChatSession.provider, configuredProviders) ===
        selectedConfiguredProvider
      : providerKeyMatches(state.activeChatSession.provider, [state.providerFilter]));
  const selectedImageInputCapability =
    catalogImageInputCapability !== "unknown"
      ? catalogImageInputCapability
      : activeSessionMatchesSelectedImageRoute
        ? normalizeImageInputCapability(state.activeChatSession?.capabilities?.image_input)
        : "unknown";
  const attachmentAcceptance = isExternalAgentChat ? "files" : "native";
  const attachmentSelectionScopeKey = JSON.stringify([
    projects.activeProject?.id ?? "",
    activeWorkspacePath,
    state.agentWorkspaceMode,
    chat.state.agentWorkspaceBranch,
    state.activeChatSession?.project_id ?? "",
  ]);
  const externalAgentAttachmentsReady =
    isExternalAgentChat &&
    (selectedChatReady || draftExternalAgentReadyForComposer) &&
    Boolean(selectedAgent?.available) &&
    !externalAgentLaunchBlocked &&
    !externalAgentModelRequired &&
    Boolean(activeWorkspacePath.trim());
  const attachmentModeAllowed = isExternalAgentChat
    ? externalAgentAttachmentsReady
    : isHecateChat && state.chatTarget === "agent";
  const imageAttachmentsEnabled =
    isExternalAgentChat || selectedImageInputCapability === "supported";
  const selectedModeAcceptsAttachments =
    isExternalAgentChat || !pendingAttachmentsRequireImageInput || imageAttachmentsEnabled;
  const attachmentsEnabled =
    attachmentModeAllowed &&
    selectedModeAcceptsAttachments &&
    !agentBusy &&
    !anotherChatTurnActive &&
    !chatCreationPending &&
    !workspaceModePending &&
    !workspaceDiscardPending &&
    !chat.state.chatOwnershipMutationInFlight;
  const attachmentsDisabledReason = workspaceDiscardPending
    ? "Wait for the workspace discard to finish before attaching files."
    : chatAttachmentsDisabledReason({
        ownershipMutationInFlight: chat.state.chatOwnershipMutationInFlight,
        workspaceModePending,
        isExternalAgentChat,
        externalAgentReady: externalAgentAttachmentsReady,
        agentBusy: agentBusy || anotherChatTurnActive || chatCreationPending,
        requiresImageInput: pendingAttachmentsRequireImageInput,
        capability: selectedImageInputCapability,
        model: hecateChatModelValue,
      });
  const imageAttachmentsDisabledReason = isExternalAgentChat
    ? ""
    : chatImageInputDisabledReason(selectedImageInputCapability, hecateChatModelValue);
  const messageSendBlocked =
    !agentBusy &&
    ((isHecateChat &&
      (!hecateChatModelReady || chatSetupRepair?.kind === "teammate_tools_unavailable")) ||
      (isExternalAgentChat && externalAgentModelRequired));

  function handleHecateModelChange(model: string) {
    if (blockForWorkspaceDiscard()) return;
    actions.setModel(model);
  }

  function handleSuggestedRoute() {
    const route = selectedModelIssue?.suggestion;
    if (!route || blockForWorkspaceDiscard()) return;
    actions.setProviderFilter(route.provider);
    actions.setModel(route.model);
  }

  const sendDisabled =
    needsRoster ||
    (!state.message.trim() && pendingAttachments.length === 0) ||
    state.chatCancelling ||
    workspaceModePending ||
    workspaceDiscardPending ||
    attachmentTurnInFlight ||
    (pendingAttachments.length > 0 && !attachmentsEnabled) ||
    (chatCreationPending && !queueingMessage) ||
    (anotherChatTurnActive && !activeSessionID) ||
    messageSendBlocked ||
    (!agentBusy && streaming) ||
    (!isAgentChat && modelRouteUnavailable) ||
    // A saved busy status cannot authorize a follow-up for an unregistered agent.
    (isExternalAgentChat &&
      (!selectedAgent ||
        (!agentBusy && (!workspaceForTurn.trim() || externalAgentLaunchBlocked)))) ||
    (!agentBusy &&
      isHecateAgentChat &&
      (!hecateChatModelReady || (workspaceRequired && !state.agentWorkspace.trim())));
  const projectProposalAvailable =
    selectedChatReady &&
    isHecateChat &&
    !agentBusy &&
    !workspaceDiscardPending &&
    !projectNavigationBlockReason() &&
    Boolean(activeSessionProjectID) &&
    Boolean(onNavigate);
  const composerWorkspaceChangesAvailable =
    selectedChatReady && isAgentChat && Boolean(activeWorkspacePath.trim());

  function showSetupChoices() {
    if (phoneMasterDetailLayout) {
      sidebarReturnFocusRef.current = setupHeading.current;
      closeChatSidebar(true);
    } else {
      setupHeading.current?.focus();
    }
  }

  function addPersonalProvider(kind: "cloud" | "local") {
    if (blockForWorkspaceDiscard() || quickAddingProviders) return;
    if (phoneMasterDetailLayout) closeChatSidebar(false);
    setProviderSetup(kind);
  }

  function openAgentSetup(adapterID = activeAgentAdapterID) {
    if (blockForWorkspaceDiscard()) return;
    try {
      if (adapterID) {
        // The adapter row always exists, including executable approval and
        // changed-identity states where no auth-specific setup card renders.
        sessionStorage.setItem("hecate.connectionsFocus", `external-agents-adapter-${adapterID}`);
      }
    } catch {
      // sessionStorage unavailable — navigation still
      // works, just no auto-scroll to the adapter review row.
    }
    onNavigate?.("connections");
  }

  function projectNavigationBlockReason(): string {
    if (workspaceDiscardPending) return WORKSPACE_DISCARD_PENDING_MESSAGE;
    if (
      chat.actions.hasPendingChatAttachments() ||
      chat.actions.hasChatAttachmentTurn() ||
      chat.actions.isChatOwnershipMutationInFlight()
    ) {
      return chat.actions.chatOwnershipMutationBlockReason();
    }
    return "";
  }

  function canOpenProject() {
    const reason = projectNavigationBlockReason();
    if (!reason) return true;
    settingsActions.setNoticeMessage("error", reason);
    return false;
  }

  function openProject(projectID: string) {
    const id = projectID.trim();
    if (!id || !canOpenProject()) return false;
    void projects.actions.selectProject(id);
    onNavigate?.("projects");
    return true;
  }

  function restoreSavedDraft() {
    if (!activeSessionID) return;
    const preservesCurrentDraft = Boolean(state.message.trim());
    if (!actions.restoreSavedComposerDraft(activeSessionID)) return;
    setSavedDraftRestoreAnnouncement((current) => ({
      id: (current?.id ?? 0) + 1,
      text: preservesCurrentDraft
        ? "Saved message restored. Your previous draft is still saved."
        : "Saved message restored.",
    }));
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  }

  function openLinkedProject() {
    openProject(activeSessionProjectID);
  }

  async function draftProjectProposalFromChat(explicitRequest?: string) {
    const sessionID = activeSessionID.trim();
    const projectID = activeSessionProjectID.trim();
    const request = (explicitRequest ?? state.message).trim();
    if (!sessionID || !projectID || !request || projectProposalDrafting) return;
    if (!canOpenProject()) return;
    const intent = chat.actions.currentChatSessionIntent();
    const { revision } = runtime.actions.getMessageSnapshot();
    setProjectProposalDrafting(true);
    try {
      const payload = await draftChatProjectAssistant(sessionID, {
        request,
      });
      // A newer draft owns the composer and navigation, even if its text matches.
      if (
        !chat.actions.isCurrentChatSessionIntent(intent) ||
        runtime.actions.getMessageSnapshot().revision !== revision ||
        !canOpenProject()
      )
        return;
      const handoffWritten = writeProjectAssistantChatHandoff({
        project_id: projectID,
        proposal: payload.data,
        request,
        source_session_id: sessionID,
        created_at: new Date().toISOString(),
      });
      if (!handoffWritten) {
        settingsActions.setNoticeMessage(
          "error",
          "Failed to hand off the proposal to Projects. Try drafting again.",
        );
        return;
      }
      if (!openProject(projectID)) return;
      runtime.actions.setMessage("");
      settingsActions.setNoticeMessage(
        "success",
        "Project Assistant proposal drafted. Review it in Projects.",
      );
    } catch (error) {
      settingsActions.setNoticeMessage(
        "error",
        error instanceof Error ? error.message : "Failed to draft Project Assistant proposal.",
      );
    } finally {
      setProjectProposalDrafting(false);
    }
  }

  useEffect(() => {
    if (!selectedChatReady) return;
    if (createdChatNavigationPendingRef.current) {
      createdChatNavigationPendingRef.current = false;
      onSelectChat?.(activeSessionID, "replace");
    }
    setDraftChatStarted(false);
  }, [activeSessionID, onSelectChat, selectedChatReady]);

  useEffect(() => {
    if (!phoneMasterDetailLayout) {
      phoneAutoCollapsedSessionRef.current = "";
      setSidebarOpen(true);
      return;
    }
    if (selectedChatReady) {
      if (phoneAutoCollapsedSessionRef.current === activeSessionID) return;
      phoneAutoCollapsedSessionRef.current = activeSessionID;
      sidebarReturnFocusRef.current = null;
      setSidebarOpen(false);
      return;
    }
    phoneAutoCollapsedSessionRef.current = "";
    if (showInitialSetup) setSidebarOpen(false);
    else if (!draftDetailAvailable) setSidebarOpen(true);
  }, [
    activeSessionID,
    draftDetailAvailable,
    phoneMasterDetailLayout,
    selectedChatReady,
    showInitialSetup,
  ]);

  useLayoutEffect(() => {
    if (
      phoneMasterDetailLayout &&
      sidebarOpen &&
      sidebarReturnFocusRef.current &&
      sidebarCloseButtonRef.current
    ) {
      sidebarFocusedAsReplacementRef.current = true;
      sidebarCloseButtonRef.current.focus();
      return;
    }
    if (sidebarOpen || !sidebarFocusedAsReplacementRef.current) return;
    sidebarFocusedAsReplacementRef.current = false;
    const target = sidebarReturnFocusRef.current;
    sidebarReturnFocusRef.current = null;
    if (target?.isConnected) {
      target.focus();
      return;
    }
    (draftNavigationButtonRef.current ?? sidebarOpenButtonRef.current)?.focus();
  }, [phoneMasterDetailLayout, sidebarOpen]);

  useLayoutEffect(() => {
    if (
      !phoneMasterDetailLayout ||
      sidebarOpen ||
      !selectedChatReady ||
      !draftNavigationFocusTransferRef.current
    ) {
      return;
    }
    draftNavigationFocusTransferRef.current = false;
    sidebarOpenButtonRef.current?.focus();
  }, [phoneMasterDetailLayout, selectedChatReady, sidebarOpen]);

  useLayoutEffect(() => {
    if (!phoneMasterDetailLayout || sidebarOpen || !composerShellVisible) {
      draftNavigationFocusTransferRef.current = false;
    }
  }, [composerShellVisible, phoneMasterDetailLayout, sidebarOpen]);

  useEffect(() => {
    if (!phoneMasterDetailLayout || !isMobileTauriRuntime()) return;
    // WebKit can leave the keyboard over the composer after a rotation.
    // Listen for the physical turn, not viewport resizes as the user types.
    const orientation = window.screen.orientation;
    const target = orientation ?? window;
    const event = orientation ? "change" : "orientationchange";
    const dismissKeyboard = () => textareaRef.current?.blur();
    target.addEventListener(event, dismissKeyboard);
    return () => target.removeEventListener(event, dismissKeyboard);
  }, [phoneMasterDetailLayout]);

  useLayoutEffect(() => {
    if (rightPanelOpen && phoneMasterDetailLayout && !sidebarOpen) {
      if (!rightPanelReturnFocusRef.current) {
        const active = document.activeElement;
        rightPanelReturnFocusRef.current =
          active instanceof HTMLElement && active !== document.body ? active : textareaRef.current;
      }
      rightPanelFocusedAsReplacementRef.current = true;
      rightPanelRef.current?.focus();
      return;
    }
    if (rightPanelOpen || !rightPanelFocusedAsReplacementRef.current) return;
    rightPanelFocusedAsReplacementRef.current = false;
    const target = rightPanelReturnFocusRef.current;
    rightPanelReturnFocusRef.current = null;
    if (target?.isConnected) {
      target.focus();
      return;
    }
    if (textareaRef.current?.isConnected) textareaRef.current.focus();
  }, [phoneMasterDetailLayout, rightPanelOpen, sidebarOpen]);

  const {
    currentChatCancellationEpoch,
    chatCancellationOwnsSession,
    chatStopFenceProtectsSession,
  } = chat.actions;
  const { refetchPending } = approvals.actions;
  const { setNotice } = settings.actions;
  useEffect(() => {
    const request = focusRequest?.approval;
    if (
      !request ||
      focusRequest.chatID !== activeSessionID ||
      !selectedChatReady ||
      workspaceDiscardPending
    )
      return;
    focusComposerAfterNewChatRef.current = false;
    if (phoneMasterDetailLayout && (sidebarOpen || rightPanelOpen)) {
      setSidebarOpen(false);
      setChatSettingsOpen(false);
      setWorkspaceChangesOpen(false);
      return;
    }

    // The global Inbox is only a pointer. Check this conversation’s current
    // permissions, including requests outside the first two banner rows.
    const controller = new AbortController();
    inboxReview.current = controller;
    const epoch = currentChatCancellationEpoch(activeSessionID);
    const isCurrent = () =>
      !controller.signal.aborted &&
      currentChatCancellationEpoch(activeSessionID) === epoch &&
      !chatCancellationOwnsSession(activeSessionID) &&
      !chatStopFenceProtectsSession(activeSessionID);
    const review = async () => {
      let found = false;
      if (
        activeSessionIsExternal &&
        request.adapterID === state.activeChatSession?.agent_id &&
        !selectedChatCancelling
      ) {
        // The per-session store can retain a pending row after its live
        // permission waiter disappears. The global projection excludes those.
        const inbox = await getPendingApprovals(controller.signal).catch(() => null);
        const live =
          inbox?.object === "pending_approvals" &&
          Array.isArray(inbox.data) &&
          inbox.data.some(
            (row) =>
              row?.source === "external_agent" &&
              row.id === request.id &&
              row.session_id === activeSessionID &&
              row.adapter_id === request.adapterID,
          );
        if (live) {
          await refetchPending(activeSessionID, isCurrent, (rows) => {
            found = rows.some(
              (row) => row.approval_id === request.id && row.adapter_id === request.adapterID,
            );
          });
        }
      }
      if (controller.signal.aborted) return;
      if (found && isCurrent()) {
        setApprovalModal({
          sessionID: activeSessionID,
          approvalID: request.id,
          adapterID: request.adapterID,
        });
      } else {
        setNotice({
          kind: "error",
          message:
            "This request is no longer pending or available. Refresh the Inbox to see current requests.",
        });
      }
      onFocusRequestHandled?.(focusRequest.nonce);
    };
    void review();
    return () => {
      controller.abort();
      inboxReview.current = null;
    };
  }, [
    activeSessionID,
    activeSessionIsExternal,
    chatCancellationOwnsSession,
    chatStopFenceProtectsSession,
    currentChatCancellationEpoch,
    focusRequest,
    onFocusRequestHandled,
    phoneMasterDetailLayout,
    refetchPending,
    rightPanelOpen,
    selectedChatCancelling,
    selectedChatReady,
    setNotice,
    sidebarOpen,
    state.activeChatSession?.agent_id,
    workspaceDiscardPending,
  ]);

  useEffect(() => {
    if (
      workspaceDiscardPending ||
      !selectedChatReady ||
      focusRequest?.chatID !== activeSessionID ||
      !focusRequest.goal
    )
      return;
    const goal = state.activeChatSession?.goal;
    const details = goalDetailsRef.current;
    if (details && goal?.id === focusRequest.goal.id && goal.turn_id === focusRequest.goal.turnID) {
      // On phones both panels replace the conversation. Wait for the next
      // commit to reveal it and finish panel focus restoration first.
      focusComposerAfterNewChatRef.current = false;
      if (phoneMasterDetailLayout && (sidebarOpen || rightPanelOpen)) {
        setSidebarOpen(false);
        setChatSettingsOpen(false);
        setWorkspaceChangesOpen(false);
        return;
      }
      details.open = true;
      details.querySelector("summary")?.focus();
    } else {
      settingsActions.setNoticeMessage(
        "error",
        "This goal has changed. Check the latest conversation.",
      );
    }
    onFocusRequestHandled?.(focusRequest.nonce);
  }, [
    activeSessionID,
    focusRequest,
    onFocusRequestHandled,
    phoneMasterDetailLayout,
    rightPanelOpen,
    selectedChatReady,
    settingsActions,
    sidebarOpen,
    state.activeChatSession?.goal,
    workspaceDiscardPending,
  ]);

  useEffect(() => {
    if (!selectedChatReady || !activeWorkspacePath.trim()) {
      setWorkspaceChangesOpen(false);
    }
  }, [activeWorkspacePath, selectedChatReady]);

  useEffect(() => {
    const previous = workspaceRefreshStateRef.current;
    workspaceRefreshStateRef.current = { agentBusy, sessionID: activeSessionID };
    if (
      workspaceChangesPanelOpen &&
      previous.sessionID === activeSessionID &&
      previous.agentBusy &&
      !agentBusy
    ) {
      setWorkspaceRefreshSignal((current) => current + 1);
    }
  }, [activeSessionID, agentBusy, workspaceChangesPanelOpen]);

  // The chosen app disappears on success. Return keyboard users to the
  // same draft only when they have not moved to another control or view.
  useEffect(() => {
    if (!focusAfterModelSetup.current) return;
    if (!newNative || needsRoster || (phoneMasterDetailLayout && sidebarOpen)) {
      focusAfterModelSetup.current = false;
      return;
    }
    if (quickAddingProviders) return;
    if (document.activeElement !== document.body) {
      focusAfterModelSetup.current = false;
      return;
    }
    // The catalog can arrive one render after the provider.
    if (!personalWelcome || !textareaRef.current) return;
    focusAfterModelSetup.current = false;
    textareaRef.current.focus();
  }, [
    newNative,
    needsRoster,
    personalWelcome,
    phoneMasterDetailLayout,
    quickAddingProviders,
    sidebarOpen,
  ]);

  useEffect(() => {
    if (
      !focusComposerAfterNewChatRef.current ||
      !composerVisible ||
      (phoneMasterDetailLayout && sidebarOpen)
    )
      return;
    const frame = requestAnimationFrame(() => {
      if (!textareaRef.current) return;
      textareaRef.current.focus();
      focusComposerAfterNewChatRef.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [
    activeSessionID,
    composerVisible,
    messageControlsVisible,
    phoneMasterDetailLayout,
    sidebarOpen,
    state.activeChatSession,
  ]);

  useEffect(() => {
    setWorkspacePathValue(state.agentWorkspace);
  }, [state.agentWorkspace]);

  useEffect(() => {
    if (!approvalModal) return;
    const stillPending =
      state.pendingApprovalsBySessionID
        .get(approvalModal.sessionID)
        ?.some((approval) => approval.approval_id === approvalModal.approvalID) ?? false;
    if (!stillPending) setApprovalModal(null);
  }, [approvalModal, state.pendingApprovalsBySessionID]);

  useEffect(() => {
    if (
      !isHecateChat ||
      isRemoteRuntime ||
      !modelRouteUnavailable ||
      hasConfiguredProviders ||
      quickLocalProviders.length > 0 ||
      quickLocalLoading
    )
      return;
    void refreshQuickLocalProviders();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRemoteRuntime, isHecateChat, modelRouteUnavailable, hasConfiguredProviders]);

  async function chooseWorkspace() {
    if (blockForWorkspaceDiscard()) return;
    if (workspaceDialogOpenRef.current) return;
    if (requiresTypedWorkspacePath) {
      setWorkspacePathValue(state.agentWorkspace);
      setWorkspaceEntryOpen(true);
      return;
    }
    workspaceDialogOpenRef.current = true;
    setWorkspaceDialogOpen(true);
    setWorkspacePathValue(state.agentWorkspace);
    try {
      const selected = await actions.chooseAgentWorkspace();
      if (!selected) {
        setWorkspaceEntryOpen(true);
      }
    } finally {
      workspaceDialogOpenRef.current = false;
      setWorkspaceDialogOpen(false);
    }
  }

  function useTypedWorkspace(path = workspacePathValue) {
    if (blockForWorkspaceDiscard()) return;
    const next = path.trim();
    if (!next) return;
    actions.setAgentWorkspace(next);
    setWorkspacePathValue(next);
    setWorkspaceEntryOpen(false);
  }

  async function refreshQuickLocalProviders() {
    if (isRemoteRuntime) {
      setQuickLocalProviders([]);
      setQuickLocalError("");
      return;
    }
    setQuickLocalLoading(true);
    setQuickLocalError("");
    try {
      const response = await discoverLocalProviders();
      setQuickLocalProviders((response.data ?? []).filter(isQuickAddableLocalProvider));
    } catch (error) {
      setQuickLocalError(
        error instanceof Error ? error.message : "Failed to check local providers",
      );
    } finally {
      setQuickLocalLoading(false);
    }
  }

  async function quickAddLocalProvider(discovery: LocalProviderDiscoveryRecord) {
    if (quickAddingProviders || isRemoteRuntime || !discovery.preset_id) return;
    const preset = state.providerPresets.find((p) => p.id === discovery.preset_id);
    focusAfterModelSetup.current = personalSetup;
    setQuickAddingProviders(true);
    setQuickLocalError("");
    try {
      // The usual dashboard refresh chooses a compatible default once the
      // catalog is ready. A discovery response alone cannot establish tools.
      await actions.createProvider({
        name: preset?.name ?? discovery.name,
        preset_id: discovery.preset_id,
        base_url: discovery.base_url || preset?.base_url || "",
        kind: preset?.kind ?? "local",
        protocol: preset?.protocol ?? "openai",
      });
    } catch (error) {
      focusAfterModelSetup.current = false;
      setQuickLocalError(error instanceof Error ? error.message : "Could not add the provider.");
    } finally {
      setQuickAddingProviders(false);
    }
  }

  async function handleResolveTaskApproval(
    approvalID: string,
    decision: "approve" | "reject",
    reviewedAction?: string[],
  ) {
    const taskID = state.activeChatSession?.task_id;
    if (!taskID) return;
    setTaskApprovalBusyID(`${approvalID}:${decision}`);
    try {
      await actions.resolveTaskApproval(taskID, approvalID, {
        decision,
        ...(decision === "approve" && reviewedAction && { reviewed_action: reviewedAction }),
      });
    } finally {
      setTaskApprovalBusyID("");
    }
  }

  function handleRTKChange(enabled: boolean) {
    if (blockForWorkspaceDiscard()) return;
    void actions.setHecateRTKEnabled(enabled);
  }

  function handleWorkspaceModeChange(mode: ChatWorkspaceMode) {
    if (blockForWorkspaceDiscard()) return;
    void actions.setHecateWorkspaceMode(mode);
  }

  function setWorkspaceDiscardPending(pending: boolean) {
    if (controlledWorkspaceDiscardPending === undefined) {
      setLocalWorkspaceDiscardPending(pending);
    }
    onWorkspaceDiscardPendingChange?.(pending);
  }

  function blockForWorkspaceDiscard(): boolean {
    if (!workspaceDiscardPending) return false;
    settingsActions.setNoticeMessage("error", WORKSPACE_DISCARD_PENDING_MESSAGE);
    return true;
  }

  function navigateFromChat(
    workspace: "connections" | "tasks" | "overview" | "settings" | "projects",
  ) {
    if (blockForWorkspaceDiscard()) return;
    onNavigate?.(workspace);
  }

  function openTaskFromChat(taskID: string, runID?: string) {
    if (blockForWorkspaceDiscard()) return;
    onOpenTask?.(taskID, runID);
  }

  function openTraceFromChat(requestID: string) {
    if (blockForWorkspaceDiscard()) return;
    onOpenTrace?.(requestID);
  }

  function rememberRightPanelFocusOrigin() {
    if (!phoneMasterDetailLayout) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && rightPanelRef.current?.contains(active)) return;
    rightPanelReturnFocusRef.current =
      active instanceof HTMLElement && active !== document.body ? active : textareaRef.current;
  }

  function toggleWorkspaceChangesPanel() {
    const opening = !workspaceChangesPanelOpen;
    if (!opening && blockForWorkspaceDiscard()) return;
    if (opening) rememberRightPanelFocusOrigin();
    setChatSettingsOpen(false);
    setWorkspaceChangesOpen(opening);
  }

  function openWorkspaceChangesPanel() {
    rememberRightPanelFocusOrigin();
    setChatSettingsOpen(false);
    setWorkspaceChangesOpen(true);
  }

  function toggleChatSettingsPanel() {
    if (blockForWorkspaceDiscard()) return;
    const opening = !chatSettingsPanelOpen;
    if (opening) rememberRightPanelFocusOrigin();
    setWorkspaceChangesOpen(false);
    setChatSettingsOpen(opening);
  }

  function openChatSettingsPanel() {
    if (blockForWorkspaceDiscard()) return;
    if (phoneMasterDetailLayout) {
      rightPanelReturnFocusRef.current = textareaRef.current;
    } else {
      rememberRightPanelFocusOrigin();
    }
    setWorkspaceChangesOpen(false);
    setChatSettingsOpen(true);
  }

  function openChatSidebar() {
    if (blockForWorkspaceDiscard()) return;
    if (document.activeElement === draftNavigationButtonRef.current) {
      draftNavigationFocusTransferRef.current = false;
    }
    if (phoneMasterDetailLayout) {
      const active = document.activeElement;
      sidebarReturnFocusRef.current =
        active instanceof HTMLElement && active !== document.body ? active : null;
    }
    setSidebarOpen(true);
  }

  function closeChatSidebar(restoreFocus: boolean) {
    if (restoreFocus) {
      focusComposerAfterNewChatRef.current = false;
      sidebarFocusedAsReplacementRef.current = true;
    } else {
      sidebarReturnFocusRef.current = null;
    }
    setSidebarOpen(false);
  }

  function focusComposerWhenReady() {
    focusComposerAfterNewChatRef.current = true;
  }

  return (
    <MasterDetailWorkspace className={`chat-view${sidebarOpen ? " chat-view--sidebar-open" : ""}`}>
      {sidebarOpen && (
        <ChatSidebar
          recentSessionIDs={recentSessionIDs}
          listRef={sidebarListRef}
          expanded={expandedRoster === projects.activeProjectID}
          onExpand={(open) => setExpandedRoster(open ? projects.activeProjectID : undefined)}
          query={sidebarSearch.projectID === projects.activeProjectID ? sidebarSearch.query : ""}
          onQueryChange={(query) =>
            setSidebarSearch({ projectID: projects.activeProjectID, query })
          }
          onOpenProjectRoster={
            onNavigate &&
            ((projectID) => {
              if (canOpenProject()) onNavigate("projects", { projectID, roster: true });
            })
          }
          onOpenTask={onOpenTask ? openTaskFromChat : undefined}
          onMemoryChange={(target) => {
            setProfileMemoryChange(target);
            if (
              target.scope === "personal" &&
              !isProjectTeammate &&
              target.teammate_id === activeTeammate?.id
            )
              setNotebookGeneration((generation) => generation + 1);
          }}
          workspaceMutationPending={workspaceDiscardPending}
          onSelectSession={async (sessionID, mode) => {
            if (blockForWorkspaceDiscard()) return false;
            createdChatNavigationPendingRef.current = false;
            onSelectChatIntent?.(sessionID);
            const selected = await actions.selectChatSession(sessionID);
            if (!selected) return false;
            if (sessionID)
              setRecentSessionIDs((ids) =>
                [sessionID, ...ids.filter((id) => id !== sessionID)].slice(0, 100),
              );
            if (mode) onSelectChat?.(sessionID, mode);
            else onSelectChat?.(sessionID);
            setApprovalModal(null);
            setDraftChatStarted(!sessionID);
            // The layout can change while the session loads. On a phone,
            // focus the header so the keyboard stays closed while reading.
            const phone =
              window.matchMedia?.(PHONE_MASTER_DETAIL_QUERY)?.matches ?? phoneMasterDetailLayout;
            if (phone && sessionID) {
              sidebarReturnFocusRef.current = null;
              closeChatSidebar(true);
              return true;
            }
            focusComposerWhenReady();
            textareaRef.current?.focus();
            return true;
          }}
          onCreateChat={(request) => {
            if (blockForWorkspaceDiscard()) return;
            createdChatNavigationPendingRef.current = true;
            setApprovalModal(null);
            setChatSettingsOpen(false);
            const teammate = "teammateID" in request;
            setDraftChatStarted(!teammate);
            focusComposerWhenReady();
            if (teammate) {
              setStartingTeammate(true);
              void actions.createChatSession(request).finally(() => setStartingTeammate(false));
              return;
            }
            void actions.createChatSession(request);
          }}
          onChooseWorkspace={() => void chooseWorkspace()}
          closeButtonRef={sidebarCloseButtonRef}
          onClose={
            phoneMasterDetailLayout && (selectedChatReady || draftDetailAvailable)
              ? () => closeChatSidebar(true)
              : undefined
          }
          onOpenSetup={personalSetup ? showSetupChoices : undefined}
          onOpenAgentSetup={(adapterID) => openAgentSetup(adapterID)}
        />
      )}

      {/* Chats main */}
      <EntityDetailPane>
        {selectedChatReady && (
          <ChatHeader
            sidebarOpen={sidebarOpen}
            onOpenSidebar={openChatSidebar}
            openSidebarButtonRef={sidebarOpenButtonRef}
            brand={activeHeaderBrand}
            fallback={activeHeaderFallback}
            title={activeTitle || "New chat"}
            subline={activeHeaderSubline}
            sublineHoverTitle={
              isExternalAgentChat
                ? formatAgentSessionTitle(state.activeChatSession, selectedAgent)
                : activeHeaderSubline
            }
            isAgentChat={isAgentChat}
            isExternalAgentChat={isExternalAgentChat}
            isRemoteRuntime={isRemoteRuntime}
            compactLayout={phoneMasterDetailLayout}
            linkedProjectName={linkedProjectName}
            onOpenProject={
              activeSessionProjectID && onNavigate ? () => openLinkedProject() : undefined
            }
            showWorkspaceButton={workspaceRequired}
            workspacePath={activeWorkspacePath}
            workspaceDialogOpen={workspaceDialogOpen}
            navigationDisabled={workspaceDiscardPending}
            workspaceChangesOpen={workspaceChangesOpen}
            chatSettingsOpen={chatSettingsOpen}
            rightPanelID={CHAT_RIGHT_PANEL_ID}
            onChooseWorkspace={() => void chooseWorkspace()}
            onToggleWorkspaceChanges={toggleWorkspaceChangesPanel}
            onToggleChatSettings={toggleChatSettingsPanel}
            activeChatSession={state.activeChatSession}
          />
        )}
        {phoneMasterDetailLayout && draftDetailAvailable && !selectedChatReady && !sidebarOpen && (
          <div className="chat-draft-navigation">
            <button
              aria-label="Back to teammates"
              className="btn btn-ghost chat-draft-navigation__back"
              onClick={openChatSidebar}
              onBlur={(event) => {
                const button = event.currentTarget;
                queueMicrotask(() => {
                  if (button.isConnected && document.activeElement !== button) {
                    draftNavigationFocusTransferRef.current = false;
                  }
                });
              }}
              onFocus={() => {
                draftNavigationFocusTransferRef.current = true;
              }}
              ref={draftNavigationButtonRef}
              type="button"
            >
              <span aria-hidden="true">‹</span>
              <span>Teammates</span>
            </button>
          </div>
        )}

        <div
          className={`chat-main-body${rightPanelOpen ? " chat-main-body--right-panel-open" : ""}`}
          style={{ flex: 1, display: "flex", minHeight: 0, overflow: "hidden" }}
        >
          <div
            className={personalWelcome ? "chat-main-content teammate-welcome" : "chat-main-content"}
            style={{
              flex: 1,
              minWidth: 0,
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              position: "relative",
            }}
          >
            {/* External-agent approval surfaces. Both banners are agent-chat-only;
            the auto-mode warning is persistent for as long as the gateway
            runs in auto, the pending banner appears only when there's at
            least one pending approval for the active session. */}
            {(selectedChatReady || agentSetup) && isExternalAgentChat && (
              <>
                <AgentApprovalAutoModeBanner mode={state.agentAdapterApprovalMode} />
                {state.activeChatSessionID && (
                  <AgentApprovalsBanner
                    pending={state.pendingApprovalsBySessionID.get(state.activeChatSessionID) ?? []}
                    disabled={selectedChatCancelling}
                    onSelect={(approvalID) => {
                      // A manual selection wins even if the earlier Inbox
                      // lookup completes before React cleans up its effect.
                      inboxReview.current?.abort();
                      if (focusRequest?.approval) onFocusRequestHandled?.(focusRequest.nonce);
                      setApprovalModal({
                        sessionID: state.activeChatSessionID,
                        approvalID,
                      });
                    }}
                  />
                )}
              </>
            )}

            {selectedChatReady &&
              isHecateAgentChat &&
              state.activeChatSession?.task_id &&
              pendingTaskApprovals.length > 0 && (
                <HecateTaskApprovalsBanner
                  appHostID={localAppHostID(runtime.state.sessionInfo)}
                  teammateLabel={activeTeammate && labelTeammate(activeTeammate)}
                  approvals={pendingTaskApprovals}
                  taskID={state.activeChatSession.task_id}
                  runID={state.activeChatSession.latest_run_id}
                  busyID={taskApprovalBusyID}
                  disabled={selectedChatCancelling || workspaceDiscardPending}
                  onOpenTask={onOpenTask ? openTaskFromChat : undefined}
                  onResolve={handleResolveTaskApproval}
                />
              )}

            {selectedChatLoading || confirmingTeammate ? (
              <div
                aria-busy="true"
                aria-label="Loading selected chat"
                aria-live="polite"
                role="status"
                style={{
                  flex: 1,
                  overflow: "auto",
                  padding: "44px 16px 18px",
                  textAlign: "center",
                }}
              >
                <div
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    color: "var(--t1)",
                    marginBottom: 5,
                  }}
                >
                  {confirmingTeammate ? "Starting teammate conversation…" : "Loading chat…"}
                </div>
                <div style={{ fontSize: 12, color: "var(--t3)", lineHeight: 1.5 }}>
                  Getting the latest messages and controls.
                </div>
              </div>
            ) : (
              <ChatTranscript
                isHecateAgentChat={isHecateAgentChat}
                activeSessionID={activeSessionID}
                focusMessageID={focusMessageID}
                focusRequest={focusRequest?.goal || focusRequest?.approval ? null : focusRequest}
                transcriptItems={transcriptItems}
                visibleMessageCount={visibleMessages.length}
                streaming={streaming}
                onNavigate={onNavigate ? navigateFromChat : undefined}
                onFocusRequestHandled={onFocusRequestHandled}
                onOpenTask={onOpenTask ? openTaskFromChat : undefined}
                onOpenTrace={onOpenTrace ? openTraceFromChat : undefined}
                onOpenWorkspaceChanges={openWorkspaceChangesPanel}
                canOpenProject={canOpenProject}
                onOpenProject={openProject}
                setupAgent={selectedAgent}
                openExternalAgentSetup={openAgentSetup}
                emptyState={
                  <ChatEmptyState
                    newNative={newNative}
                    needsRoster={needsRoster}
                    isTeammate={isTeammate}
                    sharedWorkspace={Boolean(activeTeammate?.workspace_origin_id)}
                    isProjectTeammate={isProjectTeammate}
                    isHecateChat={isHecateChat}
                    isExternalAgentChat={isExternalAgentChat}
                    externalAgentSessionPrepared={selectedChatReady}
                    codingSetup={
                      agentSetup && selectedAgent
                        ? {
                            name: selectedAgent.name || selectedAgent.id,
                            folder: workspaceForTurn,
                            onBack: canChangeSetup
                              ? () => {
                                  if (
                                    blockForWorkspaceDiscard() ||
                                    chat.actions.isChatCreationActive()
                                  )
                                    return;
                                  chatActions.setNewChatAgent("hecate");
                                  actions.setAgentWorkspace("");
                                }
                              : undefined,
                          }
                        : undefined
                    }
                    isRemoteRuntime={isRemoteRuntime}
                    setupRepair={loadingTeammateModel ? null : chatSetupRepair}
                    modelRouteUnavailable={!loadingTeammateModel && modelRouteUnavailable}
                    selectedModelIssue={selectedModelIssue}
                    modelMutationDisabled={selectedChatCancelling || workspaceDiscardPending}
                    agentDiscoveryFailed={
                      providersAndModels.state.agentCatalogFailed && !state.agentAdapters.length
                    }
                    agentRouteUnavailable={isExternalAgentChat && agentRouteUnavailable}
                    needsFirstConnection={needsFirstConnection}
                    agentAdapters={state.agentAdapters}
                    selectedAgent={selectedAgent}
                    selectedAgentUnavailable={selectedAgentUnavailable}
                    hasConfiguredProviders={hasConfiguredProviders}
                    providerPresets={state.providerPresets}
                    quickLocalProviders={quickLocalProviders}
                    quickLocalLoading={quickLocalLoading}
                    quickLocalError={quickLocalError}
                    quickAddingProviders={quickAddingProviders}
                    onOpenProviders={() => {
                      if (blockForWorkspaceDiscard()) return;
                      if (onNavigate) {
                        navigateFromChat("connections");
                      } else {
                        setProviderSetup("local");
                      }
                    }}
                    onUseSuggestedModel={handleSuggestedRoute}
                    onChooseWorkspace={() => void chooseWorkspace()}
                    onOpenProject={() => {
                      if (canOpenProject())
                        onNavigate?.("projects", { projectID: projects.activeProjectID });
                    }}
                    onOpenAgentSetup={openAgentSetup}
                    modelSetup={
                      newNative && !needsRoster && chatSetupRepair?.kind === "no_routable_model"
                        ? {
                            providerID: selectedProviderRouteKey,
                            localApp:
                              !isRemoteRuntime && selectedConfiguredProvider?.kind === "local"
                                ? selectedConfiguredProvider.name
                                : undefined,
                            onRefresh: async () => {
                              await providersAndModels.actions.loadModelCatalog({ refresh: true });
                              focusAfterModelSetup.current = true;
                            },
                          }
                        : undefined
                    }
                    firstConnection={
                      personalSetup
                        ? {
                            headingRef: setupHeading,
                            onAddProvider: addPersonalProvider,
                            agentHealth: state.agentAdapterHealthByID,
                            busy:
                              state.chatCreating ||
                              chat.actions.isChatCreationActive() ||
                              workspaceDiscardPending ||
                              quickAddingProviders,
                            onSelectAgent: (adapterID) => {
                              if (blockForWorkspaceDiscard() || chat.actions.isChatCreationActive())
                                return;
                              chatActions.setNewChatAgent(adapterID);
                            },
                          }
                        : undefined
                    }
                    onQuickAddLocalProvider={(discovery) => {
                      if (blockForWorkspaceDiscard()) return;
                      void quickAddLocalProvider(discovery);
                    }}
                    onRefreshQuickLocalProviders={refreshQuickLocalProviders}
                  />
                }
              />
            )}

            {chatCreationPending && !confirmingTeammate && (
              <div
                aria-atomic="true"
                aria-label="Starting chat"
                aria-live="polite"
                role="status"
                style={{
                  flexShrink: 0,
                  padding: "6px 16px 0",
                  color: "var(--t3)",
                  fontSize: 12,
                  lineHeight: 1.4,
                  textAlign: "center",
                }}
              >
                Starting chat…
              </div>
            )}

            {anotherChatTurnActive && !activeSessionID && (
              <div
                aria-atomic="true"
                aria-live="polite"
                role="status"
                style={{
                  flexShrink: 0,
                  padding: "6px 16px 0",
                  color: "var(--t3)",
                  fontSize: 12,
                  lineHeight: 1.4,
                  textAlign: "center",
                }}
              >
                Another chat is working. This draft will stay here.
              </div>
            )}

            {anotherChatTurnActive && activeSessionID && (
              <div
                aria-atomic="true"
                aria-live="polite"
                role="status"
                style={{
                  flexShrink: 0,
                  padding: "6px 16px 0",
                  color: "var(--t3)",
                  fontSize: 12,
                  lineHeight: 1.4,
                  textAlign: "center",
                }}
              >
                Another chat is working. Messages here will queue.
              </div>
            )}

            {savedComposerDraftCount > 0 && (
              <div
                style={{
                  flexShrink: 0,
                  padding: "6px 16px 0",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexWrap: "wrap",
                  gap: 8,
                  color: "var(--amber)",
                  fontSize: 12,
                  lineHeight: 1.4,
                  textAlign: "center",
                }}
              >
                <span aria-atomic="true" aria-live="polite" role="status">
                  {savedComposerDraftCount === 1
                    ? "An unsent message is saved for this chat."
                    : `${savedComposerDraftCount} unsent messages are saved for this chat.`}
                  {restoreBlockedReason
                    ? ` ${restoreBlockedReason}`
                    : state.message.trim()
                      ? " Restoring it keeps your current draft saved."
                      : ""}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={restoreSavedDraft}
                  disabled={Boolean(restoreBlockedReason)}
                  title={
                    restoreBlockedReason ||
                    (state.message.trim()
                      ? "Restore the saved message and keep the current draft saved"
                      : "Restore the saved message")
                  }
                >
                  Restore saved message
                </button>
              </div>
            )}

            {savedDraftRestoreAnnouncement && (
              <span
                key={savedDraftRestoreAnnouncement.id}
                aria-atomic="true"
                aria-live="polite"
                role="status"
                style={{
                  border: 0,
                  clip: "rect(0 0 0 0)",
                  clipPath: "inset(50%)",
                  height: 1,
                  margin: -1,
                  overflow: "hidden",
                  padding: 0,
                  position: "absolute",
                  whiteSpace: "nowrap",
                  width: 1,
                }}
              >
                {savedDraftRestoreAnnouncement.text}
              </span>
            )}

            {newNative && !needsRoster && composerShellVisible && chat.state.personalChatPolicy && (
              <div
                role="status"
                style={{
                  padding: "4px 16px",
                  color: "var(--t2)",
                  fontSize: 12,
                  overflowWrap: "anywhere",
                }}
              >
                Hecate · Work policy:{" "}
                {chat.state.personalChatPolicy.name || chat.state.personalChatPolicy.id}
              </div>
            )}
            {composerShellVisible && (
              <ChatComposer
                teammateLabel={activeTeammate && labelTeammate(activeTeammate)}
                profileMemoryChange={profileMemoryChange}
                onMemoryConfirming={() => setNotebookGeneration((generation) => generation + 1)}
                linkedProjectName={linkedProjectName}
                isAgentChat={isAgentChat}
                isHecateChat={isHecateChat}
                isExternalAgentChat={isExternalAgentChat}
                hecateChatToolsEnabled={newNative || hecateChatToolsEnabled}
                hecateTaskToolsAvailable={hecateTaskToolsAvailable}
                activeTurnKind={activeTurnKind}
                activeSessionID={activeSessionID}
                textareaRef={textareaRef}
                goalDetailsRef={goalDetailsRef}
                compactLayout={phoneMasterDetailLayout}
                composerVisible={composerVisible}
                composerInputDisabled={implicitSessionAllocation}
                workspaceModePending={workspaceModePending}
                composerRouteControlsDisabled={
                  detachedCreationPending ||
                  selectedChatCancelling ||
                  workspaceModePending ||
                  workspaceDiscardPending
                }
                composerRepair={composerRepair}
                suppressChatError={suppressComposerChatError}
                messageControlsVisible={messageControlsVisible}
                messageSendBlocked={messageSendBlocked}
                sendDisabled={sendDisabled}
                agentBusy={agentBusy}
                activeTurnCancellationAvailable={activeTurnCancellationAvailable}
                attachmentTurnInFlight={attachmentTurnInFlight}
                queueingMessage={queueingMessage}
                attachmentAcceptance={attachmentAcceptance}
                attachmentsEnabled={attachmentsEnabled}
                attachmentsDisabledReason={attachmentsDisabledReason}
                imageAttachmentsEnabled={imageAttachmentsEnabled}
                imageAttachmentsDisabledReason={imageAttachmentsDisabledReason}
                attachmentSelectionScopeKey={attachmentSelectionScopeKey}
                selectedModelIssue={visibleMessages.length ? selectedModelIssue : null}
                onUseSuggestedModel={handleSuggestedRoute}
                chatDiagnostic={chatDiagnostic}
                hecateAgentModelLocked={hecateAgentModelLocked}
                loadingTeammateModel={loadingTeammateModel}
                hecateChatProviderValue={hecateChatProviderValue}
                hecateChatModelValue={hecateChatModelValue}
                hecateProviderOptions={hecateProviderOptions}
                hecateDisabledProviderReasons={hecateDisabledProviderReasons}
                selectableModels={selectableModels}
                onHecateModelChange={handleHecateModelChange}
                chooseWorkspace={chooseWorkspace}
                openExternalAgentSetup={openAgentSetup}
                activeHecateTaskID={activeHecateTaskID}
                activeHecateRunID={activeHecateRunID}
                liveSteeringAvailable={
                  isHecateChat &&
                  !isProjectTeammate &&
                  !!activeHecateAgentSegment &&
                  (activeHecateAgentSegment.status === "queued" ||
                    activeHecateAgentSegment.status === "running") &&
                  !chat.state.chatOwnershipMutationInFlight
                }
                activeQueuedChatMessages={activeQueuedChatMessages}
                projectProposalAvailable={projectProposalAvailable}
                projectProposalDrafting={projectProposalDrafting}
                workspaceChangesAvailable={composerWorkspaceChangesAvailable}
                messageHistory={messageHistory}
                onDraftProjectProposal={(request) => void draftProjectProposalFromChat(request)}
                onNavigate={onNavigate ? navigateFromChat : undefined}
                onOpenTask={onOpenTask ? openTaskFromChat : undefined}
                onOpenTrace={onOpenTrace ? openTraceFromChat : undefined}
                onOpenWorkspaceChanges={openWorkspaceChangesPanel}
                onOpenChatSettings={selectedChatReady ? openChatSettingsPanel : undefined}
                onOpenLinkedProject={
                  activeSessionProjectID && onNavigate ? () => openLinkedProject() : undefined
                }
              />
            )}
          </div>
          {rightPanelOpen && (
            <ChatRightPanel
              ariaLabel={rightPanelLabel}
              id={CHAT_RIGHT_PANEL_ID}
              panelRef={rightPanelRef}
              width={rightPanelWidth}
              onWidthChange={updateRightPanelWidth}
            >
              {chatSettingsPanelOpen ? (
                <ChatSettingsPanel
                  teammate={
                    activeTeammate && {
                      id: activeTeammate.id,
                      label: labelTeammate(activeTeammate),
                      sharedWorkspace: Boolean(activeTeammate.workspace_origin_id),
                      notebookGeneration,
                      sessionID: activeSessionID,
                    }
                  }
                  isProjectTeammate={isProjectTeammate || !!activeTeammate?.project_id}
                  showHecateControls={isHecateChat}
                  toolsEnabled={isHecateChat && hecateChatToolsEnabled}
                  toolsDisabledForModel={hecateAgentToolsDisabledForModel}
                  agentPreset={isHecateChat ? state.activeChatSession?.agent_preset : undefined}
                  workspaceSkills={
                    isHecateChat ? state.activeChatSession?.workspace_skills : undefined
                  }
                  browserEvidenceReadiness={settings.state.config?.browser_evidence}
                  rtkEnabled={Boolean(state.hecateRTKEnabled)}
                  rtkAvailable={Boolean(state.hecateRTKAvailable)}
                  rtkPath={state.hecateRTKPath}
                  workspaceMode={workspaceMode}
                  workspaceModeLocked={workspaceModeLocked}
                  workspaceModeStartedFromProject={workspaceModeStartedFromProject}
                  workspaceModePending={workspaceModePending}
                  externalAgentID={isExternalAgentChat ? activeAgentAdapterID : ""}
                  taskID={state.activeChatSession?.task_id}
                  agentName={selectedAgent?.name || activeHeaderFallback}
                  model={state.model}
                  provider={selectedProviderName}
                  workspace={activeWorkspacePath}
                  status={state.activeChatSession?.status || ""}
                  messageCount={state.activeChatSession?.messages?.length ?? 0}
                  contextSummary={state.activeChatSession?.context_summary}
                  agentUsage={latestChatUsage}
                  usageSource={isHecateChat ? "hecate" : "adapter"}
                  externalSession={isExternalAgentChat ? state.activeChatSession : null}
                  instructionsAvailable={instructionsAvailable}
                  isHecateAgentChat={isHecateAgentChat}
                  instructionsLocked={messages.length > 0}
                  mutationsDisabled={
                    unregisteredAgentSession ||
                    selectedChatCancelling ||
                    agentBusy ||
                    workspaceModePending ||
                    workspaceDiscardPending
                  }
                  systemPrompt={state.systemPrompt}
                  onToolsChange={actions.setChatToolsEnabled}
                  onRTKChange={handleRTKChange}
                  onWorkspaceModeChange={handleWorkspaceModeChange}
                  onConfigOptionChange={actions.setChatConfigOption}
                  onSystemPromptChange={actions.setSystemPrompt}
                  onCopyCommand={actions.copyCommand}
                />
              ) : (
                <ChatWorkspaceChangesPanel
                  sessionID={activeSessionID}
                  workspace={activeWorkspacePath}
                  refreshSignal={workspaceRefreshSignal}
                  reviewMarks={workspaceReviewMarks}
                  revertDisabled={
                    selectedChatCancelling || workspaceRevertBusy || workspaceDiscardPending
                  }
                  onGetWorkspaceDiff={chatActions.getChatWorkspaceDiff}
                  onGetWorkspaceFiles={chatActions.getChatWorkspaceFiles}
                  onGetWorkspaceFileDiff={chatActions.getChatWorkspaceFileDiff}
                  onRevertWorkspaceFiles={chatActions.revertChatWorkspaceFiles}
                  onDiscardPendingChange={setWorkspaceDiscardPending}
                />
              )}
            </ChatRightPanel>
          )}
        </div>
      </EntityDetailPane>

      <style>{`
        .cursor-blink { color: var(--teal); }
        @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.5} }
        @keyframes hecate-live-caret {
          0%, 100% { opacity: 0.25; transform: translateY(-1px) scale(0.85); }
          50% { opacity: 0.9; transform: translateY(-1px) scale(1.15); }
        }
      `}</style>

      {approvalModal &&
        isExternalAgentChat &&
        state.activeChatSessionID === approvalModal.sessionID && (
          <AgentApprovalModal
            key={JSON.stringify([approvalModal.sessionID, approvalModal.approvalID])}
            agentName={selectedAgent?.name}
            adapterID={approvalModal.adapterID}
            sessionID={approvalModal.sessionID}
            approvalID={approvalModal.approvalID}
            disabled={
              chat.state.chatCancelling &&
              chat.state.chatCancellingSessionID === approvalModal.sessionID
            }
            onClose={() =>
              setApprovalModal((current) => (current === approvalModal ? null : current))
            }
            fetchApproval={actions.getChatApproval}
            onResolve={actions.resolveChatApproval}
            onCancel={actions.cancelChatApproval}
          />
        )}
      {workspaceEntryOpen && (
        <Modal
          ariaLabel={`Choose a folder on ${runtimeLabel}`}
          footer={
            <button
              className="btn btn-primary"
              disabled={!workspacePathValue.trim()}
              onClick={() => useTypedWorkspace()}
              type="button"
            >
              Use folder
            </button>
          }
          initialFocusRef={workspacePathInputRef}
          onClose={() => setWorkspaceEntryOpen(false)}
          title={`Choose a folder on ${runtimeLabel}`}
          width={480}
        >
          <div className="chat-workspace-picker">
            <p className="chat-workspace-picker__intro">
              Coding agents run inside this folder and may read or edit its files. A Hecate project
              is optional.
            </p>
            {workspaceSuggestions.length > 0 && (
              <div>
                <div className="chat-workspace-picker__label">Available folders</div>
                <div
                  aria-label={`Available folders on ${runtimeLabel}`}
                  className="chat-workspace-picker__suggestions"
                >
                  {workspaceSuggestions.map((suggestion) => (
                    <button
                      aria-label={`${suggestion.label}: ${suggestion.path}`}
                      className="chat-workspace-picker__suggestion"
                      key={suggestion.path}
                      onClick={() => useTypedWorkspace(suggestion.path)}
                      type="button"
                    >
                      <span>{suggestion.label}</span>
                      <code>{suggestion.path}</code>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <label className="chat-workspace-picker__field">
              <span className="chat-workspace-picker__label">Folder path on {runtimeLabel}</span>
              <input
                aria-label={`Folder path on ${runtimeLabel}`}
                className="input"
                onChange={(event) => setWorkspacePathValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    useTypedWorkspace();
                  }
                }}
                placeholder={
                  requiresTypedWorkspacePath
                    ? "/path/on/runtime/project"
                    : "/Users/alice/dev/project"
                }
                ref={workspacePathInputRef}
                value={workspacePathValue}
              />
            </label>
            {requiresTypedWorkspacePath && (
              <p className="chat-workspace-picker__hint">
                Enter a path that exists on {runtimeLabel}, not a folder on this phone.
              </p>
            )}
          </div>
        </Modal>
      )}
      {providerSetup && (
        <AddProviderModal open initialTab={providerSetup} onClose={() => setProviderSetup(null)} />
      )}
    </MasterDetailWorkspace>
  );
}

function buildActiveChatHeaderSubline({
  linkedProjectName,
  teammateLabel,
  isAgentChat,
  isExternalAgentChat,
  isHecateAgentChat,
  hecateTaskToolsAvailable,
  loadingTeammateModel,
  activeSession,
  selectedAgent,
  newChatAgentID,
  adapters,
}: {
  linkedProjectName: string;
  teammateLabel?: string;
  isAgentChat: boolean;
  isExternalAgentChat: boolean;
  isHecateAgentChat: boolean;
  hecateTaskToolsAvailable: boolean;
  loadingTeammateModel: boolean;
  activeSession: ChatSessionRecord | null;
  selectedAgent?: AgentAdapterRecord;
  newChatAgentID: string;
  adapters: AgentAdapterRecord[];
}): string {
  if (!isAgentChat) return "";
  if (isExternalAgentChat) {
    const base = activeSession
      ? formatAgentSessionLabel(activeSession, selectedAgent)
      : `${chatAgentOption(newChatAgentID, adapters).label} · New chat`;
    return [`Powered by ${base}`, activeSession?.workspace || ""].filter(Boolean).join(" · ");
  }
  if (activeSession?.teammate) {
    const scope = activeSession.project_id
      ? `Project teammates · ${linkedProjectName}`
      : teammateLabel;
    const shared = activeSession.teammate.workspace_origin_id ? " · Shared files" : "";
    if (loadingTeammateModel) return `${scope}${shared}`;
    return `${scope} · ${hecateTaskToolsAvailable ? "Tools on" : "Tools required"}${shared}`;
  }
  const mode = isHecateAgentChat
    ? hecateTaskToolsAvailable
      ? "Tools on"
      : "Direct chat · tools unavailable"
    : "Tools off";
  return [mode, activeSession?.workspace || ""].filter(Boolean).join(" · ");
}

function composerVisibleRepair(
  repair: ChatSetupRepairState | null,
  showMissingModel: boolean,
): ChatSetupRepairState | null {
  if (!repair) return null;
  switch (repair.kind) {
    case "no_provider":
    case "no_routable_model":
      return showMissingModel ? repair : null;
    case "teammate_tools_unavailable":
    case "workspace_required":
    case "external_agent_unavailable":
    case "external_agent_setup":
      return repair;
    default:
      return null;
  }
}

function emptyStateAlreadyShowsRepair(
  repair: ChatSetupRepairState | null,
  visibleMessageCount: number,
): boolean {
  if (!repair || visibleMessageCount > 0) return false;
  return true;
}

function emptyStateAlreadyShowsModelRepair(
  repair: ChatSetupRepairState | null,
  visibleMessageCount: number,
): boolean {
  if (!repair || visibleMessageCount > 0) return false;
  return (
    repair.kind === "no_provider" ||
    repair.kind === "no_routable_model" ||
    repair.kind === "selected_model_not_ready"
  );
}

function isQuickAddableLocalProvider(discovery: LocalProviderDiscoveryRecord): boolean {
  return discovery.http_available || discovery.command_available;
}

function formatAgentSessionLabel(
  session: ChatSessionRecord | null,
  adapter?: AgentAdapterRecord,
): string {
  const agentName = adapter?.name || "Coding agent";
  if (!session) {
    return adapter?.available ? `${agentName} · New chat` : `${agentName} · Not ready`;
  }
  return `${agentName} · ${formatChatStatusLabel(session.status)}`;
}

function formatChatStatusLabel(status?: string): string {
  switch (status) {
    case "awaiting_approval":
      return "Waiting for approval";
    case "in_progress":
    case "running":
      return "Running";
    case "completed":
      return "Completed";
    case "cancelled":
      return "Cancelled";
    case "failed":
      return "Failed";
    case "idle":
      return "Idle";
    case "queued":
      return "Queued";
    default:
      return status ? titleCaseWords(status.replace(/[_-]+/g, " ")) : "New";
  }
}

function titleCaseWords(value: string): string {
  return value.replace(/\b\w/g, (char) => char.toUpperCase());
}

function formatAgentSessionTitle(
  session: ChatSessionRecord | null,
  adapter?: AgentAdapterRecord,
): string {
  if (!session) {
    return adapter?.available
      ? `A new ${adapter.name} session will be created on send.`
      : "Install or authenticate the local agent before sending.";
  }
  const parts = [
    `${session.title || "Agent chat"} is backed by a persistent ${session.driver_kind || "agent"} session.`,
    session.native_session_id ? `Native session: ${session.native_session_id}.` : "",
    session.workspace ? `Workspace: ${session.workspace}.` : "",
    session.workspace_branch ? `Branch: ${session.workspace_branch}.` : "",
  ].filter(Boolean);
  return parts.join(" ");
}

function findLatestAgentUsage(session: ChatSessionRecord | null): ChatUsageRecord | null {
  const messages = session?.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const usage = messages[index]?.usage;
    if (usage && !agentUsageEmpty(usage)) return usage;
  }
  return null;
}

function agentSessionHasActiveWork(session: ChatSessionRecord | null): boolean {
  const busy = (status?: string) => {
    switch (status?.trim().toLowerCase()) {
      case "queued":
      case "running":
      case "in_progress":
      case "awaiting_approval":
      case "pending":
        return true;
      default:
        return false;
    }
  };
  if (!session) return false;
  if (busy(session.status)) return true;
  if (
    (session.segments ?? []).some((segment) => {
      const turn = toChatSegmentViewModel(segment);
      return busy(turn.status);
    })
  ) {
    return true;
  }
  return (session.messages ?? []).some((message) => busy(message.status));
}

function agentUsageEmpty(usage: ChatUsageRecord): boolean {
  return (
    !usage.reported_cost_amount &&
    !usage.reported_cost_currency &&
    !(usage.context_size ?? 0) &&
    !(usage.context_used ?? 0)
  );
}

function readStoredRightPanelWidth(): number {
  try {
    const value = Number.parseInt(localStorage.getItem(RIGHT_PANEL_WIDTH_KEY) ?? "", 10);
    return Number.isFinite(value) && value > 0 ? value : DEFAULT_RIGHT_PANEL_WIDTH;
  } catch {
    return DEFAULT_RIGHT_PANEL_WIDTH;
  }
}

function rememberRightPanelWidth(width: number) {
  try {
    localStorage.setItem(RIGHT_PANEL_WIDTH_KEY, String(width));
  } catch {
    // Best-effort preference only.
  }
}
