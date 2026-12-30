import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type SyntheticEvent,
} from "react";

import { useChat, type ChatTurnKind } from "../../app/state/chat";
import { useProvidersAndModels } from "../../app/state/providersAndModels";
import { useRuntime } from "../../app/state/runtime";
import { useSettings } from "../../app/state/settings";
import { useChatActions } from "../../app/state/coordinators/chat";
import { useChatTarget } from "../../app/state/derived";
import { useWiredSettingsActions } from "../../app/state/coordinators/wired";
import type { QueuedChatMessage } from "../../app/state/_shared";
import { type ChatSetupRepairState } from "../../lib/chat-setup-readiness";
import { describeGatewayError, formatErrorCode } from "../../lib/error-diagnostics";
import { usePersistedState } from "../../lib/persistedState";
import type { SelectedModelIssue } from "../../lib/provider-issues";
import { providerDisplayName, runtimeProviderForKey } from "../../lib/provider-utils";
import { taskUsesLessons } from "../../lib/teammate-recall";
import { teammateMemoryRequest } from "../../lib/teammate-memory-request";
import type { TeammateOutcomeTarget } from "../../types/teammate";
import { TeammateMemory } from "../shared/TeammateMemory";
import { useTeammateMemoryDraft } from "./useTeammateMemoryDraft";
import { useTeammateRecall } from "../shared/useTeammateRecall";
import type {
  ChatAvailableCommandRecord,
  ChatConfigOptionRecord,
  ChatSessionRecord,
} from "../../types/chat";
import type { ModelRecord } from "../../types/model";
import type {
  ConfiguredProviderRecord,
  ProviderPresetRecord,
  ProviderRecord,
} from "../../types/provider";
import { Icon, Icons, InlineError } from "../shared/ui";
import { MCPServerEditor } from "../shared/MCPServerEditor";

import {
  ExternalAgentConfigControls,
  HecateModelConfigControl,
  HecateProviderConfigControl,
  LockedHecateModelSnapshot,
} from "./ChatAgentControls";
import { ChatDictationControl } from "./ChatDictationControl";
import { ProjectRecipientPicker, useProjectRecipient } from "./ProjectRecipientPicker";
import { useTeammateDelegation } from "./useTeammateDelegation";
import { useTeammateGoal } from "./useTeammateGoal";
import { ChatNoticeInline } from "./ChatNotice";
import {
  appendPreparedChatFiles,
  ChatAttachmentDrafts,
  prepareChatFiles,
  type ChatAttachmentAcceptance,
} from "./ChatImageAttachments";
import { mergeAgentConfigOptions } from "./agentConfigOptions";
import { mcpServerFormEntriesToPayload } from "../../lib/mcp-server-form";

const COMPOSER_TEXTAREA_MAX_LINES = 10;
const COMPOSER_TEXTAREA_MIN_HEIGHT = 42;
// Only these actions are advertised. Older shortcuts remain valid when typed.
const COMPOSER_ACTIONS = [
  {
    name: "goal",
    description: "Work toward a goal",
    submitLabel: "Review goal",
    sourceLabel: "Project",
    icon: Icons.tasks,
  },
  {
    name: "remember",
    description: "Remember something",
    submitLabel: undefined,
    sourceLabel: "Private memory",
    icon: Icons.user,
  },
  {
    name: "plan",
    description: "Draft a project plan",
    submitLabel: "Draft plan",
    sourceLabel: "Project",
    icon: Icons.projects,
  },
  {
    name: "compact",
    description: "Summarize older messages",
    submitLabel: "Summarize",
    sourceLabel: "Hecate",
    icon: Icons.chat,
  },
] as const;
const HECATE_PROJECT_COMMAND_NAMES = new Set(["proposal", "plan", "work", "handoff", "review"]);
const HECATE_MESSAGE_COMMANDS = new Set([
  ...HECATE_PROJECT_COMMAND_NAMES,
  "goal",
  "diff",
  "model",
  "settings",
  "status",
  "context",
  "compact",
  "task",
  "project",
  "connections",
]);

type ComposerTextareaNumericStyle =
  | "paddingTop"
  | "paddingBottom"
  | "borderTopWidth"
  | "borderBottomWidth";

type HecateProviderOption = {
  id: string;
  name: string;
  healthy: boolean;
  kind?: string;
  configured?: boolean;
  disabledReason?: string;
};

type MessageCommandSuggestion = {
  kind: "external_agent" | "hecate";
  name: string;
  description?: string;
  inputHint?: string;
  sourceLabel?: string;
};

export type ChatComposerProps = {
  teammateLabel?: string;
  profileMemoryChange?: TeammateOutcomeTarget;
  linkedProjectName?: string;
  onMemoryConfirming?: () => void;
  // Active chat shape (derived in ChatView and threaded through here).
  isAgentChat: boolean;
  isHecateChat: boolean;
  isExternalAgentChat: boolean;
  hecateChatToolsEnabled: boolean;
  hecateTaskToolsAvailable: boolean;
  activeTurnKind: ChatTurnKind;
  activeSessionID: string;

  // Cross-region ref. ChatView owns creation so onSelectSession can
  // focus the textarea without reaching into composer internals.
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  goalDetailsRef?: RefObject<HTMLDetailsElement | null>;
  compactLayout?: boolean;

  // Composer gating.
  composerVisible: boolean;
  composerInputDisabled: boolean;
  workspaceModePending: boolean;
  composerRouteControlsDisabled: boolean;
  composerRepair: ChatSetupRepairState | null;
  suppressChatError?: boolean;
  messageControlsVisible: boolean;
  messageSendBlocked: boolean;
  sendDisabled: boolean;
  agentBusy: boolean;
  activeTurnCancellationAvailable: boolean;
  attachmentTurnInFlight: boolean;
  queueingMessage: boolean;
  attachmentAcceptance: ChatAttachmentAcceptance;
  attachmentsEnabled: boolean;
  attachmentsDisabledReason: string;
  imageAttachmentsEnabled: boolean;
  imageAttachmentsDisabledReason: string;
  attachmentSelectionScopeKey: string;
  selectedModelIssue: SelectedModelIssue | null;
  chatDiagnostic: ReturnType<typeof describeGatewayError>;

  // Hecate-chat config view.
  hecateAgentModelLocked: boolean;
  loadingTeammateModel: boolean;
  hecateChatProviderValue: string;
  hecateChatModelValue: string;
  hecateProviderOptions: HecateProviderOption[];
  hecateDisabledProviderReasons: Map<string, string>;
  selectableModels: ModelRecord[];
  onHecateModelChange: (model: string) => void;

  // Repair actions.
  chooseWorkspace: () => Promise<void> | void;
  openExternalAgentSetup: () => void;

  // Active task tracking + queue.
  activeHecateTaskID: string;
  activeHecateRunID: string;
  liveSteeringAvailable?: boolean;
  // Filtered to the active session — ChatView already does the filter.
  activeQueuedChatMessages: QueuedChatMessage[];
  projectProposalAvailable?: boolean;
  projectProposalDrafting?: boolean;
  workspaceChangesAvailable?: boolean;

  // User-message history feeds the arrow-key recall, derived in
  // ChatView from visibleMessages.
  messageHistory: string[];

  // Threaded from ChatView's own Props.
  onNavigate?: (workspace: "connections" | "tasks" | "overview" | "settings" | "projects") => void;
  onOpenTask?: (taskID: string, runID?: string) => void;
  onOpenTrace?: (requestID: string) => void;
  onDraftProjectProposal?: (request?: string) => void;
  onOpenWorkspaceChanges?: () => void;
  onOpenChatSettings?: () => void;
  onOpenLinkedProject?: () => void;
};

