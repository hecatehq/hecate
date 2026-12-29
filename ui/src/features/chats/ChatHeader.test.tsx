import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ChatHeader } from "./ChatHeader";

function renderChatHeader(overrides: Partial<Parameters<typeof ChatHeader>[0]> = {}) {
  const props: Parameters<typeof ChatHeader>[0] = {
    sidebarOpen: true,
    onOpenSidebar: vi.fn(),
    brand: "hecate",
    fallback: "H",
    title: "Hecate chat",
    subline: "Tools on",
    sublineHoverTitle: "Tools on",
    isAgentChat: true,
    isExternalAgentChat: false,
    isRemoteRuntime: false,
    compactLayout: false,
    showWorkspaceButton: true,
    workspacePath: "/Users/alice/dev/hecate",
    workspaceDialogOpen: false,
    workspaceChangesOpen: false,
    chatSettingsOpen: false,
    rightPanelID: "chat-right-panel",
    onChooseWorkspace: vi.fn(),
    onToggleWorkspaceChanges: vi.fn(),
    onToggleChatSettings: vi.fn(),
    activeChatSession: null,
    ...overrides,
  };
  return {
    ...render(<ChatHeader {...props} />),
    props,
  };
}

describe("ChatHeader", () => {
  it("keeps workspace actions in the chat header without owning the global terminal", () => {
    const { rerender, props } = renderChatHeader();

    expect(screen.getByRole("banner", { name: "Chat details" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Hecate chat" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Terminal" })).toBeNull();
    expect(screen.getByRole("button", { name: "Workspace changes" })).toHaveAttribute(
      "aria-controls",
      "chat-right-panel",
    );
    expect(screen.getByRole("button", { name: "Chat settings" })).toHaveAttribute(
      "aria-controls",
      "chat-right-panel",
    );

    rerender(<ChatHeader {...props} workspacePath="" />);

    expect(screen.queryByRole("button", { name: "Terminal" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Workspace changes" })).toBeNull();
  });

  it.each([
    ["remote runtimes", { isRemoteRuntime: true }],
    ["phone layouts", { compactLayout: true }],
  ] as const)("hides only the desktop workspace launcher on %s", (_, overrides) => {
    renderChatHeader({ ...overrides, linkedProjectName: "Example", onOpenProject: vi.fn() });

    expect(screen.getByRole("button", { name: "Open project: Example" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Workspace: / })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Workspace changes" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Chat settings" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Open workspace in/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "Choose workspace opener" })).toBeNull();
  });

  it("labels the External Agent message budget as Chat turns", () => {
    renderChatHeader({
      isExternalAgentChat: true,
      activeChatSession: {
        id: "chat_1",
        title: "Codex chat",
        agent_id: "codex",
        status: "idle",
        workspace: "/tmp/hecate",
        turns_used: 3,
        max_turns_per_session: 10,
        messages: [],
      },
    });

    expect(screen.getByText("3/10 Chat turns")).toHaveAttribute("title", "3 of 10 Chat turns used");
  });
});
