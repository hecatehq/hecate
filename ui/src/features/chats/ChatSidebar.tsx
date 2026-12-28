import { useId, useRef, useState, type Ref } from "react";

import { chatNavigationURL } from "../../app/navigation";
import { composerDraftScope, composerDraftScopesMatch, useChat } from "../../app/state/chat";
import { queuedChatSessionDeletionFenceStatus } from "../../app/state/queuedChatStorage";
import { useProvidersAndModels } from "../../app/state/providersAndModels";
import { useProjects } from "../../app/state/projects";
import { useRuntime } from "../../app/state/runtime";
import { useSettings } from "../../app/state/settings";
import { useChatActions } from "../../app/state/coordinators/chat";
import { useNewChatAgentID, useChatTarget } from "../../app/state/derived";
import { useWiredSettingsActions } from "../../app/state/coordinators/wired";
import { formatAbsoluteTime } from "../../lib/format";
import { projectFolderRepair } from "../../lib/chat-setup-readiness";
import { projectDefaultWorkspace } from "../../lib/project-workspace";
import { chatTeammateLabeler } from "../../lib/teammate-labels";
import { isHecateChatPreset, teammatePermissions } from "../../lib/teammate-profile";
import { matchesPersonalPolicy } from "../../lib/teammate-conversation";
import { getAgentPresets } from "../../lib/api";
import type { AgentAdapterRecord } from "../../types/agent-adapter";
import type { AgentPresetRecord } from "../../types/agent-preset";
import type { ChatSessionRecord } from "../../types/chat";
import { ProjectScopePanel } from "../projects/ProjectScopePanel";
import {
  EntityIndexGroupLabel,
  EntityIndexHeader,
  EntityIndexHeading,
  EntityIndexList,
  EntityIndexPanel,
  EntityIndexState,
  EntityListRow,
} from "../shared/EntityWorkspace";
import { BrandAvatar, ConfirmModal, Icon, Icons } from "../shared/ui";
import { formatProjectDeleteSummary } from "../projects/projectDisplay";

import { NewChatAgentButton, chatAgentOption, chatAgentOptionStatus } from "./ChatAgentControls";
import type { ChatAgentOptionID } from "./ChatAgentControls";
import { ChatBrowserPolicySummary } from "./ChatBrowserPolicySummary";
import { ChatTeammatePicker, type PickerTrigger } from "./ChatTeammatePicker";
import { TeammateProfiles, type ProfileConversation } from "./TeammateProfiles";

type ConversationStart =
  | (ProfileConversation & { projectID?: string; agentPresetID?: string })
  | { agentID: string; projectID: string };

export type SidebarSession = {
  teammate?: ChatSessionRecord["teammate"];
  id: string;
  title?: string;
  project_id?: string;
  message_count: number;
  last_provider?: string;
  last_model?: string;
  agent_brand?: string;
  agent_label?: string;
  status_label?: string;
  created_at?: string;
  updated_at?: string;
  cleanup_required?: boolean;
};

type Props = {
  workspaceMutationPending?: boolean;
  // Session activation: ChatView wires this to focus the composer
  // textarea and dispatch selectChatSession. Keeping the
  // coordination on the parent side avoids the sidebar reaching across
  // the canvas for the composer ref.
  onSelectSession: (sessionID: string, mode?: "push" | "replace") => Promise<boolean>;
  onCreateChat: (request: ConversationStart) => void;
  onChooseWorkspace: () => void;
  onClose?: () => void;
  closeButtonRef?: Ref<HTMLButtonElement>;
  onOpenSetup?: () => void;
  onOpenAgentSetup: (adapterID: string) => void;
  onOpenProjectRoster?: (projectID: string) => void;
  onOpenTask?: (taskID: string, runID?: string) => void;
  onMemoryChange?: (target: import("../../types/teammate").TeammateOutcomeTarget) => void;
};

