import type { Ref } from "react";

import type { ChatSessionRecord } from "../../types/chat";
import { EntityDetailHeader } from "../shared/EntityWorkspace";
import { BrandAvatar, Icon, Icons } from "../shared/ui";
import { WorkspaceOpenMenu } from "./WorkspaceOpenMenu";

type Props = {
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  openSidebarButtonRef?: Ref<HTMLButtonElement>;

  // Identity strip (avatar + title + subline).
  brand?: string;
  fallback?: string;
  title: string;
  subline: string;
  // The hover-title for the subline; ChatView prefers a richer
  // formatAgentSessionTitle() when the active session is external.
  sublineHoverTitle: string;

  // Right-side actions.
  isAgentChat: boolean;
  isExternalAgentChat: boolean;
  isRemoteRuntime: boolean;
  compactLayout: boolean;
  linkedProjectName?: string;
  onOpenProject?: () => void;
  showWorkspaceButton: boolean;
  workspacePath: string;
  workspaceDialogOpen: boolean;
  workspaceChangesOpen: boolean;
  chatSettingsOpen: boolean;
  rightPanelID?: string;
  navigationDisabled?: boolean;
  onChooseWorkspace: () => void;
  onToggleWorkspaceChanges: () => void;
  onToggleChatSettings: () => void;

  // External Agent Chat-turn budget pill — only renders when the active
  // Chat has a max_turns_per_session set.
  activeChatSession: ChatSessionRecord | null;
};

