import type { WorkspaceID } from "./AppShell";

export const WORKSPACE_PATHS: Record<WorkspaceID, string> = {
  chats: "/teammates",
  projects: "/projects",
  tasks: "/tasks",
  connections: "/connections",
  overview: "/observability",
  usage: "/usage",
  settings: "/settings",
};

export type ProjectNavigationView = "overview" | "work" | "timeline" | "memory" | "skills";

export type ProjectNavigationState = {
  projectID: string | null;
  view: ProjectNavigationView;
  workItemID: string | null;
  roster?: true;
};

export type TaskNavigationState = {
  taskID: string | null;
  runID: string | null;
};

export type ChatNavigationState = {
  chatID: string | null;
  messageID: string | null;
};

export type ParsedNavigationURL = {
  workspace: WorkspaceID | null;
  project: ProjectNavigationState | null;
  task: TaskNavigationState | null;
  chat: ChatNavigationState | null;
  canonicalURL: string;
  isCanonical: boolean;
};

export type ProjectNavigationDestination = {
  projectID?: string | null;
  view?: ProjectNavigationView;
  workItemID?: string | null;
  roster?: true;
};

export type TaskNavigationDestination = {
  taskID?: string | null;
  runID?: string | null;
};

export type ChatNavigationDestination = {
  chatID?: string | null;
  messageID?: string | null;
};

export type NavigationURLInput = string | Pick<Location, "pathname" | "search" | "hash">;

export type NavigationClickEvent = {
  altKey: boolean;
  button: number;
  ctrlKey: boolean;
  defaultPrevented: boolean;
  metaKey: boolean;
  shiftKey: boolean;
};

const NAVIGATION_BASE_URL = "http://hecate.local";
const PROJECT_QUERY_KEYS = ["project", "view", "work", "roster"] as const;
const TASK_QUERY_KEYS = ["task", "run"] as const;
const CHAT_QUERY_KEYS = ["chat", "message"] as const;
const PROJECT_QUERY_VIEWS = new Set<ProjectNavigationView>([
  "work",
  "timeline",
  "memory",
  "skills",
]);
const WORKSPACE_BY_PATH = new Map<string, WorkspaceID>(
  Object.entries(WORKSPACE_PATHS).map(([workspace, path]) => [path, workspace as WorkspaceID]),
);
// Bookmarks and older clients can still link directly to a conversation.
WORKSPACE_BY_PATH.set("/chats", "chats");

export function parseNavigationURL(input: NavigationURLInput): ParsedNavigationURL {
  const current = toURL(input);
  const canonical = new URL(current.href);
  const workspace = workspaceFromPath(current.pathname);

  if (workspace === null) {
    return {
      workspace: null,
      project: null,
      task: null,
      chat: null,
      canonicalURL: relativeURL(canonical),
      isCanonical: true,
    };
  }

  canonical.pathname = WORKSPACE_PATHS[workspace];
  const taskID = workspace === "tasks" ? opaqueQueryValue(current.searchParams, "task") : null;
  const runID = taskID ? opaqueQueryValue(current.searchParams, "run") : null;
  const chatID = workspace === "chats" ? opaqueQueryValue(current.searchParams, "chat") : null;
  const messageID = chatID ? opaqueQueryValue(current.searchParams, "message") : null;

  if (workspace === "tasks") {
    const task = { taskID, runID } satisfies TaskNavigationState;
    clearWorkspaceQuery(canonical.searchParams);
    writeTaskQuery(canonical.searchParams, task);
    return parsedResult(current, canonical, workspace, null, task, null);
  }
  if (workspace === "chats") {
    const chat = { chatID, messageID } satisfies ChatNavigationState;
    clearWorkspaceQuery(canonical.searchParams);
    writeChatQuery(canonical.searchParams, chat);
    return parsedResult(current, canonical, workspace, null, null, chat);
  }
  if (workspace !== "projects") {
    clearWorkspaceQuery(canonical.searchParams);
    return parsedResult(current, canonical, workspace, null, null, null);
  }

  const projectID = opaqueQueryValue(current.searchParams, "project");
  const workItemID = projectID ? opaqueQueryValue(current.searchParams, "work") : null;
  const rawView = current.searchParams.get("view");
  const view = projectID ? (workItemID ? "work" : projectView(rawView)) : "overview";
  const project: ProjectNavigationState = { projectID, view, workItemID };
  if (projectID && view === "overview" && current.searchParams.get("roster") === "1") {
    project.roster = true;
  }

  clearWorkspaceQuery(canonical.searchParams);
  writeProjectQuery(canonical.searchParams, project);
  return parsedResult(current, canonical, workspace, project, null, null);
}

export function workspaceNavigationURL(input: NavigationURLInput, workspace: WorkspaceID): string {
  const destination = toURL(input);
  destination.pathname = WORKSPACE_PATHS[workspace];
  clearWorkspaceQuery(destination.searchParams);
  return relativeURL(destination);
}