export function ChatComposer(props: ChatComposerProps) {
  const runtime = useRuntime();
  const chat = useChat();
  const providersAndModels = useProvidersAndModels();
  const settings = useSettings();
  const chatTarget = useChatTarget();
  const { actions: settingsActions } = useWiredSettingsActions();
  const chatActions = useChatActions({
    chatTarget,
    setNoticeMessage: settingsActions.setNoticeMessage,
  });
  // Pull the slice fields the composer reads. Destructured to keep the
  // rest of the component readable.
  const rawChatError = chat.state.chatError;
  const chatErrorAction = chat.state.chatErrorAction;
  const chatErrorCode = chat.state.chatErrorCode;
  const chatErrorRequestID = chat.state.chatErrorRequestID;
  const chatErrorStatus = chat.state.chatErrorStatus;
  const chatErrorTraceID = chat.state.chatErrorTraceID;
  const rawChatCancelling = chat.state.chatCancelling;
  const providerFilter = chat.state.providerFilter;
  const model = chat.state.model;
  const activeChatSession = chat.state.activeChatSession;
  const runtimeHeaders = runtime.state.runtimeHeaders;
  const providerPresets = providersAndModels.state.providerPresets;
  const providers = providersAndModels.state.providers;
  const selectedDraftAgent = providersAndModels.state.agentAdapters.find(
    (adapter) => adapter.id === chat.state.agentAdapterID,
  );
  const draftAgentConfigOptions = mergeAgentConfigOptions(
    selectedDraftAgent?.config_options ?? [],
    chat.state.agentConfigOptions,
  );
  const {
    isAgentChat,
    isHecateChat,
    isExternalAgentChat,
    hecateChatToolsEnabled,
    hecateTaskToolsAvailable,
    activeTurnKind,
    activeSessionID,
    textareaRef,
    compactLayout = false,
    composerVisible,
    composerInputDisabled,
    workspaceModePending,
    composerRouteControlsDisabled,
    composerRepair,
    suppressChatError = false,
    messageControlsVisible,
    messageSendBlocked,
    sendDisabled: setupSendDisabled,
    agentBusy,
    activeTurnCancellationAvailable,
    attachmentTurnInFlight,
    queueingMessage,
    attachmentAcceptance,
    attachmentsEnabled,
    attachmentsDisabledReason,
    imageAttachmentsEnabled,
    imageAttachmentsDisabledReason,
    attachmentSelectionScopeKey,
    selectedModelIssue,
    chatDiagnostic,
    hecateAgentModelLocked,
    loadingTeammateModel,
    hecateChatProviderValue,
    hecateChatModelValue,
    hecateProviderOptions,
    hecateDisabledProviderReasons,
    selectableModels,
    onHecateModelChange,
    chooseWorkspace,
    openExternalAgentSetup,
    activeHecateTaskID,
    activeHecateRunID,
    liveSteeringAvailable = false,
    activeQueuedChatMessages,
    projectProposalAvailable = false,
    projectProposalDrafting = false,
    workspaceChangesAvailable = false,
    messageHistory,
    onNavigate,
    onOpenTask,
    onOpenTrace,
    onDraftProjectProposal,
    onOpenWorkspaceChanges,
    onOpenChatSettings,
    onOpenLinkedProject,
  } = props;
  const recipient = useProjectRecipient();
  // A later transcript snapshot can have a different last sender, even for
  // the same teammate. Once composing, keep the exact reviewed address.
  const draftAddress = recipient?.address;
  const teammate =
    isHecateChat && activeSessionID === activeChatSession?.id
      ? activeChatSession.teammate
      : undefined;
  const target: TeammateOutcomeTarget | undefined = !teammate
    ? undefined
    : activeChatSession?.project_id
      ? recipient?.selected && draftAddress
        ? {
            scope: "project",
            teammate_id: draftAddress.teammateID,
            project_id: activeChatSession.project_id,
            membership_revision: draftAddress.expectedMembershipRevision,
          }
        : undefined
      : teammate.project_id
        ? undefined
        : { scope: "personal", teammate_id: teammate.id };
  const memory = useTeammateMemoryDraft(
    teammate ? activeSessionID : undefined,
    target,
    draftAddress,
  );
  const privateQueueItems = new Set(
    teammate ? activeQueuedChatMessages.filter((item) => teammateMemoryRequest(item.content)) : [],
  );
  const message = memory.text;
  const memoryLabel = recipient?.selected?.label ?? props.teammateLabel;
  const hasDraft = Boolean(message.trim() || chat.state.pendingChatAttachments.length);
  const { setProjectChatRecipient } = chat.actions;
  useEffect(() => {
    if (
      hasDraft &&
      draftAddress &&
      draftAddress.sessionID === activeSessionID &&
      chat.state.projectChatRecipient?.sessionID !== activeSessionID
    ) {
      setProjectChatRecipient(draftAddress);
    }
  }, [
    activeSessionID,
    chat.state.projectChatRecipient,
    draftAddress,
    hasDraft,
    setProjectChatRecipient,
  ]);
  const activeRecall = taskUsesLessons(activeChatSession);
  const staleRecall = Boolean(
    teammate && chatErrorStatus === 409 && chatErrorCode === "teammate.recall_stale",
  );
  const taskID = activeChatSession?.task_id ?? "";
  const recall = useTeammateRecall({
    owner: JSON.stringify([
      activeSessionID,
      activeChatSession?.task_id,
      draftAddress?.expectedExecutionRevision,
    ]),
    target,
    provider: providerFilter,
    resolvedProvider: teammate
      ? runtimeProviderForKey(providerFilter, providers, settings.state.config?.providers)?.name
      : undefined,
    model,
    disabled:
      composerRouteControlsDisabled ||
      agentBusy ||
      queueingMessage ||
      attachmentTurnInFlight ||
      chat.state.chatOwnershipMutationInFlight,
    chat: {
      active: activeRecall,
      stale: staleRecall,
      fresh: Boolean(teammate && chat.state.freshTaskBySessionID.get(activeSessionID) === taskID),
      setFresh: (fresh) => {
        chat.actions.setFreshTaskBySessionID((current) => {
          const next = new Map(current);
          if (fresh) next.set(activeSessionID, taskID);
          else next.delete(activeSessionID);
          return next;
        });
      },
    },
  });
  // An approved personal lesson can be reused by its owner in a project;
  // sharing or retirement can change any recipient's preview in that project.
  const lastChange = useRef(props.profileMemoryChange);
  useLayoutEffect(() => {
    const change = props.profileMemoryChange;
    if (lastChange.current === change) return;
    lastChange.current = change;
    if (
      change &&
      target &&
      (change.scope === "personal"
        ? change.teammate_id === target.teammate_id
        : change.project_id === target.project_id)
    ) {
      recall.clearPreview();
    }
  }, [props.profileMemoryChange, recall, target]);
  const pendingRecall =
    chat.state.chatTurnHasRecall && chat.state.chatTurnSessionID === activeSessionID;
  const recallBlocksQueue = Boolean(
    queueingMessage &&
    (activeRecall || pendingRecall || staleRecall || recall.token || recall.fresh),
  );
  const projectTurn = {
    recipient,
    session: teammate && activeChatSession?.project_id ? activeChatSession : undefined,
    provider: providerFilter,
    model,
    fresh: recall.fresh,
    privateLessons: Boolean(recall.token || (!recall.fresh && (activeRecall || staleRecall))),
    attachments: chat.state.pendingChatAttachments.length > 0,
    unavailable: Boolean(
      agentBusy ||
      queueingMessage ||
      attachmentTurnInFlight ||
      pendingRecall ||
      memory.request ||
      memory.reviewing ||
      composerRouteControlsDisabled ||
      chat.state.chatOwnershipMutationInFlight,
    ),
  };
  const delegation = useTeammateDelegation(projectTurn);
  const goal = useTeammateGoal({
    ...projectTurn,
    // Acceptance records a decision in this conversation. Only a new
    // launch needs to wait for work in a different foreground chat.
    acceptanceBlocked: Boolean(
      agentBusy ||
      chat.state.chatOwnershipMutationInFlight ||
      (chat.state.chatTurnActive &&
        (!chat.state.chatTurnSessionID || chat.state.chatTurnSessionID === activeSessionID)),
    ),
    unavailable:
      projectTurn.unavailable ||
      chat.state.chatLoading ||
      chat.state.chatTurnActive ||
      delegation.targets.length > 0 ||
      activeQueuedChatMessages.length > 0,
    message,
    focusMessage: () => textareaRef.current?.focus(),
    detailsRef: props.goalDetailsRef,
    accept: chatActions.acceptChatGoal,
  });
  const sendDisabled =
    setupSendDisabled ||
    goal.blocked ||
    Boolean(recipient && !recipient.selected) ||
    recall.mustStartFresh ||
    recallBlocksQueue;
  const chatCancelling =
    rawChatCancelling && chat.state.chatCancellingSessionID === activeSessionID;
  const [steeringSending, setSteeringSending] = useState(false);
  const memoryBlocked =
    !target ||
    !memoryLabel ||
    composerRouteControlsDisabled ||
    attachmentTurnInFlight ||
    steeringSending ||
    chat.state.chatOwnershipMutationInFlight;
  const anotherChatCancelling = rawChatCancelling && !chatCancelling;
  const stopActionLabel =
    activeTurnKind === "external_agent"
      ? "Stop coding agent"
      : activeTurnKind === "direct_model"
        ? "Stop model response"
        : "Stop active task";
  const stoppingStatusText =
    activeTurnKind === "external_agent"
      ? "Stopping coding agent..."
      : activeTurnKind === "direct_model"
        ? "Stopping model response..."
        : "Stopping active task...";
  const activeExternalAgentID =
    activeChatSession?.agent_id && activeChatSession.agent_id !== "hecate"
      ? activeChatSession.agent_id
      : "";
  const selectedActiveAgent = activeExternalAgentID
    ? providersAndModels.state.agentAdapters.find((adapter) => adapter.id === activeExternalAgentID)
    : undefined;
  const activeAgentConfigOptions = activeExternalAgentID
    ? mergeAgentConfigOptions(
        selectedActiveAgent?.config_options ?? [],
        activeChatSession?.config_options ?? [],
      )
    : [];
  const externalConfigSession = activeExternalAgentID
    ? { ...activeChatSession!, config_options: activeAgentConfigOptions }
    : isExternalAgentChat && draftAgentConfigOptions.length > 0
      ? {
          id: "__draft__",
          agent_id: chat.state.agentAdapterID,
          config_options: draftAgentConfigOptions,
        }
      : null;
  const draftMCPServerCount = mcpServerFormEntriesToPayload(chat.state.agentMCPServers, {
    includeApprovalPolicy: false,
  }).length;
  const chatError = suppressChatError ? "" : rawChatError;
  const composerNoticeVisible = Boolean(
    composerRepair || chatError || (isHecateChat && selectedModelIssue),
  );
  const awaitingApproval =
    isHecateChat &&
    activeSessionID === activeChatSession?.id &&
    activeChatSession.status === "awaiting_approval";
  let activeTurnStatusText = "";
  if (awaitingApproval && (agentBusy || attachmentTurnInFlight)) {
    activeTurnStatusText = attachmentTurnInFlight
      ? "New text stays in the composer until this turn ends."
      : "New messages will queue.";
  } else if (attachmentTurnInFlight) {
    activeTurnStatusText =
      "Chat is processing attached files. New text stays in the composer until the response finishes.";
  } else if (agentBusy) {
    activeTurnStatusText = isExternalAgentChat
      ? "Coding agent is working. New messages will queue."
      : "Hecate Chat is working. New messages will queue.";
  }
  const baselineComposerStatus = isExternalAgentChat
    ? "Coding agents run as your OS user in the selected workspace — no sandbox"
    : hecateTaskToolsAvailable
      ? activeChatSession?.teammate
        ? "Tools use task approvals and per-call sandboxing in this conversation’s managed workspace."
        : "Tools use task approvals and per-call sandboxing in the selected workspace."
      : "";
  const workspaceModeStatusText = workspaceModePending
    ? "Confirming workspace execution. Sending and chat settings are paused."
    : "";
  const composerStatusText =
    workspaceModeStatusText || activeTurnStatusText || baselineComposerStatus;
  const compactComposerStatusText = workspaceModeStatusText || activeTurnStatusText;
  const parsed = isHecateChat && !goal.request ? parseHecateMessageCommand(message) : null;
  const hecateCommand = parsed && HECATE_MESSAGE_COMMANDS.has(parsed.name) ? parsed : null;
  const showProposal =
    projectProposalAvailable &&
    !goal.request &&
    !memory.request &&
    !hecateCommand &&
    Boolean(message.trim());
  const composerFooterVisible =
    !compactLayout || Boolean(compactComposerStatusText || rawChatCancelling || showProposal);

  const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform);
  const modKey = isMac ? "⌘" : "Ctrl";
  const [modEnterMode, setModEnterMode] = usePersistedState<boolean>(
    "hecate.shiftEnterMode",
    (raw) => (raw === "1" ? true : raw === "0" ? false : null),
    false,
    { serialize: (v) => (v ? "1" : "0") },
  );
  const formRef = useRef<HTMLFormElement>(null);
  const messageHistoryCursorRef = useRef<number | null>(null);
  const messageHistoryPendingTextRef = useRef("");
  const commandOptionRefs = useRef<Array<HTMLDivElement | null>>([]);
  const commandListboxID = useId();
  const workspaceModeStatusID = useId();
  const [attachmentSelectionError, setAttachmentSelectionError] = useState("");
  const attachmentSelectionSequenceRef = useRef(0);
  const attachmentSelectionGenerationRef = useRef(0);
  const attachmentSelectionMountedRef = useRef(true);
  const attachmentSelectionContextKey = JSON.stringify([
    chatTarget,
    activeSessionID,
    recipient?.address?.teammateID,
    recipient?.address?.expectedMembershipRevision,
    recipient?.address?.expectedExecutionRevision,
    recipient?.selected?.expectedExecutionRevision,
    attachmentAcceptance,
    attachmentsEnabled,
    imageAttachmentsEnabled,
    imageAttachmentsDisabledReason,
    chat.state.providerFilter,
    chat.state.model,
    chat.state.agentAdapterID,
    hecateChatProviderValue,
    hecateChatModelValue,
    attachmentSelectionScopeKey,
  ]);
  const attachmentSelectionContextKeyRef = useRef(attachmentSelectionContextKey);
  if (attachmentSelectionContextKeyRef.current !== attachmentSelectionContextKey) {
    attachmentSelectionContextKeyRef.current = attachmentSelectionContextKey;
    attachmentSelectionGenerationRef.current += 1;
  }
  const previousPendingAttachmentCountRef = useRef(chat.state.pendingChatAttachments.length);
  const [commandPickerDismissed, setCommandPickerDismissed] = useState(false);
  const [activeCommandIndex, setActiveCommandIndex] = useState(0);
  const [composerFocused, setComposerFocused] = useState(false);
  const commandQuery = memory.request || goal.request ? null : messageCommandQuery(message);
  const canCompact = useMemo(() => hasOlderMessages(activeChatSession), [activeChatSession]);
  const actionsAvailable =
    isHecateChat &&
    !composerInputDisabled &&
    !composerRouteControlsDisabled &&
    !memory.reviewing &&
    !memory.request &&
    !goal.request &&
    !projectTurn.attachments;
  const availableActions = actionsAvailable
    ? COMPOSER_ACTIONS.filter(({ name }) => {
        switch (name) {
          case "goal":
            return goal.canStart;
          case "remember":
            return Boolean(teammate && !memoryBlocked);
          case "plan":
            return (
              projectProposalAvailable &&
              !projectProposalDrafting &&
              Boolean(onDraftProjectProposal)
            );
          case "compact":
            return Boolean(
              activeSessionID &&
              canCompact &&
              !projectTurn.unavailable &&
              !chat.state.chatLoading &&
              !chat.state.chatTurnActive &&
              !chatCancelling,
            );
        }
      })
    : [];
  const selectedAction = availableActions.find((action) => action.name === hecateCommand?.name);
  const commandSuggestions: MessageCommandSuggestion[] = [];
  if (commandQuery !== null) {
    const query = commandQuery.toLowerCase();
    for (const action of availableActions) {
      if (action.name.startsWith(query)) commandSuggestions.push({ kind: "hecate", ...action });
    }
    if (isExternalAgentChat) {
      for (const command of activeChatSession?.available_commands ?? []) {
        const name = externalAgentCommandName(command);
        if (!name || !name.toLowerCase().startsWith(query)) continue;
        commandSuggestions.push({
          kind: "external_agent",
          name,
          description: command.description,
          inputHint: command.input_hint,
          sourceLabel: "Coding agent",
        });
      }
    }
  }
  const phoneActions =
    compactLayout && !message.trimStart().startsWith("/")
      ? availableActions
          .filter(({ name }) => name !== "compact" || !message.trim())
          .map((action) => ({
            label: action.name === "remember" ? "Remember privately" : action.description,
            icon: action.icon,
            select: () => selectCommandSuggestion({ kind: "hecate", ...action }, message),
          }))
      : [];
  const commandPickerVisible =
    composerVisible && !commandPickerDismissed && commandSuggestions.length > 0;
  const activeCommandOptionID = commandPickerVisible
    ? `${commandListboxID}-option-${activeCommandIndex}`
    : undefined;

  useEffect(() => {
    setCommandPickerDismissed(false);
    setActiveCommandIndex(0);
  }, [activeSessionID, commandQuery]);

  useEffect(() => {
    attachmentSelectionMountedRef.current = true;
    return () => {
      attachmentSelectionMountedRef.current = false;
      attachmentSelectionGenerationRef.current += 1;
    };
  }, []);

  useEffect(() => {
    setAttachmentSelectionError("");
  }, [attachmentSelectionContextKey]);

  useEffect(() => {
    setActiveCommandIndex((current) =>
      commandSuggestions.length === 0 ? 0 : Math.min(current, commandSuggestions.length - 1),
    );
  }, [commandSuggestions.length]);

  useEffect(() => {
    commandOptionRefs.current = commandOptionRefs.current.slice(0, commandSuggestions.length);
  }, [commandSuggestions.length]);

  useEffect(() => {
    if (!commandPickerVisible) return;
    commandOptionRefs.current[activeCommandIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeCommandIndex, commandPickerVisible]);

  // Reset history navigation on session change. Scroll-side reset
  // lives in ChatView since it concerns the transcript surface.
  useEffect(() => {
    messageHistoryCursorRef.current = null;
    messageHistoryPendingTextRef.current = "";
    setAttachmentSelectionError("");
  }, [activeSessionID]);

  useEffect(() => {
    const previousCount = previousPendingAttachmentCountRef.current;
    const currentCount = chat.state.pendingChatAttachments.length;
    previousPendingAttachmentCountRef.current = currentCount;
    if (previousCount > 0 && currentCount === 0) {
      setAttachmentSelectionError("");
    }
  }, [chat.state.pendingChatAttachments.length]);

  useEffect(() => {
    const node = textareaRef.current;
    if (!node || !composerVisible) return;
    adjustComposerTextareaHeight(node);
  }, [composerVisible, message, textareaRef]);

  function setComposerText(value: string, cursorAtEnd = false) {
    memory.change(value);
    if (!cursorAtEnd) return;
    requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (!node) return;
      const end = node.value.length;
      node.setSelectionRange(end, end);
    });
  }

  function handleMessageChange(value: string) {
    messageHistoryCursorRef.current = null;
    memory.change(value);
  }

  function insertDictationTranscript(transcript: string) {
    const node = textareaRef.current;
    const selectionStart = node?.selectionStart ?? message.length;
    const selectionEnd = node?.selectionEnd ?? selectionStart;
    const insertion = insertTranscriptAtSelection(
      message,
      transcript,
      selectionStart,
      selectionEnd,
    );
    handleMessageChange(insertion.value);
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea || textarea.closest("[inert]")) return;
      textarea.focus();
      textarea.setSelectionRange(insertion.cursor, insertion.cursor);
    });
  }

  function openDictationSetup() {
    try {
      sessionStorage.setItem("hecate.connectionsFocus", "connections-dictation");
    } catch {
      // sessionStorage unavailable — navigation still works, just without
      // automatically bringing the transcription readiness card into view.
    }
    onNavigate?.("connections");
  }

  async function addPendingFiles(files: File[]) {
    if (chat.actions.isChatOwnershipMutationInFlight()) {
      setAttachmentSelectionError(
        "Wait for the current chat ownership change to finish before attaching files.",
      );
      return;
    }
    if (!attachmentsEnabled || files.length === 0) return;
    const selectionSequence = ++attachmentSelectionSequenceRef.current;
    const selectionGeneration = attachmentSelectionGenerationRef.current;
    const prepared = await prepareChatFiles(files, attachmentAcceptance, {
      imageInputEnabled: imageAttachmentsEnabled,
      imageInputDisabledReason: imageAttachmentsDisabledReason,
    });
    if (
      !attachmentSelectionMountedRef.current ||
      selectionGeneration !== attachmentSelectionGenerationRef.current
    ) {
      return;
    }
    if (chat.actions.isChatOwnershipMutationInFlight()) {
      if (selectionSequence === attachmentSelectionSequenceRef.current) {
        setAttachmentSelectionError(
          "Wait for the current chat ownership change to finish before attaching files.",
        );
      }
      return;
    }
    let selectionError = prepared.error;
    chat.actions.setPendingChatAttachments((current) => {
      const result = appendPreparedChatFiles(current, prepared, attachmentAcceptance);
      selectionError = result.error;
      return result.attachments;
    });
    if (selectionSequence === attachmentSelectionSequenceRef.current) {
      setAttachmentSelectionError(selectionError);
    }
  }

  function removePendingFile(id: string) {
    chat.actions.setPendingChatAttachments((current) =>
      current.filter((attachment) => attachment.id !== id),
    );
    setAttachmentSelectionError("");
  }

  function handleMessageHistoryKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (memory.request) return false;
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return false;
    if (messageHistory.length === 0) return false;

    const node = e.currentTarget;
    const selectionStart = node.selectionStart ?? 0;
    const selectionEnd = node.selectionEnd ?? 0;
    const hasSelection = selectionStart !== selectionEnd;
    const browsing = messageHistoryCursorRef.current !== null;
    const isEmpty = message.length === 0;
    const singleLine = !message.includes("\n");
    const atStart = selectionStart === 0 && selectionEnd === 0;
    const atEnd = selectionStart === message.length && selectionEnd === message.length;

    if (hasSelection) return false;

    if (e.key === "ArrowUp") {
      // Preserve normal multiline navigation unless the operator is
      // deliberately at the top of the composer or already browsing.
      if (!singleLine && !isEmpty && !atStart && !browsing) return false;
      e.preventDefault();
      if (!browsing) {
        messageHistoryPendingTextRef.current = message;
      }
      const current = messageHistoryCursorRef.current;
      const next = current === null ? messageHistory.length - 1 : Math.max(0, current - 1);
      messageHistoryCursorRef.current = next;
      setComposerText(messageHistory[next], true);
      return true;
    }

    if (!singleLine && !isEmpty && !atEnd && !browsing) return false;
    e.preventDefault();
    const current = messageHistoryCursorRef.current;
    if (current === null) return true;
    const next = current + 1;
    if (next >= messageHistory.length) {
      messageHistoryCursorRef.current = null;
      setComposerText(messageHistoryPendingTextRef.current, true);
      return true;
    }
    messageHistoryCursorRef.current = next;
    setComposerText(messageHistory[next], true);
    return true;
  }

  function selectCommandSuggestion(command: MessageCommandSuggestion, draft = "") {
    if (command.kind === "hecate" && command.name === "goal") {
      startGoalSetup(draft);
      return;
    }
    const nextMessage = messageCommandInsertion(command) + draft;
    if (!nextMessage) return;
    messageHistoryCursorRef.current = null;
    messageHistoryPendingTextRef.current = nextMessage;
    setCommandPickerDismissed(true);
    setComposerText(nextMessage, true);
    textareaRef.current?.focus();
  }

  function startGoalSetup(objective: string) {
    if (!goal.canStart) {
      settingsActions.setNoticeMessage(
        "error",
        "Choose an available project teammate and check Background goal requirements before using /goal.",
      );
      return;
    }
    messageHistoryCursorRef.current = null;
    messageHistoryPendingTextRef.current = objective;
    setComposerText(objective, true);
    goal.start();
  }

  function handleCommandPickerKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (!commandPickerVisible) return false;
    if (e.key === "Escape") {
      e.preventDefault();
      setCommandPickerDismissed(true);
      return true;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveCommandIndex((current) => (current + 1) % commandSuggestions.length);
      return true;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveCommandIndex(
        (current) => (current - 1 + commandSuggestions.length) % commandSuggestions.length,
      );
      return true;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      const command = commandSuggestions[activeCommandIndex];
      if (!command) return false;
      e.preventDefault();
      selectCommandSuggestion(command);
      return true;
    }
    return false;
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (composerInputDisabled) {
      if (e.key === "Enter") e.preventDefault();
      return;
    }
    if (handleCommandPickerKey(e)) return;
    if (handleMessageHistoryKey(e)) return;
    if (e.key !== "Enter") return;
    const modPressed = isMac ? e.metaKey : e.ctrlKey;

    if (compactLayout) {
      // Mobile Return is a newline. A hardware keyboard can still submit
      // explicitly, while the visible Send button remains the primary action.
      if (modPressed) {
        e.preventDefault();
        if (!workspaceModePending && !attachmentTurnInFlight) {
          formRef.current?.requestSubmit();
        }
      }
      return;
    }

    if (workspaceModePending) {
      const sendGesture = modEnterMode ? modPressed : !e.shiftKey && !modPressed;
      if (sendGesture) e.preventDefault();
      return;
    }

    if (attachmentTurnInFlight) {
      const sendGesture = modEnterMode ? modPressed : !e.shiftKey && !modPressed;
      if (sendGesture) e.preventDefault();
      return;
    }

    if (modEnterMode) {
      // ⌘/Ctrl+Enter sends; plain Enter is a newline (default behaviour)
      if (modPressed) {
        e.preventDefault();
        formRef.current?.requestSubmit();
      }
    } else {
      // Enter sends; Shift+Enter or ⌘/Ctrl+Enter inserts a newline
      if (e.shiftKey || modPressed) return;
      e.preventDefault();
      formRef.current?.requestSubmit();
    }
  }

  function handleSubmit(e: SyntheticEvent<HTMLFormElement>) {
    if (memory.request || memory.reviewing) {
      e.preventDefault();
      goal.clear();
      if (memoryBlocked || memory.reviewing) return;
      messageHistoryCursorRef.current = null;
      messageHistoryPendingTextRef.current = "";
      recall.clearPreview();
      memory.open();
      return;
    }
    if (steeringSending) {
      e.preventDefault();
      return;
    }
    if (workspaceModePending || attachmentTurnInFlight) {
      e.preventDefault();
      return;
    }
    // A local action must never turn into guidance or a queued prompt
    // because files were added or the destination became unavailable.
    if (hecateCommand) {
      e.preventDefault();
      if (projectTurn.attachments) {
        settingsActions.setNoticeMessage("error", "Remove attached files before using a command.");
        return;
      }
      if (hecateCommand.name === "goal") {
        startGoalSetup(hecateCommand.args);
        return;
      }
      attachmentSelectionGenerationRef.current += 1;
      delegation.clear();
      void handleHecateMessageCommand(hecateCommand);
      if (textareaRef.current) {
        textareaRef.current.style.height = "auto";
      }
      return;
    }
    // Keyboard submission uses requestSubmit() without a submitter, so the
    // disabled Send button alone cannot protect the message and attachments.
    if (sendDisabled) {
      e.preventDefault();
      return;
    }
    attachmentSelectionGenerationRef.current += 1;
    if (goal.request) {
      void chatActions.submitChat(e, {
        goal: goal.request,
        ...(goal.targets ? { delegation_targets: goal.targets } : {}),
        ...(recall.fresh ? { start_fresh: true } : {}),
      });
      goal.clear();
    } else if (delegation.targets.length) {
      void chatActions.submitChat(e, {
        delegation_targets: delegation.targets,
        ...(recall.fresh ? { start_fresh: true } : {}),
      });
      delegation.clear();
    } else if (recall.token || recall.fresh) {
      void chatActions.submitChat(e, {
        ...(recall.token ? { teammate_recall_token: recall.token } : {}),
        ...(recall.fresh ? { start_fresh: true } : {}),
      });
    } else if (activeRecall && teammate && activeChatSession?.task_id) {
      void chatActions.submitChat(e, { expected_recall_task_id: activeChatSession.task_id });
    } else {
      void chatActions.submitChat(e);
    }
    recall.submitted();
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
  }

  function clearLocalCommandMessage() {
    messageHistoryCursorRef.current = null;
    messageHistoryPendingTextRef.current = "";
    runtime.actions.setMessage("");
  }

  async function handleHecateMessageCommand(command: ParsedHecateMessageCommand) {
    const name = command.name;
    if (HECATE_PROJECT_COMMAND_NAMES.has(name)) {
      if (!projectProposalAvailable || projectProposalDrafting || !onDraftProjectProposal) {
        settingsActions.setNoticeMessage(
          "error",
          "This command needs an idle Hecate chat linked to a project.",
        );
        return;
      }
      if (!command.args) {
        settingsActions.setNoticeMessage("error", `Add a request after /${name}.`);
        return;
      }
      onDraftProjectProposal(projectAssistantRequestForHecateCommand(name, command.args));
      return;
    }

    switch (name) {
      case "diff":
        if (!workspaceChangesAvailable || !onOpenWorkspaceChanges) {
          settingsActions.setNoticeMessage("error", "Choose a workspace before using /diff.");
          return;
        }
        onOpenWorkspaceChanges();
        clearLocalCommandMessage();
        return;
      case "model":
      case "settings":
      case "status":
      case "context":
        if (!onOpenChatSettings) {
          settingsActions.setNoticeMessage("error", "Chat settings are not available here.");
          return;
        }
        onOpenChatSettings();
        clearLocalCommandMessage();
        return;
      case "compact": {
        if (command.args) {
          settingsActions.setNoticeMessage(
            "error",
            "Use /compact on its own. Save your draft first.",
          );
          return;
        }
        if (!activeSessionID) {
          settingsActions.setNoticeMessage("error", "Open a Hecate chat before using /compact.");
          return;
        }
        const { revision } = runtime.actions.getMessageSnapshot();
        if (
          (await chatActions.compactChatSession(activeSessionID)) &&
          runtime.actions.getMessageSnapshot().revision === revision
        ) {
          clearLocalCommandMessage();
        }
        return;
      }
      case "task":
        if (activeHecateTaskID && onOpenTask) {
          onOpenTask(activeHecateTaskID, activeHecateRunID);
          clearLocalCommandMessage();
          return;
        }
        if (onNavigate) {
          onNavigate("tasks");
          clearLocalCommandMessage();
          return;
        }
        settingsActions.setNoticeMessage("error", "Tasks are not available here.");
        return;
      case "project":
        if (!onOpenLinkedProject) {
          settingsActions.setNoticeMessage("error", "This command needs a linked project chat.");
          return;
        }
        onOpenLinkedProject();
        clearLocalCommandMessage();
        return;
      case "connections":
        if (!onNavigate) {
          settingsActions.setNoticeMessage("error", "Connections are not available here.");
          return;
        }
        onNavigate("connections");
        clearLocalCommandMessage();
        return;
    }
  }

  async function handleExternalAgentConfigChange(
    sessionID: string,
    configID: string,
    value: string | boolean,
  ): Promise<boolean> {
    if (sessionID !== "__draft__") {
      return chatActions.setChatConfigOption(sessionID, configID, value);
    }
    chat.actions.setAgentConfigOptions((current) =>
      updateDraftAgentConfigOptions(
        current.length > 0 ? current : draftAgentConfigOptions,
        configID,
        value,
      ),
    );
    return true;
  }

  function toggleModEnterMode() {
    setModEnterMode((v) => !v);
  }

  if (!composerVisible && !messageControlsVisible && !chatError && !selectedModelIssue) return null;

  return (
    <form
      ref={formRef}
      className="chat-composer"
      inert={!!memory.reviewing}
      onSubmit={handleSubmit}
      style={{
        borderTop: "1px solid var(--border)",
        padding: "10px 12px",
        background: "var(--bg1)",
        flexShrink: goal.request ? 1 : 0,
        overflowY: goal.request ? "auto" : undefined,
      }}
    >
      {!composerVisible && chatError && (
        <div style={{ marginBottom: 8 }}>
          <ChatErrorPanel
            message={chatError}
            provider={runtimeHeaders?.provider}
            code={chatErrorCode}
            action={chatErrorAction}
            requestID={chatErrorRequestID}
            status={chatErrorStatus ?? undefined}
            traceID={chatErrorTraceID}
            onOpenTrace={onOpenTrace}
            diagnostic={chatDiagnostic}
          />
        </div>
      )}
      {!composerVisible && isHecateChat && selectedModelIssue && (
        <div style={{ marginBottom: 0 }}>
          <SelectedModelReadinessNotice
            issue={selectedModelIssue}
            disabled={composerRouteControlsDisabled}
            onOpenProviders={() => onNavigate?.("connections")}
            onUseSuggestedModel={(model) => {
              chatActions.selectProviderRoute("auto");
              onHecateModelChange(model);
            }}
          />
        </div>
      )}
      {(messageControlsVisible || recipient || teammate) && (
        <fieldset
          aria-label={
            isExternalAgentChat ? "Coding agent message controls" : "Hecate message controls"
          }
          disabled={composerRouteControlsDisabled}
          style={{
            maxWidth: 820,
            margin: composerVisible ? "0 auto 8px" : "0 auto",
            display: "flex",
            justifyContent: "flex-start",
            flexWrap: "wrap",
            gap: 6,
            border: 0,
            minWidth: 0,
            padding: 0,
          }}
        >
          {recipient && (
            <ProjectRecipientPicker
              key={recipient.sessionID}
              recipient={recipient}
              disabled={
                composerRouteControlsDisabled ||
                Boolean(memory.request && target) ||
                attachmentTurnInFlight ||
                chat.state.chatOwnershipMutationInFlight
              }
            />
          )}
          {loadingTeammateModel ? (
            <span role="status" style={{ color: "var(--t1)", fontSize: 12, lineHeight: "28px" }}>
              Loading models…
            </span>
          ) : !messageControlsVisible ? null : isExternalAgentChat ? (
            <>
              <ExternalAgentConfigControls
                session={externalConfigSession}
                disabled={composerRouteControlsDisabled}
                onChange={handleExternalAgentConfigChange}
                placement="composer"
              />
              {!activeExternalAgentID && (
                <details
                  style={{
                    width: "100%",
                    maxWidth: 520,
                    border: "1px solid var(--border)",
                    borderRadius: "var(--radius-sm)",
                    background: "var(--bg1)",
                    padding: "6px 8px",
                  }}
                >
                  <summary
                    style={{
                      cursor: "pointer",
                      color: "var(--t2)",
                      fontFamily: "var(--font-mono)",
                      fontSize: 11,
                    }}
                  >
                    MCP servers{draftMCPServerCount > 0 ? ` x ${draftMCPServerCount}` : ""}
                  </summary>
                  <div style={{ marginTop: 8 }}>
                    <MCPServerEditor
                      entries={chat.state.agentMCPServers}
                      onChange={chat.actions.setAgentMCPServers}
                      label=""
                      includeApprovalPolicy={false}
                      compact
                    />
                  </div>
                </details>
              )}
            </>
          ) : hecateAgentModelLocked ? (
            <LockedHecateModelSnapshot
              isTeammate={Boolean(activeChatSession?.teammate)}
              provider={providerLabelForHecateChat(
                hecateChatProviderValue,
                settings.state.config?.providers,
                providerPresets,
                providers,
              )}
              model={hecateChatModelValue}
            />
          ) : (
            <>
              <HecateProviderConfigControl
                value={hecateChatProviderValue}
                onChange={(v) => chatActions.selectProviderRoute(v as typeof providerFilter)}
                options={hecateProviderOptions}
              />
              <HecateModelConfigControl
                value={model}
                onChange={onHecateModelChange}
                models={selectableModels}
                presets={providerPresets}
                configuredProviders={settings.state.config?.providers}
                runtimeProviders={providers}
                showProvider={false}
                disabledProviders={hecateDisabledProviderReasons}
              />
            </>
          )}
          {!goal.request && delegation.controls}
          {goal.controls}
          {!loadingTeammateModel && !goal.request && recall.controls}
        </fieldset>
      )}
      {composerVisible && (
        <>
          {activeQueuedChatMessages.length > 0 && (
            <div
              aria-label="Queued messages"
              style={{
                maxWidth: 820,
                margin: "0 auto 8px",
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-sm)",
                background: "var(--bg2)",
                padding: "7px 9px",
                display: "grid",
                gap: 6,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <span
                  style={{
                    color: "var(--t2)",
                    fontFamily: "var(--font-mono)",
                    fontSize: 10,
                    textTransform: "uppercase",
                    letterSpacing: "0.08em",
                  }}
                >
                  Queued next
                </span>
                <span style={{ color: "var(--t3)", fontSize: 11 }}>
                  {activeQueuedChatMessages.some(
                    (queued) => queued.delivery_storage_failed === true,
                  )
                    ? "browser storage failed — retry save or remove"
                    : activeQueuedChatMessages.some(
                          (queued) => queued.delivery_storage_conflict === "ready_replacement",
                        )
                      ? "queue id conflict — remove and submit again"
                      : privateQueueItems.size > 0
                        ? "private requests cannot be queued"
                        : activeQueuedChatMessages.some(
                              (queued) => queued.delivery_state === "submitting",
                            )
                          ? "sending queued item…"
                          : activeQueuedChatMessages.some(
                                (queued) => queued.delivery_state === "reconcile_required",
                              )
                            ? "check delivery status before retrying"
                            : activeRecall
                              ? "queue paused while private lessons are active — start fresh to resume"
                              : activeQueuedChatMessages.some(
                                    (queued) => queued.delivery_state === "retryable",
                                  )
                                ? "review the failed item before retrying"
                                : "will send when current work finishes"}
                </span>
              </div>
              {activeQueuedChatMessages.map((queued, index) => (
                <div
                  key={queued.id}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "auto minmax(0, 1fr) auto",
                    alignItems: "center",
                    gap: 8,
                    color: "var(--t0)",
                    fontSize: 12,
                  }}
                >
                  <span
                    style={{ color: "var(--teal)", fontFamily: "var(--font-mono)", fontSize: 10 }}
                  >
                    #{index + 1}
                    {queued.teammate_id && (
                      <span style={{ display: "block", maxWidth: 100, overflowWrap: "anywhere" }}>
                        @
                        {recipient?.choices.find(
                          (item) =>
                            item.value === queued.teammate_id &&
                            item.revision === queued.expected_membership_revision &&
                            item.expectedExecutionRevision === queued.expected_execution_revision,
                        )?.label ?? queued.teammate_id.slice(-8)}
                      </span>
                    )}
                  </span>
                  <textarea
                    aria-label={`Queued message ${index + 1}`}
                    className="queued-chat-message-input"
                    value={queued.content}
                    disabled={queued.delivery_state === "submitting"}
                    readOnly={
                      queued.delivery_state === "reconcile_required" ||
                      privateQueueItems.has(queued)
                    }
                    onChange={(event) => {
                      if (privateQueueItems.has(queued)) return;
                      const value = event.target.value;
                      if (teammate && teammateMemoryRequest(value)) {
                        // Don't auto-send a prompt the operator tried to replace.
                        event.currentTarget.blur();
                        chat.actions.setQueuedChatMessages((items) =>
                          items.map((item) =>
                            item.id === queued.id &&
                            item.content === queued.content &&
                            !item.delivery_state
                              ? { ...item, delivery_state: "retryable" }
                              : item,
                          ),
                        );
                        settingsActions.setNoticeMessage(
                          "error",
                          "Use Message to review private memory. The queued edit was not saved.",
                        );
                        return;
                      }
                      chat.actions.updateQueuedChatMessage(queued.id, value);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey) event.preventDefault();
                    }}
                    rows={Math.min(4, Math.max(1, queued.content.split("\n").length))}
                    style={{
                      minWidth: 0,
                      width: "100%",
                      resize: "vertical",
                      borderRadius: "var(--radius-sm)",
                      color: "var(--t0)",
                      font: "inherit",
                      padding: "3px 6px",
                      outline: "none",
                    }}
                  />
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    {!privateQueueItems.has(queued) &&
                      queued.delivery_state === "reconcile_required" &&
                      queued.delivery_storage_conflict !== "ready_replacement" && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          aria-label={`Check queued message ${index + 1} delivery status`}
                          disabled={chat.state.chatLoading || chatCancelling}
                          onClick={() => void chatActions.reconcileQueuedChatMessage(queued.id)}
                          style={{
                            padding: "2px 6px",
                            fontFamily: "var(--font-mono)",
                            fontSize: 10,
                          }}
                        >
                          check status
                        </button>
                      )}
                    {privateQueueItems.has(queued) ? (
                      <span role="status" style={{ maxWidth: 180 }}>
                        {queued.delivery_storage_fenced || queued.delivery_state === "submitting"
                          ? "Replay blocked. Check the original tab and transcript. Delivery is uncertain."
                          : "Private request blocked. Remove it and use Message."}
                      </span>
                    ) : (
                      queued.delivery_state === "retryable" && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          aria-label={`Retry queued message ${index + 1}`}
                          disabled={activeRecall}
                          onClick={() => chat.actions.retryQueuedChatMessage(queued.id)}
                          style={{
                            padding: "2px 6px",
                            fontFamily: "var(--font-mono)",
                            fontSize: 10,
                          }}
                        >
                          retry
                        </button>
                      )
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-label={`Remove queued message ${index + 1}`}
                      disabled={
                        queued.delivery_state === "submitting" ||
                        queued.delivery_storage_fenced === true
                      }
                      title={
                        queued.delivery_storage_fenced && !privateQueueItems.has(queued)
                          ? "Check delivery status before removing a queued item observed from another tab or reload."
                          : undefined
                      }
                      onClick={() => chat.actions.removeQueuedChatMessage(queued.id)}
                      style={{
                        padding: "2px 6px",
                        fontFamily: "var(--font-mono)",
                        fontSize: 10,
                      }}
                    >
                      remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div
            className="chat-composer-surface"
            aria-label="Message composer"
            role="group"
            style={{
              maxWidth: 820,
              margin: "0 auto",
              position: "relative",
              border: `1px solid ${composerFocused ? "var(--teal)" : "var(--border)"}`,
              borderRadius: "var(--radius)",
              background: "var(--bg3)",
              boxShadow: composerFocused ? "0 0 0 1px var(--teal-bg)" : "none",
              transition: "border-color 0.1s, box-shadow 0.1s",
              opacity: composerInputDisabled ? 0.72 : undefined,
            }}
            onFocusCapture={() => setComposerFocused(true)}
            onBlurCapture={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setComposerFocused(false);
              }
            }}
          >
            <div
              role="combobox"
              aria-controls={commandPickerVisible ? commandListboxID : undefined}
              aria-expanded={commandPickerVisible}
              aria-haspopup="listbox"
              aria-label="Message command picker"
              style={{ position: "relative" }}
            >
              {commandPickerVisible && (
                <div
                  id={commandListboxID}
                  role="listbox"
                  aria-label="Message commands"
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    bottom: "calc(100% + 6px)",
                    zIndex: 5,
                    border: "1px solid var(--border)",
                    borderRadius: "var(--radius-sm)",
                    background: "var(--bg2)",
                    boxShadow: "0 10px 28px rgba(0, 0, 0, 0.28)",
                    maxHeight: "min(60vh, 520px)",
                    overflowY: "auto",
                    overscrollBehavior: "contain",
                    scrollbarGutter: "stable",
                    touchAction: "pan-y",
                    padding: 4,
                    display: "grid",
                    gap: 2,
                  }}
                  onWheel={(event) => event.stopPropagation()}
                >
                  {commandSuggestions.map((command, index) => {
                    const commandText = messageCommandInsertion(command).trim();
                    const selected = index === activeCommandIndex;
                    return (
                      <div
                        key={`${command.kind}:${command.name}:${index}`}
                        ref={(node) => {
                          commandOptionRefs.current[index] = node;
                        }}
                        id={`${commandListboxID}-option-${index}`}
                        role="option"
                        aria-label={`Insert ${commandText} command`}
                        aria-selected={selected}
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseMove={() => setActiveCommandIndex(index)}
                        onClick={() => selectCommandSuggestion(command)}
                        style={{
                          width: "100%",
                          border: "none",
                          borderRadius: "var(--radius-sm)",
                          background: selected ? "var(--bg4)" : "transparent",
                          color: "var(--t0)",
                          cursor: "pointer",
                          display: "grid",
                          gridTemplateColumns: "minmax(84px, auto) minmax(0, 1fr) auto",
                          alignItems: "center",
                          gap: 10,
                          padding: "7px 8px",
                          textAlign: "left",
                        }}
                      >
                        <span
                          style={{
                            color: selected ? "var(--teal)" : "var(--t1)",
                            fontFamily: "var(--font-mono)",
                            fontSize: 12,
                            minWidth: 0,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {commandText}
                        </span>
                        <span
                          style={{
                            color: "var(--t1)",
                            fontSize: 12,
                            minWidth: 0,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {messageCommandDetail(command)}
                        </span>
                        {command.sourceLabel && (
                          <span
                            style={{
                              color: "var(--t1)",
                              fontFamily: "var(--font-mono)",
                              fontSize: 11,
                              textTransform: "uppercase",
                              letterSpacing: 0,
                              minWidth: 0,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {command.sourceLabel}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              <textarea
                ref={textareaRef}
                className="chat-composer-message"
                aria-label="Message"
                autoComplete={teammate ? "off" : undefined}
                spellCheck={teammate ? false : undefined}
                aria-activedescendant={activeCommandOptionID}
                aria-controls={commandPickerVisible ? commandListboxID : undefined}
                aria-haspopup="listbox"
                aria-disabled={composerInputDisabled || undefined}
                readOnly={composerInputDisabled}
                value={message}
                onChange={(e) => handleMessageChange(e.target.value)}
                onKeyDown={handleKeyDown}
                onPaste={(event) => {
                  const files = Array.from(event.clipboardData.files);
                  if (files.length > 0) void addPendingFiles(files);
                }}
                placeholder={
                  goal.request
                    ? goal.request.action === "continue"
                      ? "Add guidance for the next steps…"
                      : "Describe the goal and how to verify it…"
                    : "Message…"
                }
                rows={1}
                style={{
                  width: "100%",
                  background: "transparent",
                  border: "none",
                  borderRadius: "var(--radius) var(--radius) 0 0",
                  color: "var(--t0)",
                  fontFamily: "var(--font-sans)",
                  fontSize: 15,
                  boxSizing: "border-box",
                  padding: "12px 14px 7px",
                  outline: "none",
                  resize: "none",
                  lineHeight: 1.5,
                  minHeight: COMPOSER_TEXTAREA_MIN_HEIGHT,
                  overflowY: "hidden",
                  cursor: composerInputDisabled ? "wait" : undefined,
                }}
                onInput={(e) => adjustComposerTextareaHeight(e.target as HTMLTextAreaElement)}
              />
            </div>
            <div className="chat-composer-actions" aria-label="Composer actions" role="group">
              <ChatAttachmentDrafts
                key={`attachments-${activeSessionID}`}
                actions={phoneActions}
                attachments={chat.state.pendingChatAttachments}
                acceptance={attachmentAcceptance}
                enabled={attachmentsEnabled}
                disabledReason={attachmentsDisabledReason}
                describedBy={workspaceModePending ? workspaceModeStatusID : undefined}
                error={attachmentSelectionError}
                compact
                nativeTextToolsEnabled={isHecateChat && hecateChatToolsEnabled}
                onAddFiles={(files) => void addPendingFiles(files)}
                onRemove={removePendingFile}
              />
              <ChatDictationControl
                key={activeSessionID || "new-chat"}
                disabled={composerInputDisabled || !!memory.reviewing}
                onOpenConnections={onNavigate ? openDictationSetup : undefined}
                onTranscript={insertDictationTranscript}
              />
              {liveSteeringAvailable && !memory.request && !hecateCommand && (
                <button
                  className="btn btn-ghost btn-sm chat-composer-touch-action"
                  type="button"
                  aria-label="Send guidance now"
                  aria-busy={steeringSending}
                  disabled={
                    sendDisabled || steeringSending || chat.state.pendingChatAttachments.length > 0
                  }
                  title="Add text guidance to the current run at its next safe boundary. The current operation continues; send files after this run finishes."
                  onClick={async () => {
                    if (steeringSending || !activeHecateTaskID || !activeHecateRunID) return;
                    setSteeringSending(true);
                    try {
                      await chatActions.steerActiveRun(activeHecateTaskID, activeHecateRunID);
                    } finally {
                      setSteeringSending(false);
                    }
                  }}
                >
                  {steeringSending ? "Sending…" : "Send now"}
                </button>
              )}
              {memory.request ? (
                <button
                  type="submit"
                  className="btn btn-primary btn-sm chat-composer-touch-action chat-composer-send"
                  aria-haspopup="dialog"
                  disabled={memoryBlocked}
                >
                  Review memory
                </button>
              ) : goal.label || selectedAction ? (
                <button
                  type="submit"
                  className="btn btn-primary btn-sm chat-composer-touch-action chat-composer-send"
                  disabled={
                    steeringSending ||
                    (selectedAction
                      ? selectedAction.name === "plan" && !hecateCommand?.args
                      : sendDisabled)
                  }
                >
                  {goal.label ?? selectedAction?.submitLabel}
                </button>
              ) : (
                <button
                  className="chat-composer-touch-action chat-composer-send"
                  type="submit"
                  aria-describedby={workspaceModePending ? workspaceModeStatusID : undefined}
                  aria-label={
                    workspaceModePending
                      ? "Wait for workspace execution confirmation"
                      : attachmentTurnInFlight
                        ? "Wait for attachment response"
                        : queueingMessage
                          ? "Queue message"
                          : "Send message"
                  }
                  disabled={sendDisabled || steeringSending}
                  title={
                    workspaceModePending
                      ? "Wait for Hecate to confirm workspace execution before sending"
                      : attachmentTurnInFlight
                        ? "Wait for the attachment response before sending this message"
                        : queueingMessage
                          ? "Queue this message after current work finishes"
                          : messageSendBlocked
                            ? "Complete chat setup before sending"
                            : "Send message"
                  }
                  style={{
                    width: 32,
                    height: 32,
                    flexShrink: 0,
                    borderRadius: "50%",
                    background: !sendDisabled ? "var(--teal)" : "var(--bg4)",
                    border: "none",
                    cursor: !sendDisabled ? "pointer" : "default",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    transition: "background 0.1s",
                    color: !sendDisabled ? "var(--bg0)" : "var(--t3)",
                  }}
                >
                  <Icon d={Icons.send} size={14} />
                </button>
              )}
            </div>
          </div>
          {memory.request && (
            <p
              role="status"
              style={{
                maxWidth: 820,
                margin: "6px auto 0",
                color: "var(--t1)",
                fontSize: 12,
                overflowWrap: "anywhere",
              }}
            >
              {target
                ? `Private memory · ${memoryLabel} · ${target.scope === "project" ? props.linkedProjectName : "Personal"}`
                : "Choose a current teammate to review private memory."}
              {" · Not sent to chat."}
              {chat.state.pendingChatAttachments.length > 0 && " Files stay in the composer."}
              {memory.restored && " A restored message is waiting behind this draft."}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  memory.change("");
                  textareaRef.current?.focus();
                }}
              >
                Clear private draft
              </button>
            </p>
          )}
          {!memory.request && recallBlocksQueue && (
            <p
              role="status"
              style={{ maxWidth: 820, margin: "6px auto 0", color: "var(--t2)", fontSize: 11 }}
            >
              Wait for the current turn to finish. Private lesson choices cannot be queued.
            </p>
          )}
          {!memory.request &&
            !recallBlocksQueue &&
            isHecateChat &&
            activeHecateTaskID &&
            queueingMessage && (
              <p style={{ maxWidth: 820, margin: "6px auto 0", color: "var(--t2)", fontSize: 11 }}>
                {recipient
                  ? "The selected teammate will receive this message after the current run."
                  : liveSteeringAvailable
                    ? "Send now adds text guidance after the current operation. Queue message starts a follow-up after this run."
                    : "Live guidance is unavailable while approval is pending. Resolve the approval or queue a follow-up."}
              </p>
            )}
          {composerNoticeVisible && (
            <div
              aria-label="Composer notices"
              style={{ maxWidth: 820, margin: "6px auto 0", display: "grid", gap: 6 }}
            >
              {composerRepair && (
                <ChatSetupRepairNotice
                  repair={composerRepair}
                  onAction={(repair) => {
                    if (repair.action === "choose_workspace") {
                      void chooseWorkspace();
                    } else if (repair.action === "open_agent_setup") {
                      openExternalAgentSetup();
                    } else if (repair.action === "open_connections") {
                      onNavigate?.("connections");
                    }
                  }}
                />
              )}
              {chatError && (
                <ChatErrorPanel
                  message={chatError}
                  provider={runtimeHeaders?.provider}
                  code={chatErrorCode}
                  action={chatErrorAction}
                  requestID={chatErrorRequestID}
                  status={chatErrorStatus ?? undefined}
                  traceID={chatErrorTraceID}
                  onOpenTrace={onOpenTrace}
                  diagnostic={chatDiagnostic}
                />
              )}
              {isHecateChat && selectedModelIssue && (
                <SelectedModelReadinessNotice
                  issue={selectedModelIssue}
                  disabled={composerRouteControlsDisabled}
                  onOpenProviders={() => onNavigate?.("connections")}
                  onUseSuggestedModel={(model) => {
                    chatActions.selectProviderRoute("auto");
                    onHecateModelChange(model);
                  }}
                />
              )}
            </div>
          )}
          {isAgentChat && rawChatCancelling && (
            <div
              aria-atomic="true"
              aria-live="polite"
              role="status"
              style={{
                maxWidth: 820,
                margin: "6px auto 0",
                color: "var(--t3)",
                fontFamily: "var(--font-mono)",
                fontSize: 11,
              }}
            >
              {chatCancelling
                ? stoppingStatusText
                : "Another chat is stopping. Wait for that request to finish."}
            </div>
          )}
          {composerFooterVisible && (
            <div className="chat-composer-status-row">
              <span
                className="chat-composer-status"
                id={workspaceModePending ? workspaceModeStatusID : undefined}
                aria-atomic={workspaceModePending || undefined}
                aria-label={
                  workspaceModePending
                    ? "Workspace execution status"
                    : agentBusy
                      ? "Current work status"
                      : undefined
                }
                aria-live={workspaceModePending ? "polite" : undefined}
                role={workspaceModePending ? "status" : undefined}
                style={{
                  color: agentBusy ? "var(--amber)" : "var(--t3)",
                }}
              >
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
                  {compactLayout ? compactComposerStatusText : composerStatusText}
                </span>
                {agentBusy && onOpenTask && activeHecateTaskID && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => onOpenTask(activeHecateTaskID, activeHecateRunID)}
                    style={{
                      flexShrink: 0,
                      fontFamily: "var(--font-mono)",
                      fontSize: 10,
                      padding: "2px 6px",
                      color: "var(--amber)",
                    }}
                  >
                    Open task
                  </button>
                )}
                {(agentBusy || chatCancelling) &&
                  (activeTurnCancellationAvailable || chatCancelling) && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-label={chatCancelling ? stoppingStatusText : stopActionLabel}
                      title={
                        chatCancelling
                          ? stoppingStatusText
                          : anotherChatCancelling
                            ? "Another chat is stopping. Wait for that request to finish."
                            : stopActionLabel
                      }
                      onClick={chatActions.cancelAgentChat}
                      disabled={rawChatCancelling}
                      style={{
                        flexShrink: 0,
                        fontFamily: "var(--font-mono)",
                        fontSize: 10,
                        padding: "2px 6px",
                        color: "var(--danger)",
                      }}
                    >
                      Stop
                    </button>
                  )}
                {showProposal && onDraftProjectProposal && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    aria-label="Draft Project Assistant proposal from message"
                    disabled={projectProposalDrafting}
                    title="Draft a Project Assistant proposal from this message"
                    onClick={() => onDraftProjectProposal()}
                    style={{
                      flexShrink: 0,
                      fontFamily: "var(--font-mono)",
                      fontSize: 10,
                      padding: "2px 6px",
                      color: "var(--teal)",
                    }}
                  >
                    <Icon d={Icons.projects} size={12} />
                    {projectProposalDrafting ? "Drafting..." : "Draft proposal"}
                  </button>
                )}
              </span>
              {!compactLayout && (
                <button
                  type="button"
                  onClick={toggleModEnterMode}
                  title={
                    modEnterMode
                      ? "Enter inserts a new line. Switch to Enter."
                      : `Shift+Enter inserts a new line. Switch to ${modKey}+Enter.`
                  }
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: 10,
                    color: "var(--t3)",
                    background: "none",
                    border: "none",
                    cursor: "pointer",
                    padding: 0,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}
                >
                  {modEnterMode ? `${modKey}+↵` : "↵"} {memory.request ? "to review" : "to send"}
                </button>
              )}
            </div>
          )}
        </>
      )}
      {memory.reviewing && target && memoryLabel && (
        <TeammateMemory
          target={target}
          label={memoryLabel}
          projectName={props.linkedProjectName}
          onConfirming={(pending) => {
            if (pending) props.onMemoryConfirming?.();
          }}
          conversation={{
            request: memory.reviewing,
            returnFocusRef: textareaRef,
            onClose: memory.close,
            onSaved: () => {
              memory.close();
              settingsActions.setNoticeMessage("success", "Private memory updated.");
            },
          }}
        />
      )}
    </form>
  );
}

function adjustComposerTextareaHeight(textarea: HTMLTextAreaElement) {
  const maxHeight = composerTextareaMaxHeight(textarea);
  const borderHeight =
    numericStyleValue(textarea, "borderTopWidth") +
    numericStyleValue(textarea, "borderBottomWidth");
  textarea.style.height = "auto";
  const nextHeight = Math.min(
    Math.max(textarea.scrollHeight + borderHeight, COMPOSER_TEXTAREA_MIN_HEIGHT),
    maxHeight,
  );
  textarea.style.height = `${nextHeight}px`;
  textarea.style.overflowY = textarea.scrollHeight + borderHeight > maxHeight ? "auto" : "hidden";
}

function composerTextareaMaxHeight(textarea: HTMLTextAreaElement) {
  const style = window.getComputedStyle(textarea);
  const fontSize = Number.parseFloat(style.fontSize) || 13;
  const parsedLineHeight = Number.parseFloat(style.lineHeight);
  const lineHeight = Number.isFinite(parsedLineHeight)
    ? style.lineHeight.endsWith("px")
      ? parsedLineHeight
      : parsedLineHeight * fontSize
    : fontSize * 1.5;
  const paddingHeight =
    numericStyleValue(textarea, "paddingTop") + numericStyleValue(textarea, "paddingBottom");
  const borderHeight =
    numericStyleValue(textarea, "borderTopWidth") +
    numericStyleValue(textarea, "borderBottomWidth");
  return Math.ceil(lineHeight * COMPOSER_TEXTAREA_MAX_LINES + paddingHeight + borderHeight);
}

function numericStyleValue(element: HTMLElement, property: ComposerTextareaNumericStyle) {
  return Number.parseFloat(window.getComputedStyle(element)[property]) || 0;
}

// Picker parsing and submit routing are intentionally separate: the picker
// reads an in-progress command token, while submit routing needs full args.
function messageCommandQuery(message: string): string | null {
  if (!message.startsWith("/")) return null;
  const query = message.slice(1);
  if (/\s/.test(query)) return null;
  return query;
}

function externalAgentCommandName(command: ChatAvailableCommandRecord) {
  return command.name.trim().replace(/^\/+/, "");
}

// Mirror the manual compaction window in internal/chat/compaction.go for
// discovery only. The runtime still checks history boundaries and eligibility.
function hasOlderMessages(session?: ChatSessionRecord | null) {
  const messages = session?.messages ?? [];
  const through = session?.context_summary?.through_message_id;
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (through && message.id === through) break;
    if (
      message.role === "assistant" &&
      !["completed", "failed", "cancelled"].includes(message.status ?? "")
    )
      continue;
    if (message.content.trim() && ++count > 8) return true;
  }
  return false;
}

function messageCommandInsertion(command: MessageCommandSuggestion) {
  const name = command.name;
  return name ? `/${name} ` : "";
}

function messageCommandDetail(command: MessageCommandSuggestion) {
  const description = command.description?.trim();
  if (description) return description;
  return command.inputHint?.trim() ?? "";
}

type ParsedHecateMessageCommand = {
  name: string;
  args: string;
};

function parseHecateMessageCommand(message: string): ParsedHecateMessageCommand | null {
  if (!message.startsWith("/")) return null;
  const match = message.match(/^\/([A-Za-z][\w-]*)(?:\s+([\s\S]*))?$/);
  if (!match) return null;
  return {
    name: match[1].toLowerCase(),
    args: (match[2] ?? "").trim(),
  };
}

function projectAssistantRequestForHecateCommand(name: string, request: string) {
  switch (name) {
    case "work":
      return `Create project work from this chat request:\n\n${request}`;
    case "handoff":
      return `Draft a project handoff from this chat request:\n\n${request}`;
    case "review":
      return `Draft a project review request from this chat request:\n\n${request}`;
    default:
      return request;
  }
}

export function ChatErrorPanel({
  message,
  provider,
  code,
  action,
  requestID,
  status,
  traceID,
  onOpenTrace,
  diagnostic,
}: {
  message: string;
  provider?: string;
  code?: string;
  action?: string;
  requestID?: string;
  status?: number;
  traceID?: string;
  onOpenTrace?: (requestID: string) => void;
  diagnostic: ReturnType<typeof describeGatewayError>;
}) {
  const label = formatErrorCode(code, status);
  const recommendedAction = action || diagnostic?.action || "";
  if (!diagnostic) {
    return <InlineError message={`${provider ? `[${provider}] ` : ""}${message}`} />;
  }
  const tone = diagnostic.tone === "warning" ? "warning" : "danger";
  const vars = chatErrorPanelToneVars(tone);
  const showTechnicalLabel = code !== "chat.workspace_required";

  return (
    <div
      role={tone === "warning" ? "status" : "alert"}
      aria-live={tone === "warning" ? "polite" : undefined}
      style={{
        border: `1px solid ${vars.border}`,
        background: vars.bg,
        borderRadius: "var(--radius)",
        padding: "9px 11px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: vars.fg }}>{diagnostic.title}</span>
        {label && showTechnicalLabel && (
          <span
            style={{
              marginLeft: "auto",
              fontFamily: "var(--font-mono)",
              fontSize: 10,
              color: vars.fg,
            }}
          >
            {label}
          </span>
        )}
      </div>
      <div style={{ fontSize: 12, color: "var(--t0)", lineHeight: 1.45 }}>{message}</div>
      {recommendedAction && (
        <div style={{ fontSize: 11, color: "var(--t2)", lineHeight: 1.45, marginTop: 5 }}>
          {provider ? `${provider}: ` : ""}
          {recommendedAction}
        </div>
      )}
      {(requestID || traceID) && (
        <div
          style={{ marginTop: 7, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}
        >
          {requestID && (
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--t3)" }}>
              request <span style={{ color: "var(--t1)" }}>{compactID(requestID, [], 10)}</span>
            </span>
          )}
          {traceID && (
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--t3)" }}>
              trace <span style={{ color: "var(--t1)" }}>{compactID(traceID, [], 10)}</span>
            </span>
          )}
          {requestID && onOpenTrace && (
            <button
              type="button"
              onClick={() => onOpenTrace(requestID)}
              style={{
                border: `1px solid ${vars.border}`,
                background: "transparent",
                color: vars.fg,
                borderRadius: 999,
                padding: "2px 8px",
                fontSize: 10,
                fontFamily: "var(--font-mono)",
                cursor: "pointer",
              }}
            >
              Open trace
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function chatErrorPanelToneVars(tone: "danger" | "warning") {
  if (tone === "warning") {
    return {
      bg: "rgba(245, 191, 79, 0.055)",
      fg: "var(--amber)",
      border: "rgba(245, 191, 79, 0.28)",
    };
  }
  return {
    bg: "var(--red-bg)",
    fg: "var(--red)",
    border: "var(--red-border)",
  };
}

export function ChatSetupRepairNotice({
  repair,
  actionBusy = false,
  actionDisabled = false,
  actionTitle,
  onAction,
}: {
  repair: ChatSetupRepairState;
  actionBusy?: boolean;
  actionDisabled?: boolean;
  actionTitle?: string;
  onAction: (repair: ChatSetupRepairState) => void;
}) {
  return (
    <ChatNoticeInline
      tone={repair.tone}
      title={repair.title}
      message={repair.message}
      action={repair.actionLabel}
      actionBusy={actionBusy}
      actionBusyLabel="Saving..."
      actionDisabled={actionDisabled}
      actionTitle={actionTitle}
      onAction={() => onAction(repair)}
    />
  );
}

export function SelectedModelReadinessNotice({
  issue,
  compact = false,
  disabled = false,
  onOpenProviders,
  onUseSuggestedModel,
}: {
  issue: SelectedModelIssue;
  compact?: boolean;
  disabled?: boolean;
  onOpenProviders?: () => void;
  onUseSuggestedModel?: (model: string) => void;
}) {
  return (
    <div
      style={{
        margin: compact ? "14px auto 0" : "0 auto",
        maxWidth: compact ? 560 : 820,
        border: "1px solid rgba(245, 191, 79, 0.32)",
        borderRadius: "var(--radius)",
        background: "rgba(245, 191, 79, 0.06)",
        padding: 12,
        textAlign: "left",
      }}
    >
      {!compact && (
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: "var(--amber)", marginBottom: 4 }}>
              {issue.title}
            </div>
            <div style={{ fontSize: 12, color: "var(--t2)", lineHeight: 1.5 }}>{issue.message}</div>
          </div>
          {onOpenProviders && (
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              onClick={onOpenProviders}
              style={{ flexShrink: 0 }}
            >
              Open Connections
            </button>
          )}
          {issue.suggestedModel && onUseSuggestedModel && (
            <button
              className="btn btn-primary btn-sm"
              type="button"
              disabled={disabled}
              onClick={() => onUseSuggestedModel(issue.suggestedModel!)}
              style={{ flexShrink: 0 }}
            >
              Use {issue.suggestedModel}
            </button>
          )}
        </div>
      )}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
          gap: 8,
          marginTop: 10,
        }}
      >
        {selectedModelNoticeDetails(issue.details, compact).map((detail) => (
          <InfoChip key={detail.label} label={detail.label} value={detail.value} />
        ))}
      </div>
      {compact ? (
        <>
          <ul
            style={{
              margin: "10px 0 0",
              paddingLeft: 18,
              color: "var(--t3)",
              fontSize: 11,
              lineHeight: 1.55,
            }}
          >
            {issue.steps.slice(0, 2).map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
          {issue.suggestedModel && onUseSuggestedModel && (
            <button
              className="btn btn-primary btn-sm"
              type="button"
              disabled={disabled}
              onClick={() => onUseSuggestedModel(issue.suggestedModel!)}
              style={{ marginTop: 10 }}
            >
              Use {issue.suggestedModel}
            </button>
          )}
        </>
      ) : (
        <ul
          style={{
            margin: "10px 0 0",
            paddingLeft: 18,
            color: "var(--t3)",
            fontSize: 11,
            lineHeight: 1.55,
          }}
        >
          {issue.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function selectedModelNoticeDetails(
  details: SelectedModelIssue["details"],
  compact: boolean,
): SelectedModelIssue["details"] {
  if (!compact) {
    return details;
  }
  const priorityLabels = new Set([
    "Selected model",
    "Provider route",
    "Discovered models",
    "Health",
    "Blocked by",
    "Last error",
  ]);
  const selected = details.filter((detail) => priorityLabels.has(detail.label));
  return selected.length > 0 ? selected : details;
}

function InfoChip({ label, value }: { label: string; value: string }) {
  return (
    <div
      style={{
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm)",
        background: "var(--bg3)",
        padding: "7px 8px",
        minWidth: 0,
      }}
    >
      <div
        style={{
          fontSize: 10,
          color: "var(--t3)",
          fontFamily: "var(--font-mono)",
          textTransform: "uppercase",
          letterSpacing: "0.04em",
        }}
      >
        {label}
      </div>
      <div
        title={value}
        style={{
          marginTop: 3,
          fontSize: 11,
          color: "var(--t1)",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {value}
      </div>
    </div>
  );
}

function providerLabelForHecateChat(
  providerID: string,
  configuredProviders: ConfiguredProviderRecord[] | undefined,
  providerPresets: ProviderPresetRecord[],
  providers: ProviderRecord[],
): string {
  if (!providerID || providerID === "auto") {
    return "Select provider";
  }
  return providerDisplayName(providerID, configuredProviders, providerPresets, providers);
}

function updateDraftAgentConfigOptions(
  options: ChatConfigOptionRecord[],
  configID: string,
  value: string | boolean,
): ChatConfigOptionRecord[] {
  return options.map((option) => {
    if (option.id !== configID) {
      return option;
    }
    if (typeof value === "boolean") {
      return { ...option, current_bool: value };
    }
    return { ...option, current_value: value };
  });
}

export function repairActionIcon(repair: ChatSetupRepairState) {
  switch (repair.action) {
    case "open_project":
    case "choose_workspace":
      return Icons.folder;
    case "open_agent_setup":
      return Icons.terminal;
    case "use_suggested_model":
      return Icons.model;
    case "open_connections":
      return Icons.connections;
  }
  return Icons.providers;
}

export function compactID(id: string, prefixes: string[], length: number): string {
  const trimmed = id.trim();
  const withoutPrefix = prefixes.reduce(
    (current, prefix) => (current.startsWith(prefix) ? current.slice(prefix.length) : current),
    trimmed,
  );
  return withoutPrefix.slice(0, length);
}

export function insertTranscriptAtSelection(
  current: string,
  transcript: string,
  selectionStart: number,
  selectionEnd: number,
): { value: string; cursor: number } {
  const start = Math.max(0, Math.min(current.length, selectionStart));
  const end = Math.max(start, Math.min(current.length, selectionEnd));
  const before = current.slice(0, start);
  const after = current.slice(end);
  let insertion = transcript.trim();
  if (insertion === "") return { value: current, cursor: start };
  if (before !== "" && !/\s$/.test(before) && !/^[,.;:!?)}\]]/.test(insertion)) {
    insertion = ` ${insertion}`;
  }
  if (after !== "" && !/^\s/.test(after) && !/[({[]$/.test(insertion)) {
    insertion = `${insertion} `;
  }
  return {
    value: before + insertion + after,
    cursor: before.length + insertion.length,
  };
}
