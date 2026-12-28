import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useChat } from "../../app/state/chat";
import {
  getAgentPresets,
  getTeammates,
  getProjectRoster,
  getTeammateActivity,
} from "../../lib/api";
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
  getTeammateActivity: vi.fn(),
  getProjectRoster: vi.fn(),
}));

const mockedGetAgentPresets = vi.mocked(getAgentPresets);

function AtomicCreationHarness({
  onCreateChat,
  onSelectSession,
}: {
  onCreateChat: ComponentProps<typeof ChatSidebar>["onCreateChat"];
  onSelectSession: (sessionID: string) => Promise<boolean>;
}) {
  const chat = useChat();
  return (
    <ChatSidebar
      onSelectSession={onSelectSession}
      onCreateChat={(request) => {
        if (chat.actions.beginChatCreation() === null) return;
        onCreateChat(request);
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
    vi.mocked(getTeammateActivity).mockReset().mockRejectedValue(new Error("offline"));
    vi.mocked(getProjectRoster).mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });
  it("groups all conversations by date and loads other teammates only on demand", async () => {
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
          id: "earlier",
          title: "Work",
          agent_id: "grok_build",
          status: "idle",
          message_count: 2,
          workspace: "/folder",
          updated_at: "2020-06-01T10:00:00Z",
        },
        {
          id: "history",
          title: "Budget",
          agent_id: "hecate",
          teammate: { id: "tm_12345678", name: "Samuel" },
          status: "running",
          message_count: 3,
          workspace: "/managed",
          updated_at: "2020-06-01T09:00:00Z",
        },
      ],
    });
    render(
      withRuntimeConsole(
        <ChatSidebar
          onSelectSession={onSelectSession}
          onCreateChat={onCreateChat}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );
    expect(screen.getByText("Older")).toBeVisible();
    const links = screen.getAllByRole("link", { name: /^Chat / });
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAccessibleName("Chat Work, Grok Build");
    expect(links[1]).toHaveAccessibleName("Chat Budget, Samuel");
    fireEvent.change(screen.getByRole("textbox", { name: "Search conversations" }), {
      target: { value: "samuel" },
    });
    expect(screen.queryByRole("link", { name: "Chat Work, Grok Build" })).toBeNull();
    const link = screen.getByRole("link", { name: "Chat Budget, Samuel" });
    expect(link).toHaveAttribute("href", "/teammates?chat=history");
    expect(link).toHaveTextContent("running");
    fireEvent.click(link);
    expect(onSelectSession).toHaveBeenCalledWith("history");
    expect(onCreateChat).not.toHaveBeenCalled();
    expect(getTeammates).not.toHaveBeenCalled();
    expect(getTeammateActivity).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "New teammate conversation" })).toBeNull();
    const profiles = screen.getByRole("button", { name: "Profiles" });
    fireEvent.click(profiles);
    fireEvent.click(await screen.findByRole("button", { name: "Profile for Sam · 87654321" }));
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(onCreateChat).toHaveBeenCalledWith({
      teammateID: "tm_87654321",
    });
    expect(profiles).toHaveAttribute("aria-pressed", "false");
    expect(getTeammates).toHaveBeenCalledTimes(1);
  });

  it("distinguishes the built-in contact and same-name contacts in profiles and saved threads", async () => {
    const onCreateChat = vi.fn();
    const reserved = { id: "tm_11111111", name: "Hecate" };
    const first = { id: "tm_22222222", name: "Sam" };
    const second = { id: "tm_33333333", name: "Sam" };
    const renamed = { ...first, name: "Samuel" };
    const personal = { id: "personal", name: "Hecate" };
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [{ ...reserved, created_at: "", updated_at: "" }],
    });
    const state = createRuntimeConsoleFixture({
      chatSessions: [personal, reserved, first, second, renamed, renamed, undefined].map(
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
          onSelectSession={async () => true}
          onCreateChat={onCreateChat}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );
    for (const [index, label] of [
      "Hecate",
      "Hecate · 11111111",
      "Sam · 22222222",
      "Sam · 33333333",
      "Samuel",
      "Samuel",
      "Hecate (legacy)",
    ].entries()) {
      expect(screen.getByRole("link", { name: `Chat Topic ${index}, ${label}` })).toHaveTextContent(
        label,
      );
    }
    expect(getTeammates).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Profiles" }));
    const named = await screen.findByRole("button", { name: "Profile for Hecate · 11111111" });
    expect(screen.getByRole("button", { name: "Profile for Hecate" })).toBeVisible();
    fireEvent.click(named);
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(onCreateChat).toHaveBeenCalledWith({
      teammateID: reserved.id,
    });
  });

  it("keeps the built-in teammate available when directory loading fails", async () => {
    const onCreateChat = vi.fn();
    vi.mocked(getTeammates).mockRejectedValue(new Error("offline"));
    render(
      withRuntimeConsole(
        <ChatSidebar
          onSelectSession={async () => true}
          onCreateChat={onCreateChat}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state: createRuntimeConsoleFixture(), actions: createRuntimeConsoleActions() },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Profiles" }));
    expect(await screen.findByText(/Could not load the directory/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Conversations" }));
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(onCreateChat).toHaveBeenCalledWith({
      teammateID: "personal",
    });
  });

  it("opens Hecate setup without creating a conversation or loading optional teammates", () => {
    const onOpenSetup = vi.fn();
    const onCreateChat = vi.fn();
    render(
      withRuntimeConsole(
        <ChatSidebar
          onSelectSession={async () => true}
          onCreateChat={onCreateChat}
          onOpenSetup={onOpenSetup}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state: createRuntimeConsoleFixture(), actions: createRuntimeConsoleActions() },
      ),
    );
    expect(screen.queryByRole("button", { name: "New teammate conversation" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Work policy · Default" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Search conversations" })).toBeNull();
    const setup = screen.getByRole("button", { name: "Set up Hecate" });
    expect(setup).toHaveAttribute("title", "Choose what powers Hecate");
    fireEvent.click(setup);
    expect(onOpenSetup).toHaveBeenCalledTimes(1);
    expect(onCreateChat).not.toHaveBeenCalled();
    expect(getTeammates).not.toHaveBeenCalled();
    expect(getTeammateActivity).not.toHaveBeenCalled();
  });

  it.each(["available", "missing", "unknown"] as const)(
    "waits for discovery before handling a remembered coding agent (%s)",
    (status) => {
      const actions = { ...createRuntimeConsoleActions(), setNewChatAgent: vi.fn() };
      const onCreateChat = vi.fn();
      const onChooseWorkspace = vi.fn();
      const sidebar = (loading: boolean) =>
        withRuntimeConsole(
          <ChatSidebar
            onSelectSession={async () => true}
            onCreateChat={onCreateChat}
            onChooseWorkspace={onChooseWorkspace}
            onOpenAgentSetup={() => undefined}
          />,
          {
            state: createRuntimeConsoleFixture({
              loading,
              newChatAgentID: "grok_build",
              agentAdapters:
                loading || status === "unknown"
                  ? []
                  : [
                      {
                        id: "grok_build",
                        name: "Grok Build",
                        command: "grok",
                        kind: "acp",
                        status,
                        available: status === "available",
                        supports_authenticate: false,
                        supports_logout: false,
                      },
                    ],
            }),
            actions,
          },
        );
      const { rerender } = render(sidebar(true));
      const folder = screen.getByRole("button", { name: "Choose folder for Grok Build" });
      expect(folder).toBeDisabled();
      expect(actions.setNewChatAgent).not.toHaveBeenCalled();
      expect(
        screen.getByRole("button", { name: "Choose agent for new conversation" }),
      ).toBeEnabled();
      rerender(sidebar(false));
      expect(actions.setNewChatAgent.mock.calls).toEqual(
        status === "available" ? [] : [["hecate"]],
      );
      // The mock records the fallback instead of rerendering with the new target.
      expect(folder).toBeEnabled();
      expect(onChooseWorkspace).not.toHaveBeenCalled();
      expect(onCreateChat).not.toHaveBeenCalled();
    },
  );

  it("starts Hecate without a directory lookup or inherited workspace skills", () => {
    const onCreateChat = vi.fn();
    const onSelectSession = vi.fn();
    render(
      withRuntimeConsole(
        <ChatSidebar
          onSelectSession={onSelectSession}
          onCreateChat={onCreateChat}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        {
          state: createRuntimeConsoleFixture({
            agentWorkspace: "/unrelated",
            defaultChatToolsEnabled: false,
          }),
          actions: createRuntimeConsoleActions(),
        },
      ),
    );
    expect(screen.queryByRole("button", { name: "Choose skills" })).toBeNull();
    const toggle = screen.getByRole("button", { name: "Work policy · Default" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("combobox", { name: "Hecate · Work policy" })).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole("combobox", { name: "Hecate · Work policy" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "New Hecate chat" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(onCreateChat).toHaveBeenCalledWith({
      teammateID: "personal",
    });
    expect(onSelectSession).not.toHaveBeenCalled();
    expect(getTeammates).not.toHaveBeenCalled();
  });

  it.each(["hecate", "grok_build"])(
    "keeps a single project roster action with %s selected",
    async (newChatAgentID) => {
      const project = { id: "p", name: "Project", roots: [], created_at: "", updated_at: "" };
      const onCreateChat = vi.fn();
      const onSelectSession = vi.fn();
      vi.mocked(getTeammates).mockResolvedValue({
        object: "teammates",
        data: [{ id: "tm", name: "Sasha", created_at: "", updated_at: "" }],
      });
      vi.mocked(getProjectRoster)
        .mockResolvedValueOnce({ object: "project_roster", data: [] })
        .mockResolvedValue({
          object: "project_roster",
          data: [
            {
              teammate_id: "tm",
              membership_revision: "v2",
              project_id: project.id,
              updated_at: "",
            },
          ],
        });
      render(
        withRuntimeConsole(
          <ChatSidebar
            onSelectSession={onSelectSession}
            onCreateChat={onCreateChat}
            onChooseWorkspace={() => undefined}
            onOpenAgentSetup={() => undefined}
          />,
          {
            state: createRuntimeConsoleFixture({
              activeProjectID: project.id,
              projects: [project],
              newChatAgentID,
              agentAdapters: [
                {
                  id: "grok_build",
                  name: "Grok Build",
                  command: "grok",
                  kind: "acp",
                  status: "available",
                  available: true,
                  supports_authenticate: false,
                  supports_logout: false,
                },
              ],
            }),
            actions: createRuntimeConsoleActions(),
          },
        ),
      );
      expect(screen.queryByRole("button", { name: "New conversation" })).toBeNull();
      expect(screen.queryByRole("combobox", { name: "Hecate · Work policy" })).toBeNull();
      const trigger = screen.getByRole("button", { name: "New project teammate conversation" });
      expect(getProjectRoster).not.toHaveBeenCalled();
      fireEvent.click(trigger);
      expect(await screen.findByText(/Add a teammate to this project/)).toBeVisible();
      const choices = screen.getByRole("group", { name: "Choose a project teammate" });
      expect(choices).toHaveFocus();
      expect(screen.queryByRole("button", { name: "Hecate" })).toBeNull();
      expect(onCreateChat).not.toHaveBeenCalled();
      fireEvent.keyDown(choices, { key: "Escape" });
      expect(trigger).toHaveFocus();
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      fireEvent.click(trigger);
      fireEvent.click(await screen.findByRole("button", { name: "Sasha" }));
      expect(onCreateChat).toHaveBeenCalledWith({
        projectID: "p",
        teammateID: "tm",
        expectedMembershipRevision: "v2",
      });
      expect(onSelectSession).not.toHaveBeenCalled();
    },
  );
  it("atomically ignores a second same-tick creation intent without pre-clearing a draft", () => {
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

    const newChatButton = screen.getByRole("button", { name: "New conversation" });
    fireEvent.click(screen.getByRole("button", { name: "Work policy · Default" }));
    const defaultBrowserSummary = screen.getByRole("group", { name: "Browser permissions" });
    expect(defaultBrowserSummary).toHaveTextContent(
      "Browser permissions are disabled without a Work policy",
    );
    expect(defaultBrowserSummary).toHaveTextContent("Tools alone does not grant browser access");
    act(() => {
      newChatButton.click();
      newChatButton.click();
    });

    expect(onSelectSession).not.toHaveBeenCalled();
    expect(onCreateChat).toHaveBeenCalledTimes(1);
    expect(onCreateChat).toHaveBeenCalledWith({ teammateID: "personal" });
  });

  it("requires the original route before changing a recovered Hecate draft's policy", () => {
    render(
      withRuntimeConsole(
        <ChatSidebar
          onSelectSession={async () => true}
          onCreateChat={vi.fn()}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        {
          state: createRuntimeConsoleFixture({
            model: "other-model",
            activeRecoverableComposerDraftID: 10,
            recoverableComposerDraft: {
              id: 10,
              content: "private",
              scope: {
                projectID: "",
                agentID: "hecate",
                teammateID: "personal",
                agentPresetID: "",
                provider: "auto",
                model: "first-model",
                workspace: "",
              },
            },
          }),
          actions: createRuntimeConsoleActions(),
        },
      ),
    );
    const picker = screen.getByRole("combobox", { name: "Hecate · Work policy" });
    expect(picker).toBeDisabled();
    expect(picker).toHaveAccessibleDescription(/Restore auto \/ first-model/);
  });

  it("keeps the previous policy through a refresh failure, removal and explicit recovery", async () => {
    const policy = {
      id: "review",
      name: "Review",
      surface: "hecate_chat",
      tools_enabled: true,
      writes_allowed: false,
      network_allowed: false,
      browser_interactions_allowed: false,
      approval_policy: "require",
      project_memory_policy: "inherit",
      context_source_policy: "inherit",
    };
    mockedGetAgentPresets
      .mockResolvedValueOnce({ object: "agent_presets", data: [policy] })
      .mockRejectedValueOnce(new Error("private diagnostic"))
      .mockResolvedValueOnce({
        object: "agent_presets",
        data: [{ ...policy, surface: "hecate_task" }],
      });
    const onCreateChat = vi.fn();
    render(
      withRuntimeConsole(
        <ChatSidebar
          onSelectSession={async () => true}
          onCreateChat={onCreateChat}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state: createRuntimeConsoleFixture(), actions: createRuntimeConsoleActions() },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Work policy · Default" }));
    const refresh = screen.getByRole("button", { name: "Refresh work policies" });
    const select = screen.getByRole("combobox", { name: "Hecate · Work policy" });
    fireEvent.focus(select);
    await screen.findByRole("option", { name: "Review" });
    fireEvent.change(select, { target: { value: policy.id } });
    fireEvent.click(refresh);
    await screen.findByText(/Could not load work policies/);
    expect(screen.queryByText(/private diagnostic/)).toBeNull();
    expect(select).toHaveValue(policy.id);
    fireEvent.click(refresh);
    await screen.findByText(/no longer available for Hecate/);
    expect(select).toHaveAccessibleDescription(/no longer available for Hecate/);
    expect(screen.getByRole("option", { name: /Review · review required/ })).toBeDisabled();
    expect(select).toHaveAttribute("aria-invalid", "true");
    expect(onCreateChat).not.toHaveBeenCalled();
    fireEvent.change(select, { target: { value: "" } });
    expect(select).not.toHaveAttribute("aria-invalid");
    expect(select).toHaveDisplayValue("Default policy");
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
          id: "text",
          name: "Tools off",
          surface: "hecate_chat",
          tools_enabled: false,
          writes_allowed: false,
          network_allowed: false,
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
    const sidebar = (newChatAgentID: ChatAgentOptionID) =>
      withRuntimeConsole(
        <ChatSidebar
          onSelectSession={async () => true}
          onCreateChat={onCreateChat}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        {
          state: createRuntimeConsoleFixture({
            newChatAgentID,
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
      );
    const { rerender } = render(sidebar("hecate"));

    fireEvent.click(screen.getByRole("button", { name: "Work policy · Default" }));
    const presetSelect = screen.getByRole("combobox", {
      name: "Hecate · Work policy",
    });
    expect(mockedGetAgentPresets).not.toHaveBeenCalled();
    fireEvent.focus(presetSelect);

    await waitFor(() => expect(mockedGetAgentPresets).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("option", { name: "Chat review" })).toBeTruthy());
    expect(screen.getByRole("option", { name: "Any work" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Task only" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Tools off" })).toBeNull();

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

    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(onCreateChat).toHaveBeenCalledWith({
      agentPresetID: "chat_review",
      teammateID: "personal",
    });
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [{ id: "tm", name: "Sasha", created_at: "", updated_at: "" }],
    });
    rerender(sidebar("claude_code"));
    expect(screen.queryByRole("combobox", { name: "Hecate · Work policy" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Profiles" }));
    fireEvent.click(await screen.findByRole("button", { name: "Profile for Hecate" }));
    const personal = screen.getByRole("dialog", { name: "Profile for Hecate" });
    expect(personal).toHaveTextContent(
      "Work policy: Chat review · Read-only · network off · approvals: require",
    );
    expect(personal).toHaveTextContent("https://app.example.test");
    fireEvent.click(within(personal).getByRole("button", { name: "New conversation" }));
    expect(onCreateChat).toHaveBeenLastCalledWith({
      agentPresetID: "chat_review",
      teammateID: "personal",
    });
    fireEvent.click(screen.getByRole("button", { name: "Profiles" }));
    fireEvent.click(await screen.findByRole("button", { name: "Profile for Sasha" }));
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(onCreateChat).toHaveBeenLastCalledWith({
      teammateID: "tm",
    });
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
          teammateID: "personal",
          provider: "auto",
          model: "gpt-4o-mini",
          workspace: "",
        },
      },
    });

    render(
      withRuntimeConsole(
        <ChatSidebar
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
          teammateID: "personal",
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
          onSelectSession={async () => true}
          onCreateChat={() => undefined}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );

    expect(screen.getByRole("button", { name: "New conversation" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "New teammate conversation" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Choose agent for new conversation" }),
    ).toBeDisabled();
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
          workspaceMutationPending
          onSelectSession={onSelectSession}
          onCreateChat={onCreateChat}
          onChooseWorkspace={() => undefined}
          onOpenAgentSetup={() => undefined}
        />,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );

    expect(screen.getByRole("button", { name: "New conversation" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Choose agent for new conversation" }),
    ).toBeDisabled();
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
    fireEvent.change(screen.getByRole("textbox", { name: "Search conversations" }), {
      target: { value: "cleanup" },
    });

    expect(screen.getByRole("button", { name: "Chat Deleted chat cleanup required" })).toBeTruthy();
    storageGetter.mockRestore();
  });
});