export function ChatSidebar({
  workspaceMutationPending = false,
  onSelectSession,
  onCreateChat,
  onChooseWorkspace,
  onClose,
  closeButtonRef,
  onOpenSetup,
  onOpenAgentSetup,
  onOpenProjectRoster,
  onOpenTask,
  onMemoryChange,
}: Props) {
  const chat = useChat();
  const providersAndModels = useProvidersAndModels();
  const projects = useProjects();
  const runtime = useRuntime();
  const settings = useSettings();
  const chatTarget = useChatTarget();
  const { actions: settingsActions } = useWiredSettingsActions();
  const chatActions = useChatActions({
    chatTarget,
    setNoticeMessage: settingsActions.setNoticeMessage,
  });
  const newChatAgentID = useNewChatAgentID();
  const chatSessions = chat.state.chatSessions ?? [];
  const chatCreating = chat.state.chatCreating;
  const recoverableComposerDraft = chat.state.recoverableComposerDraft;
  const activeRecoverableComposerDraftID = chat.state.activeRecoverableComposerDraftID;
  const [showPolicyOptions, setShowPolicyOptions] = useState(false);
  const policySelectRef = useRef<HTMLSelectElement>(null);
  const [policyChange, setPolicyChange] = useState<{
    draft: NonNullable<typeof recoverableComposerDraft>;
    policy?: AgentPresetRecord;
  } | null>(null);
  const activeChatSessionID = chat.state.activeChatSessionID;
  const cancellingSessionID = chat.state.chatCancelling ? chat.state.chatCancellingSessionID : "";
  const agentAdapters = providersAndModels.state.agentAdapters;
  // The initial empty catalog is not evidence that a remembered agent disappeared.
  const discoveryBlock = agentAdapters.length
    ? undefined
    : runtime.state.loading
      ? "Looking for coding agents…"
      : providersAndModels.state.agentCatalogFailed
        ? "Refresh coding agent discovery in Connections"
        : undefined;
  const agentAdapterHealthByID = providersAndModels.state.agentAdapterHealthByID;
  const [sidebarQuery, setSidebarQuery] = useState("");
  const [profiles, setProfiles] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleteChatID, setDeleteChatID] = useState<string | null>(null);
  const [deleteChatPending, setDeleteChatPending] = useState(false);
  const [hecatePresets, setHecatePresets] = useState<AgentPresetRecord[]>([]);
  const [hecatePresetsLoaded, setHecatePresetsLoaded] = useState(false);
  const [hecatePresetsLoading, setHecatePresetsLoading] = useState(false);
  const [hecatePresetsError, setHecatePresetsError] = useState("");
  const selectedHecatePreset = chat.state.personalChatPolicy;
  const newHecatePresetID = selectedHecatePreset?.id ?? "";
  const hecatePresetsLoadRef = useRef<Promise<void> | null>(null);
  const deleteChatPendingRef = useRef(false);
  const deleteReturnFocus = useRef<HTMLElement | null>(null);
  function setDeleteReturnFocus(node: HTMLElement | null) {
    deleteReturnFocus.current = node;
  }
  const newChatPolicySelectID = useId();
  const newChatPolicySummaryID = useId();
  const policyStatusID = useId();
  // Policy IDs are trimmed. Use a distinct option so picking the updated
  // version of the same ID fires change without selecting it on refresh.
  const previousPolicyValue = " ";

  const labelTeammate = chatTeammateLabeler(chatSessions, chat.state.activeChatSession?.teammate);
  const serverSessions: SidebarSession[] = chatSessions.map((s) => ({
    id: s.id,
    teammate: s.teammate,
    title: s.title,
    project_id: s.project_id ?? "",
    message_count: s.message_count,
    last_provider: s.agent_id && s.agent_id !== "hecate" ? s.agent_id : s.provider,
    last_model: s.agent_id && s.agent_id !== "hecate" ? s.status : s.model,
    agent_brand: sidebarSessionBrand(s),
    agent_label: sidebarSessionAgentLabel(s, agentAdapters, labelTeammate),
    status_label: s.status,
    created_at: s.created_at,
    updated_at: s.updated_at,
  }));
  const serverSessionIDs = new Set(serverSessions.map((session) => session.id));
  // An unreadable deletion fence must keep the recovery path visible; otherwise
  // the vanished server session leaves no operator action to clear its queued prompt.
  const cleanupRecoverySessions: SidebarSession[] = Array.from(
    new Map(
      chat.state.queuedChatMessages
        .filter(
          (message) =>
            !serverSessionIDs.has(message.session_id) &&
            message.delivery_storage_failed === true &&
            queuedChatSessionDeletionFenceStatus(message.session_id) !== "absent",
        )
        .map((message) => [
          message.session_id,
          {
            id: message.session_id,
            title: "Deleted chat cleanup required",
            project_id: message.project_id ?? "",
            message_count: 0,
            status_label: "cleanup required",
            created_at: message.created_at,
            updated_at: message.created_at,
            cleanup_required: true,
          } satisfies SidebarSession,
        ]),
    ).values(),
  );
  const sessions = [...cleanupRecoverySessions, ...serverSessions];
  const projectSessions = filterSidebarSessionsByProject(sessions, projects.activeProjectID);
  const showSearch = sessions.length > 0 || Boolean(sidebarQuery);
  const filteredSessions = filterSidebarSessions(projectSessions, sidebarQuery);
  const groupedSessions = groupSidebarSessions(filteredSessions);
  const activeSessionID = activeChatSessionID;
  const activeProject =
    projects.activeProjectID === ""
      ? null
      : (projects.state.projects.find((project) => project.id === projects.activeProjectID) ??
        null);
  const pendingDeleteChat = sessions.find((session) => session.id === deleteChatID) ?? null;

  const compatibleHecatePresets = hecatePresets.filter(
    (preset) => isHecateChatPreset(preset) && preset.tools_enabled === true,
  );

  const currentPreset = compatibleHecatePresets.find((preset) => preset.id === newHecatePresetID);
  const policyStale =
    hecatePresetsLoaded &&
    selectedHecatePreset &&
    (!currentPreset || !matchesPersonalPolicy(currentPreset, selectedHecatePreset));

  function loadHecatePresets(refresh = false) {
    if ((!refresh && hecatePresetsLoaded) || hecatePresetsLoadRef.current) return;
    setHecatePresetsError("");
    setHecatePresetsLoading(true);
    const load = getAgentPresets()
      .then((response) => {
        setHecatePresets(response.data);
        setHecatePresetsLoaded(true);
      })
      .catch(() => {
        setHecatePresetsError(
          "Could not load work policies. Refresh to try again. Your selection has not changed.",
        );
      })
      .finally(() => {
        hecatePresetsLoadRef.current = null;
        setHecatePresetsLoading(false);
      });
    hecatePresetsLoadRef.current = load;
  }

  const selectedProjectWorkspace = projectDefaultWorkspace(activeProject);
  const workspaceForNewChat = projects.activeProjectID
    ? selectedProjectWorkspace
    : chat.state.agentWorkspace.trim();
  const useRosterButton = newChatAgentID === "hecate" && Boolean(projects.activeProjectID);
  const personalLaunch = newChatAgentID === "hecate" && !projects.activeProjectID;
  const connectPersonal = personalLaunch && onOpenSetup;
  const showPersonalPolicy =
    personalLaunch && (!connectPersonal || selectedHecatePreset || recoverableComposerDraft);
  const policyNeedsReview = Boolean(selectedHecatePreset || recoverableComposerDraft);
  const workspaceRequiredForNewChat = newChatAgentID !== "hecate" && !workspaceForNewChat;
  const projectRepair =
    workspaceRequiredForNewChat && projects.activeProjectID
      ? projectFolderRepair(activeProject)
      : null;
  const chatSessionCreateInFlight = chat.actions.isChatSessionCreateInFlight();
  const attachmentTurnInFlight = chat.actions.hasChatAttachmentTurn();
  const ownershipMutationInFlight = chat.state.chatOwnershipMutationInFlight;
  const createDisabled =
    chatCreating ||
    chatSessionCreateInFlight ||
    attachmentTurnInFlight ||
    ownershipMutationInFlight ||
    workspaceMutationPending;
  const recoverableDraftForCurrentScope =
    recoverableComposerDraft &&
    composerDraftScopesMatch(
      recoverableComposerDraft.scope,
      composerDraftScope({
        projectID: projects.activeProjectID,
        agentID: newChatAgentID,
        provider: chat.state.providerFilter,
        model: chat.state.model,
        workspace: personalLaunch ? "" : workspaceForNewChat,
        teammateID: personalLaunch ? "personal" : undefined,
        agentPresetID: personalLaunch ? selectedHecatePreset?.id : undefined,
      }),
    )
      ? recoverableComposerDraft
      : null;
  const savedRecoveryNotice =
    recoverableDraftForCurrentScope?.id === activeRecoverableComposerDraftID
      ? null
      : recoverableDraftForCurrentScope;
  const personalDraft =
    personalLaunch &&
    !activeSessionID &&
    recoverableDraftForCurrentScope?.id === activeRecoverableComposerDraftID
      ? recoverableDraftForCurrentScope
      : null;
  const mismatchedDraftRoute =
    personalLaunch &&
    !activeSessionID &&
    recoverableComposerDraft &&
    recoverableComposerDraft.id === activeRecoverableComposerDraftID &&
    recoverableComposerDraft.scope.teammateID === "personal" &&
    recoverableComposerDraft.scope.agentPresetID === newHecatePresetID &&
    !personalDraft
      ? recoverableComposerDraft.scope
      : null;

  function choosePersonalPolicy(id: string) {
    if (mismatchedDraftRoute) return;
    const policy = compatibleHecatePresets.find((preset) => preset.id === id);
    if (id && !policy) return;
    if (personalDraft && id !== newHecatePresetID) {
      setPolicyChange({ draft: personalDraft, policy });
      return;
    }
    chat.actions.setPersonalChatPolicy(policy);
  }

  function currentMutationBlockReason(): string {
    if (workspaceMutationPending) {
      return "Wait for the workspace discard to finish before changing chats or projects.";
    }
    return chat.actions.chatOwnershipMutationBlockReason();
  }

  function reportWorkspaceMutationBlock(): boolean {
    if (!workspaceMutationPending) return false;
    settingsActions.setNoticeMessage("error", currentMutationBlockReason());
    return true;
  }

  function statusForAgent(agentID: ChatAgentOptionID) {
    const adapter =
      agentID === "hecate" ? undefined : agentAdapters.find((item) => item.id === agentID);
    const health = agentID === "hecate" ? undefined : agentAdapterHealthByID.get(agentID);
    return chatAgentOptionStatus(agentID, adapter, health);
  }

  function hasAttachmentDrafts() {
    if (!chat.state.pendingChatAttachments.length) return false;
    settingsActions.setNoticeMessage("error", "Remove attached files before starting a new chat.");
    return true;
  }

  function startTeammate(teammate: ProfileConversation) {
    if (
      reportWorkspaceMutationBlock() ||
      createDisabled ||
      chat.actions.isChatCreationActive() ||
      hasAttachmentDrafts()
    )
      return;
    if (projects.activeProjectID && !activeProject) return;
    setSidebarQuery("");
    // Let the coordinator capture the current draft before it changes the
    // selected session. The personal policy never overrides a named profile.
    onCreateChat({
      ...teammate,
      ...(projects.activeProjectID ? { projectID: projects.activeProjectID } : {}),
      ...(teammate.teammateID === "personal" && selectedHecatePreset
        ? { agentPresetID: selectedHecatePreset.id }
        : {}),
    });
  }

  function newChatButton(roster?: PickerTrigger) {
    return (
      <NewChatAgentButton
        value={newChatAgentID}
        createButtonRef={roster?.ref}
        createExpanded={roster?.expanded}
        adapters={agentAdapters}
        healthByID={agentAdapterHealthByID}
        disableUnavailable
        selectionDisabled={chatCreating || chatSessionCreateInFlight || workspaceMutationPending}
        fallbackBlockReason={
          attachmentTurnInFlight || ownershipMutationInFlight
            ? "Wait for the current chat operation to finish before switching agents"
            : chat.state.pendingChatAttachments.length
              ? "Choose an agent or clear the attached files before switching automatically"
              : discoveryBlock
        }
        createLabel={
          connectPersonal
            ? "Set up Hecate"
            : roster
              ? "New project teammate conversation"
              : workspaceRequiredForNewChat && !projectRepair
                ? `Choose folder for ${chatAgentOption(newChatAgentID, agentAdapters).label}`
                : undefined
        }
        createDisabled={
          createDisabled || Boolean(projectRepair) || (Boolean(roster) && !activeProject)
        }
        createTitle={
          workspaceMutationPending
            ? "Wait for the workspace discard to finish"
            : connectPersonal
              ? "Choose what powers Hecate"
              : workspaceRequiredForNewChat
                ? (projectRepair?.message ??
                  `${chatAgentOption(newChatAgentID, agentAdapters).label} needs a folder on the selected runtime`)
                : chatCreating || chatSessionCreateInFlight
                  ? "A new chat is already being created"
                  : attachmentTurnInFlight
                    ? "Wait for the attachment response before starting a new chat"
                    : ownershipMutationInFlight
                      ? "Wait for the current chat ownership change to finish"
                      : roster
                        ? "Choose a teammate from this project’s roster"
                        : undefined
        }
        onChange={(agentID) => chatActions.setNewChatAgent(agentID)}
        onSetupAgent={(adapterID) => {
          if (reportWorkspaceMutationBlock()) return;
          onOpenAgentSetup(adapterID);
        }}
        onCreate={(agentID) => {
          if (projectRepair || reportWorkspaceMutationBlock()) return;
          if (chatCreating || chat.actions.isChatCreationActive()) return;
          if (workspaceRequiredForNewChat) {
            onChooseWorkspace();
            return;
          }
          if (chatSessionCreateInFlight || attachmentTurnInFlight || ownershipMutationInFlight) {
            return;
          }
          if (!statusForAgent(agentID).ready) return;
          if (agentID === "hecate") {
            if (connectPersonal) return connectPersonal();
            if (!projects.activeProjectID) startTeammate({ teammateID: "personal" });
            else if (activeProject) roster?.toggle();
            return;
          }
          if (hasAttachmentDrafts()) return;
          if (agentID !== newChatAgentID) chatActions.setNewChatAgent(agentID);
          // An unsent first draft already belongs to this agent. Deselecting
          // an empty session here would clear it before creation captures it.
          if (activeSessionID) void onSelectSession("");
          onCreateChat({ agentID, projectID: projects.activeProjectID });
        }}
      />
    );
  }

  async function selectProjectScope(projectID: string): Promise<boolean> {
    if (reportWorkspaceMutationBlock()) return false;
    const scopedSessions = filterSidebarSessionsByProject(sessions, projectID);
    const project =
      projectID === ""
        ? null
        : (projects.state.projects.find((item) => item.id === projectID) ?? null);
    const activeSessionAlreadyScoped = Boolean(
      activeSessionID && scopedSessions.some((session) => session.id === activeSessionID),
    );
    if (!activeSessionAlreadyScoped) {
      // Browsing another roster must not fetch a transcript or leave the
      // directory on phones. Clear through the normal guarded transition.
      const nextSession = profiles ? undefined : scopedSessions[0];
      const selected = await onSelectSession(nextSession?.id ?? "");
      if (!selected) return false;
    }
    const ownershipBlockReason = chat.actions.chatOwnershipMutationBlockReason();
    if (ownershipBlockReason) {
      settingsActions.setNoticeMessage("error", ownershipBlockReason);
      return false;
    }
    chat.actions.setAgentWorkspace(projectID ? projectDefaultWorkspace(project) : "");
    chat.actions.setAgentWorkspaceBranch("");
    return true;
  }

  return (
    <>
      <EntityIndexPanel aria-label="Teammates" className="chat-sidebar">
        <ProjectScopePanel
          noProjectDetail="Personal conversations and tasks."
          emptyHint="Add a folder when you want a project context."
          canChangeProjectScope={() => {
            const reason = currentMutationBlockReason();
            if (!reason) return true;
            settingsActions.setNoticeMessage("error", reason);
            return false;
          }}
          projectScopeChangeBlockReason={currentMutationBlockReason}
          beginProjectDelete={() => {
            if (reportWorkspaceMutationBlock()) return null;
            const token = chat.actions.beginChatOwnershipMutation();
            if (token !== null) return token;
            settingsActions.setNoticeMessage(
              "error",
              chat.actions.chatOwnershipMutationBlockReason() ||
                "Wait for the current chat ownership change to finish.",
            );
            return null;
          }}
          finishProjectDelete={chat.actions.finishChatOwnershipMutation}
          deleteMessage={(project) => (
            <>
              Delete <strong>{project.name}</strong>? This also deletes chats in this project.
              Unprojected chats and other projects stay untouched.
            </>
          )}
          onProjectSelected={selectProjectScope}
          onProjectDeleted={(projectID, result) => {
            const browserQueueCleared = chat.actions.fenceDeletedChatProject(projectID);
            settingsActions.setNoticeMessage(
              browserQueueCleared ? "success" : "error",
              browserQueueCleared
                ? formatProjectDeleteSummary(result)
                : `${formatProjectDeleteSummary(result)} Hecate could not clear every browser-local queued prompt for this project. Clear this site's browser data before closing or reloading.`,
            );
          }}
        />
        <EntityIndexHeader style={{ maxHeight: "60%", overflowY: "auto" }}>
          {(onClose || projectSessions.length > 0) && (
            <div className="chat-sidebar-heading-row">
              <EntityIndexHeading style={{ flex: 1, minWidth: 0 }}>
                Teammates
                {!profiles && projectSessions.length > 0
                  ? ` · ${filteredSessions.length}${filteredSessions.length === projectSessions.length ? "" : `/${projectSessions.length}`}`
                  : ""}
              </EntityIndexHeading>
              {onClose && (
                <button
                  aria-label="Close teammates sidebar"
                  className="btn btn-ghost btn-sm chat-sidebar-close"
                  onClick={onClose}
                  ref={closeButtonRef}
                  title="Return to conversation"
                  type="button"
                >
                  <Icon d={Icons.chevL} size={13} />
                </button>
              )}
            </div>
          )}
          <div className="teammate-sections" role="group" aria-label="Teammate views">
            <button
              type="button"
              ref={showSearch ? undefined : setDeleteReturnFocus}
              aria-pressed={!profiles}
              onClick={() => setProfiles(false)}
            >
              Conversations
            </button>
            <button type="button" aria-pressed={profiles} onClick={() => setProfiles(true)}>
              Profiles
            </button>
          </div>
          {!profiles && (
            <>
              <div style={{ padding: "4px 8px 8px" }}>
                {useRosterButton ? (
                  <ChatTeammatePicker
                    key={projects.activeProjectID}
                    projectID={projects.activeProjectID}
                    workspace={selectedProjectWorkspace}
                    disabled={createDisabled || !activeProject}
                    onCreate={startTeammate}
                    onOpenProjectRoster={onOpenProjectRoster}
                    renderTrigger={newChatButton}
                  />
                ) : (
                  newChatButton()
                )}
                {showPersonalPolicy && !policyNeedsReview && (
                  <button
                    className="btn btn-ghost btn-sm"
                    type="button"
                    style={{ color: "var(--t2)", marginTop: 4, paddingLeft: 2 }}
                    onClick={() => setShowPolicyOptions(!showPolicyOptions)}
                    aria-expanded={showPolicyOptions}
                  >
                    <Icon d={showPolicyOptions ? Icons.chevD : Icons.chevR} size={12} />
                    Work policy · Default
                  </button>
                )}
                {showPersonalPolicy && (showPolicyOptions || policyNeedsReview) && (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "minmax(0, 1fr)",
                      gap: 5,
                      marginTop: 8,
                      fontSize: 11,
                      color: "var(--t3)",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                      }}
                    >
                      <label htmlFor={newChatPolicySelectID}>Hecate · Work policy</label>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label="Refresh work policies"
                        title="Refresh work policies"
                        aria-disabled={hecatePresetsLoading}
                        onClick={() => loadHecatePresets(true)}
                      >
                        <Icon d={Icons.refresh} size={13} />
                      </button>
                    </div>
                    <select
                      ref={policySelectRef}
                      style={{ minWidth: 0 }}
                      id={newChatPolicySelectID}
                      className="input"
                      aria-describedby={`${policyStatusID} ${newChatPolicySummaryID}`}
                      aria-invalid={policyStale || undefined}
                      value={policyStale ? previousPolicyValue : newHecatePresetID}
                      disabled={
                        chatCreating ||
                        chatSessionCreateInFlight ||
                        workspaceMutationPending ||
                        Boolean(mismatchedDraftRoute)
                      }
                      onFocus={() => loadHecatePresets()}
                      onPointerDown={() => loadHecatePresets()}
                      onChange={(event) => choosePersonalPolicy(event.target.value)}
                    >
                      <option value="">Default policy</option>
                      {policyStale ? (
                        <option value={previousPolicyValue} disabled>
                          {selectedHecatePreset?.name || newHecatePresetID} · review required
                        </option>
                      ) : (
                        selectedHecatePreset &&
                        !currentPreset && (
                          <option value={newHecatePresetID}>
                            {selectedHecatePreset.name || newHecatePresetID}
                          </option>
                        )
                      )}
                      {compatibleHecatePresets.map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {preset.name || preset.id}
                        </option>
                      ))}
                    </select>
                    <div id={policyStatusID} role="status" style={{ overflowWrap: "anywhere" }}>
                      {mismatchedDraftRoute ? (
                        <span style={{ color: "var(--amber)" }}>
                          {mismatchedDraftRoute.workspaceOriginID
                            ? "Choose the same shared workspace in Profiles to restore this draft."
                            : `Restore ${mismatchedDraftRoute.provider} / ${mismatchedDraftRoute.model} before changing the work policy for this draft.`}
                        </span>
                      ) : hecatePresetsLoading ? (
                        "Loading work policies…"
                      ) : hecatePresetsError ? (
                        <span style={{ color: "var(--amber)" }}>{hecatePresetsError}</span>
                      ) : policyStale ? (
                        <span style={{ color: "var(--amber)" }}>
                          {currentPreset
                            ? `Work policy changed. Review it in Settings → Work policies and select it again, or choose another. Updated: ${currentPreset.name} · ${teammatePermissions(currentPreset)}`
                            : "This work policy is no longer available for Hecate. Choose another policy."}
                        </span>
                      ) : compatibleHecatePresets.length > 0 ? (
                        <span>
                          This applies only to new conversations with Hecate. The policy is fixed
                          when the conversation starts.
                        </span>
                      ) : hecatePresetsLoaded ? (
                        <span>No tools-enabled Chat policies are available yet.</span>
                      ) : null}
                    </div>
                    {policyStale && <span>Previous selection:</span>}
                    <ChatBrowserPolicySummary
                      id={newChatPolicySummaryID}
                      preset={selectedHecatePreset}
                      readiness={settings.state.config?.browser_evidence}
                      compact
                      live
                    />
                  </div>
                )}
                {workspaceRequiredForNewChat && (
                  <div
                    role="status"
                    style={{
                      color: "var(--yellow)",
                      fontSize: 11,
                      lineHeight: 1.35,
                      padding: "6px 2px 0",
                    }}
                  >
                    {projectRepair?.message ?? (
                      <>
                        Projects are optional.{" "}
                        {chatAgentOption(newChatAgentID, agentAdapters).label} needs a folder
                        because it can read and edit files. Choose Hecate for a managed workspace.
                      </>
                    )}
                  </div>
                )}
                {!chatCreating && savedRecoveryNotice && (
                  <div
                    role="status"
                    style={{
                      color: "var(--amber)",
                      fontSize: 11,
                      lineHeight: 1.35,
                      padding: "6px 2px 0",
                    }}
                  >
                    A previous unsent draft is saved. Start a matching new chat with an empty
                    composer to restore it.
                  </div>
                )}
              </div>
              {showSearch && (
                <div style={{ padding: "4px 8px 8px" }}>
                  <input
                    aria-label="Search conversations"
                    className="input"
                    onChange={(e) => setSidebarQuery(e.target.value)}
                    placeholder="Search conversations"
                    ref={setDeleteReturnFocus}
                    style={{ height: 28, fontSize: 12, padding: "0 8px" }}
                    value={sidebarQuery}
                  />
                </div>
              )}
            </>
          )}
        </EntityIndexHeader>
        {profiles ? (
          projects.activeProjectID && !activeProject ? (
            <EntityIndexState>Choose an available project to see its teammates.</EntityIndexState>
          ) : (
            <TeammateProfiles
              key={projects.activeProjectID}
              projectID={projects.activeProjectID}
              projectName={activeProject?.name}
              workspace={selectedProjectWorkspace}
              personalPolicy={selectedHecatePreset}
              sessions={chat.state.chatSessions}
              activeSessionID={activeSessionID}
              disabled={createDisabled}
              onCreate={(selection) => {
                startTeammate(selection);
                setProfiles(false);
              }}
              onOpenSession={async (id) => {
                if (await onSelectSession(id)) setProfiles(false);
              }}
              onOpenTask={onOpenTask}
              onOpenProjectRoster={onOpenProjectRoster}
              onMemoryChange={onMemoryChange}
            />
          )
        ) : (
          <EntityIndexList style={{ padding: "2px 0 6px" }}>
            {projects.activeProjectID && !useRosterButton && (
              <ChatTeammatePicker
                key={projects.activeProjectID}
                projectID={projects.activeProjectID}
                workspace={selectedProjectWorkspace}
                disabled={createDisabled || !activeProject}
                onCreate={startTeammate}
                onOpenProjectRoster={onOpenProjectRoster}
              />
            )}
            {groupedSessions.map((group) => (
              <div key={group.label}>
                <EntityIndexGroupLabel>{group.label}</EntityIndexGroupLabel>
                {group.sessions.map((s) => {
                  const renaming = renamingId === s.id;
                  const title = s.title || "Untitled";
                  const activate = () => {
                    if (reportWorkspaceMutationBlock()) return;
                    if (s.cleanup_required) {
                      setDeleteChatID(s.id);
                      return;
                    }
                    void onSelectSession(s.id);
                  };
                  return (
                    <EntityListRow
                      key={s.id}
                      active={activeSessionID === s.id}
                      aria-label={
                        renaming
                          ? undefined
                          : `Chat ${title}${s.agent_label ? `, ${s.agent_label}` : ""}`
                      }
                      disabled={workspaceMutationPending || cancellingSessionID === s.id}
                      href={
                        renaming || s.cleanup_required || workspaceMutationPending
                          ? undefined
                          : chatNavigationURL(window.location, { chatID: s.id })
                      }
                      onActivate={renaming ? undefined : activate}
                      style={{ borderBottom: 0 }}
                      actions={
                        renaming ? undefined : (
                          <>
                            {!s.cleanup_required && (
                              <button
                                className="btn btn-ghost btn-sm"
                                aria-label={`Rename chat ${title}`}
                                disabled={workspaceMutationPending || cancellingSessionID === s.id}
                                type="button"
                                onClick={() => {
                                  setRenamingId(s.id);
                                  setRenameValue(s.title || "");
                                }}
                                style={{ padding: "1px 3px" }}
                                title="Rename"
                              >
                                <Icon d={Icons.edit} size={10} />
                              </button>
                            )}
                            <button
                              className="btn btn-ghost btn-sm"
                              aria-label={`Delete chat ${title}`}
                              disabled={workspaceMutationPending || cancellingSessionID === s.id}
                              type="button"
                              onClick={() => {
                                if (reportWorkspaceMutationBlock()) return;
                                if (cancellingSessionID === s.id) return;
                                setDeleteChatID(s.id);
                              }}
                              style={{ padding: "1px 3px", color: "var(--red)" }}
                              title="Delete"
                            >
                              <Icon d={Icons.trash} size={10} />
                            </button>
                          </>
                        )
                      }
                    >
                      {renaming ? (
                        <input
                          aria-label={`Rename chat ${title}`}
                          autoFocus
                          disabled={workspaceMutationPending || cancellingSessionID === s.id}
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              if (workspaceMutationPending || cancellingSessionID === s.id) return;
                              void chatActions.renameChatSession(s.id, renameValue);
                              setRenamingId(null);
                            }
                            if (e.key === "Escape") setRenamingId(null);
                          }}
                          onBlur={() => {
                            if (!workspaceMutationPending && cancellingSessionID !== s.id) {
                              void chatActions.renameChatSession(s.id, renameValue);
                            }
                            setRenamingId(null);
                          }}
                          style={{
                            width: "100%",
                            minWidth: 0,
                            height: 18,
                            boxSizing: "border-box",
                            fontSize: 12,
                            background: "var(--bg3)",
                            border: "1px solid var(--teal)",
                            borderRadius: "var(--radius-sm)",
                            color: "var(--t0)",
                            padding: "0 4px",
                            outline: "none",
                            fontFamily: "var(--font-sans)",
                            lineHeight: "16px",
                          }}
                        />
                      ) : (
                        <>
                          <div
                            style={{ display: "flex", alignItems: "center", gap: 7, minHeight: 22 }}
                          >
                            <div
                              style={{
                                flex: 1,
                                minWidth: 0,
                                fontSize: 12,
                                lineHeight: "18px",
                                color: activeSessionID === s.id ? "var(--t0)" : "var(--t1)",
                                fontWeight: activeSessionID === s.id ? 500 : 400,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {title}
                            </div>
                            {sidebarSessionTimeLabel(s.updated_at || s.created_at) && (
                              <span
                                title={formatAbsoluteTime(s.updated_at || s.created_at)}
                                style={{
                                  color: "var(--t3)",
                                  flexShrink: 0,
                                  fontFamily: "var(--font-mono)",
                                  fontSize: 9,
                                  lineHeight: "18px",
                                }}
                              >
                                {sidebarSessionTimeLabel(s.updated_at || s.created_at)}
                              </span>
                            )}
                          </div>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 6,
                              fontSize: 11,
                              color: "var(--t2)",
                              marginTop: 2,
                            }}
                          >
                            {s.agent_brand && (
                              <BrandAvatar
                                brand={s.agent_brand}
                                fallback={s.agent_label || s.agent_brand}
                                title={s.agent_label || s.agent_brand}
                                boxed={false}
                                size={13}
                                style={{ flexShrink: 0 }}
                              />
                            )}
                            {s.agent_label && (
                              <span
                                title={s.agent_label}
                                style={{
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {s.agent_label}
                              </span>
                            )}
                            {sidebarSessionIsDraft(s) ? (
                              <span>draft</span>
                            ) : s.status_label &&
                              !["idle", "completed"].includes(s.status_label) ? (
                              <span style={{ flexShrink: 0 }}>{s.status_label}</span>
                            ) : null}
                          </div>
                        </>
                      )}
                    </EntityListRow>
                  );
                })}
              </div>
            ))}
            {projectSessions.length === 0 && (sessions.length > 0 || projects.activeProjectID) && (
              <EntityIndexState style={{ padding: "16px 12px" }}>
                {projects.activeProjectID
                  ? "No conversations in this project yet"
                  : "No conversations outside projects yet"}
              </EntityIndexState>
            )}
            {projectSessions.length > 0 && filteredSessions.length === 0 && (
              <EntityIndexState style={{ padding: "16px 12px" }}>
                No matching conversations
              </EntityIndexState>
            )}
          </EntityIndexList>
        )}
      </EntityIndexPanel>
      {policyChange && (
        <ConfirmModal
          title="Change the policy for this draft?"
          confirmLabel="Use policy for draft"
          returnFocusRef={policySelectRef}
          confirmDisabled={createDisabled || personalDraft !== policyChange.draft}
          message={
            <div style={{ overflowWrap: "anywhere" }}>
              Keep your unsent text and files with Hecate under{" "}
              <strong>{policyChange.policy?.name || "Default policy"}</strong>? This may change what
              Hecate can access. Nothing will be sent until you send the message.
              {policyChange.policy && <p>{teammatePermissions(policyChange.policy)}</p>}
            </div>
          }
          onClose={() => setPolicyChange(null)}
          onConfirm={() => {
            if (createDisabled || !personalDraft || personalDraft !== policyChange.draft) return;
            const { policy } = policyChange;
            chat.actions.setRecoverableComposerDraft((current) =>
              current === personalDraft
                ? { ...current, scope: { ...current.scope, agentPresetID: policy?.id ?? "" } }
                : current,
            );
            chat.actions.setPersonalChatPolicy(policy);
            setPolicyChange(null);
          }}
        />
      )}
      {pendingDeleteChat && (
        <ConfirmModal
          danger
          title="Delete chat"
          confirmLabel="Delete chat"
          message={
            pendingDeleteChat.cleanup_required ? (
              <>
                Retry browser cleanup for this already-deleted chat? This removes its remaining
                queued prompts and recovery marker from this browser.
              </>
            ) : (
              <>
                Delete <strong>{pendingDeleteChat.title || "Untitled"}</strong>? This removes the
                chat transcript from Hecate.
              </>
            )
          }
          pending={deleteChatPending}
          confirmDisabled={workspaceMutationPending || cancellingSessionID === pendingDeleteChat.id}
          returnFocusRef={deleteReturnFocus}
          onClose={() => {
            if (!deleteChatPendingRef.current) setDeleteChatID(null);
          }}
          onConfirm={async () => {
            if (reportWorkspaceMutationBlock()) return;
            if (cancellingSessionID === pendingDeleteChat.id) return;
            if (deleteChatPendingRef.current) return;
            deleteChatPendingRef.current = true;
            setDeleteChatPending(true);
            try {
              const deleted = await chatActions.deleteChatSession(pendingDeleteChat.id);
              if (deleted) {
                setDeleteChatID(null);
                if (pendingDeleteChat.id === activeSessionID) {
                  await onSelectSession("", "replace");
                }
              }
            } finally {
              deleteChatPendingRef.current = false;
              setDeleteChatPending(false);
            }
          }}
        />
      )}
    </>
  );
}

