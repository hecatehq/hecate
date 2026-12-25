import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useChat } from "../../app/state/chat";
import { getAgentPresets, getTeammates, getWorkspaceSkills } from "../../lib/api";
import {
  queuedChatDeletedSessionStorageKey,
  queuedChatMessageStorageKey,
  queuedChatMessagesV2MarkerStorageKey,
} from "../../app/state/queuedChatStorage";
import {
  createRuntimeConsoleActions,
  createRuntimeConsoleFixture,
} from "../../test/runtime-console-fixture";
import { withRuntimeConsole } from "../../test/runtime-console-render";

import { ChatSidebar } from "./ChatSidebar";
import type { ChatAgentOptionID } from "./ChatAgentControls";

vi.mock("../../lib/api", () => ({
  getAgentPresets: vi.fn(),
  getTeammates: vi.fn(),
  getWorkspaceSkills: vi.fn(),
}));

const mockedGetAgentPresets = vi.mocked(getAgentPresets);

function AtomicCreationHarness({
  onCreateChat,
  onSelectSession,
}: {
  onCreateChat: (agentID: ChatAgentOptionID, projectID: string, agentPresetID?: string) => void;
  onSelectSession: (sessionID: string) => Promise<boolean>;
}) {
  const chat = useChat();
  return (
    <ChatSidebar
      isAgentChat
      onSelectSession={onSelectSession}
      onCreateChat={(agentID, projectID, agentPresetID) => {
        if (chat.actions.beginChatCreation() === null) return;
        if (agentPresetID) {
          onCreateChat(agentID, projectID, agentPresetID);
          return;
        }
        onCreateChat(agentID, projectID);
      }}
      onChooseWorkspace={() => undefined}
      onOpenAgentSetup={() => undefined}
    />
  );
}