export function projectNavigationURL(
  input: NavigationURLInput,
  destination: ProjectNavigationDestination = {},
): string {
  const url = toURL(input);
  const projectID = opaqueValue(destination.projectID);
  const workItemID = projectID ? opaqueValue(destination.workItemID) : null;
  const project: ProjectNavigationState = {
    projectID,
    view: projectID ? (workItemID ? "work" : (destination.view ?? "overview")) : "overview",
    workItemID,
    roster: destination.roster,
  };

  url.pathname = WORKSPACE_PATHS.projects;
  clearWorkspaceQuery(url.searchParams);
  writeProjectQuery(url.searchParams, project);
  return relativeURL(url);
}

export function taskNavigationURL(
  input: NavigationURLInput,
  destination: TaskNavigationDestination = {},
): string {
  const url = toURL(input);
  const task: TaskNavigationState = {
    taskID: opaqueValue(destination.taskID),
    runID: opaqueValue(destination.taskID) ? opaqueValue(destination.runID) : null,
  };
  url.pathname = WORKSPACE_PATHS.tasks;
  clearWorkspaceQuery(url.searchParams);
  writeTaskQuery(url.searchParams, task);
  return relativeURL(url);
}

export function chatNavigationURL(
  input: NavigationURLInput,
  destination: ChatNavigationDestination = {},
): string {
  const url = toURL(input);
  const chat: ChatNavigationState = {
    chatID: opaqueValue(destination.chatID),
    messageID: opaqueValue(destination.chatID) ? opaqueValue(destination.messageID) : null,
  };
  url.pathname = WORKSPACE_PATHS.chats;
  clearWorkspaceQuery(url.searchParams);
  writeChatQuery(url.searchParams, chat);
  return relativeURL(url);
}

export function navigationURLsEqual(left: NavigationURLInput, right: NavigationURLInput): boolean {
  return relativeURL(toURL(left)) === relativeURL(toURL(right));
}

export function isPlainNavigationClick(event: NavigationClickEvent): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  );
}

function parsedResult(
  current: URL,
  canonical: URL,
  workspace: WorkspaceID,
  project: ProjectNavigationState | null,
  task: TaskNavigationState | null,
  chat: ChatNavigationState | null,
): ParsedNavigationURL {
  const canonicalURL = relativeURL(canonical);
  return {
    workspace,
    project,
    task,
    chat,
    canonicalURL,
    isCanonical: canonicalURL === relativeURL(current),
  };
}

function workspaceFromPath(pathname: string): WorkspaceID | null {
  const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return WORKSPACE_BY_PATH.get(normalizedPath) ?? null;
}

function projectView(rawView: string | null): ProjectNavigationView {
  return rawView && PROJECT_QUERY_VIEWS.has(rawView as ProjectNavigationView)
    ? (rawView as ProjectNavigationView)
    : "overview";
}

function opaqueQueryValue(params: URLSearchParams, key: string): string | null {
  return opaqueValue(params.get(key));
}

function opaqueValue(value: string | null | undefined): string | null {
  return value === null || value === undefined || value === "" ? null : value;
}

function writeProjectQuery(params: URLSearchParams, project: ProjectNavigationState): void {
  writeOptionalQueryValue(params, "project", project.projectID);

  if (project.view === "overview") {
    params.delete("view");
  } else {
    params.set("view", project.view);
  }

  writeOptionalQueryValue(params, "work", project.workItemID);
  if (project.projectID && project.view === "overview" && project.roster) {
    params.set("roster", "1");
  }
}

function writeTaskQuery(params: URLSearchParams, task: TaskNavigationState): void {
  writeOptionalQueryValue(params, "task", task.taskID);
  writeOptionalQueryValue(params, "run", task.runID);
}

function writeChatQuery(params: URLSearchParams, chat: ChatNavigationState): void {
  writeOptionalQueryValue(params, "chat", chat.chatID);
  writeOptionalQueryValue(params, "message", chat.messageID);
}

function writeOptionalQueryValue(params: URLSearchParams, key: string, value: string | null): void {
  if (value === null) {
    params.delete(key);
  } else {
    params.set(key, value);
  }
}

function clearWorkspaceQuery(params: URLSearchParams): void {
  for (const key of [...PROJECT_QUERY_KEYS, ...TASK_QUERY_KEYS, ...CHAT_QUERY_KEYS]) {
    params.delete(key);
  }
}

function toURL(input: NavigationURLInput): URL {
  if (typeof input === "string") {
    return new URL(input, NAVIGATION_BASE_URL);
  }
  return new URL(`${input.pathname}${input.search}${input.hash}`, NAVIGATION_BASE_URL);
}

function relativeURL(url: URL): string {
  return `${url.pathname}${url.search}${url.hash}`;
}
