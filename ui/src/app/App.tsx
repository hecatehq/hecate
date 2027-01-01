import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { ConsoleShell, getAvailableWorkspaces, WORKSPACE_IDS, type WorkspaceID } from "./AppShell";
import {
  chatNavigationURL,
  navigationURLsEqual,
  parseNavigationURL,
  projectNavigationURL,
  taskNavigationURL,
  workspaceNavigationURL,
  type ProjectNavigationDestination,
  type ChatNavigationDestination,
  type TaskNavigationDestination,
} from "./navigation";
import { ApprovalsProvider } from "./state/approvals";
import { ChatProvider } from "./state/chat";
import { ProvidersAndModelsProvider } from "./state/providersAndModels";
import { ProjectsProvider } from "./state/projects";
import { RetentionProvider } from "./state/retention";
import { RootEffects } from "./state/rootEffects";
import { RuntimeProvider } from "./state/runtime";
import { SettingsProvider } from "./state/settings";
import { UsageProvider } from "./state/usage";
import { usePersistedState } from "../lib/persistedState";
import { desktopHost, isMobileTauriRuntime, isTauriRuntime } from "../lib/tauri";

const WORKSPACE_STORAGE_KEY = "hecate.workspace";

// Derive the validity guard from the single AppShell tuple so a new
// workspace doesn't silently fail the parse here.
const VALID_WORKSPACE_IDS = new Set<WorkspaceID>(WORKSPACE_IDS);
const parseWorkspaceID = (raw: string): WorkspaceID | null =>
  VALID_WORKSPACE_IDS.has(raw as WorkspaceID) ? (raw as WorkspaceID) : null;

type NavigationState = {
  url: string;
  revision: number;
};

export function advanceNavigationState(current: NavigationState, url: string): NavigationState {
  return { url, revision: current.revision + 1 };
}

export function navigationStateUpdateMode(
  currentURL: string,
  nextURL: string,
  preferredWorkspace: WorkspaceID,
): "urgent" | "transition" {
  const currentWorkspace = parseNavigationURL(currentURL).workspace ?? preferredWorkspace;
  const nextWorkspace = parseNavigationURL(nextURL).workspace ?? preferredWorkspace;
  return currentWorkspace === nextWorkspace ? "urgent" : "transition";
}

export function resolveRequestedWorkspace(
  explicitWorkspace: WorkspaceID | null,
  preferredWorkspace: WorkspaceID,
  mobileRuntime: boolean,
): WorkspaceID {
  return explicitWorkspace ?? (mobileRuntime ? "chats" : preferredWorkspace);
}

// Slice providers wrap RootEffects + AppConsole directly. The
// retired useRuntimeConsole facade is gone: views read slice state
// through useRuntime / useChat / etc. and dispatch coordinator
// actions through useChatActions / useWiredProviderActions / …
// RootEffects owns the cross-slice effects (dashboard load, notice
// auto-dismiss, queued-message drain) that previously lived in the
// facade's hook body.
export default function App() {
  return (
    <RuntimeProvider>
      <UsageProvider>
        <ProvidersAndModelsProvider>
          <ProjectsProvider>
            <ChatProvider>
              <RetentionProvider>
                <ApprovalsProvider>
                  <SettingsProvider>
                    <RootEffects />
                    <AppConsole />
                  </SettingsProvider>
                </ApprovalsProvider>
              </RetentionProvider>
            </ChatProvider>
          </ProjectsProvider>
        </ProvidersAndModelsProvider>
      </UsageProvider>
    </RuntimeProvider>
  );
}

