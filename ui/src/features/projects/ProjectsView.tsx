import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";

import { useChat } from "../../app/state/chat";
import { useProjects } from "../../app/state/projects";
import { useRuntime } from "../../app/state/runtime";
import { isRemoteRuntimeSession } from "../../lib/runtime-utils";
import { useProvidersAndModels } from "../../app/state/providersAndModels";
import { useSettings } from "../../app/state/settings";
import {
  isPlainNavigationClick,
  projectNavigationURL,
  type ProjectNavigationDestination,
  type ProjectNavigationState,
} from "../../app/navigation";
import {
  ApiError,
  acceptProjectHandoffWithFollowUp,
  chooseWorkspaceDirectory,
  createAgentPreset,
  createProjectAssignment,
  createProjectCollaborationArtifact,
  createProjectHandoff,
  createProjectContextSource,
  createProjectRoot,
  discoverProjectContextSources,
  discoverProjectRoots,
  discoverProjectSkills,
  createProjectWorktreeRoot,
  createProjectMemory,
  createProjectWorkRole,
  createProjectWorkItem,
  deleteProjectAssignment,
  deleteProjectHandoff,
  deleteProjectContextSource,
  deleteProjectMemory,
  deleteProjectRoot,
  deleteProjectWorkRole,
  deleteProjectWorkItem,
  getProjectActivity,
  getAgentPresets,
  getProjectAssignments,
  getProjectCollaborationArtifacts,
  getProjectHandoffs,
  getProjectHealth,
  getProjectMemory,
  getProjectMemoryCandidates,
  getProjectOperationsBrief,
  getProjectSetupReadiness,
  getProjectSkills,
  getProjectWorkItem,
  getProjectWorkItemReadiness,
  getProjectWorkItems,
  getProjectWorkRoles,
  startProjectAssignment,
  deleteAgentPreset,
  promoteProjectMemoryCandidate,
  rejectProjectMemoryCandidate,
  updateProject,
  updateAgentPreset,
  updateProjectContextSource,
  updateProjectRoot,
  updateProjectAssignment,
  replaceProjectAssignment,
  updateProjectHandoff,
  updateProjectHandoffStatus,
  updateProjectMemory,
  updateProjectSkill,
  updateProjectWorkRole,
  updateProjectWorkItem,
} from "../../lib/api";
import { projectDefaultWorkspace } from "../../lib/project-workspace";
import {
  clearProjectAssistantChatHandoff,
  readProjectAssistantChatHandoff,
} from "../../lib/project-assistant-chat-handoff";
import { providerDisplayName } from "../../lib/provider-utils";
import { ChatRightPanel } from "../chats/ChatRightPanel";
import { EditAssignmentModal, NewAssignmentModal } from "./ProjectAssignmentModals";
import { CreateProjectModal } from "./CreateProjectModal";
import { CreateProjectWorktreeModal } from "./CreateProjectWorktreeModal";
import { ProjectHandoffModal } from "./ProjectHandoffModal";
import { ProjectHealthPanel } from "./ProjectHealthPanel";
import {
  routeProjectOperationAction,
  routeProjectSetupAction,
  type ProjectActionRoute,
} from "./projectActionRouting";
import { ProjectMemoryModal, ProjectSourceModal, type MemoryForm } from "./ProjectMemoryPanel";
import { ProjectReviewArtifactModal } from "./ProjectReviewArtifactModal";
import {
  buildProjectAssignmentChatLaunchRequest,
  type ProjectAssignmentChatLaunchRequest,
  type ProjectWorkItemFocusTarget,
} from "./ProjectWorkItemDetail";
import {
  ProjectEmptyBlock,
  ProjectWorkspaceView,
  summarizeAssignments,
  type LoadState,
  type ProjectWorkspaceTab,
  type WorkItemSummary,
} from "./ProjectWorkspaceView";
import { AgentPresetsModal } from "./AgentPresetsModal";
import { EditWorkItemModal, NewWorkItemModal } from "./ProjectWorkItemModals";
import { RolesModal } from "./RolesModal";
import { ProjectRosterModal } from "./ProjectRosterModal";
import { useProjectRoster } from "./useProjectRoster";
import { useProjectAssistantController } from "./useProjectAssistantController";
import {
  useProjectPassiveRefresh,
  type ProjectPassiveRefreshRequest,
} from "./useProjectPassiveRefresh";
import type {
  ProjectActivityBucketKey,
  ProjectAssignmentRecord,
  ProjectActivityData,
  ProjectMemoryCandidateRecord,
  ProjectCollaborationArtifactRecord,
  CreateProjectWorktreeRootPayload,
  ProjectHandoffRecord,
  ProjectHealth,
  ProjectHealthAttention,
  ProjectMemoryRecord,
  ProjectOperationsBrief,
  ProjectOperationsBriefItem,
  ProjectSetupReadiness,
  ProjectContextSourceRecord,
  ProjectSkillRecord,
  ProjectRecord,
  ProjectWorkItemReadinessRecord,
  ProjectWorkItemRecord,
  ProjectWorkRoleRecord,
  UpdateProjectPayload,
  UpdateProjectSkillPayload,
} from "../../types/project";
import type { AssignmentTeammateSelection } from "../../types/teammate";
import type { AgentPresetRecord } from "../../types/agent-preset";
import { ConfirmModal, Icon, Icons, InlineError, type ProviderOption } from "../shared/ui";
import { ProjectSettingsPanel } from "./ProjectSettingsPanel";
import { ProjectEvidenceLinkModal } from "./ProjectEvidenceLinkModal";
import {
  createProjectPayloadFromForm,
  isUnsavedProjectRootFormKey,
  projectRootFormKey,
  projectRootPayloadFromRecord,
  projectRootPayloadsEqual,
  type CreateProjectForm,
  type CreateWorktreeForm,
  type ProjectDefaultsForm,
} from "./projectSettings";
import {
  presetCreatePayloadFromForm,
  presetUpdatePayloadFromForm,
  projectSkillStatusRank,
  rolePayloadFromForm,
  type AgentPresetForm,
  type RoleForm,
} from "./projectPresetsRoles";
import { projectSourcePayloadFromForm, type ProjectSourceForm } from "./projectSources";
import {
  assignmentCreatePayloadFromForm,
  assignmentUpdatePayloadFromForm,
  evidenceLinkPayloadFromForm,
  handoffFormFromAssignment,
  handoffFormFromReviewArtifact,
  handoffPayloadFromForm,
  handoffUpdatePayloadFromForm,
  reviewArtifactFormFromAssignment,
  reviewArtifactPayloadFromForm,
  reviewHandoffFormFromAssignment,
  type EditAssignmentForm,
  type EditWorkItemForm,
  type EvidenceLinkForm,
  type HandoffForm,
  type NewAssignmentForm,
  type NewWorkItemForm,
  type ReviewArtifactForm,
  workItemCreatePayloadFromForm,
  workItemUpdatePayloadFromForm,
} from "./projectWorkForms";
import {
  formatProjectDeleteSummary,
  formatProjectRowRelativeTime,
  projectErrorMessage as errorMessage,
} from "./projectDisplay";
import {
  useProjectSelectionController,
  useStoredRightPanelWidth,
} from "./useProjectViewController";
import { PROJECT_ASSISTANT_AUTO } from "./ProjectAssistantPanel";

type Props = {
  initialWorkspaceTab?: ProjectWorkspaceTab;
  navigation?: ProjectNavigationState | null;
  onOpenChat?: (request: ProjectAssignmentChatLaunchRequest) => void;
  onOpenConnections?: () => void;
  onOpenTask?: (taskID: string, runID?: string) => void;
  onNavigate?: (destination: ProjectNavigationDestination, mode?: "push" | "replace") => void;
};

type RolesModalIntent = "manage" | "work-kickoff";

type PassiveLoadOptions = {
  background?: boolean;
  onError?: () => void;
  shouldApply?: () => boolean;
};

const PROJECTS_LIST_PANEL_WIDTH = 220;

const shellStyle: CSSProperties = {
  display: "flex",
  height: "100%",
  minHeight: 0,
  background: "var(--bg0)",
};

const sidePanelStyle: CSSProperties = {
  width: PROJECTS_LIST_PANEL_WIDTH,
  borderRight: "1px solid var(--border)",
  background: "var(--bg1)",
  display: "flex",
  flexDirection: "column",
  minHeight: 0,
  flexShrink: 0,
};

const projectMainStyle: CSSProperties = {
  display: "flex",
  flex: 1,
  flexDirection: "column",
  minHeight: 0,
  minWidth: 0,
  overflow: "hidden",
};

const projectMainBodyStyle: CSSProperties = {
  display: "flex",
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  overflow: "hidden",
};

const navigationNoticeStyle: CSSProperties = {
  alignItems: "center",
  borderBottom: "1px solid var(--border)",
  background: "var(--bg2)",
  color: "var(--t1)",
  display: "flex",
  flexWrap: "wrap",
  fontSize: 12,
  gap: 8,
  justifyContent: "space-between",
  lineHeight: 1.5,
  overflowWrap: "anywhere",
  padding: "8px 16px",
};

const visuallyHiddenStatusStyle: CSSProperties = {
  border: 0,
  clip: "rect(0 0 0 0)",
  height: 1,
  margin: -1,
  overflow: "hidden",
  padding: 0,
  position: "absolute",
  whiteSpace: "nowrap",
  width: 1,
};

function passiveRefreshFailureMessage({
  catalogFailed,
  hasProject,
  operationalFailed,
  supportFailed,
}: {
  catalogFailed: boolean;
  hasProject: boolean;
  operationalFailed: boolean;
  supportFailed: boolean;
}) {
  if (!catalogFailed && !operationalFailed && !supportFailed) return "";
  if (!hasProject || (catalogFailed && !operationalFailed && !supportFailed)) {
    return "Projects could not be checked. Showing the last known catalog; Hecate will try again while this window is active.";
  }
  return "Project updates could not be checked. Showing the last known state; use the affected view's Refresh action to try again while Hecate keeps checking automatically.";
}

function projectNavigationStateKey(navigation: ProjectNavigationState | null | undefined): string {
  return navigation
    ? JSON.stringify([
        navigation.projectID,
        navigation.view,
        navigation.workItemID,
        navigation.roster,
      ])
    : "";
}

function projectNavigationAnnouncementMessage(
  navigation: ProjectNavigationState,
  projectName: string,
  workItemTitle: string,
): string {
  if (navigation.workItemID) {
    if (workItemTitle) return `Work item opened: ${workItemTitle}`;
    return projectName
      ? `Opening linked work item in ${projectName}.`
      : "Opening linked work item.";
  }
  if (!navigation.projectID) return "Projects opened.";
  const viewLabel = `${navigation.view.charAt(0).toUpperCase()}${navigation.view.slice(1)}`;
  return navigation.projectID && projectName
    ? `${viewLabel} opened for ${projectName}.`
    : `${viewLabel} view opened.`;
}

