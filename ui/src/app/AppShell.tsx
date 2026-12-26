import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useChat, type ChatState } from "./state/chat";
import { useProvidersAndModels } from "./state/providersAndModels";
import { useProjects } from "./state/projects";
import { useRuntime } from "./state/runtime";
import { useSettings } from "./state/settings";
import { useChatTarget } from "./state/derived";
import { ApprovalInbox } from "./ApprovalInbox";
import type { ChatFocusRequest } from "../features/chats/ChatView";
import type { TaskFocusRequest } from "../features/tasks/TasksView";
import { useChatActions } from "./state/coordinators/chat";
import { useWiredSettingsActions } from "./state/coordinators/wired";
import { deriveSessionState } from "./runtimeConsoleDashboard";
import {
  isPlainNavigationClick,
  workspaceNavigationURL,
  type ChatNavigationDestination,
  type ChatNavigationState,
  type ProjectNavigationDestination,
  type ProjectNavigationState,
  type TaskNavigationDestination,
  type TaskNavigationState,
} from "./navigation";
import type { ChatUsageRecord, NewTeammateChat } from "../types/chat";
import type { TeammateReview } from "../types/approval-inbox";
import { TeammateChoices } from "../features/chats/ChatTeammatePicker";
import { projectDefaultWorkspace } from "../lib/project-workspace";
import { DesktopUpdateCenter } from "../features/shared/DesktopUpdateControl";
import { Icons } from "../features/shared/Icons";
import { Modal } from "../features/shared/Overlays";
import { usePersistedState } from "../lib/persistedState";
import { isMobileTauriRuntime, isTauriOnMacOS, MOBILE_INSTANCES_URL } from "../lib/tauri";

// Each workspace view is its own dynamic chunk so the initial
// page load only ships the shell + active workspace, not all six.
// Vite splits each `lazy(() => import(...))` into a separate
// chunk under `dist/assets/`. Runtime cost: a one-time fetch +
// parse the first time the operator visits a workspace; on
// localhost this is sub-100 ms and invisible. Build cost: each
// `<Suspense>` boundary needs a fallback (handled by
// `WorkspaceFallback` below). Test cost: tests that assert on
// workspace content must use `findBy*` (async) instead of
// `getBy*` (sync) to wait for the lazy chunk to resolve.
const SettingsView = lazy(() =>
  import("../features/settings/SettingsView").then((m) => ({ default: m.SettingsView })),
);
const UsageView = lazy(() =>
  import("../features/usage/UsageView").then((m) => ({ default: m.UsageView })),
);
const ObservabilityView = lazy(() =>
  import("../features/overview/ObservabilityView").then((m) => ({ default: m.ObservabilityView })),
);
const ChatView = lazy(() =>
  import("../features/chats/ChatView").then((m) => ({ default: m.ChatView })),
);
const ProvidersView = lazy(() =>
  import("../features/providers/ProvidersView").then((m) => ({ default: m.ProvidersView })),
);
const ProjectsView = lazy(() =>
  import("../features/projects/ProjectsView").then((m) => ({ default: m.ProjectsView })),
);
const TasksView = lazy(() =>
  import("../features/tasks/TasksView").then((m) => ({ default: m.TasksView })),
);

// Single source of truth for the workspace ID set. Exported as a
// readonly tuple so callers can iterate it (App.tsx's
// parseWorkspaceID guard) and the union type below stays derived —
// adding a workspace updates both surfaces in one place.
export const WORKSPACE_IDS = [
  "overview",
  "projects",
  "tasks",
  "chats",
  "connections",
  "usage",
  "settings",
] as const;
export type WorkspaceID = (typeof WORKSPACE_IDS)[number];

type WorkspaceDefinition = {
  id: WorkspaceID;
  label: string;
  icon: React.ReactNode;
};

type TraceFocusRequest = { requestID: string; nonce: number };
type ProjectChatRequest = {
  projectID: string;
  chatSessionID?: string;
  provider?: string;
  model?: string;
  title?: string;
  draft?: string;
};

type ShellProps = {
  activeWorkspace: WorkspaceID;
  chatNavigation?: ChatNavigationState | null;
  onChatNavigate?: (destination: ChatNavigationDestination, mode?: "push" | "replace") => void;
  onProjectNavigate?: (
    destination: ProjectNavigationDestination,
    mode?: "push" | "replace",
  ) => void;
  onSelectWorkspace: (workspace: WorkspaceID) => void;
  onTaskNavigate?: (destination: TaskNavigationDestination, mode?: "push" | "replace") => void;
  projectNavigation?: ProjectNavigationState | null;
  taskNavigation?: TaskNavigationState | null;
};

export function resolveTaskFocusRequest(
  taskNavigation: TaskNavigationState | null | undefined,
  fallback: TaskFocusRequest | null,
): TaskFocusRequest | null {
  if (taskNavigation === undefined) return fallback;
  if (!taskNavigation?.taskID) return null;
  if (
    fallback?.report &&
    fallback.taskID === taskNavigation.taskID &&
    fallback.runID === (taskNavigation.runID ?? undefined)
  )
    return fallback;
  return {
    taskID: taskNavigation.taskID,
    runID: taskNavigation.runID ?? undefined,
    nonce: 0,
  };
}