function AppConsole() {
  const [preferredWorkspace, setPreferredWorkspace] = usePersistedState<WorkspaceID>(
    WORKSPACE_STORAGE_KEY,
    parseWorkspaceID,
    "chats",
  );
  const preferredWorkspaceRef = useRef(preferredWorkspace);
  preferredWorkspaceRef.current = preferredWorkspace;
  const [navigationState, setNavigationState] = useState<NavigationState>(() => ({
    url: readBrowserNavigationURL(),
    revision: 0,
  }));
  const navigationURL = navigationState.url;
  const navigationURLRef = useRef(navigationURL);
  const parsedNavigation = useMemo(() => parseNavigationURL(navigationURL), [navigationURL]);

  const workspaces = getAvailableWorkspaces();
  const mobileRuntime = isMobileTauriRuntime();
  const requestedWorkspace = resolveRequestedWorkspace(
    parsedNavigation.workspace,
    preferredWorkspace,
    mobileRuntime,
  );
  const activeWorkspace: WorkspaceID = workspaces.some((w) => w.id === requestedWorkspace)
    ? requestedWorkspace
    : "overview";

  const applyNavigationURL = useCallback((nextURL: string) => {
    if (navigationURLsEqual(navigationURLRef.current, nextURL)) return;
    const updateMode = navigationStateUpdateMode(
      navigationURLRef.current,
      nextURL,
      preferredWorkspaceRef.current,
    );
    navigationURLRef.current = nextURL;
    const update = () => setNavigationState((current) => advanceNavigationState(current, nextURL));
    if (updateMode === "urgent") update();
    else startTransition(update);
  }, []);

  const commitNavigation = useCallback(
    (nextURL: string, mode: "push" | "replace" = "push") => {
      const currentURL = readBrowserNavigationURL();
      if (!navigationURLsEqual(currentURL, nextURL)) {
        if (mode === "replace") {
          window.history.replaceState(null, "", nextURL);
        } else {
          window.history.pushState(null, "", nextURL);
        }
      }
      const parsed = parseNavigationURL(nextURL);
      if (parsed.workspace) setPreferredWorkspace(parsed.workspace);
      applyNavigationURL(readBrowserNavigationURL());
    },
    [applyNavigationURL, setPreferredWorkspace],
  );

  function handleSelectWorkspace(id: WorkspaceID) {
    if (id === activeWorkspace) return;
    // Workspace views are lazy chunks. Mark navigation as a transition
    // so React keeps the current view visible while the next chunk is
    // fetched instead of flashing the Suspense fallback for a frame.
    commitNavigation(workspaceNavigationURL(window.location, id));
  }

  const handleProjectNavigation = useCallback(
    (destination: ProjectNavigationDestination, mode: "push" | "replace" = "push") => {
      commitNavigation(projectNavigationURL(window.location, destination), mode);
    },
    [commitNavigation],
  );

  const handleTaskNavigation = useCallback(
    (destination: TaskNavigationDestination, mode: "push" | "replace" = "push") => {
      // Tasks can still be mounted while the next workspace's lazy chunk
      // loads. A late list/detail read may only normalize a Tasks URL.
      if (
        mode === "replace" &&
        parseNavigationURL(navigationURLRef.current).workspace !== "tasks"
      ) {
        return;
      }
      commitNavigation(taskNavigationURL(window.location, destination), mode);
    },
    [commitNavigation],
  );

  const handleChatNavigation = useCallback(
    (destination: ChatNavigationDestination, mode: "push" | "replace" = "push") => {
      commitNavigation(chatNavigationURL(window.location, destination), mode);
    },
    [commitNavigation],
  );

  useEffect(() => {
    const syncFromBrowser = () => {
      const currentURL = readBrowserNavigationURL();
      const parsed = parseNavigationURL(currentURL);
      const workspace = resolveRequestedWorkspace(
        parsed.workspace,
        preferredWorkspaceRef.current,
        mobileRuntime,
      );
      const canonicalURL = parsed.workspace
        ? parsed.canonicalURL
        : workspaceNavigationURL(currentURL, workspace);
      if (!navigationURLsEqual(currentURL, canonicalURL)) {
        window.history.replaceState(null, "", canonicalURL);
      }
      setPreferredWorkspace(workspace);
      applyNavigationURL(readBrowserNavigationURL());
    };

    syncFromBrowser();
    window.addEventListener("popstate", syncFromBrowser);
    return () => window.removeEventListener("popstate", syncFromBrowser);
  }, [applyNavigationURL, mobileRuntime, setPreferredWorkspace]);

  useEffect(() => {
    return installTauriEditShortcutFallback();
  }, []);

  // useLayoutEffect (not useEffect): the marker toggles padding-top
  // and the drag-region's display in App.css via html[data-tauri].
  // Running this after first paint would leave one frame where the
  // shell renders without the 28-px titlebar inset, then jumps. A
  // layout effect runs synchronously after DOM mutations but before
  // the browser paints, so the very first frame already accounts
  // for the overlay titlebar.
  useLayoutEffect(() => {
    return installTauriDocumentMarkers();
  }, []);

  return (
    <ConsoleShell
      activeWorkspace={activeWorkspace}
      chatNavigation={parsedNavigation.workspace === "chats" ? parsedNavigation.chat : null}
      onChatNavigate={handleChatNavigation}
      onProjectNavigate={handleProjectNavigation}
      onSelectWorkspace={handleSelectWorkspace}
      onTaskNavigate={handleTaskNavigation}
      projectNavigation={
        parsedNavigation.workspace === "projects" ? parsedNavigation.project : null
      }
      taskNavigation={parsedNavigation.workspace === "tasks" ? parsedNavigation.task : null}
    />
  );
}