function filterSidebarSessionsByProject(
  sessions: SidebarSession[],
  activeProjectID: string,
): SidebarSession[] {
  const projectID = activeProjectID.trim();
  return sessions.filter((session) => {
    const sessionProjectID = (session.project_id ?? "").trim();
    return projectID ? sessionProjectID === projectID : sessionProjectID === "";
  });
}

export function filterSidebarSessions(sessions: SidebarSession[], query: string): SidebarSession[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return sessions;
  return sessions.filter((session) => {
    const searchable = [
      session.title,
      session.last_provider,
      session.last_model,
      session.agent_label,
      session.status_label,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return searchable.includes(needle);
  });
}

export function sidebarSessionIsDraft(
  session: Pick<SidebarSession, "message_count" | "status_label">,
): boolean {
  const status = (session.status_label ?? "").trim();
  return session.message_count === 0 && (status === "" || status === "idle");
}

export function sidebarSessionBrand(session: ChatSessionRecord): string | undefined {
  if (session.agent_id && session.agent_id !== "hecate") {
    return session.agent_id;
  }
  if (session.agent_id === "hecate") {
    return "hecate";
  }
  return session.provider || session.model;
}

export function sidebarSessionAgentLabel(
  session: ChatSessionRecord,
  adapters: AgentAdapterRecord[],
  labelTeammate: ReturnType<typeof chatTeammateLabeler>,
): string | undefined {
  if (session.teammate) return labelTeammate(session.teammate);
  if (session.agent_id && session.agent_id !== "hecate") {
    return chatAgentOption(session.agent_id || "", adapters).label;
  }
  if (session.agent_id === "hecate") {
    return "Hecate (legacy)";
  }
  return session.provider || session.model;
}

export function sidebarSessionTimeLabel(value?: string): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return "yesterday";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function groupSidebarSessions(
  sessions: SidebarSession[],
): Array<{ label: string; sessions: SidebarSession[] }> {
  const groups = new Map<string, SidebarSession[]>();
  for (const session of sessions) {
    const label = sidebarDateGroup(session.updated_at || session.created_at);
    const group = groups.get(label) ?? [];
    group.push(session);
    groups.set(label, group);
  }
  return ["Today", "This week", "Older", "No date"]
    .map((label) => ({ label, sessions: groups.get(label) ?? [] }))
    .filter((group) => group.sessions.length > 0);
}

function sidebarDateGroup(value?: string): string {
  if (!value) return "No date";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "No date";
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const chatDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const ageDays = Math.floor((today.getTime() - chatDay.getTime()) / 86_400_000);
  if (ageDays <= 0) return "Today";
  if (ageDays < 7) return "This week";
  return "Older";
}