// Icon paths match the design handoff
const IC = {
  observe: [
    "M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z",
    "M15 12a3 3 0 11-6 0 3 3 0 016 0z",
  ],
  tasks:
    "M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4",
  projects: [
    "M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2V7z",
    "M8 12h8",
    "M8 16h5",
  ],
  connections: [
    "M9.75 7.5v3.75m4.5-3.75v3.75",
    "M7.5 11.25h9v2.25a4.5 4.5 0 01-9 0v-2.25z",
    "M12 18v3",
    "M9 21h6",
    "M8.25 3.75v3.75",
    "M15.75 3.75v3.75",
  ],
  // Settings — gear/cog. Distinct from any tab/inline icon so the
  // activity bar's configuration entry reads as configuration at a glance.
  settings: [
    "M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z",
    "M15 12a3 3 0 11-6 0 3 3 0 016 0z",
  ],
  usage: [
    "M6 3h12a1 1 0 011 1v17l-3-2-2 2-2-2-2 2-2-2-3 2V4a1 1 0 011-1z",
    "M8 7h8",
    "M8 11h8",
    "M8 15h5",
  ],
  more: "M5 12h.01M12 12h.01M19 12h.01",
};

function SvgIcon({ d, size = 18 }: { d: string | string[]; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0 }}
    >
      {Array.isArray(d) ? d.map((p, i) => <path key={i} d={p} />) : <path d={d} />}
    </svg>
  );
}

// Theme — follows the OS by default and persists only an explicit user
// override. The bootstrap script in index.html sets data-theme before
// paint; this hook keeps React state, DOM, localStorage, and live OS
// color-scheme changes in sync afterward.
type Theme = "dark" | "light";
type ThemePreference = Theme | "system";
const THEME_KEY = "hecate.theme";

const parseThemePreference = (raw: string): ThemePreference | null =>
  raw === "light" || raw === "dark" ? raw : null;