function readBrowserNavigationURL(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

export function installTauriDocumentMarkers(): () => void {
  if (!isTauriRuntime()) return () => undefined;
  document.documentElement.dataset.tauri = "true";
  // Surface every supported host. App.css needs macOS for the
  // overlay-titlebar inset today; the other markers keep platform
  // typography and future shell affordances explicit without making
  // the console fork into per-OS layouts.
  const host = desktopHost();
  if (host) document.documentElement.dataset.tauriOs = host;
  return () => {
    delete document.documentElement.dataset.tauri;
    delete document.documentElement.dataset.tauriOs;
  };
}

export function installTauriEditShortcutFallback(): () => void {
  if (!isTauriRuntime()) return () => undefined;
  // Skip on macOS — the native Edit submenu (lib.rs) installs the
  // standard Cut/Copy/Paste/SelectAll items, and the OS routes
  // their canonical shortcuts to the first responder text field
  // natively. Intercepting Cmd+V ourselves used to be necessary on
  // older webviews, but now it just routes through
  // navigator.clipboard.readText() — which on macOS Sequoia
  // triggers the system "Paste" privacy prompt every time the
  // user pastes. Letting the OS handle it skips the prompt.
  if (/mac/i.test(navigator.platform)) return () => undefined;
  const handler = (event: KeyboardEvent) => {
    const editable = editableTarget(event.target);
    if (!editable) return;
    const modPressed = event.ctrlKey;
    if (!modPressed || event.altKey) return;

    const key = event.key.toLowerCase();
    if (key === "a") {
      event.preventDefault();
      editable.select();
      return;
    }
    if (key === "c" || key === "x") {
      event.preventDefault();
      document.execCommand(key === "c" ? "copy" : "cut");
      return;
    }
    if (key === "v") {
      event.preventDefault();
      void pasteIntoEditable(editable);
    }
  };
  window.addEventListener("keydown", handler);
  return () => window.removeEventListener("keydown", handler);
}

function editableTarget(target: EventTarget | null): HTMLInputElement | HTMLTextAreaElement | null {
  if (target instanceof HTMLTextAreaElement) {
    if (target.disabled || target.readOnly) {
      return null;
    }
    return target;
  }
  if (!(target instanceof HTMLInputElement) || !isTextInput(target)) {
    return null;
  }
  if (target.disabled || target.readOnly) return null;
  return target;
}

function isTextInput(input: HTMLInputElement): boolean {
  return ["", "email", "password", "search", "tel", "text", "url"].includes(input.type);
}

async function pasteIntoEditable(target: HTMLInputElement | HTMLTextAreaElement) {
  if (target.selectionStart === null || target.selectionEnd === null) {
    return;
  }
  const text = await navigator.clipboard?.readText().catch(() => "");
  if (!text) return;
  const start = target.selectionStart;
  const end = target.selectionEnd;
  target.setRangeText(text, start, end, "end");
  target.dispatchEvent(new Event("input", { bubbles: true }));
}