describe("ChatSidebar new-chat creation", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockedGetAgentPresets.mockReset();
    vi.mocked(getTeammates).mockReset();
    vi.mocked(getWorkspaceSkills).mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });
  it("resumes a single searchable teammate thread without fetching the directory, and loads choices on demand", async () => {
    const onCreateChat = vi.fn();
    const onSelectSession = vi.fn(async () => true);
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: ["tm_12345678", "tm_87654321"].map((id) => ({
        id,
        name: "Sam",
        created_at: "",
        updated_at: "",
      })),
    });
    const state = createRuntimeConsoleFixture({
      chatSessions: [
        {
          id: "history",
          title: "Budget",
          agent_id: "hecate",
          teammate: { id: "tm_12345678", name: "Samuel" },
          status: "running",
          message_count: 3,
          workspace: "/managed",
        },
      ],
    });
    render(
      withRuntimeConsole(
        <ChatSidebar
          isAgentChat
          onSelectSession={onSelectSession}
          onCreateChat={onCreateChat}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Search chats" }), {
      target: { value: "samuel" },
    });
    const link = screen.getByRole("link", { name: "Chat Budget, Samuel" });
    expect(link).toHaveTextContent("running");
    fireEvent.click(link);
    expect(onSelectSession).toHaveBeenCalledWith("history");
    expect(onCreateChat).not.toHaveBeenCalled();
    expect(getTeammates).not.toHaveBeenCalled();
    const trigger = screen.getByRole("button", { name: "New teammate conversation" });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("button", { name: "Sam · 87654321" }));
    expect(onCreateChat).toHaveBeenCalledWith("hecate", "", undefined, undefined, {
      teammateID: "tm_87654321",
    });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(getTeammates).toHaveBeenCalledTimes(1);
  });

  it("distinguishes the built-in contact and same-name contacts in the picker and saved threads", async () => {
    const onCreateChat = vi.fn();
    const reserved = { id: "tm_11111111", name: "Personal teammate" };
    const first = { id: "tm_22222222", name: "Sam" };
    const second = { id: "tm_33333333", name: "Sam" };
    const renamed = { ...first, name: "Samuel" };
    const personal = { id: "personal", name: "Hecate" };
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [{ ...reserved, created_at: "", updated_at: "" }],
    });
    const state = createRuntimeConsoleFixture({
      chatSessions: [personal, reserved, first, second, renamed, renamed].map(
        (teammate, index) => ({
          id: `thread_${index}`,
          title: `Topic ${index}`,
          agent_id: "hecate",
          teammate,
          status: "idle",
          message_count: 0,
          workspace: "",
        }),
      ),
    });
    render(
      withRuntimeConsole(
        <ChatSidebar
          isAgentChat
          onSelectSession={async () => true}
          onCreateChat={onCreateChat}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );
    for (const [index, label] of [
      "Personal teammate",
      "Personal teammate · 11111111",
      "Sam · 22222222",
      "Sam · 33333333",
      "Samuel",
      "Samuel",
    ].entries()) {
      expect(screen.getByRole("link", { name: `Chat Topic ${index}, ${label}` })).toHaveTextContent(
        label,
      );
    }
    expect(getTeammates).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "New teammate conversation" }));
    const named = await screen.findByRole("button", { name: "Personal teammate · 11111111" });
    expect(screen.getByRole("button", { name: "Personal teammate" })).toBeVisible();
    fireEvent.click(named);
    expect(onCreateChat).toHaveBeenCalledWith("hecate", "", undefined, undefined, {
      teammateID: reserved.id,
    });
  });

  it("keeps the built-in teammate available when directory loading fails", async () => {
    const onCreateChat = vi.fn();
    vi.mocked(getTeammates).mockRejectedValue(new Error("offline"));
    render(
      withRuntimeConsole(
        <ChatSidebar
          isAgentChat
          onSelectSession={async () => true}
          onCreateChat={onCreateChat}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state: createRuntimeConsoleFixture(), actions: createRuntimeConsoleActions() },
      ),
    );
    const trigger = screen.getByRole("button", { name: "New teammate conversation" });
    fireEvent.click(trigger);
    expect(await screen.findByText(/Could not load teammates/)).toBeVisible();
    fireEvent.keyDown(screen.getByRole("button", { name: "Personal teammate" }), { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "Personal teammate" }));
    expect(onCreateChat).toHaveBeenCalledWith("hecate", "", undefined, undefined, {
      teammateID: "personal",
    });
  });

  it("passes only explicitly selected workspace skill fingerprints to new native chat creation", async () => {
    const skill = {
      path: ".agents/skills/review/SKILL.md",
      name: "review",
      sha256: "a".repeat(64),
      bytes: 42,
    };
    vi.mocked(getWorkspaceSkills).mockResolvedValue({ object: "workspace_skills", data: [skill] });
    const onCreateChat = vi.fn();
    render(
      withRuntimeConsole(
        <ChatSidebar
          isAgentChat
          onSelectSession={async () => true}
          onCreateChat={onCreateChat}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        {
          state: createRuntimeConsoleFixture({ agentWorkspace: "/workspace" }),
          actions: createRuntimeConsoleActions(),
        },
      ),
    );
    expect(getWorkspaceSkills).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Choose skills" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /review/ }));
    fireEvent.click(screen.getByRole("button", { name: "New Hecate chat" }));
    expect(onCreateChat).toHaveBeenCalledWith("hecate", "", "", [
      { path: skill.path, sha256: skill.sha256 },
    ]);
  });
  it("clears selected skills when leaving a workspace and returning to it", async () => {
    const skill = {
      path: ".agents/skills/review/SKILL.md",
      name: "review",
      sha256: "a".repeat(64),
      bytes: 42,
    };
    vi.mocked(getWorkspaceSkills).mockResolvedValue({ object: "workspace_skills", data: [skill] });
    const onCreateChat = vi.fn();
    const actions = createRuntimeConsoleActions();
    const sidebarForWorkspace = (agentWorkspace: string) =>
      withRuntimeConsole(
        <ChatSidebar
          isAgentChat
          onSelectSession={async () => true}
          onCreateChat={onCreateChat}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state: createRuntimeConsoleFixture({ agentWorkspace }), actions },
      );
    const { rerender } = render(sidebarForWorkspace("/workspace"));
    fireEvent.click(screen.getByRole("button", { name: "Choose skills" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /review/ }));
    expect(screen.getByText(/1 skills selected/)).toBeVisible();
    rerender(sidebarForWorkspace("/other"));
    expect(screen.queryByRole("checkbox", { name: /review/ })).toBeNull();
    expect(screen.queryByText(/skills selected/)).toBeNull();
    rerender(sidebarForWorkspace("/workspace"));
    expect(screen.queryByText(/skills selected/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New Hecate chat" }));
    expect(onCreateChat).toHaveBeenCalledWith("hecate", "");
    expect(getWorkspaceSkills).toHaveBeenCalledOnce();
  });
  it("atomically ignores a second same-tick creation intent before deselecting", () => {
    const onCreateChat = vi.fn();
    const onSelectSession = vi.fn();
    const state = createRuntimeConsoleFixture({
      activeChatSessionID: "chat_existing",
      activeChatSession: {
        id: "chat_existing",
        agent_id: "hecate",
        status: "idle",
        messages: [],
      } as any,
    });
    const actions = createRuntimeConsoleActions();

    render(
      withRuntimeConsole(
        <AtomicCreationHarness onCreateChat={onCreateChat} onSelectSession={onSelectSession} />,
        { state, actions },
      ),
    );

    const newChatButton = screen.getByRole("button", { name: "New Hecate chat" });
    const defaultBrowserSummary = screen.getByRole("group", { name: "Browser permissions" });
    expect(defaultBrowserSummary).toHaveTextContent(
      "Browser permissions are disabled without a Work policy",
    );
    expect(defaultBrowserSummary).toHaveTextContent("Tools alone does not grant browser access");
    act(() => {
      newChatButton.click();
      newChatButton.click();
    });

    expect(onSelectSession).toHaveBeenCalledTimes(1);
    expect(onSelectSession).toHaveBeenCalledWith("");
    expect(onCreateChat).toHaveBeenCalledTimes(1);
    expect(onCreateChat).toHaveBeenCalledWith("hecate", "");
  });

  it("loads Hecate-compatible presets on demand and includes the chosen preset in creation", async () => {
    mockedGetAgentPresets.mockResolvedValue({
      object: "agent_presets",
      data: [
        {
          id: "chat_review",
          name: "Chat review",
          surface: "hecate_chat",
          tools_enabled: true,
          writes_allowed: false,
          network_allowed: false,
          browser_allowed: true,
          browser_interactions_allowed: true,
          browser_allowed_origins: ["https://app.example.test", "https://status.example.test:8443"],
          approval_policy: "require",
          project_memory_policy: "inherit",
          context_source_policy: "inherit",
        },
        {
          id: "any_work",
          name: "Any work",
          surface: "any",
          tools_enabled: true,
          writes_allowed: true,
          network_allowed: true,
          browser_interactions_allowed: false,
          approval_policy: "inherit",
          project_memory_policy: "inherit",
          context_source_policy: "inherit",
        },
        {
          id: "task_only",
          name: "Task only",
          surface: "hecate_task",
          tools_enabled: true,
          writes_allowed: true,
          network_allowed: true,
          browser_interactions_allowed: false,
          approval_policy: "inherit",
          project_memory_policy: "inherit",
          context_source_policy: "inherit",
        },
      ],
    });
    const onCreateChat = vi.fn();
    render(
      withRuntimeConsole(
        <ChatSidebar
          isAgentChat
          onSelectSession={async () => true}
          onCreateChat={onCreateChat}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        {
          state: createRuntimeConsoleFixture({
            settingsConfig: {
              backend: "sqlite",
              providers: [],
              policy_rules: [],
              events: [],
              browser_evidence: {
                available: true,
                status: "ready",
                message: "Chromium is configured.",
              },
            },
          }),
          actions: createRuntimeConsoleActions(),
        },
      ),
    );

    const presetSelect = screen.getByRole("combobox", {
      name: "Work policy for new Hecate chat",
    });
    expect(mockedGetAgentPresets).not.toHaveBeenCalled();
    fireEvent.focus(presetSelect);

    await waitFor(() => expect(mockedGetAgentPresets).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("option", { name: "Chat review" })).toBeTruthy());
    expect(screen.getByRole("option", { name: "Any work" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Task only" })).toBeNull();

    fireEvent.change(presetSelect, { target: { value: "chat_review" } });
    const browserSummary = screen.getByRole("group", { name: "Browser permissions" });
    expect(within(browserSummary).getByText("Browser evidence").parentElement).toHaveTextContent(
      "Configured · per-call approval",
    );
    expect(within(browserSummary).getByText("Browser interaction").parentElement).toHaveTextContent(
      "Configured · per-call approval",
    );
    const origins = within(browserSummary).getByRole("list", {
      name: "Allowed browser origins",
    });
    expect(within(origins).getByText("https://app.example.test")).toBeTruthy();
    expect(within(origins).getByText("https://status.example.test:8443")).toBeTruthy();
    expect(browserSummary).toHaveTextContent(
      "Browser runtime: Configured (unverified) · Chromium is configured.",
    );
    expect(browserSummary).toHaveTextContent("Tools alone does not grant access");
    expect(browserSummary).toHaveTextContent("browser readiness is not implied");

    fireEvent.click(screen.getByRole("button", { name: "New Hecate chat" }));
    expect(onCreateChat).toHaveBeenCalledWith("hecate", "", "chat_review");
  });

  it("explains the conditions for restoring a matching unsent draft", () => {
    const state = createRuntimeConsoleFixture({
      activeChatSessionID: "",
      activeChatSession: null,
      message: "",
      recoverableComposerDraft: {
        id: 1,
        content: "Continue the launch",
        scope: {
          projectID: "",
          agentID: "hecate",
          agentPresetID: "",
          provider: "auto",
          model: "gpt-4o-mini",
          workspace: "",
        },
      },
    });

    render(
      withRuntimeConsole(
        <ChatSidebar
          isAgentChat
          onSelectSession={async () => true}
          onCreateChat={() => undefined}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );

    expect(
      screen.getByText(
        "A previous unsent draft is saved. Start a matching new chat with an empty composer to restore it.",
      ),
    ).toBeTruthy();
  });

  it("does not offer restore instructions for the recovery already visible in the composer", () => {
    const state = createRuntimeConsoleFixture({
      activeChatSessionID: "",
      activeChatSession: null,
      message: "Continue the launch",
      recoverableComposerDraft: {
        id: 2,
        content: "Continue the launch",
        scope: {
          projectID: "",
          agentID: "hecate",
          agentPresetID: "",
          provider: "auto",
          model: "gpt-4o-mini",
          workspace: "",
        },
      },
      activeRecoverableComposerDraftID: 2,
    });

    render(
      withRuntimeConsole(
        <ChatSidebar
          isAgentChat
          onSelectSession={async () => true}
          onCreateChat={() => undefined}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );

    expect(screen.queryByText(/A previous unsent draft is saved/)).toBeNull();
  });

  it("locks both halves of the new-chat control while creation is pending", () => {
    const state = createRuntimeConsoleFixture({ chatCreating: true });

    render(
      withRuntimeConsole(
        <ChatSidebar
          isAgentChat
          onSelectSession={async () => true}
          onCreateChat={() => undefined}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );

    expect(screen.getByRole("button", { name: "New Hecate chat" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "New teammate conversation" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Choose agent for new chat" })).toBeDisabled();
  });

  it("blocks chat selection and creation while a workspace discard owns the chat surface", () => {
    const onSelectSession = vi.fn(async () => true);
    const onCreateChat = vi.fn();
    const state = createRuntimeConsoleFixture({
      activeChatSessionID: "chat_current",
      chatSessions: [
        {
          id: "chat_other",
          title: "Other work",
          agent_id: "hecate",
          status: "idle",
          workspace: "/workspace",
          message_count: 0,
        },
      ],
    });

    render(
      withRuntimeConsole(
        <ChatSidebar
          isAgentChat
          workspaceMutationPending
          onSelectSession={onSelectSession}
          onCreateChat={onCreateChat}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );

    expect(screen.getByRole("button", { name: "New Hecate chat" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Choose agent for new chat" })).toBeDisabled();
    const chatRow = screen.getByRole("button", { name: /^Chat Other work/ });
    expect(chatRow).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(chatRow);
    expect(onSelectSession).not.toHaveBeenCalled();
    expect(onCreateChat).not.toHaveBeenCalled();
  });

  it("reconstructs an already-deleted chat cleanup surface after remount", () => {
    const queued = {
      id: "queued-cleanup",
      session_id: "chat-deleted",
      project_id: "",
      content: "recover this queued prompt",
      execution_mode: "hecate_task" as const,
      tools_enabled: false,
      provider_filter: "openai" as const,
      model: "gpt-4o-mini",
      workspace: "",
      system_prompt: "",
      agent_id: "hecate",
      created_at: "2026-07-14T10:00:00Z",
      delivery_state: "reconcile_required" as const,
      delivery_storage_epoch: "0",
      delivery_storage_revision: "cleanup-revision",
      delivery_storage_failed: true,
    };
    const queueKey = queuedChatMessageStorageKey(
      queued.id,
      queued.delivery_storage_epoch,
      queued.delivery_storage_revision,
    );
    window.localStorage.setItem(queuedChatMessagesV2MarkerStorageKey, "1");
    window.localStorage.setItem(queueKey, JSON.stringify(queued));
    window.localStorage.setItem(
      queuedChatDeletedSessionStorageKey(queued.session_id),
      "deleted:v1:0:cleanup-required",
    );
    const originalRemoveItem = window.localStorage.removeItem.bind(window.localStorage);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation((key) => {
      if (key === queueKey) return;
      originalRemoveItem(key);
    });
    const state = createRuntimeConsoleFixture({
      activeChatSessionID: "",
      activeChatSession: null,
      chatSessions: [],
      queuedChatMessages: [queued],
    });
    const renderSidebar = () =>
      render(
        withRuntimeConsole(
          <ChatSidebar
            isAgentChat
            onSelectSession={async () => true}
            onCreateChat={() => undefined}
            onChooseWorkspace={() => undefined}
            onOpenAgentSetup={() => undefined}
          />,
          { state, actions: createRuntimeConsoleActions() },
        ),
      );

    const first = renderSidebar();
    expect(screen.getByRole("button", { name: "Chat Deleted chat cleanup required" })).toBeTruthy();
    first.unmount();

    renderSidebar();
    act(() => {
      screen.getByRole("button", { name: "Chat Deleted chat cleanup required" }).click();
    });
    expect(screen.getByText(/Retry browser cleanup for this already-deleted chat/)).toBeTruthy();
  });

  it("keeps the cleanup recovery surface when local storage becomes unavailable", () => {
    const queued = {
      id: "queued-storage-unavailable",
      session_id: "chat-storage-unavailable",
      project_id: "",
      content: "preserve this queued prompt",
      execution_mode: "hecate_task" as const,
      tools_enabled: false,
      provider_filter: "openai" as const,
      model: "gpt-4o-mini",
      workspace: "",
      system_prompt: "",
      agent_id: "hecate",
      created_at: "2026-07-14T10:00:00Z",
      delivery_state: "reconcile_required" as const,
      delivery_storage_epoch: "0",
      delivery_storage_revision: "storage-unavailable-revision",
      delivery_storage_failed: true,
    };
    window.localStorage.setItem(queuedChatMessagesV2MarkerStorageKey, "1");
    window.localStorage.setItem(
      queuedChatDeletedSessionStorageKey(queued.session_id),
      "deleted:v1:0:storage-unavailable",
    );
    const queueKey = queuedChatMessageStorageKey(
      queued.id,
      queued.delivery_storage_epoch,
      queued.delivery_storage_revision,
    );
    window.localStorage.setItem(queueKey, JSON.stringify(queued));
    const originalRemoveItem = window.localStorage.removeItem.bind(window.localStorage);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation((key) => {
      if (key === queueKey) return;
      originalRemoveItem(key);
    });
    const state = createRuntimeConsoleFixture({
      activeChatSessionID: "",
      activeChatSession: null,
      chatSessions: [],
      queuedChatMessages: [queued],
    });

    render(
      withRuntimeConsole(
        <ChatSidebar
          isAgentChat
          onSelectSession={async () => true}
          onCreateChat={() => undefined}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );
    expect(screen.getByRole("button", { name: "Chat Deleted chat cleanup required" })).toBeTruthy();

    const storageGetter = vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("storage denied", "SecurityError");
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Search chats" }), {
      target: { value: "cleanup" },
    });

    expect(screen.getByRole("button", { name: "Chat Deleted chat cleanup required" })).toBeTruthy();
    storageGetter.mockRestore();
  });
});