export function ProjectsView({
  initialWorkspaceTab = "overview",
  navigation: requestedNavigation,
  onOpenChat,
  onOpenConnections,
  onOpenTask,
  onNavigate,
}: Props) {
  const chat = useChat();
  const projects = useProjects();
  const remoteRuntime = isRemoteRuntimeSession(useRuntime().state.sessionInfo);
  const providersAndModels = useProvidersAndModels();
  const settings = useSettings();
  const requestedProjectID = requestedNavigation?.projectID ?? "";
  const initialRouteMatchesActiveProject = requestedProjectID === projects.activeProjectID;
  const acceptedNavigationRef = useRef<ProjectNavigationState | null | undefined>({
    projectID: projects.activeProjectID || null,
    view: initialRouteMatchesActiveProject ? (requestedNavigation?.view ?? "overview") : "overview",
    workItemID: initialRouteMatchesActiveProject ? (requestedNavigation?.workItemID ?? null) : null,
  });
  const acceptedProjectID = acceptedNavigationRef.current?.projectID ?? "";
  const chatOwnershipMutationBlockReason = chat.actions.chatOwnershipMutationBlockReason;
  const requestedRouteChangesProject =
    requestedNavigation !== undefined &&
    requestedProjectID !== acceptedProjectID &&
    requestedProjectID !== projects.activeProjectID;
  const chatOwnershipBlockReason = requestedRouteChangesProject
    ? chatOwnershipMutationBlockReason()
    : "";
  const rejectedRouteBlockReason = requestedRouteChangesProject ? chatOwnershipBlockReason : "";
  const routeNavigationBlocked = Boolean(rejectedRouteBlockReason);
  if (
    !routeNavigationBlocked &&
    requestedNavigation !== undefined &&
    (requestedProjectID === acceptedProjectID || requestedProjectID === projects.activeProjectID)
  ) {
    acceptedNavigationRef.current = requestedNavigation;
  }
  const navigation = routeNavigationBlocked ? acceptedNavigationRef.current : requestedNavigation;
  const [renamingProjectID, setRenamingProjectID] = useState("");
  const [renameValue, setRenameValue] = useState("");
  const [hoveredProjectID, setHoveredProjectID] = useState("");
  const [projectIndexOpen, setProjectIndexOpen] = useState(true);
  const [deleteProjectID, setDeleteProjectID] = useState("");
  const [deletePending, setDeletePending] = useState(false);
  const [deleteProjectError, setDeleteProjectError] = useState("");
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [createProjectPending, setCreateProjectPending] = useState(false);
  const [createProjectError, setCreateProjectError] = useState("");
  const addProjectButtonRef = useRef<HTMLButtonElement>(null);
  const createProjectInFlightRef = useRef(false);
  const createProjectRequestSequenceRef = useRef(0);
  const [settingsPanelOpen, setSettingsPanelOpen] = useState(false);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const settingsReturnFocusRef = useRef<HTMLElement | null>(null);
  const settingsReturnFocusOriginRef = useRef("");
  const { rightPanelWidth, setRightPanelWidth } = useStoredRightPanelWidth();
  const [defaultsPending, setDefaultsPending] = useState(false);
  const [defaultsError, setDefaultsError] = useState("");
  const [discoveringRoots, setDiscoveringRoots] = useState(false);
  const [createWorktreeOpen, setCreateWorktreeOpen] = useState(false);
  const [createWorktreePending, setCreateWorktreePending] = useState(false);
  const [createWorktreeError, setCreateWorktreeError] = useState("");
  const [rolesModalIntent, setRolesModalIntent] = useState<RolesModalIntent | null>(null);
  const rosterButtonRef = useRef<HTMLButtonElement>(null);
  const [localRosterOpen, setRosterOpen] = useState(false);
  const routedRosterOpen = Boolean(
    navigation?.roster &&
    navigation.projectID &&
    navigation.projectID === projects.activeProjectID &&
    projects.state.loaded,
  );
  const rosterOpen = localRosterOpen || routedRosterOpen;
  const [rolesPending, setRolesPending] = useState(false);
  const [rolesError, setRolesError] = useState("");
  const [newWorkModalOpen, setNewWorkModalOpen] = useState(false);
  const [newWorkDraft, setNewWorkDraft] = useState<Partial<NewWorkItemForm> | undefined>();
  const [newWorkPending, setNewWorkPending] = useState(false);
  const [newWorkError, setNewWorkError] = useState("");
  const [newWorkKickoffFocusID, setNewWorkKickoffFocusID] = useState("");
  const newWorkInFlightRef = useRef(false);
  const newWorkRequestSequenceRef = useRef(0);
  const [editingWorkItem, setEditingWorkItem] = useState<ProjectWorkItemRecord | null>(null);
  const [editWorkPending, setEditWorkPending] = useState(false);
  const [editWorkError, setEditWorkError] = useState("");
  const [deleteWorkItem, setDeleteWorkItem] = useState<ProjectWorkItemRecord | null>(null);
  const [deleteWorkPending, setDeleteWorkPending] = useState(false);
  const [closingWorkItemID, setClosingWorkItemID] = useState("");
  const [newAssignmentModalOpen, setNewAssignmentModalOpen] = useState(false);
  const [newAssignmentPending, setNewAssignmentPending] = useState(false);
  const [newAssignmentError, setNewAssignmentError] = useState("");
  const [editingAssignment, setEditingAssignment] = useState<ProjectAssignmentRecord | null>(null);
  const [editAssignmentPending, setEditAssignmentPending] = useState(false);
  const [editAssignmentError, setEditAssignmentError] = useState("");
  const [deleteAssignment, setDeleteAssignment] = useState<ProjectAssignmentRecord | null>(null);
  const [deleteAssignmentPending, setDeleteAssignmentPending] = useState(false);
  const [workItems, setWorkItems] = useState<ProjectWorkItemRecord[]>([]);
  const [workItemSummaries, setWorkItemSummaries] = useState<Record<string, WorkItemSummary>>({});
  const [activity, setActivity] = useState<ProjectActivityData | null>(null);
  const [activityLoadState, setActivityLoadState] = useState<LoadState>("idle");
  const [projectHealth, setProjectHealth] = useState<ProjectHealth | null>(null);
  const [projectSetupReadiness, setProjectSetupReadiness] = useState<ProjectSetupReadiness | null>(
    null,
  );
  const [projectSetupReadinessLoadState, setProjectSetupReadinessLoadState] =
    useState<LoadState>("idle");
  const [projectSetupReadinessError, setProjectSetupReadinessError] = useState("");
  const [overviewProjectionError, setOverviewProjectionError] = useState("");
  const [passiveRefreshError, setPassiveRefreshError] = useState("");
  const passiveCatalogRefreshFailedRef = useRef(false);
  const passiveMemoryRefreshFailedRef = useRef(false);
  const passiveOperationalRefreshFailedRef = useRef(false);
  const passiveSkillsRefreshFailedRef = useRef(false);
  const [operationsBrief, setOperationsBrief] = useState<ProjectOperationsBrief | null>(null);
  const [operationsBriefError, setOperationsBriefError] = useState("");
  const [operationsBriefLoadState, setOperationsBriefLoadState] = useState<LoadState>("idle");
  const [activityBucket, setActivityBucket] = useState<ProjectActivityBucketKey>("all");
  const navigationRef = useRef(navigation);
  navigationRef.current = navigation;
  const rejectedRouteNoticeRef = useRef("");
  const rejectedRouteNavigationKey = routeNavigationBlocked
    ? projectNavigationStateKey(requestedNavigation) || "bare-projects-route"
    : "";
  useEffect(() => {
    if (!rejectedRouteNavigationKey || !rejectedRouteBlockReason) {
      rejectedRouteNoticeRef.current = "";
      return;
    }
    if (rejectedRouteNoticeRef.current === rejectedRouteNavigationKey) return;
    rejectedRouteNoticeRef.current = rejectedRouteNavigationKey;
    settings.actions.setNotice({ kind: "error", message: rejectedRouteBlockReason });
    onNavigate?.(
      acceptedNavigationRef.current ?? { projectID: projects.activeProjectID || null },
      "replace",
    );
  }, [
    onNavigate,
    projects.activeProjectID,
    rejectedRouteBlockReason,
    rejectedRouteNavigationKey,
    settings.actions,
  ]);
  const deliberateOnboardingNavigationRef = useRef(false);
  const [workspaceTab, setWorkspaceTab] = useState<ProjectWorkspaceTab>(
    navigation?.view ?? initialWorkspaceTab,
  );
  const workspaceTabRef = useRef(workspaceTab);
  workspaceTabRef.current = workspaceTab;
  const [workspaceTabFocusTarget, setWorkspaceTabFocusTarget] =
    useState<ProjectWorkspaceTab | null>(null);
  const [navigationAnnouncement, setNavigationAnnouncement] = useState({
    key: "",
    message: "",
    pendingWorkItem: false,
  });
  const [catalogRetryPending, setCatalogRetryPending] = useState(false);
  const [catalogRetryAnnouncement, setCatalogRetryAnnouncement] = useState({
    key: "",
    message: "",
  });
  const catalogRetryAnnouncementSequenceRef = useRef(0);
  const catalogRetryInFlightRef = useRef(false);
  const catalogRetryButtonRef = useRef<HTMLButtonElement | null>(null);
  const externalCatalogRecoveryFocusRef = useRef<HTMLButtonElement | null>(null);
  const externalCatalogRecoveryWasPendingRef = useRef(false);
  const projectsShellRef = useRef<HTMLDivElement | null>(null);
  const passiveCatalogContextRef = useRef<{
    epoch: number;
    focusedElement: HTMLElement | null;
    projectID: string;
  } | null>(null);
  const previousNavigationRef = useRef<ProjectNavigationState | null | undefined>(undefined);
  const navigationEffectHasRunRef = useRef(false);
  const [roles, setRoles] = useState<ProjectWorkRoleRecord[]>([]);
  const [selectedWorkItemID, setSelectedWorkItemID] = useState("");
  const [workItemFocusTarget, setWorkItemFocusTarget] = useState<ProjectWorkItemFocusTarget | null>(
    null,
  );
  const [selectedWorkItemOperationID, setSelectedWorkItemOperationID] = useState("");
  const [selectedWorkItem, setSelectedWorkItem] = useState<ProjectWorkItemRecord | null>(null);
  const [selectedWorkItemReadiness, setSelectedWorkItemReadiness] =
    useState<ProjectWorkItemReadinessRecord | null>(null);
  const [assignments, setAssignments] = useState<ProjectAssignmentRecord[]>([]);
  const [artifacts, setArtifacts] = useState<ProjectCollaborationArtifactRecord[]>([]);
  const [handoffs, setHandoffs] = useState<ProjectHandoffRecord[]>([]);
  const [editingHandoff, setEditingHandoff] = useState<ProjectHandoffRecord | "new" | null>(null);
  const [newHandoffDraft, setNewHandoffDraft] = useState<HandoffForm | null>(null);
  const [handoffPending, setHandoffPending] = useState(false);
  const [handoffError, setHandoffError] = useState("");
  const [handoffActionTargets, setHandoffActionTargets] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [handoffActionErrors, setHandoffActionErrors] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const handoffActionPromisesRef = useRef<Map<string, Promise<void>>>(new Map());
  const handoffFollowUpKeysRef = useRef<Map<string, string>>(new Map());
  const [artifactActionID, setArtifactActionID] = useState("");
  const [evidenceLinkModalOpen, setEvidenceLinkModalOpen] = useState(false);
  const [evidenceLinkAssignmentID, setEvidenceLinkAssignmentID] = useState("");
  const [evidenceLinkPending, setEvidenceLinkPending] = useState(false);
  const [evidenceLinkError, setEvidenceLinkError] = useState("");
  const [reviewArtifactDraft, setReviewArtifactDraft] = useState<ReviewArtifactForm | null>(null);
  const [reviewArtifactPending, setReviewArtifactPending] = useState(false);
  const [reviewArtifactError, setReviewArtifactError] = useState("");
  const [workLoadState, setWorkLoadState] = useState<LoadState>("idle");
  const [foregroundRefreshPending, setForegroundRefreshPending] = useState(false);
  const foregroundRefreshPendingRef = useRef(false);
  const [loadedProjectID, setLoadedProjectID] = useState("");
  const loadedProjectIDRef = useRef(loadedProjectID);
  const [detailLoadState, setDetailLoadState] = useState<LoadState>("idle");
  const [detailTarget, setDetailTarget] = useState<{
    projectID: string;
    workItemID: string;
  } | null>(null);
  const [workError, setWorkError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [assignmentErrors, setAssignmentErrors] = useState<Record<string, string>>({});
  const [startingAssignmentKeys, setStartingAssignmentKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [preparingAssignmentTarget, setPreparingAssignmentTarget] = useState<{
    assignmentID: string;
    projectID: string;
    workItemID: string;
  } | null>(null);
  const startingAssignmentPromisesRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const [memoryEntries, setMemoryEntries] = useState<ProjectMemoryRecord[]>([]);
  const [memoryCandidates, setMemoryCandidates] = useState<ProjectMemoryCandidateRecord[]>([]);
  const [projectSkills, setProjectSkills] = useState<ProjectSkillRecord[]>([]);
  const [skillsLoadState, setSkillsLoadState] = useState<LoadState>("idle");
  const [skillsError, setSkillsError] = useState("");
  const [discoveringSkills, setDiscoveringSkills] = useState(false);
  const [updatingSkillID, setUpdatingSkillID] = useState("");
  const [agentPresets, setAgentPresets] = useState<AgentPresetRecord[]>([]);
  const [agentPresetsLoading, setAgentPresetsLoading] = useState(true);
  const [agentPresetsError, setAgentPresetsError] = useState("");
  const [presetsModalOpen, setAgentPresetsModalOpen] = useState(false);
  const [presetsPending, setPresetsPending] = useState(false);
  const [presetsError, setPresetsError] = useState("");
  const [discoveringContext, setDiscoveringContext] = useState(false);
  const [memoryLoadState, setMemoryLoadState] = useState<LoadState>("idle");
  const [memoryError, setMemoryError] = useState("");
  const [editingMemory, setEditingMemory] = useState<ProjectMemoryRecord | "new" | null>(null);
  const [editingSource, setEditingSource] = useState<ProjectContextSourceRecord | "new" | null>(
    null,
  );
  const [sourcePending, setSourcePending] = useState(false);
  const [sourceError, setSourceError] = useState("");
  const [deleteSource, setDeleteSource] = useState<ProjectContextSourceRecord | null>(null);
  const [deleteSourcePending, setDeleteSourcePending] = useState(false);
  const [promotingCandidate, setPromotingCandidate] = useState<ProjectMemoryCandidateRecord | null>(
    null,
  );
  const [rejectingCandidateID, setRejectingCandidateID] = useState("");
  const [memoryPending, setMemoryPending] = useState(false);
  const [deleteMemory, setDeleteMemory] = useState<ProjectMemoryRecord | null>(null);
  const [deleteMemoryPending, setDeleteMemoryPending] = useState(false);
  const passiveRefreshBlockedRef = useRef(false);
  const passiveRefreshEpochRef = useRef(0);
  const assistantApplyPendingRef = useRef(false);
  const supportRefreshPendingRef = useRef(false);
  const setAssistantApplyPending = useCallback((pending: boolean) => {
    if (assistantApplyPendingRef.current === pending) return;
    assistantApplyPendingRef.current = pending;
    passiveRefreshEpochRef.current += 1;
  }, []);
  const chatOwnershipRefreshBlocked = Boolean(chatOwnershipMutationBlockReason());
  const passiveRefreshBlocked = Boolean(
    chatOwnershipRefreshBlocked ||
    renamingProjectID ||
    deleteProjectID ||
    deletePending ||
    createProjectOpen ||
    createProjectPending ||
    settingsPanelOpen ||
    defaultsPending ||
    discoveringRoots ||
    createWorktreeOpen ||
    createWorktreePending ||
    rosterOpen ||
    rolesModalIntent ||
    rolesPending ||
    newWorkModalOpen ||
    newWorkPending ||
    editingWorkItem ||
    editWorkPending ||
    deleteWorkItem ||
    deleteWorkPending ||
    closingWorkItemID ||
    newAssignmentModalOpen ||
    newAssignmentPending ||
    editingAssignment ||
    editAssignmentPending ||
    deleteAssignment ||
    deleteAssignmentPending ||
    editingHandoff ||
    handoffPending ||
    evidenceLinkModalOpen ||
    evidenceLinkPending ||
    reviewArtifactDraft ||
    reviewArtifactPending ||
    editingMemory ||
    editingSource ||
    sourcePending ||
    deleteSource ||
    deleteSourcePending ||
    promotingCandidate ||
    rejectingCandidateID ||
    memoryPending ||
    deleteMemory ||
    deleteMemoryPending ||
    presetsModalOpen ||
    presetsPending ||
    discoveringContext ||
    discoveringSkills ||
    updatingSkillID ||
    handoffActionTargets.has(
      projectHandoffMutationKey(
        navigation?.projectID ?? projects.activeProjectID,
        selectedWorkItemID,
      ),
    ) ||
    artifactActionID ||
    catalogRetryPending ||
    foregroundRefreshPending ||
    startingAssignmentKeys.size > 0 ||
    preparingAssignmentTarget,
  );
  if (passiveRefreshBlockedRef.current !== passiveRefreshBlocked) {
    passiveRefreshBlockedRef.current = passiveRefreshBlocked;
    passiveRefreshEpochRef.current += 1;
  }
  const projectSelectionGenerationRef = useRef(0);
  const routeProjectID = navigation?.projectID ?? "";
  const {
    clearSelectedProject,
    openProject: openProjectSelection,
    selectedProject: controllerSelectedProject,
    selectedProjectID,
  } = useProjectSelectionController({
    activeProjectID: routeProjectID || projects.activeProjectID,
    onProjectChange: () => {
      projectSelectionGenerationRef.current += 1;
      resetProjectScopedInteractions();
    },
    preserveMissingActiveProject: Boolean(routeProjectID),
    projects: projects.state.projects,
    selectProject: projects.actions.selectProject,
  });
  const selectedProject =
    routeProjectID && controllerSelectedProject?.id !== routeProjectID
      ? null
      : controllerSelectedProject;
  const roster = useProjectRoster(
    rosterOpen || newAssignmentModalOpen ? selectedProject?.id : undefined,
  );

  function closeRoster() {
    setRosterOpen(false);
    if (routedRosterOpen) onNavigate?.({ projectID: navigation?.projectID }, "replace");
  }

  useEffect(() => {
    setProjectIndexOpen(!selectedProjectID);
  }, [selectedProjectID]);
  const selectedProjectRecordIDRef = useRef(selectedProject?.id ?? "");
  selectedProjectRecordIDRef.current = selectedProject?.id ?? "";

  function projectSelectionBlockReason(projectID = ""): string {
    if (projectID && projectID === selectedProjectID) return "";
    return chat.actions.chatOwnershipMutationBlockReason();
  }

  const selectedProjectIDRef = useRef(selectedProjectID);
  const selectedWorkItemIDRef = useRef(selectedWorkItemID);
  const workItemSelectionGenerationRef = useRef(0);
  const workLoadGenerationRef = useRef(0);
  const detailLoadGenerationRef = useRef(0);
  const memoryLoadGenerationRef = useRef(0);
  const skillsLoadGenerationRef = useRef(0);
  const overviewProjectionGenerationRef = useRef(0);
  selectedProjectIDRef.current = selectedProjectID;
  selectedWorkItemIDRef.current = selectedWorkItemID;

  const openProject = useCallback(
    (projectID: string) => {
      onNavigate?.({ projectID });
      openProjectSelection(projectID);
    },
    [onNavigate, openProjectSelection],
  );

  function tryOpenProject(projectID: string): boolean {
    const blockedReason = projectSelectionBlockReason(projectID);
    if (blockedReason) {
      settings.actions.setNotice({ kind: "error", message: blockedReason });
      return false;
    }
    openProject(projectID);
    return true;
  }

  useEffect(
    () => () => {
      createProjectRequestSequenceRef.current += 1;
      newWorkRequestSequenceRef.current += 1;
      newWorkInFlightRef.current = false;
    },
    [],
  );

  useEffect(() => {
    workItemSelectionGenerationRef.current += 1;
    detailLoadGenerationRef.current += 1;
    setSelectedWorkItem(null);
    setSelectedWorkItemReadiness(null);
    setAssignments([]);
    setArtifacts([]);
    setHandoffs([]);
    setDetailError("");
    setDetailLoadState(selectedWorkItemID ? "loading" : "idle");
    setDetailTarget(
      selectedProjectID && selectedWorkItemID
        ? { projectID: selectedProjectID, workItemID: selectedWorkItemID }
        : null,
    );
    setEditingWorkItem(null);
    setEditWorkPending(false);
    setEditWorkError("");
    setDeleteWorkItem(null);
    setDeleteWorkPending(false);
    setClosingWorkItemID("");
    setNewAssignmentModalOpen(false);
    setNewAssignmentPending(false);
    setNewAssignmentError("");
    setEditingAssignment(null);
    setEditAssignmentPending(false);
    setEditAssignmentError("");
    setDeleteAssignment(null);
    setDeleteAssignmentPending(false);
    setEditingHandoff(null);
    setNewHandoffDraft(null);
    setHandoffPending(false);
    setHandoffError("");
    setArtifactActionID("");
    setEvidenceLinkModalOpen(false);
    setEvidenceLinkAssignmentID("");
    setEvidenceLinkPending(false);
    setEvidenceLinkError("");
    setReviewArtifactDraft(null);
    setReviewArtifactPending(false);
    setReviewArtifactError("");
    setAssignmentErrors({});
  }, [selectedProjectID, selectedWorkItemID]);

  useEffect(() => {
    setPreparingAssignmentTarget((current) => {
      if (!current) return null;
      return current.projectID === selectedProjectIDRef.current &&
        current.workItemID === selectedWorkItemID
        ? current
        : null;
    });
  }, [selectedProjectID, selectedWorkItemID]);

  function isCurrentProjectMutation(projectID: string, selectionGeneration: number) {
    return (
      selectionGeneration === projectSelectionGenerationRef.current &&
      selectedProjectIDRef.current === projectID
    );
  }

  function isCurrentWorkItemMutation(
    projectID: string,
    projectSelectionGeneration: number,
    workItemID: string,
    workItemSelectionGeneration: number,
  ) {
    return (
      isCurrentProjectMutation(projectID, projectSelectionGeneration) &&
      workItemSelectionGeneration === workItemSelectionGenerationRef.current &&
      selectedWorkItemIDRef.current === workItemID
    );
  }

  function openProjectSettings(origin?: "header" | "onboarding") {
    setDefaultsError("");
    if (!settingsPanelOpen) {
      const activeElement =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      settingsReturnFocusRef.current = activeElement;
      settingsReturnFocusOriginRef.current =
        origin ?? activeElement?.dataset.projectSettingsOrigin?.trim() ?? "";
    }
    setSettingsPanelOpen(true);
  }

  function closeProjectSettings() {
    setSettingsPanelOpen(false);
  }

  function openRolesModal(intent: RolesModalIntent = "manage") {
    setRolesError("");
    setRolesModalIntent(intent);
  }

  useEffect(() => {
    if (settingsPanelOpen) return;
    const returnFocus = settingsReturnFocusRef.current;
    const returnFocusOrigin = settingsReturnFocusOriginRef.current;
    if (!returnFocus && !returnFocusOrigin) return;

    const replacement = returnFocusOrigin
      ? (Array.from(document.querySelectorAll<HTMLElement>("[data-project-settings-origin]")).find(
          (element) => element.dataset.projectSettingsOrigin === returnFocusOrigin,
        ) ?? null)
      : null;
    const replacementDetails = replacement?.closest("details");
    const visibleReplacement =
      replacementDetails instanceof HTMLDetailsElement && !replacementDetails.open
        ? replacementDetails.querySelector<HTMLElement>(":scope > summary")
        : replacement;
    const available = (element: HTMLElement | null) =>
      Boolean(element?.isConnected && !(element instanceof HTMLButtonElement && element.disabled));
    const target = available(visibleReplacement)
      ? visibleReplacement
      : available(returnFocus)
        ? returnFocus
        : null;
    if (target) {
      target.focus();
      settingsReturnFocusRef.current = null;
      settingsReturnFocusOriginRef.current = "";
      return;
    }

    if (returnFocusOrigin === "onboarding" && projectSetupReadinessLoadState === "loading") {
      return;
    }
    settingsButtonRef.current?.focus();
    settingsReturnFocusRef.current = null;
    settingsReturnFocusOriginRef.current = "";
  }, [projectSetupReadinessLoadState, selectedProject, settingsPanelOpen]);

  function resetProjectScopedInteractions() {
    deliberateOnboardingNavigationRef.current = false;
    setWorkspaceTab(navigationRef.current?.view ?? initialWorkspaceTab);
    setWorkspaceTabFocusTarget(null);
    setSettingsPanelOpen(false);
    settingsReturnFocusRef.current = null;
    settingsReturnFocusOriginRef.current = "";
    setDefaultsPending(false);
    setDefaultsError("");
    setDiscoveringRoots(false);
    setCreateWorktreeOpen(false);
    setCreateWorktreePending(false);
    setCreateWorktreeError("");
    setRosterOpen(false);
    setRolesModalIntent(null);
    setRolesPending(false);
    setRolesError("");
    setNewWorkModalOpen(false);
    setNewWorkDraft(undefined);
    setNewWorkPending(false);
    setNewWorkError("");
    setNewWorkKickoffFocusID("");
    newWorkInFlightRef.current = false;
    newWorkRequestSequenceRef.current += 1;
    setEditingWorkItem(null);
    setEditWorkPending(false);
    setEditWorkError("");
    setDeleteWorkItem(null);
    setDeleteWorkPending(false);
    setClosingWorkItemID("");
    setSelectedWorkItemID("");
    setWorkItemFocusTarget(null);
    setSelectedWorkItemOperationID("");
    setDetailTarget(null);
    setNewAssignmentModalOpen(false);
    setNewAssignmentPending(false);
    setNewAssignmentError("");
    setEditingAssignment(null);
    setEditAssignmentPending(false);
    setEditAssignmentError("");
    setDeleteAssignment(null);
    setDeleteAssignmentPending(false);
    setEditingHandoff(null);
    setNewHandoffDraft(null);
    setHandoffPending(false);
    setHandoffError("");
    setArtifactActionID("");
    setEvidenceLinkModalOpen(false);
    setEvidenceLinkAssignmentID("");
    setEvidenceLinkPending(false);
    setEvidenceLinkError("");
    setReviewArtifactDraft(null);
    setReviewArtifactPending(false);
    setReviewArtifactError("");
    setDiscoveringContext(false);
    setMemoryError("");
    setEditingMemory(null);
    setEditingSource(null);
    setSourcePending(false);
    setSourceError("");
    setDeleteSource(null);
    setDeleteSourcePending(false);
    setPromotingCandidate(null);
    setRejectingCandidateID("");
    setMemoryPending(false);
    setDeleteMemory(null);
    setDeleteMemoryPending(false);
    setDiscoveringSkills(false);
    setUpdatingSkillID("");
    setSkillsError("");
    setAssignmentErrors({});
    setPreparingAssignmentTarget(null);
    passiveCatalogRefreshFailedRef.current = false;
    passiveMemoryRefreshFailedRef.current = false;
    passiveOperationalRefreshFailedRef.current = false;
    passiveSkillsRefreshFailedRef.current = false;
    setPassiveRefreshError("");
  }

  const navigateWorkspaceTab = useCallback(
    (tab: ProjectWorkspaceTab, focusTab = true) => {
      deliberateOnboardingNavigationRef.current = true;
      setWorkspaceTab(tab);
      setWorkspaceTabFocusTarget(focusTab ? tab : null);
      const projectID = selectedProjectIDRef.current;
      if (!projectID) return;
      onNavigate?.({
        projectID,
        view: tab,
        workItemID: tab === "work" ? selectedWorkItemIDRef.current || null : null,
      });
    },
    [onNavigate],
  );

  const navigateWorkItem = useCallback(
    (workItemID: string, focusTab = true) => {
      setWorkspaceTab("work");
      setWorkspaceTabFocusTarget(focusTab ? "work" : null);
      setSelectedWorkItemID(workItemID);
      const projectID = selectedProjectIDRef.current;
      if (projectID) onNavigate?.({ projectID, view: "work", workItemID });
    },
    [onNavigate],
  );

  const refreshProjectOverview = useCallback(
    async (projectID: string, options: PassiveLoadOptions = {}) => {
      if (!projectID || selectedProjectIDRef.current !== projectID) return false;
      const generation = ++overviewProjectionGenerationRef.current;
      const background = Boolean(options.background);
      let refreshFailed = false;
      const isStale = () =>
        generation !== overviewProjectionGenerationRef.current ||
        selectedProjectIDRef.current !== projectID ||
        Boolean(background && options.shouldApply && !options.shouldApply());
      const markCoordinationUnavailable = () => {
        refreshFailed = true;
        options.onError?.();
        if (background) return;
        setOverviewProjectionError(
          "Project coordination status could not be refreshed. Use Refresh project work to try again.",
        );
      };
      if (!background) {
        setActivity(null);
        setActivityLoadState("loading");
        setProjectHealth(null);
        setProjectSetupReadiness(null);
        setProjectSetupReadinessLoadState("loading");
        setProjectSetupReadinessError("");
        setOverviewProjectionError("");
        setOperationsBrief(null);
        setOperationsBriefLoadState("loading");
        setOperationsBriefError("");
      }
      let operationsLoaded = false;
      const activityLoad = getProjectActivity(projectID)
        .then((payload) => {
          if (isStale()) return;
          setActivity(payload.data ?? null);
          setActivityLoadState("loaded");
        })
        .catch(() => {
          if (isStale()) return;
          if (!background) {
            setActivity(null);
            setActivityLoadState("error");
          }
          markCoordinationUnavailable();
        });
      const healthLoad = getProjectHealth(projectID)
        .then((payload) => {
          if (!isStale()) setProjectHealth(payload.data ?? null);
        })
        .catch(() => {
          if (isStale()) return;
          if (!background) setProjectHealth(null);
          markCoordinationUnavailable();
        });
      const readinessLoad = getProjectSetupReadiness(projectID)
        .then((payload) => {
          if (isStale()) return;
          const readiness = payload.data ?? null;
          if (readiness) {
            setProjectSetupReadiness(readiness);
            setProjectSetupReadinessLoadState("loaded");
            return;
          }
          if (!background) {
            setProjectSetupReadiness(null);
            setProjectSetupReadinessError("Project setup status was unavailable.");
            setProjectSetupReadinessLoadState("error");
          }
          markCoordinationUnavailable();
        })
        .catch((error) => {
          if (isStale()) return;
          if (!background) {
            setProjectSetupReadiness(null);
            setProjectSetupReadinessError(
              errorMessage(error, "Failed to load project setup status."),
            );
            setProjectSetupReadinessLoadState("error");
          }
          markCoordinationUnavailable();
        });
      const operationsLoad = getProjectOperationsBrief(projectID)
        .then((payload) => {
          if (isStale()) return;
          setOperationsBrief(payload.data ?? null);
          setOperationsBriefLoadState("loaded");
          operationsLoaded = true;
        })
        .catch((error) => {
          if (isStale()) return;
          refreshFailed = true;
          options.onError?.();
          if (background) return;
          setOperationsBrief(null);
          setOperationsBriefError(errorMessage(error, "Failed to load project operations."));
          setOperationsBriefLoadState("error");
        });
      await Promise.allSettled([activityLoad, healthLoad, readinessLoad, operationsLoad]);
      if (background && !refreshFailed && !isStale()) {
        setProjectSetupReadinessError("");
        setOverviewProjectionError("");
        setOperationsBriefError("");
      }
      return operationsLoaded && !isStale();
    },
    [],
  );

  const loadAgentPresets = useCallback(async (cancelled?: () => boolean) => {
    try {
      const payload = await getAgentPresets();
      if (cancelled?.()) return;
      setAgentPresets(payload.data ?? []);
      setAgentPresetsError("");
    } catch (error) {
      if (cancelled?.()) return;
      setAgentPresetsError(errorMessage(error, "Failed to load work policies."));
    } finally {
      if (!cancelled?.()) setAgentPresetsLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadAgentPresets(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadAgentPresets]);
  const pendingDeleteProject =
    projects.state.projects.find((project) => project.id === deleteProjectID) ?? null;
  const roleByID = useMemo(() => new Map(roles.map((role) => [role.id, role])), [roles]);
  const activityByAssignmentID = useMemo(() => {
    const items = [
      ...(activity?.buckets.blocked ?? []),
      ...(activity?.buckets.active ?? []),
      ...(activity?.buckets.completed ?? []),
      ...(activity?.buckets.recent ?? []),
      ...(activity?.recent ?? []),
    ];
    return new Map(items.map((item) => [item.assignment.id, item]));
  }, [activity]);
  const providerPresets = providersAndModels.state.providerPresets;
  const providerOptions = useMemo<ProviderOption[]>(() => {
    const configuredProviders = settings.state.config?.providers ?? [];
    if (configuredProviders.length > 0) {
      return configuredProviders.map((provider) => {
        const runtimeProvider = providersAndModels.state.providers.find(
          (item) => item.name === provider.id,
        );
        const cloudUnconfigured = provider.kind === "cloud" && !provider.credential_configured;
        return {
          id: provider.id,
          name: providerDisplayName(
            provider.id,
            configuredProviders,
            providerPresets,
            providersAndModels.state.providers,
          ),
          healthy: runtimeProvider?.healthy,
          kind: provider.kind,
          configured: provider.credential_configured,
          disabledReason: cloudUnconfigured
            ? `Add an API key for ${provider.name || provider.id} in Connections`
            : undefined,
        };
      });
    }

    return providersAndModels.state.providers
      .filter((provider) => provider.name)
      .map((provider) => {
        const preset = providerPresets.find((item) => item.id === provider.name);
        return {
          id: provider.name,
          name: preset?.name || provider.name,
          healthy: provider.healthy,
          kind: preset?.kind ?? provider.kind,
          configured:
            provider.credential_ready ??
            (provider.credential_state === "configured" ||
              provider.credential_state === "not_required"),
        };
      });
  }, [providerPresets, providersAndModels.state.providers, settings.state.config?.providers]);

  const loadWorkForProject = useCallback(
    async (
      projectID: string,
      preferredWorkItemID = "",
      awaitOverview = false,
      options: PassiveLoadOptions & { exactPreferred?: boolean } = {},
    ) => {
      if (selectedProjectIDRef.current !== projectID) return "";
      const generation = ++workLoadGenerationRef.current;
      const workSelectionGeneration = workItemSelectionGenerationRef.current;
      const crossesProjectBoundary = loadedProjectIDRef.current !== projectID;
      const background = Boolean(options.background && !crossesProjectBoundary);
      const isStale = () =>
        generation !== workLoadGenerationRef.current ||
        selectedProjectIDRef.current !== projectID ||
        Boolean(background && options.shouldApply && !options.shouldApply());
      if (!background) {
        setWorkError("");
        setDetailError("");
        setAssignmentErrors({});
      }
      if ((!preferredWorkItemID || crossesProjectBoundary) && !background) {
        if (crossesProjectBoundary) setRoles([]);
        setWorkItems([]);
        setWorkItemSummaries({});
        setSelectedWorkItemID("");
        setSelectedWorkItem(null);
        setSelectedWorkItemReadiness(null);
        setAssignments([]);
        setArtifacts([]);
        setHandoffs([]);
      }
      if (!projectID) {
        setActivity(null);
        setActivityLoadState("idle");
        setWorkLoadState("idle");
        loadedProjectIDRef.current = "";
        setLoadedProjectID("");
        setOperationsBriefLoadState("idle");
        setProjectSetupReadiness(null);
        setProjectSetupReadinessLoadState("idle");
        return "";
      }
      if (!background) setWorkLoadState("loading");
      const overviewRefresh = refreshProjectOverview(projectID, {
        background,
        onError: options.onError,
        shouldApply: options.shouldApply,
      });
      const finishWorkLoad = async (workItemID: string) => {
        if (awaitOverview && !(await overviewRefresh) && !background) return "";
        return workItemID;
      };
      try {
        let workDataError = "";
        const rolesLoad = getProjectWorkRoles(projectID).catch((error) => {
          workDataError ||= errorMessage(error, "Failed to load project roles.");
          return null;
        });
        const workItemsLoad = getProjectWorkItems(projectID).catch((error) => {
          workDataError = errorMessage(error, "Failed to load project work.");
          return null;
        });
        const [rolesRes, workRes] = await Promise.all([rolesLoad, workItemsLoad]);
        if (isStale()) return "";
        if (!rolesRes || !workRes) {
          if (background) {
            options.onError?.();
            if (awaitOverview) await overviewRefresh;
            return "";
          }
          setWorkLoadState("error");
          setWorkError(workDataError || "Failed to load project work.");
          loadedProjectIDRef.current = projectID;
          setLoadedProjectID(projectID);
          return "";
        }
        const nextRoles = rolesRes.data ?? [];
        const nextItems = workRes.data ?? [];
        setWorkError("");
        setRoles(nextRoles);
        setWorkItems(nextItems);
        setWorkItemSummaries(
          Object.fromEntries(
            nextItems.map(
              (item) => [item.id, summarizeAssignments(item.assignments ?? [])] as const,
            ),
          ),
        );
        if (
          preferredWorkItemID &&
          workSelectionGeneration !== workItemSelectionGenerationRef.current
        ) {
          setWorkLoadState("loaded");
          loadedProjectIDRef.current = projectID;
          setLoadedProjectID(projectID);
          return finishWorkLoad(selectedWorkItemIDRef.current);
        }
        const preferredExists = nextItems.some((item) => item.id === preferredWorkItemID);
        const nextSelectedID = preferredExists
          ? preferredWorkItemID
          : options.exactPreferred && preferredWorkItemID
            ? ""
            : nextItems[0]?.id || "";
        setSelectedWorkItemID(nextSelectedID);
        setWorkLoadState("loaded");
        loadedProjectIDRef.current = projectID;
        setLoadedProjectID(projectID);
        return finishWorkLoad(nextSelectedID);
      } catch (error) {
        if (isStale()) return "";
        if (background) {
          options.onError?.();
          if (awaitOverview) await overviewRefresh;
          return "";
        }
        setWorkLoadState("error");
        setWorkError(errorMessage(error, "Failed to load project work."));
        loadedProjectIDRef.current = projectID;
        setLoadedProjectID(projectID);
        return "";
      }
    },
    [refreshProjectOverview],
  );

  const loadProjectMemory = useCallback(
    async (projectID: string, options: PassiveLoadOptions = {}) => {
      if (selectedProjectIDRef.current !== projectID) return false;
      const generation = ++memoryLoadGenerationRef.current;
      const background = Boolean(options.background);
      const isStale = () =>
        generation !== memoryLoadGenerationRef.current ||
        selectedProjectIDRef.current !== projectID ||
        Boolean(background && options.shouldApply && !options.shouldApply());
      if (!background) setMemoryError("");
      if (!projectID) {
        setMemoryEntries([]);
        setMemoryCandidates([]);
        setEditingMemory(null);
        setPromotingCandidate(null);
        setDeleteMemory(null);
        setMemoryLoadState("idle");
        return true;
      }
      if (!background) {
        setMemoryEntries([]);
        setMemoryCandidates([]);
        setEditingMemory(null);
        setPromotingCandidate(null);
        setDeleteMemory(null);
        setMemoryLoadState("loading");
      }
      try {
        const [memoryPayload, candidatePayload] = await Promise.all([
          getProjectMemory(projectID, true),
          getProjectMemoryCandidates(projectID, true),
        ]);
        if (isStale()) return false;
        setMemoryEntries(memoryPayload.data ?? []);
        setMemoryCandidates(candidatePayload.data ?? []);
        setMemoryError("");
        setMemoryLoadState("loaded");
        return true;
      } catch (error) {
        if (isStale()) return false;
        if (background) {
          options.onError?.();
          return false;
        }
        setMemoryLoadState("error");
        setMemoryError(errorMessage(error, "Failed to load project memory."));
        return false;
      }
    },
    [],
  );

  const loadProjectSkills = useCallback(
    async (projectID: string, options: PassiveLoadOptions = {}) => {
      if (selectedProjectIDRef.current !== projectID) return false;
      const generation = ++skillsLoadGenerationRef.current;
      const background = Boolean(options.background);
      const isStale = () =>
        generation !== skillsLoadGenerationRef.current ||
        selectedProjectIDRef.current !== projectID ||
        Boolean(background && options.shouldApply && !options.shouldApply());
      if (!background) {
        setSkillsError("");
        setUpdatingSkillID("");
      }
      if (!projectID) {
        setProjectSkills([]);
        setSkillsLoadState("idle");
        return true;
      }
      if (!background) {
        setProjectSkills([]);
        setSkillsLoadState("loading");
      }
      try {
        const payload = await getProjectSkills(projectID);
        if (isStale()) return false;
        setProjectSkills(payload.data ?? []);
        setSkillsError("");
        setSkillsLoadState("loaded");
        return true;
      } catch (error) {
        if (isStale()) return false;
        if (background) {
          options.onError?.();
          return false;
        }
        setSkillsLoadState("error");
        setSkillsError(errorMessage(error, "Failed to load project skills."));
        return false;
      }
    },
    [],
  );

  const loadWorkItemDetail = useCallback(
    async (projectID: string, workItemID: string, options: PassiveLoadOptions = {}) => {
      if (selectedProjectIDRef.current !== projectID) return false;
      const generation = ++detailLoadGenerationRef.current;
      const background = Boolean(options.background);
      const isStale = () =>
        generation !== detailLoadGenerationRef.current ||
        selectedProjectIDRef.current !== projectID ||
        selectedWorkItemIDRef.current !== workItemID ||
        Boolean(background && options.shouldApply && !options.shouldApply());
      if (!background) {
        setDetailError("");
        setAssignmentErrors({});
      }
      if (!projectID || !workItemID) {
        setDetailTarget(null);
        setSelectedWorkItem(null);
        setSelectedWorkItemReadiness(null);
        setAssignments([]);
        setArtifacts([]);
        setHandoffs([]);
        setDetailLoadState("idle");
        return false;
      }
      setDetailTarget({ projectID, workItemID });
      if (!background) {
        setSelectedWorkItemReadiness(null);
        setDetailLoadState("loading");
      }
      try {
        const [itemRes, assignmentRes, artifactRes, handoffRes, readinessRes] = await Promise.all([
          getProjectWorkItem(projectID, workItemID),
          getProjectAssignments(projectID, workItemID),
          getProjectCollaborationArtifacts(projectID, workItemID),
          getProjectHandoffs(projectID, workItemID),
          getProjectWorkItemReadiness(projectID, workItemID),
        ]);
        if (isStale()) return false;
        setSelectedWorkItem(itemRes.data);
        setSelectedWorkItemReadiness(readinessRes.data);
        setAssignments(assignmentRes.data ?? []);
        setArtifacts(artifactRes.data ?? []);
        setHandoffs(handoffRes.data ?? []);
        setDetailError("");
        setWorkItems((current) => upsertWorkItem(current, itemRes.data));
        setWorkItemSummaries((current) => ({
          ...current,
          [workItemID]: summarizeAssignments(assignmentRes.data ?? []),
        }));
        setDetailLoadState("loaded");
        return true;
      } catch (error) {
        if (isStale()) return false;
        if (background) {
          options.onError?.();
          return false;
        }
        setSelectedWorkItemReadiness(null);
        setDetailLoadState("error");
        setDetailError(errorMessage(error, "Failed to load work item detail."));
        return false;
      }
    },
    [],
  );

  const refreshProjectFromAuthority = useCallback(
    async (request: ProjectPassiveRefreshRequest) => {
      if (
        chatOwnershipMutationBlockReason() ||
        passiveRefreshBlockedRef.current ||
        foregroundRefreshPendingRef.current ||
        assistantApplyPendingRef.current ||
        supportRefreshPendingRef.current
      ) {
        return;
      }
      const refreshEpoch = passiveRefreshEpochRef.current;
      const projectID = selectedProjectIDRef.current;
      const selectedIDAtStart = selectedWorkItemIDRef.current;
      const passiveWaveIsCurrent = () =>
        passiveRefreshEpochRef.current === refreshEpoch &&
        !chatOwnershipMutationBlockReason() &&
        !passiveRefreshBlockedRef.current &&
        !foregroundRefreshPendingRef.current &&
        !assistantApplyPendingRef.current &&
        !supportRefreshPendingRef.current;
      let catalogFailed = false;
      let memoryFailed = false;
      let operationalFailed = false;
      let skillsFailed = false;
      if (request.includeCatalog && projectID && selectedProjectRecordIDRef.current === projectID) {
        const activeElement = document.activeElement;
        const projectMain = projectsShellRef.current?.querySelector(".projects-cockpit-main");
        const projectRow =
          activeElement instanceof HTMLElement
            ? activeElement.closest<HTMLElement>(".project-index-row")
            : null;
        const focusOwned = Boolean(
          activeElement &&
          (projectMain?.contains(activeElement) || projectRow?.dataset.projectId === projectID),
        );
        passiveCatalogContextRef.current = {
          epoch: refreshEpoch,
          focusedElement: focusOwned && activeElement instanceof HTMLElement ? activeElement : null,
          projectID,
        };
      }
      const catalogRefresh = request.includeCatalog
        ? projects.actions.loadProjects({
            background: true,
            onError: () => {
              catalogFailed = true;
            },
            shouldApply: passiveWaveIsCurrent,
          })
        : Promise.resolve();
      if (!projectID || selectedProjectRecordIDRef.current !== projectID) {
        await catalogRefresh;
        if (!request.includeCatalog || !passiveWaveIsCurrent()) {
          if (passiveCatalogContextRef.current?.epoch === refreshEpoch) {
            passiveCatalogContextRef.current = null;
          }
          return;
        }
        passiveCatalogRefreshFailedRef.current = catalogFailed;
        passiveOperationalRefreshFailedRef.current = false;
        setPassiveRefreshError(
          passiveRefreshFailureMessage({
            catalogFailed: passiveCatalogRefreshFailedRef.current,
            hasProject: false,
            operationalFailed: false,
            supportFailed: false,
          }),
        );
        return;
      }
      const operationalRefresh = (async () => {
        const refreshedWorkItemID = await loadWorkForProject(projectID, selectedIDAtStart, true, {
          background: true,
          exactPreferred: Boolean(selectedIDAtStart),
          onError: () => {
            operationalFailed = true;
          },
          shouldApply: passiveWaveIsCurrent,
        });
        if (
          refreshedWorkItemID &&
          selectedProjectIDRef.current === projectID &&
          selectedWorkItemIDRef.current === refreshedWorkItemID
        ) {
          await loadWorkItemDetail(projectID, refreshedWorkItemID, {
            background: true,
            onError: () => {
              operationalFailed = true;
            },
            shouldApply: passiveWaveIsCurrent,
          });
        }
        if (request.reason !== "foreground") return;
        if (!passiveWaveIsCurrent()) return;
        if (workspaceTabRef.current === "memory") {
          await loadProjectMemory(projectID, {
            background: true,
            onError: () => {
              memoryFailed = true;
            },
            shouldApply: passiveWaveIsCurrent,
          });
        } else if (workspaceTabRef.current === "skills") {
          await loadProjectSkills(projectID, {
            background: true,
            onError: () => {
              skillsFailed = true;
            },
            shouldApply: passiveWaveIsCurrent,
          });
        }
      })();
      await Promise.all([catalogRefresh, operationalRefresh]);
      if (!passiveWaveIsCurrent()) {
        if (passiveCatalogContextRef.current?.epoch === refreshEpoch) {
          passiveCatalogContextRef.current = null;
        }
        return;
      }
      if (selectedProjectIDRef.current !== projectID) return;
      if (catalogFailed && passiveCatalogContextRef.current?.epoch === refreshEpoch) {
        passiveCatalogContextRef.current = null;
      }
      if (request.includeCatalog) passiveCatalogRefreshFailedRef.current = catalogFailed;
      passiveOperationalRefreshFailedRef.current = operationalFailed;
      if (request.reason === "foreground" && workspaceTabRef.current === "memory") {
        passiveMemoryRefreshFailedRef.current = memoryFailed;
      }
      if (request.reason === "foreground" && workspaceTabRef.current === "skills") {
        passiveSkillsRefreshFailedRef.current = skillsFailed;
      }
      setPassiveRefreshError(
        passiveRefreshFailureMessage({
          catalogFailed: passiveCatalogRefreshFailedRef.current,
          hasProject: true,
          operationalFailed: passiveOperationalRefreshFailedRef.current,
          supportFailed:
            passiveMemoryRefreshFailedRef.current || passiveSkillsRefreshFailedRef.current,
        }),
      );
    },
    [
      chatOwnershipMutationBlockReason,
      loadProjectMemory,
      loadProjectSkills,
      loadWorkForProject,
      loadWorkItemDetail,
      projects.actions,
    ],
  );

  useProjectPassiveRefresh(refreshProjectFromAuthority);

  const assistant = useProjectAssistantController({
    project: selectedProject,
    selectedProjectID,
    selectedWorkItemID,
    selectedWorkItem,
    onProjectDiscovered: (project) => {
      projects.actions.setProjects((current) => upsertProject(current, project));
    },
    onSkillsDiscovered: setProjectSkills,
    onSkillsLoadState: setSkillsLoadState,
    onDiscoveringContext: setDiscoveringContext,
    onDiscoveringSkills: setDiscoveringSkills,
    onMemoryError: setMemoryError,
    onSkillsError: setSkillsError,
    onApplyPending: setAssistantApplyPending,
    refreshProjects: async () => {
      await projects.actions.loadProjects({
        invalidateInFlightSnapshot: true,
        shouldApply: () => !chatOwnershipMutationBlockReason(),
      });
    },
    loadWorkForProject,
    loadWorkItemDetail: async (projectID, workItemID) => {
      await loadWorkItemDetail(projectID, workItemID);
    },
    loadProjectMemory: async (projectID) => {
      await loadProjectMemory(projectID);
    },
  });

  const resolvedProjectID = selectedProject?.id ?? "";

  useEffect(() => {
    if (!resolvedProjectID) return;
    const route = navigationRef.current;
    const preferredWorkItemID =
      route?.projectID === resolvedProjectID && route.view === "work" ? route.workItemID || "" : "";
    void loadWorkForProject(resolvedProjectID, preferredWorkItemID, false, {
      exactPreferred: Boolean(preferredWorkItemID),
    });
  }, [loadWorkForProject, resolvedProjectID]);

  useEffect(() => {
    if (!resolvedProjectID) return;
    void loadProjectMemory(resolvedProjectID);
  }, [loadProjectMemory, resolvedProjectID]);

  useEffect(() => {
    if (!resolvedProjectID) return;
    void loadProjectSkills(resolvedProjectID);
  }, [loadProjectSkills, resolvedProjectID]);

  useEffect(() => {
    if (!resolvedProjectID || !selectedWorkItemID) return;
    void loadWorkItemDetail(resolvedProjectID, selectedWorkItemID);
  }, [loadWorkItemDetail, resolvedProjectID, selectedWorkItemID]);

  const navigationProjectName = navigation?.projectID
    ? projects.state.projects.find((project) => project.id === navigation.projectID)?.name || ""
    : "";
  const navigationWorkItemTitle = navigation?.workItemID
    ? workItems.find(
        (item) => item.id === navigation.workItemID && item.project_id === navigation.projectID,
      )?.title || ""
    : "";
  const navigationWorkItemKnownMissing = Boolean(
    navigation?.workItemID &&
    workLoadState === "loaded" &&
    loadedProjectID === navigation.projectID &&
    !workItems.some((item) => item.id === navigation.workItemID),
  );

  useEffect(() => {
    const isInitialRouteApplication = !navigationEffectHasRunRef.current;
    navigationEffectHasRunRef.current = true;
    if (!navigation) {
      previousNavigationRef.current = navigation;
      setNavigationAnnouncement({ key: "", message: "", pendingWorkItem: false });
      return;
    }
    const previousNavigation = previousNavigationRef.current;
    const nextNavigationKey = projectNavigationStateKey(navigation);
    const routeChanged =
      isInitialRouteApplication ||
      projectNavigationStateKey(previousNavigation) !== nextNavigationKey;
    previousNavigationRef.current = navigation;
    setWorkspaceTab(navigation.view);
    if (!routeChanged) {
      if (navigationWorkItemKnownMissing) {
        setNavigationAnnouncement((current) =>
          current.key === nextNavigationKey && current.message
            ? { key: nextNavigationKey, message: "", pendingWorkItem: false }
            : current,
        );
      } else if (navigation.workItemID && navigationWorkItemTitle) {
        setNavigationAnnouncement((current) =>
          current.key === nextNavigationKey && current.pendingWorkItem
            ? {
                key: nextNavigationKey,
                message: projectNavigationAnnouncementMessage(
                  navigation,
                  navigationProjectName,
                  navigationWorkItemTitle,
                ),
                pendingWorkItem: false,
              }
            : current,
        );
      }
      return;
    }

    const viewChanged = previousNavigation?.view !== navigation.view;
    const recordChanged =
      isInitialRouteApplication ||
      previousNavigation?.projectID !== navigation.projectID ||
      previousNavigation?.workItemID !== navigation.workItemID;

    const activeElement = document.activeElement;
    const focusIsInWorkspaceTabs = Boolean(
      activeElement instanceof HTMLElement &&
      activeElement.closest('[role="tablist"][aria-label="Project workspace views"]'),
    );
    if (focusIsInWorkspaceTabs) {
      setWorkspaceTabFocusTarget(viewChanged ? navigation.view : null);
      if (!recordChanged) {
        setNavigationAnnouncement({ key: nextNavigationKey, message: "", pendingWorkItem: false });
        return;
      }
    } else {
      setWorkspaceTabFocusTarget(null);
    }

    if (navigationWorkItemKnownMissing) {
      setNavigationAnnouncement({ key: nextNavigationKey, message: "", pendingWorkItem: false });
      return;
    }

    setNavigationAnnouncement({
      key: nextNavigationKey,
      message: projectNavigationAnnouncementMessage(
        navigation,
        navigationProjectName,
        navigationWorkItemTitle,
      ),
      pendingWorkItem: Boolean(navigation.workItemID && !navigationWorkItemTitle),
    });
  }, [
    navigation?.projectID,
    navigation?.view,
    navigation?.workItemID,
    navigation?.roster,
    navigationProjectName,
    navigationWorkItemTitle,
    navigationWorkItemKnownMissing,
  ]);

  const persistedRouteProjectRef = useRef("");
  useEffect(() => {
    if (!navigation || !projects.state.loaded) return;
    if (!navigation.projectID) {
      if (selectedProject) onNavigate?.({ projectID: selectedProject.id }, "replace");
      return;
    }
    if (selectedProject?.id !== navigation.projectID) return;
    if (projects.activeProjectID === navigation.projectID) {
      acceptedNavigationRef.current = navigation;
      persistedRouteProjectRef.current = navigation.projectID;
      return;
    }
    const persistenceBlockReason = chatOwnershipMutationBlockReason();
    if (persistenceBlockReason) {
      const rejectedKey = projectNavigationStateKey(navigation);
      if (rejectedRouteNoticeRef.current !== rejectedKey) {
        rejectedRouteNoticeRef.current = rejectedKey;
        settings.actions.setNotice({ kind: "error", message: persistenceBlockReason });
        onNavigate?.(
          acceptedNavigationRef.current ?? { projectID: projects.activeProjectID || null },
          "replace",
        );
      }
      return;
    }
    rejectedRouteNoticeRef.current = "";
    acceptedNavigationRef.current = navigation;
    if (persistedRouteProjectRef.current === navigation.projectID) return;
    persistedRouteProjectRef.current = navigation.projectID;
    void projects.actions.selectProject(navigation.projectID);
  }, [
    chatOwnershipBlockReason,
    chatOwnershipMutationBlockReason,
    navigation,
    onNavigate,
    projects.actions,
    projects.activeProjectID,
    projects.state.loaded,
    selectedProject,
    settings.actions,
  ]);

  useEffect(() => {
    if (
      !navigation?.projectID ||
      navigation.projectID !== resolvedProjectID ||
      navigation.view !== "work" ||
      workLoadState !== "loaded" ||
      loadedProjectID !== resolvedProjectID
    ) {
      return;
    }
    if (navigation.workItemID) {
      const nextID = workItems.some((item) => item.id === navigation.workItemID)
        ? navigation.workItemID
        : "";
      if (selectedWorkItemIDRef.current !== nextID) setSelectedWorkItemID(nextID);
      return;
    }
    const currentID = selectedWorkItemIDRef.current;
    const nextID = workItems.some((item) => item.id === currentID)
      ? currentID
      : workItems[0]?.id || "";
    if (selectedWorkItemIDRef.current !== nextID) setSelectedWorkItemID(nextID);
    if (nextID) {
      onNavigate?.({ projectID: resolvedProjectID, view: "work", workItemID: nextID }, "replace");
    }
  }, [loadedProjectID, navigation, onNavigate, resolvedProjectID, workItems, workLoadState]);

  useEffect(() => {
    if (!selectedProjectID) return;
    if (workLoadState !== "loaded" && workLoadState !== "error") return;
    const handoff = readProjectAssistantChatHandoff();
    if (!handoff || handoff.project_id !== selectedProjectID) return;
    const loaded = assistant.loadProposal(handoff.proposal, {
      chatDraftSource: {
        request: handoff.request,
        sourceSessionID: handoff.source_session_id,
        createdAt: handoff.created_at,
      },
    });
    if (!loaded) return;
    navigateWorkspaceTab("work");
    clearProjectAssistantChatHandoff();
  }, [assistant.loadProposal, navigateWorkspaceTab, selectedProjectID, workLoadState]);

  function startRename(project: ProjectRecord) {
    setRenamingProjectID(project.id);
    setRenameValue(project.name);
  }

  async function commitRename(project: ProjectRecord) {
    const nextName = renameValue.trim();
    setRenamingProjectID("");
    if (!nextName || nextName === project.name) return;
    await projects.actions.renameProject(project.id, nextName);
  }

  async function confirmDeleteProject() {
    if (!pendingDeleteProject) return;
    setDeleteProjectError("");
    const projectID = pendingDeleteProject.id;
    const ownershipMutationToken = chat.actions.beginChatOwnershipMutation();
    if (ownershipMutationToken === null) {
      const blockedReason =
        chat.actions.chatOwnershipMutationBlockReason() ||
        "Wait for the current chat ownership change to finish.";
      setDeleteProjectError(blockedReason);
      return;
    }
    setDeletePending(true);
    try {
      const deleted = await projects.actions.deleteProject(projectID);
      if (deleted) {
        const browserQueueCleared = chat.actions.fenceDeletedChatProject(projectID);
        setDeleteProjectID("");
        settings.actions.setNotice({
          kind: browserQueueCleared ? "success" : "error",
          message: browserQueueCleared
            ? formatProjectDeleteSummary(deleted)
            : `${formatProjectDeleteSummary(deleted)} Hecate could not clear every browser-local queued prompt for this project. Clear this site's browser data before closing or reloading.`,
        });
        clearSelectedProject(projectID);
        if (navigationRef.current?.projectID === projectID) {
          onNavigate?.({ projectID: null }, "replace");
        }
      } else {
        setDeleteProjectError("Project could not be deleted. Try again.");
      }
    } catch (error) {
      setDeleteProjectError(errorMessage(error, "Failed to delete project."));
    } finally {
      chat.actions.finishChatOwnershipMutation(ownershipMutationToken);
      setDeletePending(false);
    }
  }

  async function handleSaveProjectDefaults(form: ProjectDefaultsForm) {
    if (!selectedProject) return;
    const project = selectedProject;
    const projectID = project.id;
    const selectionGeneration = projectSelectionGenerationRef.current;
    setDefaultsPending(true);
    setDefaultsError("");
    try {
      const existingRootsByID = new Map(project.roots.map((root) => [root.id, root]));
      const nextRootIDs = new Set(form.roots.map((root) => root.id?.trim() ?? "").filter(Boolean));
      const resolvedRootIDs = new Map(
        form.roots.flatMap((root) =>
          root.id?.trim() ? [[projectRootFormKey(root), root.id.trim()] as const] : [],
        ),
      );
      let currentProject = project;
      const applyRootProject = (project: ProjectRecord) => {
        currentProject = project;
        projects.actions.setProjects((current) => upsertProject(current, project));
      };
      for (const root of form.roots) {
        const rootID = root.id?.trim() ?? "";
        const existing = rootID ? existingRootsByID.get(rootID) : undefined;
        let payload: { data: ProjectRecord } | null = null;
        if (!existing) {
          const previousRootIDs = new Set(currentProject.roots.map((item) => item.id));
          payload = await createProjectRoot(projectID, root);
          const createdRoot =
            payload.data.roots.find((item) => !previousRootIDs.has(item.id)) ??
            payload.data.roots.find(
              (item) => item.path === root.path && !existingRootsByID.has(item.id),
            );
          if (createdRoot) resolvedRootIDs.set(projectRootFormKey(root), createdRoot.id);
        } else if (!projectRootPayloadsEqual(projectRootPayloadFromRecord(existing), root)) {
          payload = await updateProjectRoot(projectID, rootID, root);
        }
        if (payload) applyRootProject(payload.data);
      }
      for (const root of project.roots) {
        if (nextRootIDs.has(root.id)) continue;
        const payload = await deleteProjectRoot(projectID, root.id);
        applyRootProject(payload.data);
      }
      const requestedDefaultRootID = form.defaultRootID.trim();
      const resolvedDefaultRootID =
        resolvedRootIDs.get(requestedDefaultRootID) ?? requestedDefaultRootID;
      if (
        isUnsavedProjectRootFormKey(requestedDefaultRootID) &&
        resolvedDefaultRootID === requestedDefaultRootID
      ) {
        throw new Error(
          "The new default folder could not be resolved. Save the folder and try again.",
        );
      }
      const patch: UpdateProjectPayload = {
        default_provider: form.provider.trim(),
        default_model: form.model.trim(),
        default_agent_profile: form.defaultAgentPreset.trim(),
        default_workspace_mode: form.workspaceMode.trim(),
        default_root_id: resolvedDefaultRootID,
      };
      const payload = await updateProject(currentProject.id, patch);
      projects.actions.setProjects((current) => upsertProject(current, payload.data));
      void refreshProjectOverview(projectID);
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      closeProjectSettings();
    } catch (error) {
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setDefaultsError(errorMessage(error, "Failed to update project defaults."));
    } finally {
      if (isCurrentProjectMutation(projectID, selectionGeneration)) setDefaultsPending(false);
    }
  }

  async function handleDiscoverProjectRoots() {
    if (!selectedProject) return;
    const projectID = selectedProject.id;
    const selectionGeneration = projectSelectionGenerationRef.current;
    setDiscoveringRoots(true);
    setDefaultsError("");
    try {
      const payload = await discoverProjectRoots(projectID);
      projects.actions.setProjects((current) => upsertProject(current, payload.data));
      void refreshProjectOverview(projectID);
    } catch (error) {
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setDefaultsError(errorMessage(error, "Failed to discover project roots."));
    } finally {
      if (isCurrentProjectMutation(projectID, selectionGeneration)) setDiscoveringRoots(false);
    }
  }

  async function handleCreateWorktreeRoot(form: CreateWorktreeForm) {
    if (!selectedProject) return;
    const projectID = selectedProject.id;
    const selectionGeneration = projectSelectionGenerationRef.current;
    const branch = form.branch.trim();
    if (!branch) return;
    const payload: CreateProjectWorktreeRootPayload = {
      branch,
      base_root_id: form.baseRootID.trim() || undefined,
      start_point: form.startPoint.trim() || undefined,
      path: form.path.trim() || undefined,
      active: form.active,
      set_default: form.setDefault,
    };
    setCreateWorktreePending(true);
    setCreateWorktreeError("");
    try {
      const result = await createProjectWorktreeRoot(projectID, payload);
      projects.actions.setProjects((current) => upsertProject(current, result.data));
      void refreshProjectOverview(projectID);
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setCreateWorktreeOpen(false);
    } catch (error) {
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setCreateWorktreeError(errorMessage(error, "Failed to create project worktree."));
    } finally {
      if (isCurrentProjectMutation(projectID, selectionGeneration)) {
        setCreateWorktreePending(false);
      }
    }
  }

  async function handleCreateProject(form: CreateProjectForm) {
    if (createProjectInFlightRef.current) return;
    const blockedReason = projectSelectionBlockReason();
    if (blockedReason) {
      setCreateProjectError(blockedReason);
      settings.actions.setNotice({ kind: "error", message: blockedReason });
      return;
    }
    const payload = createProjectPayloadFromForm(form);
    if (!payload.name) {
      setCreateProjectError("Project name is required.");
      return;
    }
    createProjectInFlightRef.current = true;
    const requestSequence = ++createProjectRequestSequenceRef.current;
    setCreateProjectPending(true);
    setCreateProjectError("");
    try {
      const created = await projects.actions.createProject(payload);
      if (createProjectRequestSequenceRef.current !== requestSequence || !created) return;
      if (tryOpenProject(created.id)) setCreateProjectOpen(false);
    } catch (error) {
      if (createProjectRequestSequenceRef.current !== requestSequence) return;
      setCreateProjectError(errorMessage(error, "Failed to create project."));
    } finally {
      if (createProjectRequestSequenceRef.current === requestSequence) {
        createProjectInFlightRef.current = false;
        setCreateProjectPending(false);
      }
    }
  }

  async function handleChooseProjectWorkspace() {
    const workspace = await chooseWorkspaceDirectory();
    return {
      path: workspace.data.path,
      branch: workspace.data.branch || undefined,
    };
  }

  async function handleDiscoverContextSources() {
    if (!selectedProjectID) return;
    const projectID = selectedProjectID;
    const selectionGeneration = projectSelectionGenerationRef.current;
    setDiscoveringContext(true);
    setMemoryError("");
    try {
      const payload = await discoverProjectContextSources(projectID);
      projects.actions.setProjects((current) => upsertProject(current, payload.data));
      void refreshProjectOverview(projectID);
    } catch (error) {
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setMemoryError(errorMessage(error, "Failed to discover workspace guidance."));
    } finally {
      if (isCurrentProjectMutation(projectID, selectionGeneration)) setDiscoveringContext(false);
    }
  }

  async function handleDiscoverProjectSkills() {
    if (!selectedProjectID) return;
    const projectID = selectedProjectID;
    const selectionGeneration = projectSelectionGenerationRef.current;
    setDiscoveringSkills(true);
    setSkillsError("");
    try {
      const payload = await discoverProjectSkills(projectID);
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setProjectSkills(payload.data ?? []);
      setSkillsLoadState("loaded");
      void refreshProjectOverview(projectID);
    } catch (error) {
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setSkillsError(errorMessage(error, "Failed to discover project skills."));
    } finally {
      if (isCurrentProjectMutation(projectID, selectionGeneration)) setDiscoveringSkills(false);
    }
  }

  async function handleUpdateProjectSkill(
    skill: ProjectSkillRecord,
    patch: UpdateProjectSkillPayload,
  ) {
    if (!selectedProjectID) return;
    const projectID = selectedProjectID;
    const selectionGeneration = projectSelectionGenerationRef.current;
    setUpdatingSkillID(skill.id);
    setSkillsError("");
    try {
      const payload = await updateProjectSkill(projectID, skill.id, patch);
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setProjectSkills((current) => upsertProjectSkill(current, payload.data));
      void refreshProjectOverview(projectID);
    } catch (error) {
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setSkillsError(errorMessage(error, "Failed to update project skill."));
    } finally {
      if (isCurrentProjectMutation(projectID, selectionGeneration)) setUpdatingSkillID("");
    }
  }

  async function handleCreateAgentPreset(form: AgentPresetForm) {
    const name = form.name.trim();
    if (!name) return undefined;
    setPresetsPending(true);
    setPresetsError("");
    try {
      const payload = await createAgentPreset(presetCreatePayloadFromForm(form));
      setAgentPresets((current) => upsertAgentPreset(current, payload.data));
      void refreshProjectOverview(selectedProjectID);
      return payload.data;
    } catch (error) {
      setPresetsError(errorMessage(error, "Failed to create work policy."));
      return undefined;
    } finally {
      setPresetsPending(false);
    }
  }

  async function handleUpdateAgentPreset(presetID: string, form: AgentPresetForm) {
    const name = form.name.trim();
    if (!name) return undefined;
    setPresetsPending(true);
    setPresetsError("");
    try {
      const payload = await updateAgentPreset(presetID, presetUpdatePayloadFromForm(form));
      setAgentPresets((current) => upsertAgentPreset(current, payload.data));
      void refreshProjectOverview(selectedProjectID);
      return payload.data;
    } catch (error) {
      setPresetsError(errorMessage(error, "Failed to update work policy."));
      return undefined;
    } finally {
      setPresetsPending(false);
    }
  }

  async function handleDeleteAgentPreset(preset: AgentPresetRecord) {
    setPresetsPending(true);
    setPresetsError("");
    try {
      await deleteAgentPreset(preset.id);
      setAgentPresets((current) => current.filter((item) => item.id !== preset.id));
      void refreshProjectOverview(selectedProjectID);
      return true;
    } catch (error) {
      setPresetsError(errorMessage(error, "Failed to delete work policy."));
      return false;
    } finally {
      setPresetsPending(false);
    }
  }

  async function handleSaveMemory(form: MemoryForm) {
    if (!selectedProjectID || !editingMemory) return;
    const projectID = selectedProjectID;
    const memory = editingMemory;
    const selectionGeneration = projectSelectionGenerationRef.current;
    const payload = {
      title: form.title.trim(),
      body: form.body.trim(),
      trust_label: form.trustLabel.trim(),
      source_kind: form.sourceKind.trim(),
      source_id: form.sourceID.trim(),
      enabled: form.enabled,
    };
    setMemoryPending(true);
    setMemoryError("");
    try {
      const res =
        memory === "new"
          ? await createProjectMemory(projectID, payload)
          : await updateProjectMemory(projectID, memory.id, payload);
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setMemoryEntries((current) => upsertMemory(current, res.data));
      void refreshProjectOverview(projectID);
      setEditingMemory(null);
    } catch (error) {
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setMemoryError(errorMessage(error, "Failed to save project memory."));
    } finally {
      if (isCurrentProjectMutation(projectID, selectionGeneration)) setMemoryPending(false);
    }
  }

  async function handleSaveSource(form: ProjectSourceForm) {
    if (!selectedProject || !editingSource) return;
    const project = selectedProject;
    const projectID = project.id;
    const source = editingSource;
    const selectionGeneration = projectSelectionGenerationRef.current;
    const title = form.title.trim();
    if (!title) {
      setSourceError("Source title is required.");
      return;
    }
    if (!form.locator.trim() && (form.kind.trim() !== "note" || !form.note.trim())) {
      setSourceError(
        form.kind.trim() === "note"
          ? "Source locator or note is required."
          : "Source locator is required.",
      );
      return;
    }
    setSourcePending(true);
    setSourceError("");
    try {
      const sourcePayload = projectSourcePayloadFromForm(form, source === "new" ? null : source);
      const payload =
        source === "new"
          ? await createProjectContextSource(projectID, sourcePayload)
          : await updateProjectContextSource(projectID, source.id, sourcePayload);
      projects.actions.setProjects((current) => upsertProject(current, payload.data));
      void refreshProjectOverview(projectID);
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setEditingSource(null);
    } catch (error) {
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setSourceError(errorMessage(error, "Failed to save project source."));
    } finally {
      if (isCurrentProjectMutation(projectID, selectionGeneration)) setSourcePending(false);
    }
  }

  async function confirmDeleteSource() {
    if (!selectedProject || !deleteSource) return;
    const projectID = selectedProject.id;
    const sourceID = deleteSource.id;
    const selectionGeneration = projectSelectionGenerationRef.current;
    setDeleteSourcePending(true);
    setSourceError("");
    try {
      const payload = await deleteProjectContextSource(projectID, sourceID);
      projects.actions.setProjects((current) => upsertProject(current, payload.data));
      void refreshProjectOverview(projectID);
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setDeleteSource(null);
    } catch (error) {
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setSourceError(errorMessage(error, "Failed to delete project source."));
    } finally {
      if (isCurrentProjectMutation(projectID, selectionGeneration)) setDeleteSourcePending(false);
    }
  }

  async function confirmDeleteMemory() {
    if (!selectedProjectID || !deleteMemory) return;
    const projectID = selectedProjectID;
    const memoryID = deleteMemory.id;
    const selectionGeneration = projectSelectionGenerationRef.current;
    setDeleteMemoryPending(true);
    setMemoryError("");
    try {
      await deleteProjectMemory(projectID, memoryID);
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setMemoryEntries((current) => current.filter((item) => item.id !== memoryID));
      void refreshProjectOverview(projectID);
      setDeleteMemory(null);
    } catch (error) {
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setMemoryError(errorMessage(error, "Failed to delete project memory."));
    } finally {
      if (isCurrentProjectMutation(projectID, selectionGeneration)) setDeleteMemoryPending(false);
    }
  }

  async function reloadRoles(projectID = selectedProjectID) {
    if (!projectID) return;
    const payload = await getProjectWorkRoles(projectID);
    if (selectedProjectIDRef.current !== projectID) return;
    setRoles(payload.data ?? []);
  }

  async function handleCreateRole(form: RoleForm) {
    if (!selectedProjectID) return undefined;
    const projectID = selectedProjectID;
    const selectionGeneration = projectSelectionGenerationRef.current;
    const name = form.name.trim();
    if (!name) return undefined;
    setRolesPending(true);
    setRolesError("");
    try {
      const payload = await createProjectWorkRole(projectID, rolePayloadFromForm(form));
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return undefined;
      setRoles((current) => upsertRole(current, payload.data));
      void refreshProjectOverview(projectID);
      return payload.data;
    } catch (error) {
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return undefined;
      setRolesError(errorMessage(error, "Failed to create role."));
      return undefined;
    } finally {
      if (isCurrentProjectMutation(projectID, selectionGeneration)) setRolesPending(false);
    }
  }

  async function handleUpdateRole(roleID: string, form: RoleForm) {
    if (!selectedProjectID) return undefined;
    const projectID = selectedProjectID;
    const selectionGeneration = projectSelectionGenerationRef.current;
    const name = form.name.trim();
    if (!name) return undefined;
    setRolesPending(true);
    setRolesError("");
    try {
      const payload = await updateProjectWorkRole(projectID, roleID, rolePayloadFromForm(form));
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return undefined;
      setRoles((current) => upsertRole(current, payload.data));
      void refreshProjectOverview(projectID);
      return payload.data;
    } catch (error) {
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return undefined;
      setRolesError(errorMessage(error, "Failed to update role."));
      return undefined;
    } finally {
      if (isCurrentProjectMutation(projectID, selectionGeneration)) setRolesPending(false);
    }
  }

  async function handleDeleteRole(role: ProjectWorkRoleRecord) {
    if (!selectedProjectID || role.built_in) return false;
    const projectID = selectedProjectID;
    const selectionGeneration = projectSelectionGenerationRef.current;
    setRolesPending(true);
    setRolesError("");
    try {
      await deleteProjectWorkRole(projectID, role.id);
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return false;
      await reloadRoles(projectID);
      void refreshProjectOverview(projectID);
      return true;
    } catch (error) {
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return false;
      setRolesError(errorMessage(error, "Failed to delete role."));
      return false;
    } finally {
      if (isCurrentProjectMutation(projectID, selectionGeneration)) setRolesPending(false);
    }
  }

  async function handlePromoteCandidate(form: MemoryForm) {
    if (!selectedProjectID || !promotingCandidate) return;
    const projectID = selectedProjectID;
    const candidateID = promotingCandidate.id;
    const selectionGeneration = projectSelectionGenerationRef.current;
    const payload = {
      title: form.title.trim(),
      body: form.body.trim(),
      trust_label: form.trustLabel.trim(),
      source_kind: form.sourceKind.trim(),
      source_id: form.sourceID.trim(),
      enabled: form.enabled,
    };
    setMemoryPending(true);
    setMemoryError("");
    try {
      const candidateRes = await promoteProjectMemoryCandidate(projectID, candidateID, payload);
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setMemoryCandidates((current) => current.filter((item) => item.id !== candidateRes.data.id));
      await loadProjectMemory(projectID);
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      void refreshProjectOverview(projectID);
      setPromotingCandidate(null);
    } catch (error) {
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setMemoryError(errorMessage(error, "Failed to promote memory candidate."));
    } finally {
      if (isCurrentProjectMutation(projectID, selectionGeneration)) setMemoryPending(false);
    }
  }

  async function handleRejectCandidate(candidate: ProjectMemoryCandidateRecord) {
    if (!selectedProjectID || rejectingCandidateID) return;
    const projectID = selectedProjectID;
    const selectionGeneration = projectSelectionGenerationRef.current;
    setRejectingCandidateID(candidate.id);
    setMemoryError("");
    try {
      const res = await rejectProjectMemoryCandidate(projectID, candidate.id, {});
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setMemoryCandidates((current) => {
        const exists = current.some((item) => item.id === res.data.id);
        if (!exists) return [...current, res.data];
        return current.map((item) => (item.id === res.data.id ? res.data : item));
      });
      void refreshProjectOverview(projectID);
    } catch (error) {
      if (!isCurrentProjectMutation(projectID, selectionGeneration)) return;
      setMemoryError(errorMessage(error, "Failed to reject memory candidate."));
    } finally {
      if (isCurrentProjectMutation(projectID, selectionGeneration)) setRejectingCandidateID("");
    }
  }

  function openNewWorkItemModal() {
    setNewWorkError("");
    setNewWorkDraft(
      buildFirstWorkItemDraft({
        memoryCandidates,
        project: selectedProject,
        projectSkills,
        roles,
        workItems,
      }),
    );
    setNewWorkModalOpen(true);
  }

  async function handleCreateWorkItem(form: NewWorkItemForm) {
    if (!selectedProjectID || newWorkInFlightRef.current) return;
    const title = form.title.trim();
    if (!title) return;
    const projectID = selectedProjectID;
    const selectionGeneration = projectSelectionGenerationRef.current;
    const requestSequence = newWorkRequestSequenceRef.current + 1;
    newWorkRequestSequenceRef.current = requestSequence;
    newWorkInFlightRef.current = true;
    const requestIsCurrent = () =>
      newWorkRequestSequenceRef.current === requestSequence &&
      isCurrentProjectMutation(projectID, selectionGeneration);
    let createdWorkItem: ProjectWorkItemRecord | null = null;
    setNewWorkPending(true);
    setNewWorkError("");
    try {
      const payload = await createProjectWorkItem(projectID, workItemCreatePayloadFromForm(form));
      if (!requestIsCurrent()) return;
      createdWorkItem = payload.data;
      setWorkItems((current) => upsertWorkItem(current, payload.data));
      setWorkItemSummaries((current) => ({
        ...current,
        [payload.data.id]: {
          assignmentCount: 0,
          activeCount: 0,
          failedCount: 0,
          completedCount: 0,
        },
      }));
      setSelectedWorkItemOperationID("");
      navigateWorkItem(payload.data.id, false);
      setNewWorkKickoffFocusID(payload.data.id);
      setNewWorkModalOpen(false);
      setNewWorkDraft(undefined);
      void refreshProjectOverview(projectID);
    } catch (error) {
      if (!requestIsCurrent()) return;
      setNewWorkError(errorMessage(error, "Failed to create work item."));
    } finally {
      if (newWorkRequestSequenceRef.current === requestSequence) {
        newWorkInFlightRef.current = false;
        if (requestIsCurrent()) setNewWorkPending(false);
      }
    }
    if (!createdWorkItem || !requestIsCurrent()) return;
    await loadWorkItemDetail(projectID, createdWorkItem.id);
  }

  async function handleUpdateWorkItem(form: EditWorkItemForm) {
    if (!selectedProjectID) return;
    const projectID = selectedProjectID;
    const projectSelectionGeneration = projectSelectionGenerationRef.current;
    const workSelectionGeneration = workItemSelectionGenerationRef.current;
    const isCurrent = () =>
      isCurrentWorkItemMutation(
        projectID,
        projectSelectionGeneration,
        form.id,
        workSelectionGeneration,
      );
    const title = form.title.trim();
    if (!title) return;
    setEditWorkPending(true);
    setEditWorkError("");
    const patch = workItemUpdatePayloadFromForm(form);
    try {
      const payload = await updateProjectWorkItem(projectID, form.id, patch);
      if (!isCurrent()) return;
      setWorkItems((current) => upsertWorkItem(current, payload.data));
      setSelectedWorkItem(payload.data);
      setEditingWorkItem(null);
      await loadWorkItemDetail(projectID, payload.data.id);
      void refreshProjectOverview(projectID);
    } catch (error) {
      if (!isCurrent()) return;
      setEditWorkError(errorMessage(error, "Failed to update work item."));
    } finally {
      if (isCurrent()) setEditWorkPending(false);
    }
  }

  async function handleCloseWorkItem(item: ProjectWorkItemRecord) {
    if (!selectedProjectID || closingWorkItemID) return;
    const projectID = selectedProjectID;
    const projectSelectionGeneration = projectSelectionGenerationRef.current;
    const workSelectionGeneration = workItemSelectionGenerationRef.current;
    const isCurrent = () =>
      isCurrentWorkItemMutation(
        projectID,
        projectSelectionGeneration,
        item.id,
        workSelectionGeneration,
      );
    setClosingWorkItemID(item.id);
    setDetailError("");
    try {
      const payload = await updateProjectWorkItem(projectID, item.id, {
        status: "done",
      });
      if (!isCurrent()) return;
      setWorkItems((current) => upsertWorkItem(current, payload.data));
      if (selectedWorkItemID === item.id) {
        setSelectedWorkItem(payload.data);
      }
      await loadWorkForProject(projectID, item.id);
      if (!isCurrent()) return;
      await loadWorkItemDetail(projectID, item.id);
    } catch (error) {
      if (!isCurrent()) return;
      const message = errorMessage(error, "Failed to mark work item done.");
      if (error instanceof ApiError && error.status === 409) {
        await loadWorkForProject(projectID, item.id);
        if (isCurrent()) await loadWorkItemDetail(projectID, item.id);
      }
      if (isCurrent()) setDetailError(message);
    } finally {
      if (isCurrent()) setClosingWorkItemID("");
    }
  }

  async function confirmDeleteWorkItem() {
    if (!selectedProjectID || !deleteWorkItem) return;
    const projectID = selectedProjectID;
    const workItemID = deleteWorkItem.id;
    const projectSelectionGeneration = projectSelectionGenerationRef.current;
    const workSelectionGeneration = workItemSelectionGenerationRef.current;
    const isCurrent = () =>
      isCurrentWorkItemMutation(
        projectID,
        projectSelectionGeneration,
        workItemID,
        workSelectionGeneration,
      );
    setDeleteWorkPending(true);
    try {
      await deleteProjectWorkItem(projectID, workItemID);
      if (!isCurrent()) return;
      setDeleteWorkItem(null);
      if (navigationRef.current?.workItemID === workItemID) {
        onNavigate?.({ projectID, view: "work" }, "replace");
      }
      await loadWorkForProject(projectID);
    } finally {
      if (isCurrent()) setDeleteWorkPending(false);
    }
  }

  async function handleCreateAssignment(form: NewAssignmentForm) {
    if (!selectedProjectID || !selectedWorkItemID) return;
    const projectID = selectedProjectID;
    const workItemID = selectedWorkItemID;
    const selectionGeneration = projectSelectionGenerationRef.current;
    const workSelectionGeneration = workItemSelectionGenerationRef.current;
    const roleID = form.roleID.trim();
    if (!roleID) return;
    setNewAssignmentPending(true);
    setNewAssignmentError("");
    try {
      const payload = await createProjectAssignment(
        projectID,
        workItemID,
        assignmentCreatePayloadFromForm(form),
      );
      if (
        !isCurrentWorkItemMutation(
          projectID,
          selectionGeneration,
          workItemID,
          workSelectionGeneration,
        )
      ) {
        return;
      }
      setAssignments((current) => upsertAssignment(current, payload.data));
      setNewAssignmentModalOpen(false);
      await loadWorkItemDetail(projectID, workItemID);
      if (
        !isCurrentWorkItemMutation(
          projectID,
          selectionGeneration,
          workItemID,
          workSelectionGeneration,
        )
      ) {
        return;
      }
      setWorkItemFocusTarget({ assignmentID: payload.data.id, workItemID });
      void refreshProjectOverview(projectID);
    } catch (error) {
      if (
        !isCurrentWorkItemMutation(
          projectID,
          selectionGeneration,
          workItemID,
          workSelectionGeneration,
        )
      ) {
        return;
      }
      setNewAssignmentError(errorMessage(error, "Failed to create assignment."));
    } finally {
      if (
        isCurrentWorkItemMutation(
          projectID,
          selectionGeneration,
          workItemID,
          workSelectionGeneration,
        )
      ) {
        setNewAssignmentPending(false);
      }
    }
  }

  function handleDraftDefaultAssignment(item: ProjectWorkItemRecord) {
    if (!selectedProjectID) return;
    const role = (item.owner_role_id ? roleByID.get(item.owner_role_id) : null) ?? roles[0] ?? null;
    if (!role) {
      setDetailError("Add a project role before drafting an assignment proposal.");
      return;
    }
    setDetailError("");
    void assistant.propose({
      request: `Queue ${role.name || role.id} for ${item.title}`,
      roleID: PROJECT_ASSISTANT_AUTO,
      driverKind: PROJECT_ASSISTANT_AUTO,
      draftMode: "deterministic",
    });
  }

  function handleOperationsBriefAction(item: ProjectOperationsBriefItem) {
    const candidateID = item.action?.candidate_id;
    const route = routeProjectOperationAction(item, selectedProjectID, {
      hasMemoryCandidate: Boolean(
        candidateID && memoryCandidates.some((candidate) => candidate.id === candidateID),
      ),
    });
    if (route.kind === "open_work_item") {
      setSelectedWorkItemOperationID(item.id);
    }
    handleProjectActionRoute(route);
  }

  function handleSetupReadinessAction(action: ProjectSetupReadiness["primary_action"]) {
    handleProjectActionRoute(routeProjectSetupAction(action, selectedProjectID));
  }

  function handleProjectAttentionAction(route: ProjectActionRoute) {
    if (route.kind === "open_work_item") {
      setSelectedWorkItemOperationID("");
    }
    handleProjectActionRoute(route);
  }

  function handleProjectActionRoute(route: ProjectActionRoute) {
    switch (route.kind) {
      case "error":
        setWorkError(route.message);
        return;
      case "draft_project_proposal":
        if (route.workItemID) {
          setSelectedWorkItemOperationID("");
          navigateWorkItem(route.workItemID);
        } else {
          navigateWorkspaceTab("work");
        }
        void assistant.propose(
          {
            request: route.request,
            roleID: PROJECT_ASSISTANT_AUTO,
            driverKind: PROJECT_ASSISTANT_AUTO,
            draftMode: "deterministic",
          },
          route.workItemID,
        );
        return;
      case "open_project_settings":
        openProjectSettings();
        return;
      case "open_memory_review":
        navigateWorkspaceTab("memory");
        return;
      case "open_agent_presets":
        setPresetsError("");
        setAgentPresetsModalOpen(true);
        return;
      case "open_roles":
        openRolesModal();
        return;
      case "open_skills":
        navigateWorkspaceTab("skills");
        return;
      case "open_assignment_preflight": {
        const workItemID = route.workItemID || selectedWorkItemIDRef.current;
        if (!selectedProjectID || !workItemID) {
          setWorkError("Assignment launch action is missing a work item target.");
          return;
        }
        setSelectedWorkItemOperationID("");
        selectProjectWorkRoute(route);
        setPreparingAssignmentTarget({
          assignmentID: route.assignmentID,
          projectID: selectedProjectID,
          workItemID,
        });
        return;
      }
      case "open_work_item":
        setWorkItemFocusTarget({
          artifactID: route.artifactID,
          assignmentID: route.assignmentID,
          handoffID: route.handoffID,
          operationKind: route.operationKind,
          workItemID: route.workItemID,
        });
        selectProjectWorkRoute(route);
        return;
      case "open_activity_bucket":
        setSelectedWorkItemOperationID("");
        setActivityBucket(route.bucket);
        navigateWorkspaceTab("work");
        return;
      case "open_task":
        if (onOpenTask) {
          onOpenTask(route.taskID, route.runID);
          return;
        }
        setWorkError("Task navigation is unavailable in this view.");
        return;
      case "review_memory_candidate": {
        const candidate = memoryCandidates.find((item) => item.id === route.candidateID);
        if (candidate) {
          setPromotingCandidate(candidate);
          return;
        }
        navigateWorkspaceTab("memory");
        return;
      }
      case "bootstrap_project":
        navigateWorkspaceTab("overview", false);
        void assistant.bootstrap();
        return;
      case "create_work_item":
        openNewWorkItemModal();
        return;
      case "none":
        return;
    }
  }

  function selectProjectWorkRoute(
    route: Extract<ProjectActionRoute, { kind: "open_assignment_preflight" | "open_work_item" }>,
  ) {
    const focusTab = route.kind === "open_assignment_preflight";
    if (route.bucket) {
      setActivityBucket(route.bucket);
    }
    if (route.workItemID) {
      navigateWorkItem(route.workItemID, focusTab);
    } else if (focusTab) {
      navigateWorkspaceTab("work");
    } else {
      navigateWorkspaceTab("work");
      setWorkspaceTabFocusTarget(null);
    }
  }

  function handleSelectWorkItem(workItemID: string) {
    setWorkItemFocusTarget(null);
    setSelectedWorkItemOperationID("");
    navigateWorkItem(workItemID);
  }

  async function handleUpdateAssignment(form: EditAssignmentForm) {
    if (!selectedProjectID || !selectedWorkItemID) return;
    const projectID = selectedProjectID;
    const workItemID = selectedWorkItemID;
    const projectSelectionGeneration = projectSelectionGenerationRef.current;
    const workSelectionGeneration = workItemSelectionGenerationRef.current;
    const isCurrent = () =>
      isCurrentWorkItemMutation(
        projectID,
        projectSelectionGeneration,
        workItemID,
        workSelectionGeneration,
      );
    const roleID = form.roleID.trim();
    if (!roleID) return;
    setEditAssignmentPending(true);
    setEditAssignmentError("");
    const originalAssignment = assignments.find((assignment) => assignment.id === form.id);
    const patch =
      originalAssignment?.driver_kind === "manual" &&
      (originalAssignment.status !== "queued" || form.status !== originalAssignment.status)
        ? { status: form.status }
        : assignmentUpdatePayloadFromForm(form);
    try {
      const payload = await updateProjectAssignment(projectID, workItemID, form.id, patch);
      if (!isCurrent()) return;
      setAssignments((current) => upsertAssignment(current, payload.data));
      setEditingAssignment(null);
      await loadWorkItemDetail(projectID, workItemID);
      void refreshProjectOverview(projectID);
    } catch (error) {
      if (!isCurrent()) return;
      setEditAssignmentError(errorMessage(error, "Failed to update assignment."));
    } finally {
      if (isCurrent()) setEditAssignmentPending(false);
    }
  }

  async function confirmDeleteAssignment() {
    if (!selectedProjectID || !selectedWorkItemID || !deleteAssignment) return;
    const projectID = selectedProjectID;
    const workItemID = selectedWorkItemID;
    const assignmentID = deleteAssignment.id;
    const projectSelectionGeneration = projectSelectionGenerationRef.current;
    const workSelectionGeneration = workItemSelectionGenerationRef.current;
    const isCurrent = () =>
      isCurrentWorkItemMutation(
        projectID,
        projectSelectionGeneration,
        workItemID,
        workSelectionGeneration,
      );
    setDeleteAssignmentPending(true);
    try {
      await deleteProjectAssignment(projectID, workItemID, assignmentID);
      if (!isCurrent()) return;
      setDeleteAssignment(null);
      await loadWorkItemDetail(projectID, workItemID);
      void refreshProjectOverview(projectID);
    } catch (error) {
      if (!isCurrent()) return;
      setDeleteAssignment(null);
      if (error instanceof ApiError && error.status === 409) {
        await loadWorkForProject(projectID, workItemID);
        if (isCurrent()) await loadWorkItemDetail(projectID, workItemID);
      }
      if (isCurrent()) {
        setAssignmentErrors((current) => ({
          ...current,
          [assignmentID]: errorMessage(error, "Failed to delete assignment."),
        }));
      }
    } finally {
      if (isCurrent()) setDeleteAssignmentPending(false);
    }
  }

  function runHandoffMutation(
    projectID: string,
    workItemID: string,
    handoffID: string,
    mutation: () => Promise<void>,
  ): Promise<void> {
    const actionKey = projectHandoffMutationKey(projectID, workItemID);
    const existing = handoffActionPromisesRef.current.get(actionKey);
    if (existing) return existing;
    clearHandoffActionError(projectID, workItemID);
    if (
      handoffID !== "new" &&
      selectedProjectIDRef.current === projectID &&
      selectedWorkItemIDRef.current === workItemID
    ) {
      setWorkItemFocusTarget({ handoffID, workItemID });
    }
    setHandoffActionTargets((current) => {
      const next = new Map(current);
      next.set(actionKey, handoffID);
      return next;
    });
    const pending = (async () => {
      try {
        await mutation();
      } finally {
        handoffActionPromisesRef.current.delete(actionKey);
        setHandoffActionTargets((current) => {
          if (!current.has(actionKey)) return current;
          const next = new Map(current);
          next.delete(actionKey);
          return next;
        });
      }
    })();
    handoffActionPromisesRef.current.set(actionKey, pending);
    return pending;
  }

  function clearHandoffActionError(projectID: string, workItemID: string) {
    const actionKey = projectHandoffMutationKey(projectID, workItemID);
    setHandoffActionErrors((current) => {
      if (!current.has(actionKey)) return current;
      const next = new Map(current);
      next.delete(actionKey);
      return next;
    });
  }

  function recordHandoffActionError(projectID: string, workItemID: string, message: string) {
    const actionKey = projectHandoffMutationKey(projectID, workItemID);
    setHandoffActionErrors((current) => {
      const next = new Map(current);
      next.set(actionKey, message);
      return next;
    });
  }

  async function handleSaveHandoff(form: HandoffForm) {
    if (!selectedProjectID || !selectedWorkItemID || !editingHandoff) return;
    const projectID = selectedProjectID;
    const workItemID = selectedWorkItemID;
    const handoff = editingHandoff;
    const existingHandoffID = handoff === "new" ? "" : handoff.id;
    const isCurrent = () =>
      selectedProjectIDRef.current === projectID && selectedWorkItemIDRef.current === workItemID;
    const title = form.title.trim();
    const summary = form.summary.trim();
    const recommendedNextAction = form.recommendedNextAction.trim();
    if (!title || !summary || !recommendedNextAction) return;
    const createPayload = handoffPayloadFromForm(form);
    const updatePayload = handoff === "new" ? null : handoffUpdatePayloadFromForm(form, handoff);
    if (handoff !== "new" && updatePayload && Object.keys(updatePayload).length === 0) {
      setEditingHandoff(null);
      setWorkItemFocusTarget({ handoffID: handoff.id, workItemID });
      return;
    }
    await runHandoffMutation(
      projectID,
      workItemID,
      handoff === "new" ? "new" : handoff.id,
      async () => {
        setHandoffPending(true);
        setHandoffError("");
        try {
          const res =
            handoff === "new"
              ? await createProjectHandoff(projectID, workItemID, createPayload)
              : await updateProjectHandoff(
                  projectID,
                  workItemID,
                  form.id,
                  updatePayload ?? {},
                  handoff.updated_at,
                );
          if (!isCurrent()) return;
          setHandoffs((current) => upsertHandoff(current, res.data));
          setEditingHandoff(null);
          setNewHandoffDraft(null);
          setWorkItemFocusTarget({ handoffID: res.data.id, workItemID });
          await loadWorkItemDetail(projectID, workItemID);
          if (!isCurrent()) return;
          await loadWorkForProject(projectID, workItemID);
        } catch (error) {
          if (!isCurrent()) return;
          setHandoffError(errorMessage(error, "Failed to save handoff."));
          if (
            existingHandoffID &&
            error instanceof ApiError &&
            (error.status === 404 || error.status === 409)
          ) {
            await loadWorkItemDetail(projectID, workItemID);
            if (!isCurrent()) return;
            await loadWorkForProject(projectID, workItemID);
            if (!isCurrent()) return;
            setEditingHandoff(null);
            setNewHandoffDraft(null);
            setWorkItemFocusTarget({ handoffID: existingHandoffID, workItemID });
          }
        } finally {
          if (isCurrent()) setHandoffPending(false);
        }
      },
    );
  }

  async function handleSaveReviewArtifact(form: ReviewArtifactForm) {
    if (!selectedProjectID || !selectedWorkItemID) return;
    const projectID = selectedProjectID;
    const workItemID = selectedWorkItemID;
    const projectSelectionGeneration = projectSelectionGenerationRef.current;
    const workSelectionGeneration = workItemSelectionGenerationRef.current;
    const isCurrent = () =>
      isCurrentWorkItemMutation(
        projectID,
        projectSelectionGeneration,
        workItemID,
        workSelectionGeneration,
      );
    const payload = reviewArtifactPayloadFromForm(form);
    if (!payload.title?.trim() || !payload.body.trim()) return;
    setReviewArtifactPending(true);
    setReviewArtifactError("");
    try {
      const res = await createProjectCollaborationArtifact(projectID, workItemID, payload);
      if (!isCurrent()) return;
      setArtifacts((current) => upsertArtifact(current, res.data));
      setReviewArtifactDraft(null);
      await loadWorkItemDetail(projectID, workItemID);
      if (!isCurrent()) return;
      await loadWorkForProject(projectID, workItemID);
      if (isCurrent()) {
        setWorkItemFocusTarget({ artifactID: res.data.id, workItemID });
      }
    } catch (error) {
      if (!isCurrent()) return;
      setReviewArtifactError(errorMessage(error, "Failed to save review artifact."));
    } finally {
      if (isCurrent()) setReviewArtifactPending(false);
    }
  }

  async function handleSaveEvidenceLink(form: EvidenceLinkForm) {
    if (!selectedProjectID || !selectedWorkItemID) return;
    const projectID = selectedProjectID;
    const workItemID = selectedWorkItemID;
    const projectSelectionGeneration = projectSelectionGenerationRef.current;
    const workSelectionGeneration = workItemSelectionGenerationRef.current;
    const isCurrent = () =>
      isCurrentWorkItemMutation(
        projectID,
        projectSelectionGeneration,
        workItemID,
        workSelectionGeneration,
      );
    const payload = evidenceLinkPayloadFromForm(form);
    if (!payload.title?.trim() || !payload.body.trim()) return;
    if (!payload.evidence_url?.trim() && !payload.evidence_external_id?.trim()) return;
    setEvidenceLinkPending(true);
    setEvidenceLinkError("");
    try {
      const res = await createProjectCollaborationArtifact(projectID, workItemID, payload);
      if (!isCurrent()) return;
      setArtifacts((current) => upsertArtifact(current, res.data));
      setEvidenceLinkModalOpen(false);
      setEvidenceLinkAssignmentID("");
      await loadWorkItemDetail(projectID, workItemID);
      if (!isCurrent()) return;
      await loadWorkForProject(projectID, workItemID);
      if (isCurrent()) {
        setWorkItemFocusTarget({ artifactID: res.data.id, workItemID });
      }
    } catch (error) {
      if (!isCurrent()) return;
      setEvidenceLinkError(errorMessage(error, "Failed to record evidence."));
    } finally {
      if (isCurrent()) setEvidenceLinkPending(false);
    }
  }

  async function handleSetHandoffStatus(handoff: ProjectHandoffRecord, status: string) {
    if (!selectedProjectID || !selectedWorkItemID) return;
    const projectID = selectedProjectID;
    const workItemID = selectedWorkItemID;
    const isCurrent = () =>
      selectedProjectIDRef.current === projectID && selectedWorkItemIDRef.current === workItemID;
    await runHandoffMutation(projectID, workItemID, handoff.id, async () => {
      setHandoffError("");
      try {
        const res = await updateProjectHandoffStatus(
          projectID,
          workItemID,
          handoff.id,
          status,
          handoff.updated_at,
        );
        if (!isCurrent()) return;
        setHandoffs((current) => upsertHandoff(current, res.data));
        setWorkItemFocusTarget({ handoffID: res.data.id, workItemID });
        await loadWorkItemDetail(projectID, workItemID);
        if (!isCurrent()) return;
        await loadWorkForProject(projectID, workItemID);
      } catch (error) {
        if (!isCurrent()) return;
        setHandoffError(errorMessage(error, "Failed to update handoff status."));
        if (error instanceof ApiError && (error.status === 404 || error.status === 409)) {
          await loadWorkItemDetail(projectID, workItemID);
          if (!isCurrent()) return;
          await loadWorkForProject(projectID, workItemID);
          if (isCurrent()) setWorkItemFocusTarget({ handoffID: handoff.id, workItemID });
        }
      }
    });
  }

  async function handleDeleteHandoff(handoff: ProjectHandoffRecord) {
    if (!selectedProjectID || !selectedWorkItemID) return;
    const projectID = selectedProjectID;
    const workItemID = selectedWorkItemID;
    const isCurrent = () =>
      selectedProjectIDRef.current === projectID && selectedWorkItemIDRef.current === workItemID;
    await runHandoffMutation(projectID, workItemID, handoff.id, async () => {
      setHandoffError("");
      try {
        await deleteProjectHandoff(projectID, workItemID, handoff.id, handoff.updated_at);
        if (!isCurrent()) return;
        setHandoffs((current) => current.filter((item) => item.id !== handoff.id));
        setWorkItemFocusTarget({ workItemID });
        await loadWorkItemDetail(projectID, workItemID);
        if (!isCurrent()) return;
        await loadWorkForProject(projectID, workItemID);
      } catch (error) {
        if (!isCurrent()) return;
        setHandoffError(errorMessage(error, "Failed to delete handoff."));
        if (error instanceof ApiError && (error.status === 404 || error.status === 409)) {
          await loadWorkItemDetail(projectID, workItemID);
          if (!isCurrent()) return;
          await loadWorkForProject(projectID, workItemID);
          if (isCurrent()) setWorkItemFocusTarget({ handoffID: handoff.id, workItemID });
        }
      }
    });
  }

  async function handleCreateAssignmentFromHandoff(
    handoff: ProjectHandoffRecord,
    options: { failureMessage?: string; prefixFailureMessage?: boolean } = {},
  ) {
    if (!selectedProjectID || !selectedWorkItemID) return;
    clearHandoffActionError(selectedProjectID, selectedWorkItemID);
    if (handoff.status === "dismissed" || handoff.status === "superseded") {
      setHandoffError("This handoff is closed and cannot create a follow-up assignment.");
      return;
    }
    const projectID = selectedProjectID;
    const workItemID = selectedWorkItemID;
    const isCurrent = () =>
      selectedProjectIDRef.current === projectID && selectedWorkItemIDRef.current === workItemID;
    const roleID = handoff.target_role_id?.trim() || "";
    if (!roleID) {
      setHandoffError("Choose a target role before creating a follow-up assignment.");
      return;
    }
    const targetWorkItemID = (handoff.target_work_item_id || workItemID).trim();
    if (!targetWorkItemID) return;
    const followUpKey = projectHandoffFollowUpKey(
      projectID,
      workItemID,
      handoff.id,
      handoff.updated_at,
    );
    let idempotencyKey = handoffFollowUpKeysRef.current.get(followUpKey);
    if (!idempotencyKey) {
      idempotencyKey = globalThis.crypto.randomUUID();
      handoffFollowUpKeysRef.current.set(followUpKey, idempotencyKey);
    }
    await runHandoffMutation(projectID, workItemID, handoff.id, async () => {
      setHandoffError("");
      try {
        const result = await acceptProjectHandoffWithFollowUp(projectID, workItemID, handoff.id, {
          expected_updated_at: handoff.updated_at,
          idempotency_key: idempotencyKey,
          intent: "accept_and_ensure_follow_up",
        });
        handoffFollowUpKeysRef.current.delete(followUpKey);
        if (!isCurrent()) return;
        setHandoffs((current) => upsertHandoff(current, result.data.handoff));
        if (result.data.assignment.work_item_id === workItemID) {
          setAssignments((current) => upsertAssignment(current, result.data.assignment));
        }
        setWorkItemFocusTarget({ handoffID: result.data.handoff.id, workItemID });
        await loadWorkItemDetail(projectID, workItemID);
        if (!isCurrent()) return;
        await loadWorkForProject(projectID, workItemID);
      } catch (error) {
        const failureMessage =
          options.failureMessage || "Failed to accept handoff and create follow-up.";
        const detail = errorMessage(error, failureMessage);
        const message =
          options.prefixFailureMessage && detail !== failureMessage
            ? `${failureMessage} ${detail}`
            : detail;
        recordHandoffActionError(projectID, workItemID, message);
        if (!isCurrent()) return;
        if (error instanceof ApiError && (error.status === 404 || error.status === 409)) {
          handoffFollowUpKeysRef.current.delete(followUpKey);
          await loadWorkItemDetail(projectID, workItemID);
          if (!isCurrent()) return;
          await loadWorkForProject(projectID, workItemID);
          if (isCurrent()) setWorkItemFocusTarget({ handoffID: handoff.id, workItemID });
        }
      }
    });
  }

  async function handleCreateAssignmentFromReviewArtifact(artifactID: string) {
    if (!selectedProjectID || !selectedWorkItemID) return;
    const projectID = selectedProjectID;
    const workItemID = selectedWorkItemID;
    const projectSelectionGeneration = projectSelectionGenerationRef.current;
    const workSelectionGeneration = workItemSelectionGenerationRef.current;
    const isCurrent = () =>
      isCurrentWorkItemMutation(
        projectID,
        projectSelectionGeneration,
        workItemID,
        workSelectionGeneration,
      );
    setArtifactActionID(artifactID);
    setHandoffError("");
    try {
      await assistant.draftReviewFollowUp(artifactID, workItemID);
    } finally {
      if (isCurrent()) setArtifactActionID("");
    }
  }

  async function refreshSelectedWorkItem() {
    if (!selectedProjectID || foregroundRefreshPendingRef.current) return false;
    const projectID = selectedProjectID;
    foregroundRefreshPendingRef.current = true;
    passiveRefreshEpochRef.current += 1;
    setForegroundRefreshPending(true);
    try {
      const refreshedWorkItemID = await loadWorkForProject(projectID, selectedWorkItemID, true);
      if (refreshedWorkItemID) {
        const detailRefreshed = await loadWorkItemDetail(projectID, refreshedWorkItemID);
        if (!detailRefreshed) return false;
        passiveOperationalRefreshFailedRef.current = false;
        setPassiveRefreshError(
          passiveRefreshFailureMessage({
            catalogFailed: passiveCatalogRefreshFailedRef.current,
            hasProject: true,
            operationalFailed: false,
            supportFailed:
              passiveMemoryRefreshFailedRef.current || passiveSkillsRefreshFailedRef.current,
          }),
        );
        return true;
      }
      return false;
    } finally {
      foregroundRefreshPendingRef.current = false;
      setForegroundRefreshPending(false);
    }
  }

  async function refreshProjectMemoryFromAuthority() {
    if (!selectedProjectID || supportRefreshPendingRef.current) return;
    const projectID = selectedProjectID;
    supportRefreshPendingRef.current = true;
    passiveRefreshEpochRef.current += 1;
    try {
      const refreshed = await loadProjectMemory(projectID);
      if (!refreshed || selectedProjectIDRef.current !== projectID) return;
      passiveMemoryRefreshFailedRef.current = false;
      setPassiveRefreshError(
        passiveRefreshFailureMessage({
          catalogFailed: passiveCatalogRefreshFailedRef.current,
          hasProject: true,
          operationalFailed: passiveOperationalRefreshFailedRef.current,
          supportFailed: passiveSkillsRefreshFailedRef.current,
        }),
      );
      await refreshProjectOverview(projectID);
    } finally {
      supportRefreshPendingRef.current = false;
    }
  }

  async function refreshProjectSkillsFromAuthority() {
    if (!selectedProjectID || supportRefreshPendingRef.current) return;
    const projectID = selectedProjectID;
    supportRefreshPendingRef.current = true;
    passiveRefreshEpochRef.current += 1;
    try {
      const refreshed = await loadProjectSkills(projectID);
      if (!refreshed || selectedProjectIDRef.current !== projectID) return;
      passiveSkillsRefreshFailedRef.current = false;
      setPassiveRefreshError(
        passiveRefreshFailureMessage({
          catalogFailed: passiveCatalogRefreshFailedRef.current,
          hasProject: true,
          operationalFailed: passiveOperationalRefreshFailedRef.current,
          supportFailed: passiveMemoryRefreshFailedRef.current,
        }),
      );
      await refreshProjectOverview(projectID);
    } finally {
      supportRefreshPendingRef.current = false;
    }
  }

  async function handleStartAssignment(
    assignment: ProjectAssignmentRecord,
    teammate?: AssignmentTeammateSelection,
  ): Promise<boolean> {
    const workItemID = selectedWorkItemID;
    if (
      !selectedProjectID ||
      !workItemID ||
      assignment.project_id !== selectedProjectID ||
      assignment.work_item_id !== workItemID
    )
      return false;
    const projectID = selectedProjectID;
    const isCurrent = () =>
      selectedProjectIDRef.current === projectID && selectedWorkItemIDRef.current === workItemID;
    const assignmentKey = projectAssignmentStartKey(projectID, workItemID, assignment.id);
    const existingStart = startingAssignmentPromisesRef.current.get(assignmentKey);
    if (existingStart) return existingStart;

    setStartingAssignmentKeys((current) => {
      const next = new Set(current);
      next.add(assignmentKey);
      return next;
    });
    setAssignmentErrors((current) => ({ ...current, [assignment.id]: "" }));
    const pendingStart = (async () => {
      try {
        const res = await startProjectAssignment(
          projectID,
          workItemID,
          assignment.id,
          assignment.driver_kind || "hecate_task",
          teammate,
        );
        if (isCurrent()) {
          setAssignments((current) => upsertAssignment(current, res.data));
          openPreparedExternalAgentChat(res.data, workItemID);
          await loadWorkForProject(projectID, workItemID);
          if (isCurrent()) await loadWorkItemDetail(projectID, workItemID);
        }
        return true;
      } catch (error) {
        if (isCurrent() && error instanceof ApiError && error.status === 409) {
          await loadWorkForProject(projectID, workItemID);
          if (isCurrent()) await loadWorkItemDetail(projectID, workItemID);
        }
        if (isCurrent()) {
          setAssignmentErrors((current) => ({
            ...current,
            [assignment.id]:
              error instanceof ApiError && error.code === "teammate.recall_stale"
                ? "Private lessons or the destination changed. Reopen Review & start to review them again."
                : errorMessage(error, "Failed to start assignment."),
          }));
        }
        return false;
      } finally {
        startingAssignmentPromisesRef.current.delete(assignmentKey);
        setStartingAssignmentKeys((current) => {
          const next = new Set(current);
          next.delete(assignmentKey);
          return next;
        });
      }
    })();
    startingAssignmentPromisesRef.current.set(assignmentKey, pendingStart);
    return pendingStart;
  }

  async function handleAssignmentAction(
    assignment: ProjectAssignmentRecord,
    action: { status: EditAssignmentForm["status"] } | { reason: string },
    workItemID = selectedWorkItemID,
  ): Promise<boolean> {
    if (!selectedProjectID || !workItemID) return false;
    const projectID = selectedProjectID;
    const isCurrent = () =>
      selectedProjectIDRef.current === projectID && selectedWorkItemIDRef.current === workItemID;
    const assignmentKey = projectAssignmentStartKey(projectID, workItemID, assignment.id);
    const existingMutation = startingAssignmentPromisesRef.current.get(assignmentKey);
    if (existingMutation) return existingMutation;

    setStartingAssignmentKeys((current) => {
      const next = new Set(current);
      next.add(assignmentKey);
      return next;
    });
    setAssignmentErrors((current) => ({ ...current, [assignment.id]: "" }));
    const pendingCompletion = (async () => {
      try {
        const res =
          "reason" in action
            ? await replaceProjectAssignment(projectID, workItemID, assignment.id, {
                reason: action.reason,
                expected_updated_at: assignment.updated_at,
              })
            : await updateProjectAssignment(projectID, workItemID, assignment.id, action);
        if (isCurrent()) {
          setAssignments((current) => upsertAssignment(current, res.data));
          await loadWorkForProject(projectID, workItemID);
          if (isCurrent()) await loadWorkItemDetail(projectID, workItemID);
          void refreshProjectOverview(projectID);
        }
        return true;
      } catch (error) {
        if (isCurrent() && error instanceof ApiError && error.status === 409) {
          await loadWorkForProject(projectID, workItemID);
          if (isCurrent()) await loadWorkItemDetail(projectID, workItemID);
        }
        if (isCurrent()) {
          setAssignmentErrors((current) => ({
            ...current,
            [assignment.id]: errorMessage(
              error,
              "reason" in action
                ? "Failed to replace the assignment."
                : "Failed to update Human work progress.",
            ),
          }));
        }
        return false;
      } finally {
        startingAssignmentPromisesRef.current.delete(assignmentKey);
        setStartingAssignmentKeys((current) => {
          const next = new Set(current);
          next.delete(assignmentKey);
          return next;
        });
      }
    })();
    startingAssignmentPromisesRef.current.set(assignmentKey, pendingCompletion);
    return pendingCompletion;
  }

  function openPreparedExternalAgentChat(assignment: ProjectAssignmentRecord, workItemID: string) {
    if (!onOpenChat || assignment.driver_kind !== "external_agent") return;
    const project =
      selectedProject?.id === selectedProjectID
        ? selectedProject
        : projects.state.projects.find((item) => item.id === selectedProjectID);
    if (!project) return;
    const chatSessionID = assignment.execution_ref?.chat_session_id?.trim();
    if (!chatSessionID) return;
    const workItem = (selectedWorkItem?.id === workItemID ? selectedWorkItem : null) ??
      workItems.find((item) => item.id === workItemID) ?? {
        id: workItemID,
        project_id: project.id,
        title: workItemID,
        status: "",
        priority: "",
        created_at: "",
        updated_at: "",
      };
    const request = buildProjectAssignmentChatLaunchRequest({
      project,
      workItem,
      assignment,
      role: roleByID.get(assignment.role_id) ?? null,
    });
    onOpenChat({
      ...request,
      chatSessionID,
    });
  }

  const routedWorkItemID =
    navigation?.projectID === selectedProjectID && navigation.view === "work"
      ? navigation.workItemID
      : null;
  const routedWorkSelectionCurrent = !routedWorkItemID || selectedWorkItemID === routedWorkItemID;
  const detailIdentityCurrent =
    routedWorkSelectionCurrent &&
    detailTarget?.projectID === selectedProjectID &&
    detailTarget.workItemID === selectedWorkItemID;
  const currentSelectedWorkItem =
    detailIdentityCurrent &&
    selectedWorkItem?.project_id === selectedProjectID &&
    selectedWorkItem.id === selectedWorkItemID
      ? selectedWorkItem
      : null;
  const currentAssignments = detailIdentityCurrent ? assignments : [];
  const currentArtifacts = detailIdentityCurrent ? artifacts : [];
  const currentHandoffs = detailIdentityCurrent ? handoffs : [];
  const currentSelectedWorkItemReadiness = detailIdentityCurrent ? selectedWorkItemReadiness : null;
  const currentEditingWorkItem =
    editingWorkItem?.id === currentSelectedWorkItem?.id ? editingWorkItem : null;
  const currentEditingAssignment =
    editingAssignment?.work_item_id === currentSelectedWorkItem?.id ? editingAssignment : null;
  const currentDeleteWorkItem =
    deleteWorkItem?.id === currentSelectedWorkItem?.id ? deleteWorkItem : null;
  const currentDeleteAssignment =
    deleteAssignment?.work_item_id === currentSelectedWorkItem?.id ? deleteAssignment : null;
  const currentDetailLoadState = detailIdentityCurrent
    ? detailLoadState
    : selectedWorkItemID
      ? "loading"
      : "idle";
  const currentDetailError = detailIdentityCurrent ? detailError : "";
  const preparingAssignmentID =
    preparingAssignmentTarget?.projectID === selectedProjectID &&
    preparingAssignmentTarget.workItemID === selectedWorkItemID
      ? preparingAssignmentTarget.assignmentID
      : "";
  const startingAssignmentIDs = new Set(
    currentAssignments
      .filter((assignment) =>
        startingAssignmentKeys.has(
          projectAssignmentStartKey(selectedProjectID, selectedWorkItemID, assignment.id),
        ),
      )
      .map((assignment) => assignment.id),
  );
  const hasWorkItemDetail =
    Boolean(selectedWorkItemID) || detailLoadState === "loading" || Boolean(detailError);
  const projectSetupPending = Boolean(
    selectedProject &&
    (loadedProjectID !== selectedProject.id ||
      (projectSetupReadinessLoadState === "loading" && workItems.length === 0)),
  );
  const projectSetupError =
    selectedProject && workItems.length === 0
      ? projectSetupReadinessLoadState === "error"
        ? projectSetupReadinessError
        : workLoadState === "error" &&
            (!projectSetupReadiness || projectSetupReadiness.summary.work_item_count === 0)
          ? workError
          : ""
      : "";
  const projectNeedsOnboarding =
    Boolean(selectedProject && projectSetupReadiness?.show_onboarding) &&
    workLoadState === "loaded" &&
    workItems.length === 0 &&
    !assistant.proposal &&
    !assistant.applyResult;

  useEffect(() => {
    if (
      !projectNeedsOnboarding ||
      deliberateOnboardingNavigationRef.current ||
      !navigation?.projectID ||
      navigation.projectID !== selectedProject?.id ||
      (navigation.view === "overview" && !navigation.workItemID)
    ) {
      return;
    }
    setWorkspaceTab("overview");
    setWorkspaceTabFocusTarget(null);
    setSelectedWorkItemID("");
    onNavigate?.({ projectID: navigation.projectID }, "replace");
  }, [navigation, onNavigate, projectNeedsOnboarding, selectedProject?.id]);

  useEffect(() => {
    if (!projectNeedsOnboarding) deliberateOnboardingNavigationRef.current = false;
  }, [projectNeedsOnboarding]);

  useEffect(() => {
    if (
      !workspaceTabFocusTarget ||
      workspaceTabFocusTarget !== workspaceTab ||
      projectSetupPending ||
      projectSetupError ||
      projectNeedsOnboarding
    ) {
      return;
    }
    const tab = document.getElementById(`project-workspace-tab-${workspaceTabFocusTarget}`);
    if (!tab) return;
    tab.focus();
    setWorkspaceTabFocusTarget(null);
  }, [
    projectNeedsOnboarding,
    projectSetupError,
    projectSetupPending,
    workspaceTab,
    workspaceTabFocusTarget,
  ]);
  useEffect(() => {
    if (!newWorkKickoffFocusID || newWorkModalOpen) return;
    if (selectedWorkItemID !== newWorkKickoffFocusID) {
      setNewWorkKickoffFocusID("");
      return;
    }
    setWorkItemFocusTarget({ kickoff: true, workItemID: newWorkKickoffFocusID });
    setNewWorkKickoffFocusID("");
  }, [newWorkKickoffFocusID, newWorkModalOpen, selectedWorkItemID]);
  const explicitProjectMissing = Boolean(
    navigation?.projectID &&
    projects.state.loaded &&
    !projects.state.projects.some((project) => project.id === navigation.projectID),
  );
  const explicitWorkItemMissing = Boolean(
    !projectNeedsOnboarding &&
    navigation?.projectID === selectedProject?.id &&
    navigation?.view === "work" &&
    navigation.workItemID &&
    workLoadState === "loaded" &&
    loadedProjectID === selectedProject?.id &&
    !workItems.some((item) => item.id === navigation.workItemID),
  );
  const managedCatalogUnavailable = Boolean(
    navigation && projects.state.catalogError && !projects.state.loaded && !projects.state.loading,
  );
  const externalCatalogRecoveryPending = Boolean(
    navigation && projects.state.catalogError && projects.state.loading && !catalogRetryPending,
  );
  const catalogRecoveryPending = catalogRetryPending || externalCatalogRecoveryPending;
  const projectIndexError =
    projects.state.error ||
    (managedCatalogUnavailable || projects.state.loading ? "" : projects.state.catalogError);
  const navigationNotice = explicitProjectMissing
    ? "Project not found. It may have been deleted or this link may belong to another Hecate runtime."
    : explicitWorkItemMissing
      ? "Work item not found in this project. Choose another item from the queue."
      : catalogRecoveryPending
        ? "Retrying projects…"
        : managedCatalogUnavailable
          ? "Projects could not be loaded. This link has been kept so you can retry."
          : "";
  const managedCatalogPending = Boolean(navigation && !projects.state.loaded);
  const projectEmptyTitle = explicitProjectMissing
    ? "Project not found"
    : managedCatalogUnavailable
      ? navigation?.projectID
        ? "Project unavailable"
        : "Projects unavailable"
      : managedCatalogPending
        ? "Loading projects…"
        : projects.state.projects.length === 0
          ? "Add a project to begin"
          : navigation?.projectID
            ? "Opening project…"
            : "Select a project";
  const projectEmptyDetail = explicitProjectMissing
    ? "Choose an available project from the list. The requested project was not opened."
    : managedCatalogUnavailable
      ? navigation?.projectID
        ? "Hecate could not verify this project yet. Retry loading projects to keep the link intact."
        : "Hecate could not load projects. Retry to check again."
      : managedCatalogPending
        ? "Checking available projects."
        : projects.state.projects.length === 0
          ? "Create a project from a name and purpose. A local folder is optional and can be attached now or later."
          : "Choose a project from the list to view its work, memory, skills, and settings.";
  const addProjectIsPrimary =
    projects.state.projects.length === 0 && (!navigation || projects.state.loaded);

  useLayoutEffect(() => {
    const recoveryWasPending = externalCatalogRecoveryWasPendingRef.current;
    externalCatalogRecoveryWasPendingRef.current = externalCatalogRecoveryPending;
    if (externalCatalogRecoveryPending) {
      if (!recoveryWasPending) {
        const retryButton = catalogRetryButtonRef.current;
        externalCatalogRecoveryFocusRef.current =
          retryButton && document.activeElement === retryButton ? retryButton : null;
      }
      return;
    }
    if (!recoveryWasPending) return;

    const focusedRetry = externalCatalogRecoveryFocusRef.current;
    externalCatalogRecoveryFocusRef.current = null;
    if (!focusedRetry) return;
    const recoveryStillOwnedFocus =
      document.activeElement === focusedRetry ||
      (!focusedRetry.isConnected && document.activeElement === document.body);
    if (!recoveryStillOwnedFocus) return;
    if (!projects.state.loaded || projects.state.catalogError) return;

    catalogRetryAnnouncementSequenceRef.current += 1;
    setCatalogRetryAnnouncement({
      key: String(catalogRetryAnnouncementSequenceRef.current),
      message: "Projects loaded.",
    });
    projectsShellRef.current?.querySelector<HTMLElement>(".project-workspace-content")?.focus();
  }, [externalCatalogRecoveryPending, projects.state.catalogError, projects.state.loaded]);

  useEffect(() => {
    const pendingContext = passiveCatalogContextRef.current;
    if (!pendingContext) return;
    if (
      pendingContext.epoch !== passiveRefreshEpochRef.current ||
      passiveRefreshBlockedRef.current ||
      foregroundRefreshPendingRef.current ||
      assistantApplyPendingRef.current ||
      supportRefreshPendingRef.current ||
      selectedProjectIDRef.current !== pendingContext.projectID
    ) {
      passiveCatalogContextRef.current = null;
      return;
    }
    if (projects.state.projects.some((project) => project.id === pendingContext.projectID)) {
      passiveCatalogContextRef.current = null;
      return;
    }
    passiveCatalogContextRef.current = null;
    const fallbackProject = navigationRef.current?.projectID ? null : projects.state.projects[0];
    catalogRetryAnnouncementSequenceRef.current += 1;
    setCatalogRetryAnnouncement({
      key: String(catalogRetryAnnouncementSequenceRef.current),
      message: fallbackProject
        ? `The selected project was removed. Moving to ${fallbackProject.name}.`
        : projects.state.projects.length > 0
          ? "The selected project was removed. Choose another project."
          : "The selected project was removed. No project is selected.",
    });
    const activeElement = document.activeElement;
    const shouldRestoreFocus = Boolean(
      pendingContext.focusedElement &&
      (activeElement === pendingContext.focusedElement ||
        (!pendingContext.focusedElement.isConnected && activeElement === document.body)),
    );
    if (shouldRestoreFocus) {
      projectsShellRef.current?.querySelector<HTMLElement>(".project-workspace-content")?.focus();
    }
  }, [projects.state.projects]);

  useEffect(() => {
    if (!projects.state.catalogError || !catalogRetryAnnouncement.message) return;
    catalogRetryAnnouncementSequenceRef.current += 1;
    setCatalogRetryAnnouncement({
      key: String(catalogRetryAnnouncementSequenceRef.current),
      message: "",
    });
  }, [catalogRetryAnnouncement.message, projects.state.catalogError]);

  const retryProjectCatalog = async () => {
    if (catalogRetryInFlightRef.current || projects.state.loading) return;
    const blockedReason = projectSelectionBlockReason();
    if (blockedReason) {
      settings.actions.setNotice({ kind: "error", message: blockedReason });
      return;
    }
    const retryOwnedFocusAtStart = document.activeElement === catalogRetryButtonRef.current;
    catalogRetryInFlightRef.current = true;
    setCatalogRetryPending(true);
    catalogRetryAnnouncementSequenceRef.current += 1;
    setCatalogRetryAnnouncement({
      key: String(catalogRetryAnnouncementSequenceRef.current),
      message: "",
    });
    try {
      let lateBlockReason = "";
      const result = await projects.actions.loadProjects({
        shouldApply: () => {
          lateBlockReason = projectSelectionBlockReason();
          return !lateBlockReason;
        },
      });
      if (result.status !== "applied") {
        if (result.status === "superseded" && lateBlockReason) {
          settings.actions.setNotice({ kind: "error", message: lateBlockReason });
        }
        return;
      }
      const retryStillOwnsFocus =
        retryOwnedFocusAtStart && document.activeElement === catalogRetryButtonRef.current;
      catalogRetryAnnouncementSequenceRef.current += 1;
      setCatalogRetryAnnouncement({
        key: String(catalogRetryAnnouncementSequenceRef.current),
        message: "Projects loaded.",
      });
      if (retryStillOwnsFocus) {
        projectsShellRef.current?.querySelector<HTMLElement>(".project-workspace-content")?.focus();
      }
    } finally {
      catalogRetryInFlightRef.current = false;
      setCatalogRetryPending(false);
    }
  };
  const handoffActionID =
    handoffActionTargets.get(projectHandoffMutationKey(selectedProjectID, selectedWorkItemID)) ??
    "";
  const selectedHandoffActionError =
    handoffActionErrors.get(projectHandoffMutationKey(selectedProjectID, selectedWorkItemID)) ?? "";
  const selectedHandoffError = handoffError || selectedHandoffActionError;

  return (
    <div
      className={`projects-cockpit-shell projects-cockpit-shell--${projectIndexOpen ? "index" : "detail"}-open`}
      ref={projectsShellRef}
      style={shellStyle}
    >
      <div aria-atomic="true" aria-live="polite" role="status" style={visuallyHiddenStatusStyle}>
        <span key={navigationAnnouncement.key}>{navigationAnnouncement.message}</span>
      </div>
      <div aria-atomic="true" aria-live="polite" role="status" style={visuallyHiddenStatusStyle}>
        <span key={catalogRetryAnnouncement.key}>{catalogRetryAnnouncement.message}</span>
      </div>
      <section className="projects-cockpit-index" style={sidePanelStyle} aria-label="Projects">
        <div style={topbarStyle}>
          <div>
            <div style={sidebarSectionLabelStyle}>Projects</div>
            <div style={subtleTextStyle}>
              {projects.state.projects.length}{" "}
              {projects.state.projects.length === 1 ? "record" : "records"}
            </div>
          </div>
          <div style={topbarActionsStyle}>
            <button
              className={`btn ${addProjectIsPrimary ? "btn-primary" : "btn-ghost"} btn-sm`}
              ref={addProjectButtonRef}
              type="button"
              onClick={() => {
                const blockedReason = projectSelectionBlockReason();
                if (blockedReason) {
                  settings.actions.setNotice({ kind: "error", message: blockedReason });
                  return;
                }
                setCreateProjectError("");
                projects.actions.setError("");
                setCreateProjectOpen(true);
              }}
            >
              <Icon d={Icons.folder} size={13} />
              Add
            </button>
          </div>
        </div>
        {projectIndexError && (
          <div style={{ padding: 10 }}>
            <InlineError message={projectIndexError} />
          </div>
        )}
        <div
          className="projects-cockpit-index-list"
          style={{ flex: 1, minHeight: 0, overflowY: "auto" }}
        >
          {projects.state.loading && projects.state.projects.length === 0 && (
            <ProjectEmptyBlock
              title="Loading projects…"
              detail="Checking the local project catalog."
            />
          )}
          {projects.state.loaded &&
            !projects.state.loading &&
            projects.state.projects.length === 0 && (
              <ProjectEmptyBlock
                title="No projects yet"
                detail="Create a project for any durable work area. Add a folder only when the project needs local files or code."
              />
            )}
          {projects.state.projects.map((project) => (
            <ProjectIndexRow
              key={project.id}
              active={project.id === selectedProjectID}
              href={projectNavigationURL(window.location, { projectID: project.id })}
              project={project}
              renaming={renamingProjectID === project.id}
              renameValue={renameValue}
              actionsVisible={hoveredProjectID === project.id}
              onInteractionChange={(active) => {
                setHoveredProjectID(active ? project.id : "");
              }}
              onRenameChange={setRenameValue}
              onRenameCancel={() => setRenamingProjectID("")}
              onRenameCommit={() => void commitRename(project)}
              onRenameStart={() => startRename(project)}
              onDelete={() => {
                projects.actions.setError("");
                setDeleteProjectError("");
                setDeleteProjectID(project.id);
              }}
              onOpen={() => {
                if (tryOpenProject(project.id)) setProjectIndexOpen(false);
              }}
            />
          ))}
        </div>
      </section>

      <div className="projects-cockpit-main" style={projectMainStyle}>
        <ProjectHeader
          rosterButtonRef={rosterButtonRef}
          onManageRoster={() => setRosterOpen(true)}
          attentionItems={projectHealth?.attention ?? []}
          omittedAttentionCount={projectHealth?.summary?.omitted_attention_count ?? 0}
          healthSummary={projectHealth?.summary}
          memoryCandidates={memoryCandidates}
          project={selectedProject}
          onOpenProjectIndex={
            selectedProject
              ? () => {
                  setProjectIndexOpen(true);
                  window.requestAnimationFrame(() => addProjectButtonRef.current?.focus());
                }
              : undefined
          }
          refreshPending={foregroundRefreshPending}
          onAttentionBucket={(bucket) => {
            setActivityBucket(bucket);
            navigateWorkspaceTab("work");
          }}
          onAttentionDefaults={() => {
            openProjectSettings();
          }}
          onAttentionError={setWorkError}
          onAttentionMemory={() => navigateWorkspaceTab("memory")}
          onAttentionPresets={() => {
            setPresetsError("");
            setAgentPresetsModalOpen(true);
          }}
          onAttentionReviewCandidate={setPromotingCandidate}
          onAttentionRoute={handleProjectAttentionAction}
          onAttentionRoles={() => {
            openRolesModal();
          }}
          onAttentionSkills={() => navigateWorkspaceTab("skills")}
          onAttentionTask={onOpenTask}
          onAttentionWorkItem={(workItemID) => {
            setSelectedWorkItemOperationID("");
            navigateWorkItem(workItemID);
          }}
          onRefresh={refreshSelectedWorkItem}
          settingsButtonRef={settingsButtonRef}
          settingsOpen={settingsPanelOpen}
          onEditDefaults={() => {
            if (settingsPanelOpen) {
              closeProjectSettings();
              return;
            }
            openProjectSettings("header");
          }}
          onManagePresets={() => {
            setPresetsError("");
            setAgentPresetsModalOpen(true);
          }}
          onManageRoles={() => {
            openRolesModal();
          }}
        />
        {navigationNotice && (
          <div style={navigationNoticeStyle}>
            <span aria-atomic="true" aria-live="polite" role="status">
              {navigationNotice}
            </span>
            {(managedCatalogUnavailable || catalogRecoveryPending) && (
              <button
                aria-disabled={catalogRecoveryPending || undefined}
                className="btn btn-primary btn-sm"
                onClick={() => void retryProjectCatalog()}
                ref={catalogRetryButtonRef}
                type="button"
              >
                {catalogRecoveryPending ? "Retrying…" : "Retry"}
              </button>
            )}
          </div>
        )}
        {passiveRefreshError && (
          <div style={navigationNoticeStyle}>
            <span aria-atomic="true" aria-live="polite" role="status">
              {passiveRefreshError}
            </span>
          </div>
        )}
        <div
          className={`projects-cockpit-main-body${
            settingsPanelOpen ? " projects-cockpit-main-body--settings" : ""
          }`}
          style={projectMainBodyStyle}
        >
          <ProjectWorkspaceView
            activity={activity}
            activityLoadState={activityLoadState}
            activityBucket={activityBucket}
            activityByAssignmentID={activityByAssignmentID}
            artifacts={currentArtifacts}
            artifactActionID={artifactActionID}
            assignmentErrors={assignmentErrors}
            assignments={currentAssignments}
            assistant={assistant}
            draftingDefaultAssignment={assistant.status === "proposing"}
            detailError={currentDetailError}
            detailLoadState={currentDetailLoadState}
            discoveringContext={discoveringContext}
            discoveringSkills={discoveringSkills}
            handoffActionID={handoffActionID}
            handoffError={selectedHandoffError}
            handoffs={currentHandoffs}
            hasWorkItemDetail={hasWorkItemDetail}
            closingWorkItemID={closingWorkItemID}
            memoryCandidates={memoryCandidates}
            memoryEntries={memoryEntries}
            memoryError={memoryError}
            memoryLoadState={memoryLoadState}
            onActivityBucketChange={setActivityBucket}
            onAddAssignment={() => {
              setNewAssignmentError("");
              setNewAssignmentModalOpen(true);
            }}
            onAddResponsibility={() => openRolesModal("work-kickoff")}
            onAddEvidenceLink={(assignmentID = "") => {
              setEvidenceLinkError("");
              setEvidenceLinkAssignmentID(assignmentID);
              setEvidenceLinkModalOpen(true);
            }}
            onAddHandoff={() => {
              setHandoffError("");
              setNewHandoffDraft(null);
              setEditingHandoff("new");
            }}
            onAddHandoffFromAssignment={(assignment, activityItem) => {
              setHandoffError("");
              setNewHandoffDraft(
                handoffFormFromAssignment(
                  assignment,
                  roleByID.get(assignment.role_id) ?? null,
                  activityItem,
                ),
              );
              setEditingHandoff("new");
            }}
            onAddReviewHandoffFromAssignment={(assignment, reviewRole, activityItem) => {
              if (!currentSelectedWorkItem) return;
              setHandoffError("");
              setNewHandoffDraft(
                reviewHandoffFormFromAssignment(
                  assignment,
                  roleByID.get(assignment.role_id) ?? null,
                  reviewRole,
                  currentSelectedWorkItem,
                  activityItem,
                ),
              );
              setEditingHandoff("new");
            }}
            onAddReviewArtifactFromAssignment={(assignment) => {
              if (!currentSelectedWorkItem) return;
              setReviewArtifactError("");
              setReviewArtifactDraft(
                reviewArtifactFormFromAssignment(
                  assignment,
                  roleByID.get(assignment.role_id) ?? null,
                  currentSelectedWorkItem,
                  currentHandoffs,
                ),
              );
            }}
            onAddHandoffFromReviewArtifact={(artifact) => {
              if (!currentSelectedWorkItem) return;
              setHandoffError("");
              setNewHandoffDraft(handoffFormFromReviewArtifact(artifact, currentSelectedWorkItem));
              setEditingHandoff("new");
            }}
            onDraftDefaultAssignment={handleDraftDefaultAssignment}
            onPreparedAssignmentPreflightOpened={(assignmentID) => {
              setPreparingAssignmentTarget((current) =>
                current?.assignmentID === assignmentID &&
                current.projectID === selectedProjectIDRef.current &&
                current.workItemID === selectedWorkItemIDRef.current
                  ? null
                  : current,
              );
            }}
            onCreateAssignmentFromReviewArtifact={(artifactID) =>
              void handleCreateAssignmentFromReviewArtifact(artifactID)
            }
            onCreateAssignmentFromHandoff={handleCreateAssignmentFromHandoff}
            onCreateWork={openNewWorkItemModal}
            onCloseWorkItem={(item) => void handleCloseWorkItem(item)}
            onDeleteAssignment={setDeleteAssignment}
            onDeleteHandoff={(handoff) => void handleDeleteHandoff(handoff)}
            onDeleteMemory={setDeleteMemory}
            onDeleteSource={setDeleteSource}
            onDeleteWorkItem={setDeleteWorkItem}
            onDiscoverContextSources={handleDiscoverContextSources}
            onDiscoverProjectSkills={handleDiscoverProjectSkills}
            onEditAssignment={(assignment) => {
              setEditAssignmentError("");
              setEditingAssignment(assignment);
            }}
            onEditHandoff={(handoff) => {
              setHandoffError("");
              setNewHandoffDraft(null);
              setEditingHandoff(handoff);
            }}
            onEditMemory={setEditingMemory}
            onEditSource={(source) => {
              setSourceError("");
              setEditingSource(source);
            }}
            onEditWorkItem={(item) => {
              setEditWorkError("");
              setEditingWorkItem(item);
            }}
            onNewMemory={() => setEditingMemory("new")}
            onNewSource={() => {
              setSourceError("");
              setEditingSource("new");
            }}
            onOpenChat={onOpenChat}
            unlistedSessionIDs={chat.state.unlistedSessionIDs}
            onOpenConnections={onOpenConnections}
            onManagePresets={() => {
              setPresetsError("");
              setAgentPresetsModalOpen(true);
            }}
            onManageRoles={() => {
              openRolesModal();
            }}
            onOpenSettings={(origin) => {
              openProjectSettings(origin);
            }}
            onOperationAction={handleOperationsBriefAction}
            onOpenTask={onOpenTask}
            onPromoteCandidate={setPromotingCandidate}
            onRefreshMemory={() => void refreshProjectMemoryFromAuthority()}
            onRefreshProjectSkills={() => void refreshProjectSkillsFromAuthority()}
            onRefreshWorkItem={refreshSelectedWorkItem}
            onRejectCandidate={handleRejectCandidate}
            onSelectWorkItem={handleSelectWorkItem}
            onSetHandoffStatus={(handoff, status) => void handleSetHandoffStatus(handoff, status)}
            onReplaceAssignment={(assignment, reason) =>
              void handleAssignmentAction(assignment, { reason })
            }
            onSetAssignmentStatus={(assignment, status) =>
              void handleAssignmentAction(assignment, {
                status: status as EditAssignmentForm["status"],
              })
            }
            onStartAssignment={handleStartAssignment}
            onSetupReadinessAction={handleSetupReadinessAction}
            onUpdateProjectSkill={(skill, patch) => void handleUpdateProjectSkill(skill, patch)}
            onNavigateWorkspaceTab={navigateWorkspaceTab}
            onWorkspaceTabChange={navigateWorkspaceTab}
            project={selectedProject}
            projectEmptyDetail={projectEmptyDetail}
            projectEmptyTitle={projectEmptyTitle}
            projectNeedsOnboarding={projectNeedsOnboarding}
            projectSetupError={projectSetupError}
            projectSetupPending={projectSetupPending}
            projectSetupReadiness={projectSetupReadiness}
            overviewError={overviewProjectionError}
            operationsBrief={operationsBrief}
            operationsBriefError={operationsBriefError}
            operationsBriefLoadState={operationsBriefLoadState}
            projectSkills={projectSkills}
            preparingAssignmentID={preparingAssignmentID}
            rejectingCandidateID={rejectingCandidateID}
            roleByID={roleByID}
            roles={roles}
            selectedWorkItem={currentSelectedWorkItem}
            selectedWorkItemOperationID={selectedWorkItemOperationID}
            selectedWorkItemReadiness={currentSelectedWorkItemReadiness}
            selectedWorkItemID={selectedWorkItemID}
            skillsError={skillsError}
            skillsLoadState={skillsLoadState}
            startingAssignmentIDs={startingAssignmentIDs}
            updatingSkillID={updatingSkillID}
            workError={workError}
            workItemSummaries={workItemSummaries}
            workItems={workItems}
            workLoadState={workLoadState}
            workItemFocusTarget={workItemFocusTarget}
            onWorkItemFocusTargetHandled={() => setWorkItemFocusTarget(null)}
            workspaceTab={workspaceTab}
          />

          {selectedProject && settingsPanelOpen && (
            <ChatRightPanel
              ariaLabel="Project settings panel"
              className="project-settings-inspector"
              width={rightPanelWidth}
              onWidthChange={setRightPanelWidth}
            >
              <ProjectSettingsPanel
                agentPresets={agentPresets}
                agentPresetsError={agentPresetsError}
                error={defaultsError}
                models={providersAndModels.state.models}
                pending={defaultsPending}
                providerOptions={providerOptions}
                providerPresets={providerPresets}
                project={selectedProject}
                rootsPending={discoveringRoots}
                onClose={closeProjectSettings}
                onDiscoverRoots={handleDiscoverProjectRoots}
                onOpenCreateWorktree={() => {
                  setCreateWorktreeError("");
                  setCreateWorktreeOpen(true);
                }}
                onSave={handleSaveProjectDefaults}
              />
            </ChatRightPanel>
          )}
        </div>

        {selectedProject && rosterOpen && (
          <ProjectRosterModal
            key={selectedProject.id}
            allowParallelWork={!remoteRuntime}
            returnFocusRef={rosterButtonRef}
            projectName={selectedProject.name}
            roots={selectedProject.roots}
            providerOptions={providerOptions}
            onOpenTask={
              onOpenTask &&
              ((taskID) => {
                closeRoster();
                onOpenTask(taskID);
              })
            }
            agentPresets={agentPresetsLoading ? undefined : agentPresets}
            agentPresetsError={agentPresetsError}
            roles={loadedProjectID === selectedProject.id ? roles : []}
            roster={roster}
            onClose={closeRoster}
          />
        )}

        {selectedProject && rolesModalIntent && (
          <RolesModal
            agentPresets={agentPresets}
            error={rolesError}
            mode={rolesModalIntent === "work-kickoff" ? "quick-create" : "manage"}
            pending={rolesPending}
            projectSkills={projectSkills}
            roles={roles}
            onClose={() => setRolesModalIntent(null)}
            onCreate={handleCreateRole}
            onCreated={
              rolesModalIntent === "work-kickoff" ? () => setRolesModalIntent(null) : undefined
            }
            onDelete={handleDeleteRole}
            onUpdate={handleUpdateRole}
          />
        )}

        {selectedProject && presetsModalOpen && (
          <AgentPresetsModal
            browserEvidenceReadiness={settings.state.config?.browser_evidence}
            error={presetsError}
            pending={presetsPending}
            presets={agentPresets}
            project={selectedProject}
            projectSkills={projectSkills}
            roles={roles}
            onClose={() => setAgentPresetsModalOpen(false)}
            onCreate={handleCreateAgentPreset}
            onDelete={handleDeleteAgentPreset}
            onUpdate={handleUpdateAgentPreset}
          />
        )}

        {selectedProject && newWorkModalOpen && (
          <NewWorkItemModal
            error={newWorkError}
            pending={newWorkPending}
            project={selectedProject}
            initialDraft={newWorkDraft}
            roles={roles}
            onClose={() => {
              setNewWorkDraft(undefined);
              setNewWorkModalOpen(false);
            }}
            onCreate={handleCreateWorkItem}
          />
        )}

        {selectedProject && currentSelectedWorkItem && newAssignmentModalOpen && (
          <NewAssignmentModal
            rosterByRole={roster.byRole}
            error={newAssignmentError}
            pending={newAssignmentPending}
            project={selectedProject}
            workItem={currentSelectedWorkItem}
            roles={roles}
            onClose={() => setNewAssignmentModalOpen(false)}
            onCreate={handleCreateAssignment}
          />
        )}

        {selectedProject && currentEditingWorkItem && (
          <EditWorkItemModal
            error={editWorkError}
            item={currentEditingWorkItem}
            pending={editWorkPending}
            project={selectedProject}
            roles={roles}
            onClose={() => setEditingWorkItem(null)}
            onSave={handleUpdateWorkItem}
          />
        )}

        {selectedProject && currentSelectedWorkItem && currentEditingAssignment && (
          <EditAssignmentModal
            assignment={currentEditingAssignment}
            error={editAssignmentError}
            pending={editAssignmentPending}
            project={selectedProject}
            workItem={currentSelectedWorkItem}
            roles={roles}
            onClose={() => setEditingAssignment(null)}
            onSave={handleUpdateAssignment}
          />
        )}

        {selectedProject && createWorktreeOpen && (
          <CreateProjectWorktreeModal
            error={createWorktreeError}
            pending={createWorktreePending}
            project={selectedProject}
            onClose={() => setCreateWorktreeOpen(false)}
            onCreate={handleCreateWorktreeRoot}
          />
        )}

        {createProjectOpen && (
          <CreateProjectModal
            error={createProjectError}
            pending={createProjectPending}
            onChooseWorkspace={handleChooseProjectWorkspace}
            onClose={() => {
              setCreateProjectOpen(false);
              setCreateProjectError("");
            }}
            onSave={handleCreateProject}
          />
        )}

        {editingMemory && (
          <ProjectMemoryModal
            key={editingMemory === "new" ? "new" : editingMemory.id}
            entry={editingMemory === "new" ? null : editingMemory}
            error={memoryError}
            pending={memoryPending}
            onClose={() => setEditingMemory(null)}
            onSave={handleSaveMemory}
          />
        )}
        {editingSource && (
          <ProjectSourceModal
            key={editingSource === "new" ? "new" : editingSource.id}
            source={editingSource === "new" ? null : editingSource}
            error={sourceError}
            pending={sourcePending}
            onClose={() => {
              setEditingSource(null);
              setSourceError("");
            }}
            onSave={handleSaveSource}
          />
        )}
        {promotingCandidate && (
          <ProjectMemoryModal
            key={promotingCandidate.id}
            candidate={promotingCandidate}
            entry={null}
            error={memoryError}
            pending={memoryPending}
            onClose={() => setPromotingCandidate(null)}
            onSave={handlePromoteCandidate}
          />
        )}

        {editingHandoff && currentSelectedWorkItem && (
          <ProjectHandoffModal
            key={editingHandoff === "new" ? "new" : editingHandoff.id}
            assignments={currentAssignments}
            handoff={editingHandoff === "new" ? null : editingHandoff}
            draft={editingHandoff === "new" ? newHandoffDraft : null}
            error={handoffError}
            pending={handoffPending}
            roles={roles}
            onClose={() => {
              setEditingHandoff(null);
              setNewHandoffDraft(null);
            }}
            onSave={handleSaveHandoff}
          />
        )}

        {reviewArtifactDraft && currentSelectedWorkItem && (
          <ProjectReviewArtifactModal
            key={`${reviewArtifactDraft.assignmentID}:${reviewArtifactDraft.authorRoleID}`}
            assignments={currentAssignments}
            draft={reviewArtifactDraft}
            error={reviewArtifactError}
            pending={reviewArtifactPending}
            roles={roles}
            onClose={() => {
              setReviewArtifactDraft(null);
              setReviewArtifactError("");
            }}
            onSave={handleSaveReviewArtifact}
          />
        )}

        {evidenceLinkModalOpen && currentSelectedWorkItem && (
          <ProjectEvidenceLinkModal
            key={evidenceLinkAssignmentID || "work-item"}
            assignments={currentAssignments}
            error={evidenceLinkError}
            initialAssignmentID={evidenceLinkAssignmentID}
            pending={evidenceLinkPending}
            roles={roles}
            onClose={() => {
              setEvidenceLinkModalOpen(false);
              setEvidenceLinkAssignmentID("");
              setEvidenceLinkError("");
            }}
            onSave={handleSaveEvidenceLink}
          />
        )}

        {pendingDeleteProject && (
          <ConfirmModal
            title="Delete project"
            danger
            pending={deletePending}
            confirmLabel="Delete project record"
            onClose={() => {
              setDeleteProjectID("");
              setDeleteProjectError("");
            }}
            onConfirm={confirmDeleteProject}
            returnFocusRef={addProjectButtonRef}
            message={
              <div style={{ display: "grid", gap: 12 }}>
                <div>
                  Hecate will delete the project record, project roots, project-scoped chats, and
                  project work coordination state for <strong>{pendingDeleteProject.name}</strong>.
                  Workspace files and the git repository are not deleted.
                </div>
                <div>This also deletes all private teammate lessons for this project.</div>
                <InlineError message={deleteProjectError} />
              </div>
            }
          />
        )}

        {currentDeleteWorkItem && (
          <ConfirmModal
            title="Delete work item"
            danger
            pending={deleteWorkPending}
            confirmLabel="Delete work item"
            onClose={() => setDeleteWorkItem(null)}
            onConfirm={confirmDeleteWorkItem}
            message={
              <>
                Delete <strong>{currentDeleteWorkItem.title}</strong> and its assignments and
                collaboration artifacts. Linked tasks, runs, chats, workspace files, and git history
                are not deleted.
              </>
            }
          />
        )}

        {currentDeleteAssignment && (
          <ConfirmModal
            title="Delete assignment"
            danger
            pending={deleteAssignmentPending}
            confirmLabel="Delete assignment"
            onClose={() => setDeleteAssignment(null)}
            onConfirm={confirmDeleteAssignment}
            message={
              <>
                Delete the assignment record for{" "}
                <strong>
                  {roleByID.get(currentDeleteAssignment.role_id)?.name ??
                    currentDeleteAssignment.role_id}
                </strong>
                , including assignment-scoped evidence, reviews, and collaboration records. Linked
                tasks, runs, chats, and coding agent executions are not deleted or cancelled.
              </>
            }
          />
        )}

        {deleteMemory && (
          <ConfirmModal
            title="Delete project memory"
            danger
            pending={deleteMemoryPending}
            confirmLabel="Delete memory"
            onClose={() => setDeleteMemory(null)}
            onConfirm={confirmDeleteMemory}
            message={
              <>
                Delete <strong>{deleteMemory.title}</strong>. Historical context packets that
                already captured this memory stay unchanged.
              </>
            }
          />
        )}

        {deleteSource && (
          <ConfirmModal
            title="Delete project source"
            danger
            pending={deleteSourcePending}
            confirmLabel="Delete source"
            onClose={() => setDeleteSource(null)}
            onConfirm={confirmDeleteSource}
            message={
              <>
                Delete <strong>{deleteSource.title || deleteSource.path}</strong>. Historical
                context packets that already captured this source stay unchanged.
              </>
            }
          />
        )}
      </div>
    </div>
  );
}

function ProjectIndexRow({
  actionsVisible,
  active,
  href,
  project,
  renaming,
  renameValue,
  onInteractionChange,
  onRenameChange,
  onRenameCancel,
  onRenameCommit,
  onRenameStart,
  onDelete,
  onOpen,
}: {
  actionsVisible: boolean;
  active: boolean;
  href: string;
  project: ProjectRecord;
  renaming: boolean;
  renameValue: string;
  onInteractionChange: (active: boolean) => void;
  onRenameChange: (value: string) => void;
  onRenameCancel: () => void;
  onRenameCommit: () => void;
  onRenameStart: () => void;
  onDelete: () => void;
  onOpen: () => void;
}) {
  const updated = formatProjectRowRelativeTime(project.updated_at);
  return (
    <div
      className="project-index-row"
      data-project-id={project.id}
      onBlur={(event) => {
        const nextFocus = event.relatedTarget;
        if (!(nextFocus instanceof Node) || !event.currentTarget.contains(nextFocus)) {
          onInteractionChange(false);
        }
      }}
      onFocus={() => onInteractionChange(true)}
      onMouseEnter={() => onInteractionChange(true)}
      onMouseLeave={() => onInteractionChange(false)}
      style={{
        padding: "8px 12px",
        borderBottom: "1px solid var(--border)",
        borderLeft: active ? "2px solid var(--teal)" : "2px solid transparent",
        background: active ? "var(--teal-bg)" : "transparent",
        transition: "background 0.1s",
      }}
    >
      {renaming ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onRenameCommit();
          }}
          onClick={(event) => event.stopPropagation()}
          style={{ display: "flex", gap: 6 }}
        >
          <input
            className="input"
            aria-label={`Rename ${project.name}`}
            value={renameValue}
            onChange={(event) => onRenameChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") onRenameCancel();
            }}
            autoFocus
          />
          <button className="btn btn-primary btn-sm" type="submit">
            Save
          </button>
        </form>
      ) : (
        <div style={projectIndexTitleRowStyle}>
          <a
            aria-current={active ? "page" : undefined}
            aria-label={`Open project ${project.name}`}
            className="project-index-row__link"
            href={href}
            onClick={(event) => {
              if (!isPlainNavigationClick(event)) return;
              event.preventDefault();
              onOpen();
            }}
            style={projectIndexLinkStyle}
          >
            <div
              style={{
                ...projectIndexTitleStyle,
                color: active ? "var(--t0)" : "var(--t1)",
                fontWeight: active ? 500 : 400,
              }}
            >
              {project.name}
            </div>
            <div style={projectIndexMetaStyle}>
              <Icon d={Icons.folder} size={12} />
              <span>Updated {updated}</span>
            </div>
          </a>
          <div
            className="project-index-row__actions"
            style={{
              ...projectIndexActionsStyle,
              opacity: actionsVisible ? 1 : 0,
            }}
          >
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              aria-label={`Rename project ${project.name}`}
              title="Rename"
              onClick={onRenameStart}
              style={projectIndexActionButtonStyle}
            >
              <Icon d={Icons.edit} size={10} />
            </button>
            <button
              className="btn btn-ghost btn-sm"
              type="button"
              aria-label={`Delete project ${project.name}`}
              title="Delete"
              onClick={onDelete}
              style={{
                ...projectIndexActionButtonStyle,
                color: "var(--red)",
              }}
            >
              <Icon d={Icons.trash} size={10} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ProjectHeader({
  attentionItems,
  healthSummary,
  omittedAttentionCount,
  memoryCandidates,
  project,
  refreshPending,
  rosterButtonRef,
  settingsButtonRef,
  settingsOpen,
  onAttentionBucket,
  onAttentionDefaults,
  onAttentionError,
  onAttentionMemory,
  onAttentionPresets,
  onAttentionReviewCandidate,
  onAttentionRoute,
  onAttentionRoles,
  onAttentionSkills,
  onAttentionTask,
  onAttentionWorkItem,
  onEditDefaults,
  onManagePresets,
  onManageRoster,
  onManageRoles,
  onOpenProjectIndex,
  onRefresh,
}: {
  attentionItems: ProjectHealthAttention[];
  healthSummary?: ProjectHealth["summary"];
  omittedAttentionCount: number;
  memoryCandidates: ProjectMemoryCandidateRecord[];
  project: ProjectRecord | null;
  refreshPending: boolean;
  rosterButtonRef: RefObject<HTMLButtonElement | null>;
  settingsButtonRef: RefObject<HTMLButtonElement | null>;
  settingsOpen: boolean;
  onAttentionBucket: (bucket: ProjectActivityBucketKey) => void;
  onAttentionDefaults: () => void;
  onAttentionError?: (message: string) => void;
  onAttentionMemory: () => void;
  onAttentionPresets: () => void;
  onAttentionReviewCandidate: (candidate: ProjectMemoryCandidateRecord) => void;
  onAttentionRoute: (route: ProjectActionRoute) => void;
  onAttentionRoles: () => void;
  onAttentionSkills: () => void;
  onAttentionTask?: (taskID: string, runID?: string) => void;
  onAttentionWorkItem: (workItemID: string) => void;
  onEditDefaults: () => void;
  onManagePresets: () => void;
  onManageRoster: () => void;
  onManageRoles: () => void;
  onOpenProjectIndex?: () => void;
  onRefresh: () => void;
}) {
  const workspace = project ? projectDefaultWorkspace(project) : "";
  const subline = project
    ? `${workspace || "No local files attached"}${project.default_model ? ` · ${project.default_model}` : ""}`
    : "";
  return (
    <div
      className={`project-inline-header${onOpenProjectIndex ? " project-inline-header--has-back" : ""}`}
      style={projectInlineHeaderStyle}
    >
      {onOpenProjectIndex && (
        <button
          aria-label="Back to projects"
          className="btn btn-ghost btn-sm project-index-open"
          onClick={onOpenProjectIndex}
          title="Back to projects"
          type="button"
        >
          <Icon d={Icons.chevL} size={13} />
          Projects
        </button>
      )}
      <div className="project-header-avatar" style={projectHeaderAvatarStyle} title="Project">
        <Icon d={Icons.folder} size={14} strokeWidth={1.7} />
      </div>
      <div className="project-header-identity" style={{ flex: 1, minWidth: 0 }}>
        <div style={projectHeaderTitleStyle}>{project?.name ?? "No project selected"}</div>
        {subline && (
          <div style={projectHeaderSublineStyle} title={subline}>
            {subline}
          </div>
        )}
      </div>
      {project && (
        <div
          className="project-header-actions"
          aria-label="Project header actions"
          style={projectHeaderActionsStyle}
        >
          <ProjectHealthPanel
            attentionItems={attentionItems}
            disabled={!project}
            memoryCandidates={memoryCandidates}
            omittedAttentionCount={omittedAttentionCount}
            selectedProjectID={project.id}
            summary={healthSummary}
            onAttentionBucket={onAttentionBucket}
            onAttentionDefaults={onAttentionDefaults}
            onAttentionError={onAttentionError}
            onAttentionMemory={onAttentionMemory}
            onAttentionPresets={onAttentionPresets}
            onAttentionReviewCandidate={onAttentionReviewCandidate}
            onAttentionRoute={onAttentionRoute}
            onAttentionRoles={onAttentionRoles}
            onAttentionSkills={onAttentionSkills}
            onAttentionTask={onAttentionTask}
            onAttentionWorkItem={onAttentionWorkItem}
            triggerStyle={projectHeaderActionButtonStyle}
          />
          <button
            ref={rosterButtonRef}
            className="btn btn-ghost btn-sm"
            type="button"
            aria-label="Project roster"
            aria-haspopup="dialog"
            title="Project roster"
            onClick={onManageRoster}
            style={projectHeaderActionButtonStyle}
          >
            <Icon d={Icons.users} size={15} />
          </button>
          <button
            className="btn btn-ghost btn-sm"
            type="button"
            aria-label="Roles"
            title="Project roles"
            onClick={onManageRoles}
            disabled={!project}
            style={projectHeaderActionButtonStyle}
          >
            <Icon d={Icons.user} size={13} />
          </button>
          <button
            className="btn btn-ghost btn-sm"
            type="button"
            aria-label="Work policies"
            title="Work policies"
            onClick={onManagePresets}
            disabled={!project}
            style={projectHeaderActionButtonStyle}
          >
            <Icon d={Icons.model} size={13} />
          </button>
          <button
            ref={settingsButtonRef}
            className="btn btn-ghost btn-sm"
            data-project-settings-origin="header"
            type="button"
            aria-expanded={settingsOpen}
            aria-label="Project settings"
            title="Project settings"
            onClick={onEditDefaults}
            disabled={!project}
            style={{
              ...projectHeaderActionButtonStyle,
              background: settingsOpen ? "var(--teal-bg)" : "transparent",
              color: settingsOpen ? "var(--teal)" : "var(--t2)",
            }}
          >
            <Icon d={Icons.settings} size={13} />
          </button>
          <button
            aria-busy={refreshPending}
            aria-disabled={refreshPending || undefined}
            className="btn btn-ghost btn-sm"
            type="button"
            aria-label="Refresh project work"
            title={refreshPending ? "Refreshing project work" : "Refresh"}
            onClick={onRefresh}
            disabled={!project}
            style={projectHeaderActionButtonStyle}
          >
            <Icon d={Icons.refresh} size={13} />
          </button>
        </div>
      )}
    </div>
  );
}

function upsertRole(items: ProjectWorkRoleRecord[], item: ProjectWorkRoleRecord) {
  const index = items.findIndex((current) => current.id === item.id);
  const next = index === -1 ? [item, ...items] : items.slice();
  if (index !== -1) {
    next[index] = item;
  }
  return next.sort((a, b) => {
    if (a.built_in !== b.built_in) return a.built_in ? -1 : 1;
    return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });
}

function upsertAgentPreset(items: AgentPresetRecord[], item: AgentPresetRecord) {
  const index = items.findIndex((current) => current.id === item.id);
  const next = index === -1 ? [item, ...items] : items.slice();
  if (index !== -1) {
    next[index] = item;
  }
  return next.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function upsertProjectSkill(items: ProjectSkillRecord[], item: ProjectSkillRecord) {
  const index = items.findIndex((current) => current.id === item.id);
  const next = index === -1 ? [item, ...items] : items.slice();
  if (index !== -1) {
    next[index] = item;
  }
  return next.sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    const rank = projectSkillStatusRank(a.status) - projectSkillStatusRank(b.status);
    return (
      rank ||
      a.title.localeCompare(b.title) ||
      a.path.localeCompare(b.path) ||
      a.id.localeCompare(b.id)
    );
  });
}

function upsertWorkItem(items: ProjectWorkItemRecord[], item: ProjectWorkItemRecord) {
  const index = items.findIndex((current) => current.id === item.id);
  if (index === -1) return [item, ...items];
  const next = items.slice();
  next[index] = item;
  return next;
}

function upsertProject(items: ProjectRecord[], item: ProjectRecord) {
  const index = items.findIndex((current) => current.id === item.id);
  if (index === -1) return [item, ...items];
  const next = items.slice();
  next[index] = item;
  return next;
}

function upsertMemory(items: ProjectMemoryRecord[], item: ProjectMemoryRecord) {
  const index = items.findIndex((current) => current.id === item.id);
  const next = index === -1 ? [item, ...items] : items.slice();
  if (index !== -1) {
    next[index] = item;
  }
  return next.sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    return b.updated_at.localeCompare(a.updated_at) || a.title.localeCompare(b.title);
  });
}

function upsertAssignment(items: ProjectAssignmentRecord[], item: ProjectAssignmentRecord) {
  const index = items.findIndex((current) => current.id === item.id);
  if (index === -1) return [item, ...items];
  const next = items.slice();
  next[index] = item;
  return next;
}

function projectAssignmentStartKey(projectID: string, workItemID: string, assignmentID: string) {
  return JSON.stringify([projectID, workItemID, assignmentID]);
}

function projectHandoffMutationKey(projectID: string, workItemID: string) {
  return JSON.stringify([projectID, workItemID]);
}

function projectHandoffFollowUpKey(
  projectID: string,
  workItemID: string,
  handoffID: string,
  expectedUpdatedAt: string,
) {
  return JSON.stringify([projectID, workItemID, handoffID, expectedUpdatedAt]);
}

function upsertArtifact(
  items: ProjectCollaborationArtifactRecord[],
  item: ProjectCollaborationArtifactRecord,
) {
  const index = items.findIndex((current) => current.id === item.id);
  const next = index === -1 ? [item, ...items] : items.slice();
  if (index !== -1) {
    next[index] = item;
  }
  return next.sort((left, right) => {
    const byTime = (right.updated_at || right.created_at).localeCompare(
      left.updated_at || left.created_at,
    );
    return byTime || left.id.localeCompare(right.id);
  });
}

function upsertHandoff(items: ProjectHandoffRecord[], item: ProjectHandoffRecord) {
  const index = items.findIndex((current) => current.id === item.id);
  const next = index === -1 ? [item, ...items] : items.slice();
  if (index !== -1) {
    next[index] = item;
  }
  return next.sort((left, right) => {
    const byTime = (right.updated_at || right.created_at).localeCompare(
      left.updated_at || left.created_at,
    );
    return byTime || left.id.localeCompare(right.id);
  });
}

export function buildFirstWorkItemDraft({
  memoryCandidates,
  project,
  projectSkills,
  roles,
  workItems,
}: {
  memoryCandidates: ProjectMemoryCandidateRecord[];
  project: ProjectRecord | null;
  projectSkills: ProjectSkillRecord[];
  roles: ProjectWorkRoleRecord[];
  workItems: ProjectWorkItemRecord[];
}): Partial<NewWorkItemForm> | undefined {
  if (!project || workItems.length > 0) return undefined;

  const enabledSources = (project.context_sources ?? []).filter((source) => source.enabled);
  const availableSkills = projectSkills.filter(
    (skill) => skill.enabled && skill.status === "available",
  );
  const pendingCandidates = memoryCandidates.filter((candidate) => candidate.status === "pending");
  const hasSetupContext =
    Boolean(project.description?.trim()) ||
    enabledSources.length > 0 ||
    availableSkills.length > 0 ||
    pendingCandidates.length > 0 ||
    roles.length > 0;
  if (!hasSetupContext) return undefined;

  const ownerRole = preferredFirstWorkRole(roles);
  const lines = [
    `Use the project setup context to define the first reviewable work item for ${project.name}.`,
  ];
  if (project.description?.trim()) lines.push(`Purpose: ${project.description.trim()}`);
  if (enabledSources.length > 0) {
    lines.push(`Guidance: ${enabledSources.slice(0, 3).map(contextSourceLabel).join(", ")}`);
  }
  if (availableSkills.length > 0) {
    lines.push(
      `Relevant skills: ${availableSkills
        .slice(0, 4)
        .map((skill) => skill.title || skill.id)
        .join(", ")}`,
    );
  }
  if (pendingCandidates.length > 0) {
    lines.push(
      `Review memory candidates before relying on them: ${pendingCandidates
        .slice(0, 3)
        .map((candidate) => candidate.title)
        .join(", ")}`,
    );
  }
  if (roles.length > 0) {
    lines.push(
      `Suggested owner: ${ownerRole?.name || ownerRole?.id || roles[0]?.name || roles[0]?.id}`,
    );
  }

  return {
    title: `Plan first work for ${project.name}`,
    brief: lines.join("\n"),
    ownerRoleID: ownerRole?.id ?? "",
    priority: "normal",
    rootID: "",
  };
}

function preferredFirstWorkRole(roles: ProjectWorkRoleRecord[]) {
  return (
    roles.find((role) => /architect|planner|manager|lead/i.test(`${role.id} ${role.name}`)) ??
    roles.find((role) => role.id === "software_developer") ??
    roles[0] ??
    null
  );
}

function contextSourceLabel(source: ProjectContextSourceRecord) {
  return source.title?.trim() || source.path || source.kind;
}

const topbarStyle: CSSProperties = {
  minHeight: "var(--topbar-h)",
  padding: "8px 10px",
  borderBottom: "1px solid var(--border)",
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  flexShrink: 0,
};

const topbarActionsStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
};