function preferredSystemTheme(): Theme {
  if (typeof window === "undefined" || !window.matchMedia) return "dark";
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function applyTheme(theme: Theme) {
  document.documentElement.setAttribute("data-theme", theme);
}

function useTheme(): [Theme, () => void] {
  // shouldRemove keeps the "system" sentinel out of storage —
  // its absence is what tells the next mount to use system pref.
  const [preference, setPreference] = usePersistedState<ThemePreference>(
    THEME_KEY,
    parseThemePreference,
    "system",
    { shouldRemove: (v) => v === "system" },
  );
  const [systemTheme, setSystemTheme] = useState<Theme>(preferredSystemTheme);
  const theme = preference === "system" ? systemTheme : preference;

  useEffect(() => {
    const query = window.matchMedia?.("(prefers-color-scheme: light)");
    if (!query) return;
    const update = () => setSystemTheme(query.matches ? "light" : "dark");
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  return [theme, () => setPreference(theme === "dark" ? "light" : "dark")];
}

// Sun / moon glyphs for the theme toggle. Match the stroke-only style
// of the activity-bar icons so the toggle reads as part of the rail.
const SunIcon = (
  <SvgIcon
    d={[
      "M12 3v2",
      "M12 19v2",
      "M4.22 4.22l1.42 1.42",
      "M18.36 18.36l1.42 1.42",
      "M3 12h2",
      "M19 12h2",
      "M4.22 19.78l1.42-1.42",
      "M18.36 5.64l1.42-1.42",
      "M12 8a4 4 0 100 8 4 4 0 000-8z",
    ]}
  />
);
const MoonIcon = <SvgIcon d="M21 12.79A9 9 0 1111.21 3a7 7 0 009.79 9.79z" />;

type WorkspaceLineupEntry = WorkspaceDefinition;
const WS: Record<WorkspaceID, WorkspaceLineupEntry> = {
  chats: { id: "chats", label: "Teammates", icon: <SvgIcon d={Icons.users} /> },
  projects: { id: "projects", label: "Projects", icon: <SvgIcon d={IC.projects} /> },
  connections: { id: "connections", label: "Connections", icon: <SvgIcon d={IC.connections} /> },
  tasks: { id: "tasks", label: "Tasks", icon: <SvgIcon d={IC.tasks} /> },
  overview: { id: "overview", label: "Observability", icon: <SvgIcon d={IC.observe} /> },
  usage: { id: "usage", label: "Usage", icon: <SvgIcon d={IC.usage} /> },
  settings: { id: "settings", label: "Settings", icon: <SvgIcon d={IC.settings} /> },
};

const MOBILE_PRIMARY_WORKSPACES = [WS.chats, WS.projects, WS.tasks];
const MOBILE_MORE_WORKSPACES = [WS.connections, WS.overview, WS.usage, WS.settings];
const BARE_WORKSPACES: WorkspaceID[] = ["chats", "projects", "tasks"];
const WORKSPACE_DISCARD_NAVIGATION_MESSAGE =
  "Wait for the workspace discard to finish before leaving Teammates or selecting another chat.";

export function getAvailableWorkspaces(): WorkspaceDefinition[] {
  return [WS.chats, WS.projects, WS.tasks, WS.connections, WS.overview, WS.usage, WS.settings];
}

function runtimeVersionLabel(version: string | undefined): string {
  const trimmed = version?.trim() ?? "";
  if (!trimmed) return "";
  if (trimmed === "dev") return "source build";
  return trimmed;
}

export function ConsoleShell({
  activeWorkspace,
  chatNavigation,
  onChatNavigate,
  onProjectNavigate,
  onSelectWorkspace,
  onTaskNavigate,
  projectNavigation,
  taskNavigation,
}: ShellProps) {
  const runtime = useRuntime();
  // No auth: render the full console immediately. The brief
  // first-load splash stays so the workspace doesn't flash with
  // stale state before /healthz returns.
  if (runtime.state.health === null && !runtime.state.error) {
    return <AuthLoadingShell />;
  }
  return (
    <AuthenticatedShell
      activeWorkspace={activeWorkspace}
      chatNavigation={chatNavigation}
      onChatNavigate={onChatNavigate}
      onProjectNavigate={onProjectNavigate}
      onSelectWorkspace={onSelectWorkspace}
      onTaskNavigate={onTaskNavigate}
      projectNavigation={projectNavigation}
      taskNavigation={taskNavigation}
    />
  );
}

// WorkspaceFallback fills the content area for the brief moment a
// lazily-loaded workspace chunk is being fetched. Uses the same
// muted style as AuthLoadingShell so a workspace switch reads as
// "still booting that surface" rather than as a separate loading
// state. On localhost the fallback is rarely visible — the chunk
// arrives in <50ms — but it prevents layout flash on slower links
// or the cold cache after a deploy.
function WorkspaceFallback() {
  return (
    <div className="workspace-fallback" role="status" aria-live="polite">
      <span className="workspace-fallback__label">Loading workspace…</span>
    </div>
  );
}

function AuthLoadingShell() {
  return (
    <div
      className="hecate-shell"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        style={{
          fontSize: 11,
          color: "var(--t3)",
          fontFamily: "var(--font-mono)",
          letterSpacing: "0.06em",
          textTransform: "uppercase",
        }}
      >
        Connecting…
      </div>
    </div>
  );
}

function AuthenticatedShell({
  activeWorkspace,
  chatNavigation,
  onChatNavigate,
  onProjectNavigate,
  onSelectWorkspace,
  onTaskNavigate,
  projectNavigation,
  taskNavigation,
}: ShellProps) {
  const runtime = useRuntime();
  const chat = useChat();
  const projects = useProjects();
  const providersAndModels = useProvidersAndModels();
  const settings = useSettings();
  const chatTarget = useChatTarget();
  const { actions: settingsActions } = useWiredSettingsActions();
  const chatActions = useChatActions({
    chatTarget,
    setNoticeMessage: settingsActions.setNoticeMessage,
  });
  const setNoticeMessageRef = useRef(settingsActions.setNoticeMessage);
  setNoticeMessageRef.current = settingsActions.setNoticeMessage;
  const selectChatSessionRef = useRef(chatActions.selectChatSession);
  selectChatSessionRef.current = chatActions.selectChatSession;
  const session = deriveSessionState(runtime.state.sessionInfo);
  const runtimeVersion = runtimeVersionLabel(runtime.state.health?.version);
  const workspaces = getAvailableWorkspaces();
  const [taskFocusRequest, setTaskFocusRequest] = useState<TaskFocusRequest | null>(null);
  const [chatFocusRequest, setChatFocusRequest] = useState<ChatFocusRequest | null>(null);
  const [traceFocusRequest, setTraceFocusRequest] = useState<TraceFocusRequest | null>(null);
  const [chatWorkspaceDiscardPending, setChatWorkspaceDiscardPending] = useState(false);
  const displayedWorkspace = chatWorkspaceDiscardPending ? "chats" : activeWorkspace;
  const [handoff, setHandoff] = useState<ProjectChatRequest | null>(null);
  useEffect(() => {
    if (
      handoff &&
      (displayedWorkspace !== "projects" || handoff.projectID !== projects.activeProjectID)
    ) {
      setHandoff(null);
    }
  }, [displayedWorkspace, handoff, projects.activeProjectID]);
  const routedChatSelectionRef = useRef<AbortController | null>(null);
  const taskChatNavigationGenerationRef = useRef(0);
  const taskChatSelectionAbortRef = useRef<AbortController | null>(null);
  const routedNavigationIdentityRef = useRef({
    workspace: activeWorkspace,
    chatNavigationPresent: chatNavigation !== undefined,
    chatID: chatNavigation?.chatID ?? null,
    messageID: chatNavigation?.messageID ?? null,
    taskNavigationPresent: taskNavigation !== undefined,
    taskID: taskNavigation?.taskID ?? null,
    runID: taskNavigation?.runID ?? null,
  });
  const [theme, toggleTheme] = useTheme();
  const isMobileRuntime = isMobileTauriRuntime();
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const mobileMoreTriggerRef = useRef<HTMLButtonElement>(null);
  const navigationWorkspaces = isMobileRuntime ? MOBILE_PRIMARY_WORKSPACES : workspaces;
  const mobileMoreIsActive = MOBILE_MORE_WORKSPACES.some(
    (workspace) => workspace.id === activeWorkspace,
  );
  const taskNavigationPresent = taskNavigation !== undefined;
  const routedTaskID = taskNavigation?.taskID ?? null;
  const routedRunID = taskNavigation?.runID ?? null;
  const routedTaskFocusRequest = useMemo(
    () =>
      resolveTaskFocusRequest(
        taskNavigationPresent ? { taskID: routedTaskID, runID: routedRunID } : undefined,
        taskFocusRequest,
      ),
    [routedRunID, routedTaskID, taskFocusRequest, taskNavigationPresent],
  );

  const invalidateTaskChatNavigation = useCallback(() => {
    taskChatNavigationGenerationRef.current += 1;
    taskChatSelectionAbortRef.current?.abort();
    taskChatSelectionAbortRef.current = null;
  }, []);

  useEffect(() => {
    if (!chatWorkspaceDiscardPending) return;
    const preventUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", preventUnload);
    return () => window.removeEventListener("beforeunload", preventUnload);
  }, [chatWorkspaceDiscardPending]);

  useEffect(() => {
    if (!chatWorkspaceDiscardPending || activeWorkspace === "chats") return;
    setNoticeMessageRef.current("error", WORKSPACE_DISCARD_NAVIGATION_MESSAGE);
    onSelectWorkspace("chats");
  }, [activeWorkspace, chatWorkspaceDiscardPending, onSelectWorkspace]);

  useEffect(() => {
    const nextIdentity = {
      workspace: activeWorkspace,
      chatNavigationPresent: chatNavigation !== undefined,
      chatID: chatNavigation?.chatID ?? null,
      messageID: chatNavigation?.messageID ?? null,
      taskNavigationPresent: taskNavigation !== undefined,
      taskID: taskNavigation?.taskID ?? null,
      runID: taskNavigation?.runID ?? null,
    };
    const previousIdentity = routedNavigationIdentityRef.current;
    routedNavigationIdentityRef.current = nextIdentity;
    if (
      previousIdentity.workspace === nextIdentity.workspace &&
      previousIdentity.chatNavigationPresent === nextIdentity.chatNavigationPresent &&
      previousIdentity.chatID === nextIdentity.chatID &&
      previousIdentity.messageID === nextIdentity.messageID &&
      previousIdentity.taskNavigationPresent === nextIdentity.taskNavigationPresent &&
      previousIdentity.taskID === nextIdentity.taskID &&
      previousIdentity.runID === nextIdentity.runID
    ) {
      return;
    }
    invalidateTaskChatNavigation();
  }, [
    activeWorkspace,
    chatNavigation?.chatID,
    chatNavigation?.messageID,
    chatNavigation !== undefined,
    invalidateTaskChatNavigation,
    taskNavigation?.runID,
    taskNavigation?.taskID,
    taskNavigation !== undefined,
  ]);

  useEffect(() => {
    setChatFocusRequest((current) => {
      if (!current) return current;
      if (activeWorkspace !== "chats") return null;
      if (
        chatNavigation !== undefined &&
        (chatNavigation?.chatID !== current.chatID ||
          (chatNavigation?.messageID ?? "") !== current.messageID)
      ) {
        return null;
      }
      return current;
    });
  }, [
    activeWorkspace,
    chatNavigation?.chatID,
    chatNavigation?.messageID,
    chatNavigation !== undefined,
  ]);

  useEffect(() => {
    setTaskFocusRequest((current) => {
      if (!current) return current;
      if (activeWorkspace !== "tasks") return null;
      if (
        taskNavigation !== undefined &&
        (taskNavigation?.taskID !== current.taskID ||
          (current.runID && taskNavigation?.runID !== current.runID))
      ) {
        return null;
      }
      return current;
    });
  }, [
    activeWorkspace,
    taskNavigation?.runID,
    taskNavigation?.taskID,
    taskNavigation !== undefined,
  ]);

  const handleWorkspaceSelection = useCallback(
    (workspace: WorkspaceID, project?: ProjectNavigationDestination) => {
      if (chatWorkspaceDiscardPending && workspace !== "chats") {
        settingsActions.setNoticeMessage("error", WORKSPACE_DISCARD_NAVIGATION_MESSAGE);
        return;
      }
      setMobileMoreOpen(false);
      routedChatSelectionRef.current = null;
      invalidateTaskChatNavigation();
      if (workspace === "projects" && project && onProjectNavigate) {
        onProjectNavigate(project);
        return;
      }
      onSelectWorkspace(workspace);
    },
    [
      chatWorkspaceDiscardPending,
      invalidateTaskChatNavigation,
      onProjectNavigate,
      onSelectWorkspace,
      settingsActions,
    ],
  );

  useEffect(() => {
    const chatID = chatNavigation?.chatID;
    const currentSessionID = chat.actions.currentActiveChatSessionID();
    if (
      chatWorkspaceDiscardPending &&
      chatNavigation !== undefined &&
      currentSessionID &&
      chatID !== currentSessionID
    ) {
      routedChatSelectionRef.current = null;
      setNoticeMessageRef.current("error", WORKSPACE_DISCARD_NAVIGATION_MESSAGE);
      onChatNavigate?.({ chatID: currentSessionID, messageID: null }, "replace");
      return;
    }
    if (
      activeWorkspace !== "chats" ||
      !chatID ||
      (currentSessionID === chatID && chat.state.activeChatSession?.id === chatID)
    ) {
      routedChatSelectionRef.current = null;
      return;
    }
    // A restarted effect can select the same conversation. Only the latest
    // request owns URL recovery, even when both requests have the same ID.
    const controller = new AbortController();
    routedChatSelectionRef.current = controller;
    void selectChatSessionRef.current(chatID, { signal: controller.signal }).then((selected) => {
      if (controller.signal.aborted || routedChatSelectionRef.current !== controller) return;
      routedChatSelectionRef.current = null;
      if (selected) return;
      onChatNavigate?.(
        { chatID: chat.state.activeChatSession?.id ?? null, messageID: null },
        "replace",
      );
    });
    return () => controller.abort();
  }, [
    activeWorkspace,
    chatNavigation?.chatID,
    chatNavigation !== undefined,
    chatWorkspaceDiscardPending,
    onChatNavigate,
  ]);

  function openTaskFromChat(taskID: string, runID?: string, report?: TaskFocusRequest["report"]) {
    if (report && report.projectID !== projects.activeProjectID) {
      const reason = chat.actions.chatOwnershipMutationBlockReason();
      if (reason) {
        settingsActions.setNoticeMessage("error", reason);
        return;
      }
    }
    invalidateTaskChatNavigation();
    setTaskFocusRequest({ taskID, runID, nonce: Date.now(), report });
    if (onTaskNavigate) {
      onTaskNavigate({ taskID, runID });
    } else {
      onSelectWorkspace("tasks");
    }
  }

  function openTeammateReview(entry: TeammateReview) {
    openTaskFromChat(entry.task_id, entry.run_id, {
      kind: "review",
      projectID: entry.project_id,
      teammateID: entry.teammate_id,
      sourceTaskID: entry.source_task_id,
      sourceRunID: entry.source_run_id,
    });
  }

  function openTaskFromProject(taskID: string, runID?: string) {
    invalidateTaskChatNavigation();
    setTaskFocusRequest({ taskID, runID, nonce: Date.now() });
    if (onTaskNavigate) {
      onTaskNavigate({ taskID, runID });
    } else {
      onSelectWorkspace("tasks");
    }
  }

  function projectChatOwnershipBlockReason(): string {
    if (chat.actions.hasPendingChatAttachments()) {
      return "Remove attached files before opening a chat from Projects.";
    }
    if (chat.actions.hasChatAttachmentTurn()) {
      return "Wait for the attachment response before opening a chat from Projects.";
    }
    if (chat.actions.isChatOwnershipMutationInFlight()) {
      return chat.actions.chatOwnershipMutationBlockReason();
    }
    return "";
  }

  async function openChatFromProject(
    request: ProjectChatRequest,
    recipient?: NewTeammateChat,
    reportDraft?: string,
  ) {
    invalidateTaskChatNavigation();
    const ownershipBlockReason = projectChatOwnershipBlockReason();
    if (ownershipBlockReason) {
      settingsActions.setNoticeMessage("error", ownershipBlockReason);
      return;
    }
    if (request.chatSessionID) {
      const selected = await (request.draft === undefined
        ? chatActions.selectChatSession(request.chatSessionID)
        : chatActions.selectChatSession(request.chatSessionID, { draft: request.draft }));
      if (!selected) return;
      const lateOwnershipBlockReason = projectChatOwnershipBlockReason();
      if (lateOwnershipBlockReason) {
        settingsActions.setNoticeMessage("error", lateOwnershipBlockReason);
        return;
      }
      if (request.projectID) {
        void projects.actions.selectProject(request.projectID);
      }
      if (onChatNavigate) {
        onChatNavigate({ chatID: request.chatSessionID, messageID: null });
      } else {
        onSelectWorkspace("chats");
      }
      return;
    }
    if (
      chat.state.chatCreating ||
      chat.actions.isChatCreationActive() ||
      chat.actions.isChatSessionCreateInFlight()
    ) {
      settingsActions.setNoticeMessage(
        "error",
        "A chat is already starting. Wait for it to finish before opening another.",
      );
      onSelectWorkspace("chats");
      return;
    }
    if (
      !request.projectID ||
      request.projectID !== projects.activeProjectID ||
      !projects.activeProject
    ) {
      settingsActions.setNoticeMessage(
        "error",
        "Select the original project before opening a teammate conversation.",
      );
      return;
    }
    if (!recipient) {
      setHandoff(request);
      return;
    }
    // Apply the route only from the confirmed session. A rejected handoff
    // must not change the provider or model of the current draft.
    void chatActions.createChatSession({
      ...recipient,
      agentID: "hecate",
      projectID: request.projectID,
      title: request.title,
      ...(reportDraft
        ? { reportDraft }
        : {
            provider: request.provider,
            model: request.model,
            draft: request.draft,
            reuseEmptyDraft: Boolean(request.draft),
          }),
    });
    onSelectWorkspace("chats");
  }

  async function openChatFromTask(sessionID: string, messageID?: string) {
    chatActions.setChatTarget("agent");
    return openExistingChat(sessionID, messageID);
  }

  async function openExistingChat(
    sessionID: string,
    messageID?: string,
    goal?: ChatFocusRequest["goal"],
  ) {
    const navigationGeneration = ++taskChatNavigationGenerationRef.current;
    setChatFocusRequest({ chatID: sessionID, messageID: messageID ?? "", goal, nonce: Date.now() });
    if (onChatNavigate) {
      onChatNavigate({ chatID: sessionID, messageID: messageID || null });
      return;
    }
    const controller = new AbortController();
    taskChatSelectionAbortRef.current = controller;
    const selected = await chatActions.selectChatSession(sessionID, { signal: controller.signal });
    if (taskChatSelectionAbortRef.current === controller) {
      taskChatSelectionAbortRef.current = null;
    }
    if (!selected || taskChatNavigationGenerationRef.current !== navigationGeneration) return;
    onSelectWorkspace("chats");
  }

  const handleChatFocusRequestHandled = useCallback((nonce: number) => {
    setChatFocusRequest((current) => (current?.nonce === nonce ? null : current));
  }, []);

  const handleTaskFocusRequestHandled = useCallback((nonce: number) => {
    // Keep the exact report target until navigation changes. Turning this
    // into an ordinary bookmark on focus would trigger a second, looser read.
    setTaskFocusRequest((current) =>
      current?.nonce === nonce && !current.report ? null : current,
    );
  }, []);

  function openTraceFromChat(requestID: string) {
    invalidateTaskChatNavigation();
    setTraceFocusRequest({ requestID, nonce: Date.now() });
    onSelectWorkspace("overview");
  }

  const handleChatSelectionIntent = useCallback(() => {
    routedChatSelectionRef.current = null;
    invalidateTaskChatNavigation();
  }, [invalidateTaskChatNavigation]);

  const handleChatSelection = useCallback(
    (sessionID: string, mode?: "push" | "replace") => {
      invalidateTaskChatNavigation();
      const destination = { chatID: sessionID, messageID: null };
      if (mode) onChatNavigate?.(destination, mode);
      else onChatNavigate?.(destination);
    },
    [invalidateTaskChatNavigation, onChatNavigate],
  );
  const handleMissingChatMessage = useCallback(
    (sessionID: string, messageID: string) => {
      if (chatNavigation?.chatID === sessionID && chatNavigation.messageID === messageID) {
        onChatNavigate?.({ chatID: sessionID, messageID: null }, "replace");
      }
    },
    [chatNavigation?.chatID, chatNavigation?.messageID, onChatNavigate],
  );
  const handleTaskSelection = useCallback(
    (taskID: string | null, runID: string | null, mode?: "push" | "replace") => {
      if (mode !== "replace") invalidateTaskChatNavigation();
      onTaskNavigate?.({ taskID, runID }, mode);
    },
    [invalidateTaskChatNavigation, onTaskNavigate],
  );

  const isBare = BARE_WORKSPACES.includes(displayedWorkspace);
  const agentWorkspace =
    chat.state.activeChatSession?.workspace ||
    (chat.state.activeChatSession?.teammate ? "" : chat.state.agentWorkspace);
  const agentWorkspaceBranch =
    chat.state.activeChatSession?.workspace_branch ||
    (chat.state.activeChatSession?.teammate ? "" : chat.state.agentWorkspaceBranch);
  const agentUsage = latestAgentUsage(chat.state.activeChatSession);
  const agentUsageLabel = formatAgentUsagePill(agentUsage);

  // Only macOS gets the overlay-titlebar surface. titleBarStyle:
  // "Overlay" is a macOS-only Tauri config; on Linux/Windows the OS
  // draws its own decorations above the webview, so stacking a custom
  // 28-px strip below them would be redundant chrome. The titlebar stays a
  // drag surface on macOS; one desktop update center lives in the existing
  // status bar on every host so the main workspace never shifts for updates.
  const hasOverlayTitlebar = isTauriOnMacOS();

  return (
    <div className="hecate-shell">
      {/* Overlay-titlebar surface. It intentionally has no controls: a clean
          `deep` drag surface is more native on macOS and cannot interfere
          with the portal-mounted update dialog. */}
      {hasOverlayTitlebar && <div className="hecate-titlebar" data-tauri-drag-region="deep" />}
      <div className="hecate-workarea">
        {/* Activity bar */}
        <nav
          className="hecate-activitybar"
          aria-label="Workspace navigation"
          data-mobile-runtime={isMobileRuntime ? "true" : undefined}
        >
          {navigationWorkspaces.map((ws) => {
            const navigationBlocked = chatWorkspaceDiscardPending && ws.id !== "chats";
            return (
              <a
                key={ws.id}
                aria-label={ws.label}
                aria-current={displayedWorkspace === ws.id ? "page" : undefined}
                aria-disabled={navigationBlocked || undefined}
                className={`hecate-activitybtn${displayedWorkspace === ws.id ? " hecate-activitybtn--active" : ""}`}
                href={
                  navigationBlocked ? undefined : workspaceNavigationURL(window.location, ws.id)
                }
                role={navigationBlocked ? "link" : undefined}
                onClick={(event) => {
                  if (navigationBlocked) {
                    event.preventDefault();
                    settingsActions.setNoticeMessage("error", WORKSPACE_DISCARD_NAVIGATION_MESSAGE);
                    return;
                  }
                  if (!isPlainNavigationClick(event)) return;
                  event.preventDefault();
                  handleWorkspaceSelection(ws.id);
                }}
                title={navigationBlocked ? "Wait for workspace discard to finish" : ws.label}
              >
                {ws.icon}
                <span className="hecate-activitybtn__label">{ws.label}</span>
              </a>
            );
          })}
          {isMobileRuntime ? (
            <button
              ref={mobileMoreTriggerRef}
              aria-controls="mobile-more-navigation-dialog"
              aria-current={mobileMoreIsActive ? "page" : undefined}
              aria-expanded={mobileMoreOpen}
              aria-haspopup="dialog"
              aria-label="More"
              className={`hecate-activitybtn${
                mobileMoreIsActive ? " hecate-activitybtn--active" : ""
              }`}
              disabled={chatWorkspaceDiscardPending}
              onClick={() => setMobileMoreOpen(true)}
              title={chatWorkspaceDiscardPending ? "Wait for workspace discard to finish" : "More"}
              type="button"
            >
              <SvgIcon d={IC.more} />
              <span className="hecate-activitybtn__label">More</span>
            </button>
          ) : (
            <>
              {/* Pin theme toggle to the bottom of the rail. The flex spacer
                  keeps it visually separated from workspace icons regardless
                  of how many workspaces are registered. */}
              <span style={{ flex: 1 }} />
              <button
                aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
                className="hecate-activitybtn"
                onClick={toggleTheme}
                title={`Theme: ${theme}`}
                type="button"
              >
                {theme === "dark" ? SunIcon : MoonIcon}
              </button>
            </>
          )}
        </nav>

        {/* Main content */}
        <main className="hecate-content">
          {runtime.state.error && (
            <div className="page-banner page-banner--error">{runtime.state.error}</div>
          )}
          {chatWorkspaceDiscardPending && (
            <div aria-live="polite" className="page-banner page-banner--pending" role="status">
              Discarding workspace changes… Navigation and new workspace work are paused until
              Hecate confirms the result.
            </div>
          )}
          <div className={`console-content${isBare ? " console-content--bare" : ""}`}>
            <Suspense fallback={<WorkspaceFallback />}>
              {displayedWorkspace === "overview" && (
                <ObservabilityView
                  onNavigate={handleWorkspaceSelection}
                  focusRequest={traceFocusRequest}
                />
              )}
              {displayedWorkspace === "chats" && (
                <ChatView
                  focusMessageID={chatNavigation?.messageID}
                  focusRequest={chatFocusRequest}
                  onNavigate={handleWorkspaceSelection}
                  onFocusRequestHandled={handleChatFocusRequestHandled}
                  onMessageFocusUnavailable={handleMissingChatMessage}
                  onOpenTask={openTaskFromChat}
                  onOpenTrace={openTraceFromChat}
                  onSelectChat={handleChatSelection}
                  onSelectChatIntent={handleChatSelectionIntent}
                  workspaceDiscardPending={chatWorkspaceDiscardPending}
                  onWorkspaceDiscardPendingChange={setChatWorkspaceDiscardPending}
                />
              )}
              {displayedWorkspace === "tasks" && (
                <TasksView
                  focusRequest={routedTaskFocusRequest}
                  focusIntent={taskFocusRequest}
                  onOpenReview={openTeammateReview}
                  onFocusRequestHandled={handleTaskFocusRequestHandled}
                  onOpenChat={openChatFromTask}
                  onOpenReportDraft={(projectID, recipient, draft) =>
                    void openChatFromProject(
                      { projectID, title: "Report follow-up" },
                      recipient,
                      draft,
                    )
                  }
                  onOpenTrace={openTraceFromChat}
                  onSelectionChange={handleTaskSelection}
                />
              )}
              {displayedWorkspace === "projects" && (
                <ProjectsView
                  navigation={projectNavigation}
                  onOpenChat={openChatFromProject}
                  onOpenConnections={() => handleWorkspaceSelection("connections")}
                  onOpenTask={openTaskFromProject}
                  onNavigate={onProjectNavigate}
                />
              )}
              {displayedWorkspace === "connections" && <ProvidersView />}
              {displayedWorkspace === "usage" && <UsageView />}
              {displayedWorkspace === "settings" && <SettingsView />}
            </Suspense>
          </div>
        </main>
      </div>

      {handoff &&
        displayedWorkspace === "projects" &&
        handoff.projectID === projects.activeProjectID &&
        projects.activeProject && (
          <Modal
            title="Choose a project teammate"
            footer={
              <button className="btn btn-ghost" type="button" onClick={() => setHandoff(null)}>
                Cancel
              </button>
            }
            onClose={() => setHandoff(null)}
            width={460}
          >
            <p>
              Open {handoff.title || "a conversation"} in {projects.activeProject.name}. Nothing is
              sent until you review the draft and send it.
            </p>
            <TeammateChoices
              key={handoff.projectID}
              projectID={handoff.projectID}
              workspace={projectDefaultWorkspace(projects.activeProject)}
              disabled={chat.state.chatCreating}
              onPick={(selection) => {
                setHandoff(null);
                void openChatFromProject(handoff, selection);
              }}
            />
          </Modal>
        )}
      {isMobileRuntime && mobileMoreOpen && (
        <Modal
          id="mobile-more-navigation-dialog"
          title="More"
          ariaLabel="More Hecate screens"
          footer={
            <button className="btn btn-ghost mobile-more-theme" onClick={toggleTheme} type="button">
              {theme === "dark" ? SunIcon : MoonIcon}
              <span>Switch to {theme === "dark" ? "Light" : "Dark"} Theme</span>
            </button>
          }
          onClose={() => setMobileMoreOpen(false)}
          returnFocusRef={mobileMoreTriggerRef}
          width={420}
        >
          <nav className="mobile-more-navigation" aria-label="More workspaces">
            {MOBILE_MORE_WORKSPACES.map((workspace) => {
              const navigationBlocked = chatWorkspaceDiscardPending;
              return (
                <a
                  key={workspace.id}
                  aria-current={activeWorkspace === workspace.id ? "page" : undefined}
                  aria-disabled={navigationBlocked || undefined}
                  className="mobile-more-navigation__link"
                  href={
                    navigationBlocked
                      ? undefined
                      : workspaceNavigationURL(window.location, workspace.id)
                  }
                  role={navigationBlocked ? "link" : undefined}
                  onClick={(event) => {
                    if (navigationBlocked) {
                      event.preventDefault();
                      settingsActions.setNoticeMessage(
                        "error",
                        WORKSPACE_DISCARD_NAVIGATION_MESSAGE,
                      );
                      return;
                    }
                    if (!isPlainNavigationClick(event)) return;
                    event.preventDefault();
                    handleWorkspaceSelection(workspace.id);
                  }}
                >
                  {workspace.icon}
                  <span>{workspace.label}</span>
                </a>
              );
            })}
          </nav>
        </Modal>
      )}

      {/* Status bar */}
      <div className="hecate-statusbar" data-mobile-runtime={isMobileRuntime ? "true" : undefined}>
        {isMobileRuntime && (
          <a
            aria-label="Switch Hecate instance"
            aria-disabled={chatWorkspaceDiscardPending || undefined}
            className="hecate-statusbar__instances"
            href={chatWorkspaceDiscardPending ? undefined : MOBILE_INSTANCES_URL}
            role={chatWorkspaceDiscardPending ? "link" : undefined}
            onClick={(event) => {
              if (!chatWorkspaceDiscardPending) return;
              event.preventDefault();
              settingsActions.setNoticeMessage("error", WORKSPACE_DISCARD_NAVIGATION_MESSAGE);
            }}
          >
            <span aria-hidden="true">‹</span>
            Instances
          </a>
        )}
        <span className="hecate-statusbar__brand">hecate</span>
        <ApprovalInbox
          reviewTurn={chat.state.activeChatSession?.goal_reviews?.at(-1)?.turn_id}
          disabled={chatWorkspaceDiscardPending}
          projectName={(id) =>
            projects.state.projects.find((project) => project.id === id)?.name || id
          }
          agentName={(id) =>
            providersAndModels.state.agentAdapters.find((agent) => agent.id === id)?.name || id
          }
          onReview={(entry) => {
            if (entry.source === "teammate_review") return openTeammateReview(entry);
            if (entry.source === "review_source")
              return openTaskFromChat(entry.task_id, entry.run_id, {
                kind: "original",
                projectID: entry.project_id,
              });
            if (entry.source === "responsibility" && entry.status === "completed") {
              openTaskFromChat(entry.task_id, entry.run_id, {
                occurrenceID: entry.occurrence_id,
                projectID: entry.project_id,
                teammateID: entry.teammate_id,
              });
              return;
            }
            if (entry.source === "task" || entry.source === "responsibility") {
              openTaskFromChat(entry.task_id, entry.run_id);
              return;
            }
            const goal =
              entry.source === "goal" ? { id: entry.goal_id, turnID: entry.turn_id } : undefined;
            if (
              activeWorkspace === "chats" &&
              chat.actions.currentActiveChatSessionID() === entry.session_id &&
              chat.state.activeChatSession?.id === entry.session_id &&
              chatNavigation?.chatID === entry.session_id
            ) {
              if (goal)
                setChatFocusRequest({
                  chatID: entry.session_id,
                  messageID: "",
                  goal,
                  nonce: Date.now(),
                });
              return;
            }
            if (
              chat.actions.hasPendingChatAttachments() ||
              chat.actions.hasChatAttachmentTurn() ||
              chat.actions.isChatOwnershipMutationInFlight()
            ) {
              settingsActions.setNoticeMessage(
                "error",
                "Finish the current chat action or remove unsent files before switching chats.",
              );
              return;
            }
            void openExistingChat(entry.session_id, undefined, goal);
          }}
        />
        {runtimeVersion && (
          <>
            <span className="hecate-statusbar__sep hecate-statusbar__sep--runtime">|</span>
            <span className="hecate-statusbar__runtime" style={{ fontFamily: "var(--font-mono)" }}>
              {runtimeVersion}
            </span>
          </>
        )}
        <span className="hecate-statusbar__sep hecate-statusbar__sep--session">|</span>
        <span
          aria-label={session.title}
          className="hecate-statusbar__session"
          title={session.title}
        >
          {session.label}
        </span>
        <span className="hecate-statusbar__sep hecate-statusbar__sep--providers">|</span>
        {/* "configured" = providers in the CP store (operator-added).
            "models" is intersected with the configured set so the count
            reflects models the operator can actually route to from the
            chat picker — env-only models would inflate the number
            without being selectable. Tenant sessions (no settingsConfig)
            see the unfiltered model list since the runtime is their
            only source of truth. */}
        {(() => {
          const configured = settings.state.config?.providers ?? null;
          const configuredCount = configured?.length ?? 0;
          const modelCount = configured
            ? providersAndModels.state.models.filter((m) => {
                const p = m.metadata?.provider;
                return typeof p === "string" && configured.some((c) => c.id === p);
              }).length
            : providersAndModels.state.models.length;
          return (
            <>
              <span className="hecate-statusbar__providers">{configuredCount} configured</span>
              <span className="hecate-statusbar__sep hecate-statusbar__sep--models">|</span>
              <span className="hecate-statusbar__models">{modelCount} models</span>
            </>
          );
        })()}
        {displayedWorkspace === "chats" && agentWorkspace && (
          <>
            <span className="hecate-statusbar__sep hecate-statusbar__sep--workspace">|</span>
            <span className="hecate-statusbar__path" title={agentWorkspace}>
              {agentWorkspace}
            </span>
            {agentWorkspaceBranch && (
              <>
                <span className="hecate-statusbar__sep hecate-statusbar__sep--branch">|</span>
                <span
                  className="hecate-statusbar__branch"
                  title={`git branch: ${agentWorkspaceBranch}`}
                >
                  git:{agentWorkspaceBranch}
                </span>
              </>
            )}
            {agentUsageLabel && (
              <>
                <span className="hecate-statusbar__sep hecate-statusbar__sep--usage">|</span>
                <span
                  className="hecate-statusbar__usage"
                  title={formatAgentUsageTitle(agentUsage!)}
                >
                  {agentUsageLabel}
                </span>
              </>
            )}
          </>
        )}
        <DesktopUpdateCenter />
      </div>

      {/* Toast notifications */}
      {!runtime.state.error && settings.state.notice && (
        <div className={`toast toast--${settings.state.notice.kind}`} role="alert">
          <span>{settings.state.notice.message}</span>
          <button className="toast__dismiss" onClick={settings.actions.dismissNotice} type="button">
            ✕
          </button>
        </div>
      )}
    </div>
  );
}

function latestAgentUsage(
  activeChatSession: ChatState["activeChatSession"],
): ChatUsageRecord | undefined {
  const messages = activeChatSession?.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const usage = messages[i].usage;
    if (usage && hasAgentUsage(usage)) return usage;
  }
  return undefined;
}

function hasAgentUsage(usage?: ChatUsageRecord): usage is ChatUsageRecord {
  return Boolean(
    usage &&
    (usage.context_size ||
      usage.context_used ||
      usage.reported_cost_amount ||
      usage.reported_cost_currency),
  );
}

function formatAgentUsagePill(usage?: ChatUsageRecord): string {
  if (!hasAgentUsage(usage)) return "";
  const size = usage.context_size ?? 0;
  const used = usage.context_used ?? 0;
  if (size > 0) {
    const remaining = Math.max(size - used, 0);
    const pct = Math.max(0, Math.min(100, Math.round((remaining / size) * 100)));
    return `context ${pct}% left`;
  }
  if (usage.reported_cost_amount) {
    return `reported cost ${formatReportedCost(usage)}`;
  }
  return "";
}

function formatAgentUsageTitle(usage?: ChatUsageRecord): string {
  if (!hasAgentUsage(usage)) return "";
  const parts: string[] = [];
  const size = usage.context_size ?? 0;
  const used = usage.context_used ?? 0;
  if (size > 0) {
    const remaining = Math.max(size - used, 0);
    parts.push(
      `Context: ${formatNumber(used)} used / ${formatNumber(size)} total · ${formatNumber(remaining)} remaining`,
    );
  }
  if (usage.reported_cost_amount) {
    parts.push(`Reported cost: ${formatReportedCost(usage)}`);
  }
  return parts.join(" · ");
}

function formatReportedCost(usage: ChatUsageRecord): string {
  const currency = (usage.reported_cost_currency || "").trim().toUpperCase();
  return currency ? `${usage.reported_cost_amount} ${currency}` : usage.reported_cost_amount || "";
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value);
}