export function ChatHeader(props: Props) {
  const {
    sidebarOpen,
    onOpenSidebar,
    openSidebarButtonRef,
    brand,
    fallback,
    title,
    subline,
    sublineHoverTitle,
    isAgentChat,
    isExternalAgentChat,
    isRemoteRuntime,
    compactLayout,
    linkedProjectName,
    onOpenProject,
    showWorkspaceButton,
    workspacePath,
    workspaceDialogOpen,
    workspaceChangesOpen,
    chatSettingsOpen,
    rightPanelID,
    navigationDisabled = false,
    onChooseWorkspace,
    onToggleWorkspaceChanges,
    onToggleChatSettings,
    activeChatSession,
  } = props;

  return (
    <EntityDetailHeader aria-label="Chat details">
      {!sidebarOpen && (
        <button
          className="btn btn-ghost btn-sm chat-header-action"
          onClick={onOpenSidebar}
          disabled={navigationDisabled}
          ref={openSidebarButtonRef}
          title={navigationDisabled ? "Wait for workspace discard to finish" : "Open teammates"}
          aria-label="Open teammates sidebar"
          type="button"
        >
          <Icon d={Icons.chevR} size={13} />
        </button>
      )}
      <BrandAvatar
        brand={brand}
        fallback={fallback}
        boxed={false}
        size={24}
        title={fallback}
        style={{ flexShrink: 0 }}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <h1
          style={{
            fontSize: 13,
            fontWeight: 500,
            color: "var(--t0)",
            margin: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {title}
        </h1>
        {subline && (
          <div
            title={sublineHoverTitle}
            style={{
              color: "var(--t3)",
              fontFamily: "var(--font-mono)",
              fontSize: 10,
              lineHeight: 1.25,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {subline}
          </div>
        )}
      </div>
      {isExternalAgentChat &&
        (() => {
          if (!activeChatSession || !activeChatSession.max_turns_per_session) return null;
          const turnsUsed = activeChatSession.turns_used ?? 0;
          const maxTurns = activeChatSession.max_turns_per_session;
          const atLimit = turnsUsed >= maxTurns;
          return (
            <span
              data-testid="agent-chat-turns-badge"
              style={{
                flexShrink: 0,
                fontFamily: "var(--font-mono)",
                fontSize: 10,
                color: atLimit ? "var(--amber)" : "var(--t3)",
                whiteSpace: "nowrap",
              }}
              title={
                atLimit
                  ? "Chat turn limit reached — start a new chat to continue"
                  : `${turnsUsed} of ${maxTurns} Chat turns used`
              }
            >
              {turnsUsed}/{maxTurns} Chat turns
            </span>
          );
        })()}
      {isAgentChat && (
        <div
          aria-label="Chat header actions"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            flexShrink: 0,
          }}
        >
          {onOpenProject && (
            <button
              className="btn btn-ghost btn-sm chat-header-action"
              onClick={onOpenProject}
              disabled={navigationDisabled}
              title={
                navigationDisabled
                  ? "Wait for workspace discard to finish"
                  : linkedProjectName
                    ? `Open project: ${linkedProjectName}`
                    : "Open linked project"
              }
              aria-label={
                linkedProjectName ? `Open project: ${linkedProjectName}` : "Open linked project"
              }
              type="button"
              style={{
                width: 30,
                height: 30,
                padding: 0,
                justifyContent: "center",
                color: "var(--t2)",
                boxShadow: "none",
              }}
            >
              <Icon d={Icons.projects} size={13} />
            </button>
          )}
          {showWorkspaceButton && (
            <button
              className="btn btn-ghost btn-sm chat-header-action"
              onClick={onChooseWorkspace}
              disabled={workspaceDialogOpen || navigationDisabled}
              title={
                navigationDisabled
                  ? "Wait for workspace discard to finish"
                  : workspaceDialogOpen
                    ? "Workspace folder dialog is already open"
                    : workspacePath
                      ? `Workspace: ${workspacePath}`
                      : isRemoteRuntime
                        ? "Set workspace path"
                        : "Choose workspace folder"
              }
              aria-label={
                workspacePath
                  ? `Workspace: ${workspacePath}`
                  : isRemoteRuntime
                    ? "Set workspace path"
                    : "Choose workspace folder"
              }
              type="button"
              style={{
                width: 30,
                height: 30,
                padding: 0,
                justifyContent: "center",
                color: "var(--t2)",
                boxShadow: "none",
              }}
            >
              <Icon d={Icons.folder} size={13} />
            </button>
          )}
          {!isRemoteRuntime && !compactLayout && (
            <WorkspaceOpenMenu disabled={navigationDisabled} workspacePath={workspacePath} />
          )}
          {workspacePath.trim() && (
            <button
              className="btn btn-ghost btn-sm chat-header-action"
              type="button"
              aria-controls={rightPanelID}
              aria-expanded={workspaceChangesOpen}
              aria-label="Workspace changes"
              disabled={workspaceDialogOpen || navigationDisabled}
              onClick={onToggleWorkspaceChanges}
              title={
                navigationDisabled
                  ? "Wait for workspace discard to finish"
                  : workspaceDialogOpen
                    ? "Wait for the workspace folder dialog to finish"
                    : "Show current workspace diff"
              }
              style={{
                width: 30,
                height: 30,
                padding: 0,
                justifyContent: "center",
                color: workspaceChangesOpen ? "var(--teal)" : "var(--t2)",
                background: workspaceChangesOpen ? "var(--teal-bg)" : "transparent",
                boxShadow: "none",
              }}
            >
              <Icon d={Icons.branch} size={13} />
            </button>
          )}
          <button
            className="btn btn-ghost btn-sm chat-header-action"
            type="button"
            aria-controls={rightPanelID}
            aria-expanded={chatSettingsOpen}
            aria-label="Chat settings"
            disabled={navigationDisabled}
            onClick={onToggleChatSettings}
            title={navigationDisabled ? "Wait for workspace discard to finish" : "Chat settings"}
            style={{
              minWidth: 30,
              height: 30,
              padding: 0,
              gap: 6,
              justifyContent: "center",
              color: chatSettingsOpen ? "var(--teal)" : "var(--t2)",
              background: chatSettingsOpen ? "var(--teal-bg)" : "transparent",
              boxShadow: "none",
            }}
          >
            <Icon d={Icons.settings} size={13} />
          </button>
        </div>
      )}
    </EntityDetailHeader>
  );
}