const projectIndexTitleRowStyle: CSSProperties = {
  alignItems: "center",
  display: "flex",
  gap: 7,
  minHeight: 22,
  minWidth: 0,
};

const projectIndexTitleStyle: CSSProperties = {
  flex: 1,
  fontSize: 12,
  lineHeight: "18px",
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const projectIndexLinkStyle: CSSProperties = {
  color: "inherit",
  display: "block",
  flex: 1,
  minWidth: 0,
  textDecoration: "none",
};

const projectIndexActionsStyle: CSSProperties = {
  display: "flex",
  flexShrink: 0,
  gap: 1,
  transition: "opacity 0.15s",
};

const projectIndexActionButtonStyle: CSSProperties = {
  padding: "1px 3px",
};

const projectIndexMetaStyle: CSSProperties = {
  alignItems: "center",
  color: "var(--t3)",
  display: "flex",
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  gap: 6,
  marginTop: 1,
  minWidth: 0,
};

const sidebarSectionLabelStyle: CSSProperties = {
  color: "var(--t3)",
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  letterSpacing: "0.08em",
  textTransform: "uppercase",
};

const subtleTextStyle: CSSProperties = {
  color: "var(--t3)",
  fontSize: 12,
  lineHeight: 1.4,
};

const projectInlineHeaderStyle: CSSProperties = {
  alignItems: "center",
  borderBottom: "1px solid var(--border)",
  background: "var(--bg1)",
  display: "flex",
  flexShrink: 0,
  gap: 8,
  height: "var(--topbar-h)",
  minWidth: 0,
  padding: "0 12px",
};

const projectHeaderAvatarStyle: CSSProperties = {
  alignItems: "center",
  color: "var(--t2)",
  display: "inline-flex",
  flexShrink: 0,
  height: 24,
  justifyContent: "center",
  width: 24,
};

const projectHeaderTitleStyle: CSSProperties = {
  color: "var(--t0)",
  fontSize: 13,
  fontWeight: 500,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const projectHeaderSublineStyle: CSSProperties = {
  color: "var(--t3)",
  fontFamily: "var(--font-mono)",
  fontSize: 10,
  lineHeight: 1.25,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const projectHeaderActionsStyle: CSSProperties = {
  alignItems: "center",
  display: "flex",
  flexShrink: 0,
  gap: 4,
  position: "relative",
};

const projectHeaderActionButtonStyle: CSSProperties = {
  position: "relative",
  boxShadow: "none",
  color: "var(--t2)",
  height: 30,
  justifyContent: "center",
  minWidth: 30,
  padding: 0,
};
