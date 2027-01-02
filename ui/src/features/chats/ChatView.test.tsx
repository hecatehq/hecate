import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChatView } from "./ChatView";
import { useChat } from "../../app/state/chat";
import { useChatActions } from "../../app/state/coordinators/chat";
import { useWiredDashboardActions } from "../../app/state/coordinators/wired";
import * as dashboard from "../../app/runtimeConsoleDashboard";
import { CoordinatorOverridesProvider } from "../../app/state/coordinators/overrides";
import { useSettings } from "../../app/state/settings";
import {
  queuedChatDeletedItemStorageKeyPrefix,
  queuedChatMessageStorageKeyPrefix,
  queuedChatMessagesV2MarkerStorageKey,
} from "../../app/state/queuedChatStorage";
import {
  ApiError,
  acceptChatGoal,
  cancelChatSession,
  createChatMessage,
  discoverLocalProviders,
  draftChatProjectAssistant,
  getChatSession,
  getDictationOptions,
  getPendingApprovals,
  getProjectRoster,
  getTaskRunArtifact,
  getTeammateMemory,
  getTeammateOutcomes,
  getTeammates,
  previewTeammateRecall,
  uploadChatAttachment,
} from "../../lib/api";
import { readProjectAssistantChatHandoff } from "../../lib/project-assistant-chat-handoff";
import {
  createRuntimeConsoleActions,
  createRuntimeConsoleFixture,
  createRuntimeHostFixture,
} from "../../test/runtime-console-fixture";
import { withRuntimeConsole } from "../../test/runtime-console-render";
import type { ProjectRecord } from "../../types/project";

const originalNavigatorClipboardDescriptor = Object.getOwnPropertyDescriptor(
  navigator,
  "clipboard",
);
const originalNavigatorUserAgent = navigator.userAgent;

function stubPhoneViewport() {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(
      (query: string) =>
        ({
          matches:
            query ===
            "(max-width: 720px), (max-width: 960px) and (max-height: 520px) and (hover: none) and (pointer: coarse)",
          media: query,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }) as unknown as MediaQueryList,
    ),
  );
}

vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api")>();
  return {
    ...actual,
    acceptChatGoal: vi.fn(),
    cancelChatSession: vi.fn(),
    createChatMessage: vi.fn(),
    streamChatSession: vi.fn(async () => undefined),
    getChatSession: vi.fn(),
    getPendingApprovals: vi.fn(),
    getProjectRoster: vi.fn(),
    getTeammateMemory: vi.fn(),
    getTeammateOutcomes: vi.fn(),
    getTeammates: vi.fn(async () => ({ object: "teammates", data: [] })),
    previewTeammateRecall: vi.fn(),
    uploadChatAttachment: vi.fn(),
    discoverLocalProviders: vi.fn(async () => ({ object: "local_provider_discovery", data: [] })),
    draftChatProjectAssistant: vi.fn(async () => ({
      object: "project_assistant.proposal",
      data: {
        id: "pa_chat",
        title: "Plan next project work",
        summary: "Create a work item from chat.",
        actions: [
          {
            kind: "create_work_item",
            target: { project_id: "proj_1" },
            patch: { project_id: "proj_1", title: "Plan next project work" },
          },
        ],
        requires_confirmation: true,
      },
    })),
    getDictationOptions: vi.fn(async () => ({
      object: "dictation_options",
      data: [],
    })),
    getTaskRunArtifact: vi.fn(async () => ({
      object: "task_artifact",
      data: {
        id: "artifact_project_proposal",
        task_id: "task_1",
        run_id: "run_1",
        kind: "project_assistant_proposal",
        name: "Project Assistant proposal",
        mime_type: "application/json",
        storage_kind: "inline",
        status: "ready",
        content_text: JSON.stringify({
          object: "project_assistant.chat_proposal",
          project_id: "proj_1",
          source_chat_session_id: "s1",
          request: "Plan next project work",
          proposal_id: "pa_artifact",
          action_count: 1,
          proposal: {
            id: "pa_artifact",
            title: "Plan next project work",
            summary: "Create a work item from chat.",
            actions: [
              {
                kind: "create_work_item",
                target: { project_id: "proj_1" },
                patch: { project_id: "proj_1", title: "Plan next project work" },
              },
            ],
            requires_confirmation: true,
          },
        }),
      },
    })),
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: originalNavigatorUserAgent,
  });
  localStorage.removeItem("hecate.chat.rightPanelWidth");
  sessionStorage.removeItem("hecate.projectAssistant.chatDraft");
  sessionStorage.removeItem("hecate.connectionsFocus");
  if (originalNavigatorClipboardDescriptor) {
    Object.defineProperty(navigator, "clipboard", originalNavigatorClipboardDescriptor);
  } else {
    delete (navigator as unknown as Record<string, unknown>).clipboard;
  }
  vi.mocked(discoverLocalProviders).mockReset();
  vi.mocked(cancelChatSession).mockReset();
  vi.mocked(acceptChatGoal).mockReset();
  vi.mocked(createChatMessage).mockReset();
  vi.mocked(getChatSession).mockReset();
  vi.mocked(getProjectRoster).mockReset();
  vi.mocked(getTeammateMemory).mockReset();
  vi.mocked(getTeammateOutcomes).mockReset();
  vi.mocked(getTeammates).mockReset().mockResolvedValue({ object: "teammates", data: [] });
  vi.mocked(previewTeammateRecall).mockReset();
  vi.mocked(uploadChatAttachment).mockReset();
  vi.mocked(discoverLocalProviders).mockResolvedValue({
    object: "local_provider_discovery",
    data: [],
  });
  vi.mocked(draftChatProjectAssistant).mockReset();
  vi.mocked(draftChatProjectAssistant).mockResolvedValue({
    object: "project_assistant.proposal",
    data: {
      id: "pa_chat",
      title: "Plan next project work",
      summary: "Create a work item from chat.",
      actions: [
        {
          kind: "create_work_item",
          target: { project_id: "proj_1" },
          patch: { project_id: "proj_1", title: "Plan next project work" },
        },
      ],
      requires_confirmation: true,
    },
  });
  vi.mocked(getDictationOptions).mockReset();
  vi.mocked(getDictationOptions).mockResolvedValue({
    object: "dictation_options",
    data: [],
  });
  vi.mocked(getTaskRunArtifact).mockReset();
  vi.mocked(getTaskRunArtifact).mockResolvedValue({
    object: "task_artifact",
    data: {
      id: "artifact_project_proposal",
      task_id: "task_1",
      run_id: "run_1",
      kind: "project_assistant_proposal",
      name: "Project Assistant proposal",
      mime_type: "application/json",
      storage_kind: "inline",
      status: "ready",
      content_text: JSON.stringify({
        object: "project_assistant.chat_proposal",
        project_id: "proj_1",
        source_chat_session_id: "s1",
        request: "Plan next project work",
        proposal_id: "pa_artifact",
        action_count: 1,
        proposal: {
          id: "pa_artifact",
          title: "Plan next project work",
          summary: "Create a work item from chat.",
          actions: [
            {
              kind: "create_work_item",
              target: { project_id: "proj_1" },
              patch: { project_id: "proj_1", title: "Plan next project work" },
            },
          ],
          requires_confirmation: true,
        },
      }),
    },
  });
});

function setup(stateOverrides: Record<string, any> = {}, actionOverrides = {}) {
  const hasActiveSessionIDOverride = Object.prototype.hasOwnProperty.call(
    stateOverrides,
    "activeChatSessionID",
  );
  const hasActiveSessionOverride = Object.prototype.hasOwnProperty.call(
    stateOverrides,
    "activeChatSession",
  );
  const activeChatSessionID = hasActiveSessionIDOverride
    ? stateOverrides.activeChatSessionID
    : hasActiveSessionOverride
      ? (stateOverrides.activeChatSession?.id ?? "")
      : "chat_1";
  const provider =
    typeof stateOverrides.providerFilter === "string" && stateOverrides.providerFilter !== "auto"
      ? stateOverrides.providerFilter
      : "openai";
  const model = typeof stateOverrides.model === "string" ? stateOverrides.model : "gpt-4o-mini";
  const chatTarget = stateOverrides.chatTarget ?? "agent";
  const isExternalChat = chatTarget === "external_agent";
  const agentID =
    typeof stateOverrides.agentAdapterID === "string" ? stateOverrides.agentAdapterID : "codex";
  const activeChatSession = hasActiveSessionOverride
    ? stateOverrides.activeChatSession
    : activeChatSessionID
      ? ({
          id: activeChatSessionID,
          agent_id: isExternalChat ? agentID : "hecate",
          driver_kind: isExternalChat ? "acp" : undefined,
          execution_mode: isExternalChat ? "external_agent" : "hecate_task",
          tools_enabled: isExternalChat
            ? undefined
            : stateOverrides.defaultChatToolsEnabled !== false,
          title: "New chat",
          provider: isExternalChat ? undefined : provider,
          model: isExternalChat ? undefined : model,
          capabilities: { tool_calling: "basic" },
          status: "idle",
          workspace: stateOverrides.agentWorkspace,
          messages: [],
        } as any)
      : null;
  const state = createRuntimeConsoleFixture({
    agentWorkspace: "/tmp/hecate",
    activeChatSessionID,
    activeChatSession,
    providerScopedModels: [
      {
        id: "gpt-4o-mini",
        owned_by: "openai",
        metadata: { provider: "openai", provider_kind: "cloud" },
      },
    ],
    ...stateOverrides,
  });
  const actions = { ...createRuntimeConsoleActions(), ...actionOverrides };
  return { state, actions };
}

function pngFile(name: string): File {
  return new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], name, {
    type: "image/png",
  });
}

function deferredTextFile(name: string) {
  const bytes = new TextEncoder().encode("hello");
  let releasePrefix: ((value: ArrayBuffer) => void) | undefined;
  const prefixRead = vi.fn(
    () =>
      new Promise<ArrayBuffer>((resolve) => {
        releasePrefix = resolve;
      }),
  );
  const bodyRead = vi.fn(async () => bytes.buffer);
  const file = new File([bytes], name, { type: "text/plain" });
  Object.defineProperty(file, "slice", {
    value: vi.fn(() => ({ arrayBuffer: prefixRead })),
  });
  Object.defineProperty(file, "arrayBuffer", { value: bodyRead });
  return {
    file,
    prefixRead,
    bodyRead,
    release: () => releasePrefix?.(bytes.buffer),
  };
}

function ChatAttachmentOwnershipTestControls() {
  const chat = useChat();
  const settings = useSettings();
  return (
    <>
      <button
        type="button"
        onClick={() =>
          chat.actions.setPendingChatAttachments([
            { id: "test-image-draft", file: new File(["image"], "map.png", { type: "image/png" }) },
          ])
        }
      >
        Add test image draft
      </button>
      <button type="button" onClick={() => chat.actions.beginChatAttachmentTurn("s1", 1)}>
        Begin test image turn
      </button>
      <output data-testid="pending-attachment-count">
        {chat.state.pendingChatAttachments.length}
      </output>
      <output data-testid="runtime-notice">{settings.state.notice?.message ?? ""}</output>
    </>
  );
}

function linkedProjectFixture(): ProjectRecord {
  return {
    id: "proj_1",
    name: "Hecate",
    roots: [],
    created_at: "2026-05-29T00:00:00Z",
    updated_at: "2026-05-29T00:00:00Z",
  };
}

function linkedHecateChatFixture(messages: any[] = []) {
  return {
    id: "s1",
    agent_id: "hecate",
    title: "Project chat",
    project_id: "proj_1",
    provider: "openai",
    model: "gpt-4o-mini",
    status: "idle",
    workspace: "/tmp/hecate",
    messages,
    provider_calls: [],
  } as any;
}

function projectTeammateFixture() {
  const project = linkedProjectFixture();
  const initial = { id: "tm_a", name: "Avery", project_id: project.id, membership_revision: "v1" };
  const next = { id: "tm_b", name: "Jordan", project_id: project.id, membership_revision: "v2" };
  const member = (item: typeof initial) => ({
    teammate_id: item.id,
    project_id: project.id,
    membership_revision: item.membership_revision,
    updated_at: "",
  });
  const roster = { object: "project_roster", data: [member(initial), member(next)] };
  vi.mocked(getProjectRoster).mockResolvedValue(roster);
  vi.mocked(getTeammates).mockResolvedValue({
    object: "teammates",
    data: [initial, next].map(({ id, name }) => ({ id, name, created_at: "", updated_at: "" })),
  });
  const state = {
    activeProjectID: project.id,
    projects: [project],
    activeChatSession: {
      ...linkedHecateChatFixture(),
      teammate: initial,
      workspace_mode: "persistent",
    },
    defaultChatToolsEnabled: false,
    message: "Ask @Jordan",
    providerScopedModels: [
      {
        id: "gpt-4o-mini",
        owned_by: "openai",
        metadata: {
          provider: "openai",
          provider_kind: "cloud",
          capabilities: { tool_calling: "basic", source: "catalog" },
        },
      },
    ],
  };
  return { state, initial, next, roster };
}

const reviewProfile = {
  id: "policy-review",
  name: "Review",
  tools_enabled: true,
  writes_allowed: false,
  network_allowed: false,
  approval_policy: "require",
  provider_hint: "other",
  model_hint: "different",
};

function directoryContact(contact: { id: string; name: string }, revision?: string) {
  return {
    id: contact.id,
    name: contact.name,
    created_at: "",
    updated_at: "",
    agent_preset_id: reviewProfile.id,
    execution_revision: revision,
    agent_preset: revision ? reviewProfile : undefined,
  };
}

function projectProposalArtifactMessages() {
  return [
    {
      id: "m_user",
      turn_id: "turn_proposal_1",
      turn_kind: "hecate_task",
      role: "user",
      content: "Plan next project work",
      created_at: "2026-05-29T10:00:00Z",
    },
    {
      id: "m_assistant",
      turn_id: "turn_proposal_1",
      turn_kind: "hecate_task",
      role: "assistant",
      content: "I drafted a proposal for review in Projects.",
      created_at: "2026-05-29T10:00:02Z",
      execution_mode: "hecate_task",
      task_id: "task_1",
      run_id: "run_1",
      activities: [
        {
          id: "activity_proposal",
          type: "project_assistant_proposal",
          kind: "project_assistant_proposal",
          status: "ready",
          title: "Project Assistant proposal",
          detail: "Plan next project work - 1 action - ready for review",
          artifact_id: "artifact_project_proposal",
        },
      ],
    },
  ];
}

function expectBefore(before: Element, after: Element) {
  expect(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}

function mockTextareaScrollHeight(textarea: HTMLTextAreaElement, initial: number) {
  let scrollHeight = initial;
  Object.defineProperty(textarea, "scrollHeight", {
    configurable: true,
    get: () => scrollHeight,
  });
  return (next: number) => {
    scrollHeight = next;
  };
}

const approvedGrokBuild = {
  id: "grok_build",
  name: "Grok Build",
  kind: "acp",
  command: "grok",
  available: true,
  status: "available",
  cost_mode: "external",
  executable_trust: {
    schema_version: "hecate.external-agent-executable.v1",
    state: "approved",
  },
};

describe("ChatView input", () => {
  it("renders Hecate first in the unified agent picker", async () => {
    const { state, actions } = setup({
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex",
          embedded: true,
          available: false,
          status: "missing",
          cost_mode: "external",
        },
        {
          id: "claude_code",
          name: "Claude Code",
          kind: "acp",
          command: "claude-code-acp-adapter",
          available: false,
          status: "missing",
          cost_mode: "external",
        },
        {
          id: "grok_build",
          name: "Grok Build",
          kind: "acp",
          command: "grok",
          available: false,
          status: "missing",
          cost_mode: "external",
        },
        {
          id: "gemini_cli",
          name: "Gemini CLI",
          kind: "acp",
          command: "gemini",
          available: false,
          status: "missing",
          cost_mode: "external",
        },
        {
          id: "deepseek_harness",
          name: "DeepSeek Harness",
          kind: "acp",
          command: "dsh",
          available: false,
          status: "missing",
          cost_mode: "external",
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.getByRole("button", { name: "New conversation" })).toBeTruthy();
    const picker = screen.getByRole("button", { name: "Choose agent for new conversation" });

    const user = userEvent.setup();
    await user.click(picker);
    const options = within(screen.getByRole("listbox")).getAllByRole("option");
    expect(options.map((option) => option.textContent?.replace(/\s+/g, " ").trim())).toEqual([
      "Hecatebuilt-in",
      "Codexsetup",
      "Claude Codesetup",
      "Grok Buildsetup",
      "Gemini CLIsetup",
      "DeepSeek Harnesssetup",
    ]);
  }, 10_000);

  it("waits for a Grok Build ACP session before showing session config controls", async () => {
    const createChatSession = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentAdapterID: "grok_build",
        newChatAgentID: "grok_build",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "",
        activeChatSession: null,
        agentAdapters: [
          {
            id: "grok_build",
            name: "Grok Build",
            kind: "acp",
            command: "grok",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
      },
      { createChatSession },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /New Grok Build chat/i }));

    expect(createChatSession).toHaveBeenCalledWith({ agentID: "grok_build", projectID: "" });
    expect(screen.queryByRole("button", { name: "Model" })).toBeNull();
  });

  it("creates a Grok Build chat before the launch model is selected", async () => {
    const createChatSession = vi.fn(async () => undefined);
    const selectChatSession = vi.fn(async () => true);
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentAdapterID: "grok_build",
        newChatAgentID: "grok_build",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "",
        activeChatSession: null,
        agentAdapters: [
          {
            id: "grok_build",
            name: "Grok Build",
            kind: "acp",
            command: "grok",
            available: true,
            status: "available",
            cost_mode: "external",
            config_options: [
              {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                current_value: "__hecate_no_model_selected__",
                options: [
                  { value: "__hecate_no_model_selected__", name: "Pick a model" },
                  { value: "grok-latest", name: "Grok Latest" },
                ],
              },
            ],
          },
        ],
      },
      { createChatSession, selectChatSession },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "New Grok Build chat" }));

    expect(createChatSession).toHaveBeenCalledWith({ agentID: "grok_build", projectID: "" });
    expect(selectChatSession).not.toHaveBeenCalled();
  });

  it("opens folder selection before creating an external-agent chat", async () => {
    const createChatSession = vi.fn(async () => undefined);
    const chooseAgentWorkspace = vi.fn(async () => true);
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentAdapterID: "grok_build",
        newChatAgentID: "grok_build",
        agentWorkspace: "",
        activeChatSessionID: "",
        activeChatSession: null,
        agentAdapters: [
          {
            id: "grok_build",
            name: "Grok Build",
            kind: "acp",
            command: "grok",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
      },
      { createChatSession, chooseAgentWorkspace },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    const newChatButton = screen.getByRole("button", {
      name: "Choose folder for Grok Build",
    });
    expect(newChatButton).not.toBeDisabled();
    await user.click(newChatButton);

    expect(newChatButton).toHaveAccessibleDescription(
      "The app can read and edit files in the folder you choose.",
    );
    expect(chooseAgentWorkspace).toHaveBeenCalled();
    expect(createChatSession).not.toHaveBeenCalled();
  });

  it("offers only detected agents and separates identity review from selection", async () => {
    const onNavigate = vi.fn();
    const setNewChatAgent = vi.fn();
    const fixture = setup(
      {
        activeChatSession: null,
        settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
        providerScopedModels: [],
        agentAdapters: [
          approvedGrokBuild,
          { ...approvedGrokBuild, id: "missing", name: "Missing", available: false },
          {
            ...approvedGrokBuild,
            id: "claude_code",
            name: "Claude Code",
            executable_trust: { state: "changed" },
          },
        ],
      },
      { setNewChatAgent, createChatSession: vi.fn() },
    );
    const user = userEvent.setup();
    render(withRuntimeConsole(<ChatView onNavigate={onNavigate} />, fixture));
    const guide = within(screen.getByRole("region", { name: "Connection options" }));
    expect(guide.queryByText("Claude Code")).toBeNull();
    await user.click(guide.getByRole("button", { name: "Coding agent" }));
    expect(guide.queryByText("Missing")).toBeNull();
    await user.click(guide.getByRole("button", { name: "Review Claude Code" }));
    expect(onNavigate).toHaveBeenCalledWith("connections");
    expect(sessionStorage.getItem("hecate.connectionsFocus")).toBe(
      "external-agents-adapter-claude_code",
    );
    sessionStorage.removeItem("hecate.connectionsFocus");
    expect(setNewChatAgent).not.toHaveBeenCalled();
    await user.click(guide.getByRole("button", { name: "Select Grok Build" }));
    expect(setNewChatAgent).toHaveBeenCalledWith("grok_build");
    expect(fixture.actions.createChatSession).not.toHaveBeenCalled();
  });

  it.each([
    { projectAvailable: true, workspace: "" },
    { projectAvailable: false, workspace: "/unrelated" },
  ])(
    "blocks new external agents without a project folder (project available $projectAvailable)",
    async ({ projectAvailable, workspace }) => {
      const project = linkedProjectFixture();
      const onNavigate = vi.fn();
      const createChatSession = vi.fn();
      const chooseAgentWorkspace = vi.fn();
      const fixture = setup(
        {
          activeProjectID: project.id,
          projects: projectAvailable ? [project] : [],
          activeChatSessionID: "",
          chatTarget: "external_agent",
          agentAdapterID: "grok_build",
          newChatAgentID: "grok_build",
          agentWorkspace: workspace,
          message: "Keep my draft",
          agentAdapters: [approvedGrokBuild],
        },
        { createChatSession, chooseAgentWorkspace },
      );
      render(withRuntimeConsole(<ChatView onNavigate={onNavigate} />, fixture));
      expect(screen.getByRole("button", { name: "New Grok Build chat" })).toBeDisabled();
      expect(screen.queryByRole("button", { name: /^Choose (folder|workspace)/ })).toBeNull();
      expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
      const sidebar = within(screen.getByRole("complementary", { name: "Teammates" }));
      expect(
        sidebar.getByText(projectAvailable ? /Add folder.*No project/ : /unavailable.*No project/),
      ).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "Open project" }));
      expect(onNavigate).toHaveBeenCalledWith("projects", { projectID: project.id });
      expect(createChatSession).not.toHaveBeenCalled();
      expect(chooseAgentWorkspace).not.toHaveBeenCalled();
    },
  );

  it.each([
    { projectID: "", label: "Choose folder for Grok Build", disabled: false },
    { projectID: "proj_1", label: "New Grok Build chat", disabled: true },
  ])(
    "keeps a resumed external agent's own folder separate from $label",
    ({ projectID, label, disabled }) => {
      const fixture = setup({
        activeProjectID: projectID,
        projects: [linkedProjectFixture()],
        chatTarget: "external_agent",
        agentAdapterID: "grok_build",
        newChatAgentID: "grok_build",
        agentWorkspace: "",
        agentAdapters: [approvedGrokBuild],
        activeChatSession: {
          id: "resumed",
          agent_id: "grok_build",
          project_id: projectID,
          workspace: "/session/owned",
          status: "idle",
          messages: [],
        },
        message: "Continue here",
      });
      render(withRuntimeConsole(<ChatView />, fixture));
      expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
      expect(screen.queryByRole("button", { name: "Choose workspace" })).toBeNull();
      expect(screen.getByRole("button", { name: label })).toHaveProperty("disabled", disabled);
    },
  );

  it("uses the selected project root as the workspace for new external-agent chats", async () => {
    const createChatSession = vi.fn(async () => undefined);
    const project: ProjectRecord = {
      id: "proj_1",
      name: "Hecate",
      roots: [
        {
          id: "root_1",
          path: "/workspace/hecate",
          kind: "workspace",
          active: true,
          created_at: "2026-05-29T00:00:00Z",
          updated_at: "2026-05-29T00:00:00Z",
        },
      ],
      default_root_id: "root_1",
      created_at: "2026-05-29T00:00:00Z",
      updated_at: "2026-05-29T00:00:00Z",
    };
    const { state, actions } = setup(
      {
        activeProjectID: "proj_1",
        projects: [project],
        chatTarget: "external_agent",
        agentAdapterID: "grok_build",
        newChatAgentID: "grok_build",
        agentWorkspace: "",
        activeChatSessionID: "",
        activeChatSession: null,
        agentAdapters: [
          {
            id: "grok_build",
            name: "Grok Build",
            kind: "acp",
            command: "grok",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
      },
      { createChatSession },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    const newChatButton = screen.getByRole("button", { name: "New Grok Build chat" });
    expect(newChatButton).not.toBeDisabled();
    expect(screen.queryByRole("button", { name: "New teammate conversation" })).toBeNull();
    expect(
      screen.queryByText("Choose a workspace in the chat view before starting agent chats."),
    ).toBeNull();

    await user.click(newChatButton);

    expect(createChatSession).toHaveBeenCalledWith({ agentID: "grok_build", projectID: "proj_1" });
  });

  it("starts a personal conversation without a workspace even after a Tools-off chat", async () => {
    const createChatSession = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        agentWorkspace: "",
        activeChatSessionID: "",
        activeChatSession: null,
      },
      { createChatSession },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    const newChatButton = screen.getByRole("button", { name: "New conversation" });
    expect(newChatButton).not.toBeDisabled();
    expect(
      screen.queryByText("Choose a workspace in the chat view before starting agent chats."),
    ).toBeNull();

    await user.click(newChatButton);

    expect(createChatSession).toHaveBeenCalledWith({ teammateID: "personal" });
  });

  it("allows Hecate chat creation without a workspace even when tools are enabled", async () => {
    const createChatSession = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: true,
        agentWorkspace: "",
        activeChatSessionID: "",
        activeChatSession: null,
      },
      { createChatSession },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    const newChatButton = screen.getByRole("button", { name: "New conversation" });
    expect(newChatButton).not.toBeDisabled();
    expect(
      screen.queryByText("Choose a workspace in the chat view before starting agent chats."),
    ).toBeNull();

    await user.click(newChatButton);

    expect(createChatSession).toHaveBeenCalledWith({ teammateID: "personal" });
  });

  it("shows Grok Build session-owned model and thinking controls", async () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "codex",
      activeChatSessionID: "chat_grok",
      activeChatSession: {
        id: "chat_grok",
        agent_id: "grok_build",
        title: "Grok work",
        workspace: "/tmp/hecate",
        status: "idle",
        config_options: [
          {
            id: "web_search",
            name: "Web search",
            type: "select",
            current_value: "auto",
            options: [
              { value: "off", name: "Off" },
              { value: "auto", name: "Auto" },
            ],
          },
          {
            id: "verbosity",
            name: "Verbosity",
            type: "select",
            current_value: "normal",
            options: [
              { value: "normal", name: "Normal" },
              { value: "detailed", name: "Detailed" },
            ],
          },
          {
            id: "model",
            name: "Model",
            type: "select",
            current_value: "grok-code-fast-1",
            options: [
              { value: "grok-code-fast-1", name: "Grok Code Fast 1" },
              { value: "grok-code-pro-1", name: "Grok Code Pro 1" },
            ],
          },
          {
            id: "thinking_level",
            name: "Level of thinking",
            type: "select",
            current_value: "medium",
            options: [
              { value: "low", name: "Low" },
              { value: "medium", name: "Medium" },
              { value: "high", name: "High" },
            ],
          },
          {
            id: "approval_mode",
            name: "Approval mode",
            type: "select",
            current_value: "ask",
            options: [
              { value: "ask", name: "Ask" },
              { value: "auto", name: "Auto" },
            ],
          },
        ],
        messages: [],
      } as any,
      agentAdapters: [
        {
          id: "grok_build",
          name: "Grok Build",
          kind: "acp",
          command: "grok",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(await screen.findByRole("button", { name: "Model" })).toHaveTextContent(
      "Grok Code Fast 1",
    );
    expect(screen.getByRole("button", { name: "Level of thinking" })).toHaveTextContent("Medium");
    expect(screen.queryByRole("button", { name: "Verbosity" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeTruthy();
  });

  it.each([false, true])(
    "guards empty roster navigation with an attachment draft: %s",
    async (pending) => {
      const user = userEvent.setup();
      const onNavigate = vi.fn();
      const createChatSession = vi.fn();
      const project = linkedProjectFixture();
      vi.mocked(getProjectRoster).mockResolvedValue({ object: "project_roster", data: [] });
      vi.mocked(getTeammates).mockResolvedValue({ object: "teammates", data: [] });
      const fixture = setup(
        {
          activeProjectID: project.id,
          activeChatSessionID: "",
          projects: [project],
          pendingChatAttachments: pending
            ? [{ id: "draft", file: new File(["image"], "map.png", { type: "image/png" }) }]
            : [],
        },
        { createChatSession },
      );
      render(withRuntimeConsole(<ChatView onNavigate={onNavigate} />, fixture));
      await user.click(screen.getByRole("button", { name: "New project teammate conversation" }));
      const button = await screen.findByRole("button", { name: "Open project roster" });
      await user.tab();
      expect(button).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(onNavigate.mock.calls).toEqual(
        pending ? [] : [["projects", { projectID: project.id, roster: true }]],
      );
      expect(createChatSession).not.toHaveBeenCalled();
    },
  );

  it("offers only current project members and creates a native conversation using the chosen revision", async () => {
    const createChatSession = vi.fn(async () => undefined);
    const project = linkedProjectFixture();
    project.roots = [
      {
        id: "root_1",
        path: "/project/source",
        kind: "workspace",
        active: true,
        created_at: "",
        updated_at: "",
      },
    ];
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: ["Sam", "Jess", "Pat", "personal"].map((id) => ({
        id,
        name: id,
        created_at: "",
        updated_at: "",
      })),
    });
    const member = {
      teammate_id: "Sam",
      project_id: project.id,
      membership_revision: "v1",
      updated_at: "",
    };
    vi.mocked(getProjectRoster).mockResolvedValue({
      object: "project_roster",
      data: [
        member,
        { ...member, teammate_id: "Jess", removal_mode: "finish" },
        { ...member, teammate_id: "personal" },
      ],
    });
    const fixture = setup(
      {
        activeProjectID: project.id,
        activeChatSessionID: "",
        projects: [project],
        agentWorkspace: "/unrelated",
        chatSessions: [
          {
            ...linkedHecateChatFixture(),
            teammate: {
              id: "Sam",
              name: "Samuel",
              project_id: project.id,
              membership_revision: "v1",
            },
            message_count: 0,
          },
        ],
      },
      { createChatSession },
    );
    render(withRuntimeConsole(<ChatView />, fixture));
    expect(screen.getByRole("link", { name: "Chat Project chat, Samuel" })).toBeVisible();
    expect(getProjectRoster).toHaveBeenCalledTimes(1);
    const group = within(screen.getByRole("group", { name: "Project teammates" }));
    await userEvent.click(group.getByRole("button", { name: "New project teammate conversation" }));
    expect(await group.findByText("/project/source")).toBeVisible();
    expect(group.queryByText("/unrelated")).toBeNull();
    expect(group.queryByRole("button", { name: "Hecate" })).toBeNull();
    expect(group.queryByRole("button", { name: "Jess" })).toBeNull();
    await userEvent.click(group.getByRole("button", { name: "Sam" }));
    expect(createChatSession).toHaveBeenCalledWith({
      projectID: project.id,
      teammateID: "Sam",
      expectedMembershipRevision: "v1",
    });
  });

  it.each(["", " padded ", " "])(
    "does not offer project teammate creation for invalid membership revision %j",
    async (revision) => {
      const { state, roster } = projectTeammateFixture();
      vi.mocked(getProjectRoster).mockResolvedValue({
        ...roster,
        data: [{ ...roster.data[0], membership_revision: revision }],
      });
      const createChatSession = vi.fn(async () => undefined);
      render(
        withRuntimeConsole(
          <ChatView />,
          setup({ ...state, activeChatSession: null }, { createChatSession }),
        ),
      );
      const group = within(screen.getByRole("group", { name: "Project teammates" }));
      await userEvent.click(
        group.getByRole("button", { name: "New project teammate conversation" }),
      );
      expect(await group.findByText(/Could not load teammates/)).toBeVisible();
      expect(group.queryByRole("button", { name: "Hecate" })).toBeNull();
      expect(group.queryByRole("button", { name: "Avery" })).toBeNull();
      expect(createChatSession).not.toHaveBeenCalled();
    },
  );

  function renderProfileChoice(project: boolean) {
    const { state, initial, next } = projectTeammateFixture();
    const previous = {
      object: "teammates",
      data: [directoryContact(initial), directoryContact(next, "v1")],
    };
    // The visible project directory loads before the launch picker.
    if (project) vi.mocked(getTeammates).mockResolvedValueOnce(previous);
    vi.mocked(getTeammates)
      .mockResolvedValueOnce({
        object: "teammates",
        data: [directoryContact(initial), directoryContact(next, "v1")],
      })
      .mockResolvedValue({
        object: "teammates",
        data: [directoryContact(initial, "v2"), directoryContact(next, "v1")],
      });
    const createChatSession = vi.fn(async () => undefined);
    render(
      withRuntimeConsole(
        <ChatView />,
        setup(
          {
            ...state,
            activeChatSession: null,
            activeProjectID: project ? state.activeProjectID : "",
          },
          { createChatSession },
        ),
      ),
    );
    return { user: userEvent.setup(), createChatSession, initial, state };
  }

  it("reviews the project profile before creating a conversation", async () => {
    const { user, createChatSession, initial, state } = renderProfileChoice(true);
    const group = within(screen.getByRole("group", { name: "Project teammates" }));
    await user.click(group.getByRole("button", { name: /New .*teammate conversation/ }));
    expect(
      await group.findByRole("button", { name: /Avery.*Chat profile unavailable/ }),
    ).toBeDisabled();
    expect(
      group.getByRole("button", {
        name: /Jordan.*Review.*Read-only.*network off.*approvals: require/,
      }),
    ).toBeEnabled();
    await user.click(group.getByRole("button", { name: "Refresh teammates" }));
    await user.click(await group.findByRole("button", { name: /Avery.*Chat profile: Review/ }));
    expect(createChatSession).toHaveBeenCalledWith({
      teammateID: initial.id,
      teammatePreset: reviewProfile,
      expectedExecutionRevision: "v2",
      projectID: state.activeProjectID,
      expectedMembershipRevision: initial.membership_revision,
    });
  });

  it("reviews a named teammate in the sidebar before starting a conversation", async () => {
    const { user, createChatSession, initial } = renderProfileChoice(false);
    await user.click(await screen.findByRole("button", { name: "Profile for Avery" }));
    expect(
      within(screen.getByRole("dialog")).getByRole("button", { name: "New conversation" }),
    ).toBeDisabled();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Refresh profiles" }));
    await user.click(await screen.findByRole("button", { name: "Profile for Avery" }));
    expect(await screen.findByText(/Chat profile: Review/)).toHaveTextContent("Read-only");
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "New conversation" }),
    );
    expect(createChatSession).toHaveBeenCalledWith({
      teammateID: initial.id,
      teammatePreset: reviewProfile,
      expectedExecutionRevision: "v2",
    });
  });

  it("starts a background goal once and exposes Stop even before the first task links", async () => {
    const { state, initial } = projectTeammateFixture();
    vi.mocked(createChatMessage).mockResolvedValue({
      object: "chat_session",
      data: {
        ...state.activeChatSession,
        status: "running",
        goal: {
          id: "g1",
          turn_id: "g1",
          objective: state.message,
          teammate: initial,
          status: "running",
          steps: 0,
        },
      },
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
        </CoordinatorOverridesProvider>,
        setup({ ...state, providerFilter: "openai" }),
      ),
    );
    await user.click(await screen.findByRole("button", { name: "Background goal" }));
    expect(screen.getByText(/Up to 3 consecutive tasks/)).toBeVisible();
    expect(screen.queryByText("Delegate this turn")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText(/Goal · @Avery · Working · 0 tasks/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Stop active task" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Continue this goal" })).toBeNull();
    expect(vi.mocked(createChatMessage).mock.calls[0][1]).toMatchObject({
      goal: { action: "start" },
      client_request_id: expect.stringMatching(/^goal-/),
      teammate_id: initial.id,
      expected_membership_revision: initial.membership_revision,
      provider: "openai",
      model: "gpt-4o-mini",
      content: state.message,
      tools_enabled: true,
    });
    expect(screen.queryByLabelText("Queued messages")).toBeNull();
    expect(vi.mocked(createChatMessage).mock.calls[0][1]).not.toHaveProperty("delegation_targets");
    expect(createChatMessage).toHaveBeenCalledTimes(1);
  });

  it("limits goal helpers to two reviewed peers and sends their exact revisions", async () => {
    const { state, initial, next, roster } = projectTeammateFixture();
    const extra = [
      { id: "tm_c", name: "Pax" },
      { id: "tm_d", name: "Sam" },
    ];
    roster.data.push(
      ...extra.map(({ id }) => ({
        ...roster.data[0],
        teammate_id: id,
        membership_revision: id + "-rev",
      })),
    );
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [
        ...[initial, ...extra].map(({ id, name }) => ({
          id,
          name,
          created_at: "",
          updated_at: "",
        })),
        directoryContact(next, "reviewed"),
      ],
    });
    const user = userEvent.setup();
    const submitChat = vi.fn();
    render(
      withRuntimeConsole(
        <ChatView />,
        setup({ ...state, providerFilter: "openai" }, { submitChat }),
      ),
    );
    await user.click(await screen.findByRole("button", { name: "Background goal" }));
    await user.click(screen.getByText("Goal helpers"));
    expect(screen.queryByRole("checkbox", { name: /Avery/ })).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: /Jordan.*Review.*Read-only/ }));
    await user.click(screen.getByRole("checkbox", { name: /Pax/ }));
    expect(screen.getByRole("checkbox", { name: /Sam/ })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Start goal" }));
    expect(submitChat).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      goal: { action: "start" },
      delegation_targets: [
        {
          teammate_id: next.id,
          expected_membership_revision: next.membership_revision,
          expected_execution_revision: "reviewed",
        },
        { teammate_id: "tm_c", expected_membership_revision: "tm_c-rev" },
      ],
    });
  });

  it("blocks stale goal helpers and clears the grant on cancellation", async () => {
    const { state, roster } = projectTeammateFixture();
    const user = userEvent.setup();
    const submitChat = vi.fn();
    render(
      withRuntimeConsole(
        <ChatView />,
        setup({ ...state, providerFilter: "openai" }, { submitChat }),
      ),
    );
    await user.click(await screen.findByRole("button", { name: "Background goal" }));
    await user.click(screen.getByText("Goal helpers"));
    await user.click(screen.getByRole("checkbox", { name: /Jordan/ }));
    roster.data[1].membership_revision = "rejoined";
    await user.click(screen.getByRole("button", { name: "Refresh project roster" }));
    expect(await screen.findByText(/Goal setup changed/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Start goal" })).toBeDisabled();
    await user.click(screen.getByRole("textbox", { name: "Message" }));
    await user.keyboard("{Enter}");
    expect(submitChat).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel goal setup" }));
    await user.click(await screen.findByText("Delegate this turn"));
    expect(screen.getByRole("checkbox", { name: /Jordan/ })).not.toBeChecked();
  });

  it.each([
    { action: "continue", choose: "Continue this goal", send: "Continue goal" },
    { action: "start", choose: "Replace this goal", send: "Replace goal" },
  ])(
    "pins $send to the reviewed latest goal, not to an automatic retry",
    async ({ action, choose, send }) => {
      const { state, initial } = projectTeammateFixture();
      state.activeChatSession.goal = {
        id: "original",
        turn_id: "latest",
        objective: "Ship the release",
        teammate: initial,
        status: "interrupted",
        steps: 2,
        report: "Needs <input>.",
      };
      vi.mocked(createChatMessage).mockRejectedValue(new ApiError("Changed", 409));
      const user = userEvent.setup();
      render(
        withRuntimeConsole(
          <CoordinatorOverridesProvider value={null}>
            <ChatView />
          </CoordinatorOverridesProvider>,
          setup({ ...state, providerFilter: "openai" }),
        ),
      );
      await user.click(await screen.findByText(/Goal · @Avery · Interrupted · 2 tasks/));
      expect(
        screen.getByText(/Check the linked task, pending approvals and workspace/),
      ).toBeVisible();
      expect(screen.getByText(/Needs <input>/)).toBeVisible();
      await user.click(await screen.findByRole("button", { name: choose }));
      expect(screen.getByText(/openai \/ gpt-4o-mini/)).toBeVisible();
      expect(JSON.stringify([localStorage, sessionStorage])).not.toContain("expected_turn_id");
      await user.click(screen.getByRole("button", { name: send }));
      await waitFor(() => expect(createChatMessage).toHaveBeenCalledTimes(1));
      expect(vi.mocked(createChatMessage).mock.calls[0][1]).toMatchObject({
        goal: { action, goal_id: "original", expected_turn_id: "latest" },
        content: state.message,
        teammate_id: initial.id,
      });
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(state.message);
      expect(screen.queryByRole("button", { name: send })).toBeNull();
      expect(screen.queryByLabelText("Queued messages")).toBeNull();
    },
  );

  function reviewFixture() {
    const { state, initial } = projectTeammateFixture();
    state.activeChatSession.goal = {
      id: "original",
      turn_id: "latest",
      objective: "Check the release",
      teammate: initial,
      status: "review",
      steps: 2,
      report: "Release ready.",
    };
    return state;
  }

  it("accepts only the reviewed launch without sending a draft or needing a model", async () => {
    const state = reviewFixture();
    const session = state.activeChatSession;
    session.messages = [
      {
        id: "answer",
        turn_id: "latest",
        teammate: session.teammate,
        role: "assistant",
        status: "completed",
        content: "Release ready.",
      },
    ];
    vi.mocked(acceptChatGoal).mockResolvedValue({
      object: "chat_session",
      data: {
        ...session,
        goal: { ...session.goal, status: "accepted" },
        goal_reviews: [
          {
            turn_id: "latest",
            goal_id: "original",
            action: "accepted",
            message_id: "answer",
            created_at: "2026-03-16T12:00:00Z",
          },
        ],
      },
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
        </CoordinatorOverridesProvider>,
        setup({ ...state, providerFilter: "auto", model: "" }),
      ),
    );
    await user.click(await screen.findByText(/Goal · @Avery · Ready for review/));
    await user.click(screen.getByRole("button", { name: "Accept & close" }));
    expect((await screen.findByText(/Goal · @Avery · Accepted/)).closest("summary")).toHaveFocus();
    expect(acceptChatGoal).toHaveBeenCalledWith(session.id, "original", "latest");
    expect(
      screen.queryByRole("button", { name: /Accept & close|Continue this goal|Request changes/ }),
    ).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(state.message);
    await user.click(screen.getByText("Review history · 1"));
    const decision = await screen.findByText(/^Accepted ·/);
    expect(decision).toHaveTextContent("@Avery: Release ready.");
    expect(createChatMessage).not.toHaveBeenCalled();
  });

  it("keeps a late dashboard refresh from reopening an accepted goal", async () => {
    const state = reviewFixture();
    const session = state.activeChatSession;
    let finish!: () => void;
    let read!: Promise<void>;
    const snapshot = vi.spyOn(dashboard, "resolveDashboardSnapshot").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              health: { status: "ok", time: "" },
              sessionInfo: null,
              models: [],
              providers: [],
              agentAdapters: [],
              chatSessions: [session],
              chatSessionsFresh: true,
              unlistedSessionIDs: new Set<string>(),
              activeChatSessionID: session.id,
              activeChatSession: session,
              activeChatSessionFresh: true,
              activeChatSessionMissing: false,
              settingsConfig: null,
              agentAdapterApprovalMode: "",
              rtkAvailable: false,
              rtkPath: "",
            });
        }),
    );
    vi.mocked(acceptChatGoal).mockResolvedValue({
      object: "chat_session",
      data: { ...session, goal: { ...session.goal, status: "accepted" } },
    });
    function Refresh() {
      const { loadDashboard } = useWiredDashboardActions();
      return (
        <button
          type="button"
          onClick={() => {
            read = loadDashboard();
          }}
        >
          Read dashboard
        </button>
      );
    }
    const user = userEvent.setup();
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <Refresh />
          <ChatView />
        </CoordinatorOverridesProvider>,
        setup({ ...state, providerFilter: "openai" }),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Read dashboard" }));
    snapshot.mockRestore();
    await user.click(await screen.findByText(/Goal · @Avery · Ready for review/));
    await user.click(screen.getByRole("button", { name: "Accept & close" }));
    expect(await screen.findByText(/Goal · @Avery · Accepted/)).toBeVisible();
    await act(async () => {
      finish();
      await read;
    });
    expect(screen.getByText(/Goal · @Avery · Accepted/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Request changes" })).toBeNull();
  });

  it("does not restore an accepted report after a newer goal arrives", async () => {
    const state = reviewFixture();
    const session = state.activeChatSession;
    let finish!: () => void;
    vi.mocked(acceptChatGoal).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              object: "chat_session",
              data: { ...session, goal: { ...session.goal, status: "accepted" } },
            });
        }),
    );
    function Replace() {
      const { setActiveChatSession } = useChat().actions;
      return (
        <button
          type="button"
          onClick={() =>
            setActiveChatSession({
              ...session,
              goal: { ...session.goal, id: "new", turn_id: "new", status: "blocked" },
            })
          }
        >
          Replace remotely
        </button>
      );
    }
    const user = userEvent.setup();
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <Replace />
          <ChatView />
        </CoordinatorOverridesProvider>,
        setup({ ...state, providerFilter: "openai" }),
      ),
    );
    await user.click(await screen.findByText(/Goal · @Avery · Ready for review/));
    await user.click(screen.getByRole("button", { name: "Accept & close" }));
    await user.click(screen.getByRole("button", { name: "Replace remotely" }));
    await act(async () => finish());
    expect(screen.getByText(/Goal · @Avery · Needs input/)).toBeVisible();
    expect(acceptChatGoal).toHaveBeenCalledTimes(1);
  });

  it("requests changes through an explicit, editable continuation", async () => {
    const state = reviewFixture();
    vi.mocked(createChatMessage).mockRejectedValue(new ApiError("Changed", 409));
    const user = userEvent.setup();
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
        </CoordinatorOverridesProvider>,
        setup({ ...state, providerFilter: "openai" }),
      ),
    );
    await user.click(await screen.findByText(/Goal · @Avery · Ready for review/));
    await user.click(await screen.findByRole("button", { name: "Request changes" }));
    const message = screen.getByRole("textbox", { name: "Message" });
    expect(message).toHaveFocus();
    expect(createChatMessage).not.toHaveBeenCalled();
    await user.click(screen.getByText("Goal helpers"));
    await user.click(screen.getByRole("checkbox", { name: /Jordan/ }));
    await user.clear(message);
    await user.type(message, "Add regression tests");
    await user.click(screen.getByRole("button", { name: "Send feedback" }));
    await waitFor(() => expect(createChatMessage).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createChatMessage).mock.calls[0][1]).toMatchObject({
      goal: { action: "continue", goal_id: "original", expected_turn_id: "latest" },
      delegation_targets: [{ teammate_id: "tm_b", expected_membership_revision: "v2" }],
      content: "Add regression tests",
    });
    expect(acceptChatGoal).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Request changes" }));
    await user.click(screen.getByText("Goal helpers"));
    expect(screen.getByRole("checkbox", { name: /Jordan/ })).not.toBeChecked();
  });

  it("never retargets a goal after a recipient change or downgrades Enter to a normal send", async () => {
    const { state, initial } = projectTeammateFixture();
    state.activeChatSession.goal = {
      id: "original",
      turn_id: "latest",
      objective: "Verify changes",
      teammate: initial,
      status: "blocked",
      steps: 1,
    };
    const user = userEvent.setup();
    const submitChat = vi.fn();
    render(
      withRuntimeConsole(
        <ChatView onNavigate={vi.fn()} />,
        setup(
          { ...state, providerFilter: "openai", message: "/review the release" },
          { submitChat },
        ),
      ),
    );
    await user.click(await screen.findByRole("button", { name: "Continue this goal" }));
    await user.click(screen.getByRole("button", { name: "Project recipient: @Avery" }));
    await user.click(await screen.findByRole("option", { name: "Jordan" }));
    expect(screen.getByRole("button", { name: "Continue goal" })).toBeDisabled();
    await user.click(screen.getByRole("textbox", { name: "Message" }));
    await user.keyboard("{Enter}");
    expect(submitChat).not.toHaveBeenCalled();
    expect(draftChatProjectAssistant).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel goal setup" }));
    expect(screen.queryByRole("button", { name: "Continue this goal" })).toBeNull();
    expect(screen.getByRole("button", { name: "Replace this goal" })).toBeEnabled();
  });

  it("checks an ambiguous launch without replaying it or restoring goal authority", async () => {
    const { state, initial } = projectTeammateFixture();
    vi.mocked(createChatMessage).mockRejectedValue(new Error("lost acknowledgement"));
    vi.mocked(getChatSession).mockResolvedValue({
      object: "chat_session",
      data: {
        ...state.activeChatSession,
        status: "running",
        goal: {
          id: "goal",
          turn_id: "goal",
          objective: state.message,
          teammate: initial,
          status: "running",
          steps: 1,
        },
      },
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
        </CoordinatorOverridesProvider>,
        setup({ ...state, providerFilter: "openai" }),
      ),
    );
    await user.click(await screen.findByRole("button", { name: "Background goal" }));
    await user.click(screen.getByRole("button", { name: "Start goal" }));
    expect(await screen.findByText(/Goal submission could not be confirmed/)).toBeVisible();
    expect(screen.getByText(/Goal · @Avery · Working/)).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
    expect(createChatMessage).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("Queued messages")).toBeNull();
  });

  it("keeps overlong multi-byte goals out of dispatch", async () => {
    const { state } = projectTeammateFixture();
    const user = userEvent.setup();
    const submitChat = vi.fn();
    render(
      withRuntimeConsole(
        <ChatView />,
        setup({ ...state, providerFilter: "openai", message: "é".repeat(4097) }, { submitChat }),
      ),
    );
    await user.click(await screen.findByRole("button", { name: "Background goal" }));
    expect(screen.getByRole("button", { name: "Start goal" })).toBeDisabled();
    expect(screen.getByText(/Shorten the message to 8 KiB/)).toBeVisible();
    await user.keyboard("{Enter}");
    expect(submitChat).not.toHaveBeenCalled();
  });

  async function arrangeGoalWithForeground(scope: "other" | "same" | "unbound", draft?: string) {
    const { state, initial } = projectTeammateFixture();
    const id = state.activeChatSession.id;
    const foreground = scope === "other" ? "second-chat" : scope === "same" ? id : "";
    const goal = {
      id: "goal",
      turn_id: "goal",
      objective: state.message,
      teammate: initial,
      status: "running",
      steps: 1,
    };
    state.activeChatSession.goal = goal;
    state.activeChatSession.status = "running";
    if (draft !== undefined) {
      state.message = draft;
      state.activeChatSession.status = "completed";
      goal.status = "review";
      vi.mocked(acceptChatGoal).mockResolvedValue({
        object: "chat_session",
        data: { ...state.activeChatSession, goal: { ...goal, status: "accepted" } },
      });
    }
    const stopped = {
      ...state.activeChatSession,
      status: "cancelled",
      goal: { ...goal, status: "cancelled" },
    };
    vi.mocked(cancelChatSession).mockResolvedValue({
      object: "chat_session",
      data: state.activeChatSession,
    });
    vi.mocked(getChatSession).mockResolvedValue({ object: "chat_session", data: stopped });
    function StartForeground() {
      const chat = useChat();
      return (
        <>
          <button
            type="button"
            onClick={() => {
              const generation = chat.actions.beginChatTurn(foreground, "hecate_task");
              if (generation !== null) chat.actions.startChatTurnAdmission(generation);
            }}
          >
            Admit foreground
          </button>
          <output aria-label="Foreground owner">{chat.actions.getActiveChatTurnSessionID()}</output>
        </>
      );
    }
    const user = userEvent.setup();
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
          <StartForeground />
        </CoordinatorOverridesProvider>,
        setup({ ...state, providerFilter: "openai" }),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Admit foreground" }));
    return { id, user, foreground };
  }

  it.each(["", "My draft"])(
    "allows a review while another chat runs (draft: %s)",
    async (draft) => {
      const { user, foreground, id } = await arrangeGoalWithForeground("other", draft);
      await user.click(await screen.findByText(/Goal · @Avery · Ready for review/));
      expect(await screen.findByRole("button", { name: "Request changes" })).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "Accept & close" }));
      expect(await screen.findByText(/Goal · @Avery · Accepted/)).toBeVisible();
      expect(acceptChatGoal).toHaveBeenCalledExactlyOnceWith(id, "goal", "goal");
      expect(screen.getByLabelText("Foreground owner")).toHaveTextContent(foreground);
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(draft);
      expect(createChatMessage).not.toHaveBeenCalled();
    },
  );

  it.each(["same", "unbound"] as const)(
    "blocks a review during a %s foreground turn",
    async (scope) => {
      const { user } = await arrangeGoalWithForeground(scope, "");
      await user.click(await screen.findByText(/Goal · @Avery · Ready for review/));
      expect(screen.getByRole("button", { name: "Accept & close" })).toBeDisabled();
      expect(acceptChatGoal).not.toHaveBeenCalled();
    },
  );

  it("stops a selected background goal without cancelling another foreground session", async () => {
    const { id, user, foreground } = await arrangeGoalWithForeground("other");
    await user.click(screen.getByRole("button", { name: "Stop active task" }));
    expect(await screen.findByText(/Goal · @Avery · Stopped/)).toBeVisible();
    expect(cancelChatSession).toHaveBeenCalledExactlyOnceWith(id);
    expect(getChatSession).toHaveBeenCalledWith(id);
    expect(screen.getByLabelText("Foreground owner")).toHaveTextContent(foreground);
  });

  it("keeps the same session admission fence even with a running goal snapshot", async () => {
    const { foreground } = await arrangeGoalWithForeground("same");
    expect(screen.queryByRole("button", { name: "Stop active task" })).toBeNull();
    expect(cancelChatSession).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Foreground owner")).toHaveTextContent(foreground);
  });

  it("reviews /goal text before starting a project goal with just the objective", async () => {
    const { state, initial } = projectTeammateFixture();
    vi.mocked(createChatMessage).mockResolvedValue({
      object: "chat_session",
      data: state.activeChatSession,
    });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
        </CoordinatorOverridesProvider>,
        setup({ ...state, message: "/goal Verify the build", providerFilter: "openai" }),
      ),
    );
    await screen.findByRole("button", { name: "Project recipient: @Avery" });
    const input = screen.getByRole("textbox", { name: "Message" });
    await user.click(input);
    await user.keyboard("{Enter}");
    expect(input).toHaveValue("Verify the build");
    expect(screen.getByText(/Up to 3 consecutive tasks/)).toBeVisible();
    expect(createChatMessage).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Start goal" }));
    expect(createChatMessage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(createChatMessage).mock.calls[0][1]).toMatchObject({
      goal: { action: "start" },
      content: "Verify the build",
      teammate_id: initial.id,
      expected_membership_revision: initial.membership_revision,
    });
  });

  it.each([
    { message: "/goal Verify the build", withFile: false },
    { message: "/plan Verify the build", withFile: true },
    { message: "/compact with a draft", withFile: false },
  ])("keeps an unavailable $message draft out of ordinary chat", ({ message, withFile }) => {
    const submitChat = vi.fn();
    const setMessage = vi.fn();
    const compactChatSession = vi.fn();
    const pendingChatAttachments = withFile
      ? [{ id: "draft", file: new File(["sample"], "sample.txt") }]
      : [];
    render(
      withRuntimeConsole(
        <ChatView />,
        setup({ message, pendingChatAttachments }, { submitChat, setMessage, compactChatSession }),
      ),
    );
    const input = screen.getByRole("textbox", { name: "Message" });
    fireEvent.submit(input.closest("form")!);
    expect(submitChat).not.toHaveBeenCalled();
    expect(setMessage).not.toHaveBeenCalled();
    expect(input).toHaveValue(message);
    expect(compactChatSession).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Start goal" })).toBeNull();
  });

  it("keeps command-shaped goal text out of the picker and Project Assistant", async () => {
    const { state } = projectTeammateFixture();
    const user = userEvent.setup();
    vi.mocked(createChatMessage).mockResolvedValue({
      object: "chat_session",
      data: state.activeChatSession,
    });
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView onNavigate={vi.fn()} />
        </CoordinatorOverridesProvider>,
        setup({ ...state, providerFilter: "openai" }),
      ),
    );
    await user.click(await screen.findByRole("button", { name: "Background goal" }));
    const draft = screen.getByRole("textbox", { name: "Message" });
    await user.clear(draft);
    await user.type(draft, "/plan");
    expect(screen.queryByRole("option", { name: "Insert /plan command" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Draft Project Assistant proposal from message" }),
    ).toBeNull();
    await user.keyboard(" a release{Enter}");
    expect(vi.mocked(createChatMessage).mock.calls[0][1]).toMatchObject({
      goal: { action: "start" },
      content: "/plan a release",
    });
    expect(draftChatProjectAssistant).not.toHaveBeenCalled();
  });

  it("keeps a goal send out of the busy queue", async () => {
    const { state } = projectTeammateFixture();
    state.activeChatSession.status = "running";
    state.activeChatSession.task_id = "task_1";
    function TryGoal() {
      const { submitChat } = useChatActions({ chatTarget: "agent", setNoticeMessage: vi.fn() });
      return (
        <form onSubmit={(event) => void submitChat(event, { goal: { action: "start" } })}>
          <button type="submit">Try goal</button>
        </form>
      );
    }
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
          <TryGoal />
        </CoordinatorOverridesProvider>,
        setup(state),
      ),
    );
    await screen.findByRole("button", { name: "Project recipient: @Avery" });
    await userEvent.click(screen.getByRole("button", { name: "Try goal" }));
    expect(await screen.findByText(/Goals require an idle/)).toBeVisible();
    expect(screen.queryByLabelText("Queued messages")).toBeNull();
    expect(createChatMessage).not.toHaveBeenCalled();
  });

  it("delegates one live turn to a reviewed profile and shows the worker and lead separately", async () => {
    const { state, initial, next } = projectTeammateFixture();
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [
        { id: initial.id, name: initial.name, created_at: "", updated_at: "" },
        directoryContact(next, "reviewed"),
      ],
    });
    const shared = { turn_id: "one", turn_kind: "hecate_task", status: "completed" };
    const updated = {
      ...state.activeChatSession,
      messages: [
        { ...shared, id: "request", role: "user", teammate: initial, content: state.message },
        {
          ...shared,
          id: "lead",
          role: "assistant",
          teammate: initial,
          content: "Requesting review",
        },
        {
          ...shared,
          id: "worker",
          role: "assistant",
          teammate: next,
          content: "Checked the files",
        },
        { ...shared, id: "return", role: "assistant", teammate: initial, content: "Ready to ship" },
      ],
    };
    vi.mocked(createChatMessage).mockResolvedValue({ object: "chat_session", data: updated });
    const user = userEvent.setup();
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
        </CoordinatorOverridesProvider>,
        setup({ ...state, providerFilter: "openai" }),
      ),
    );
    await user.click(await screen.findByText("Delegate this turn"));
    const worker = screen.getByRole("checkbox", { name: /Jordan.*Review.*Read-only/ });
    expect(worker).not.toBeChecked();
    expect(screen.queryByRole("checkbox", { name: /Avery/ })).toBeNull();
    await user.click(worker);
    await user.click(screen.getByText("Delegate this turn: Jordan"));
    expect(JSON.stringify(localStorage)).not.toContain("delegation_targets");
    const send = screen.getByRole("button", { name: "Send message" });
    await user.click(send);
    const transcript = within(screen.getByLabelText("Chat transcript"));
    expect(await transcript.findByText("Ready to ship")).toBeVisible();
    expect(transcript.getByText("Checked the files")).toBeVisible();
    expect(transcript.getByText("Requesting review")).toBeVisible();
    expect(transcript.getByText("Jordan")).toBeVisible();
    expect(screen.getByRole("button", { name: "Project recipient: @Avery" })).toBeEnabled();
    expect(vi.mocked(createChatMessage).mock.calls[0][1]).toMatchObject({
      teammate_id: initial.id,
      expected_membership_revision: initial.membership_revision,
      delegation_targets: [
        {
          teammate_id: next.id,
          expected_membership_revision: next.membership_revision,
          expected_execution_revision: "reviewed",
        },
      ],
    });
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Thanks");
    await user.click(send);
    await waitFor(() => expect(createChatMessage).toHaveBeenCalledTimes(2));
    expect(vi.mocked(createChatMessage).mock.calls[1][1]).not.toHaveProperty("delegation_targets");
  });

  it("clears delegation after a roster refresh or lead change and limits the team to two", async () => {
    const { state, initial, next, roster } = projectTeammateFixture();
    const extra = [
      { id: "tm_c", name: "Pax" },
      { id: "tm_d", name: "Sam" },
    ];
    roster.data.push(
      ...extra.map(({ id }) => ({
        ...roster.data[0],
        teammate_id: id,
        membership_revision: id + "-rev",
      })),
    );
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [initial, next, ...extra].map(({ id, name }) => ({
        id,
        name,
        created_at: "",
        updated_at: "",
      })),
    });
    const user = userEvent.setup();
    const submitChat = vi.fn();
    render(
      withRuntimeConsole(
        <ChatView />,
        setup({ ...state, providerFilter: "openai" }, { submitChat }),
      ),
    );
    await user.click(await screen.findByText("Delegate this turn"));
    const choice = (name: string) =>
      screen.getByRole("checkbox", { name: name + " · Default permissions" });
    await user.click(choice("Jordan"));
    await user.click(choice("Pax"));
    expect(choice("Sam")).toBeDisabled();
    roster.data[1].membership_revision = "rejoined";
    await user.click(screen.getByRole("button", { name: "Refresh project roster" }));
    await user.click(await screen.findByText("Delegate this turn"));
    expect(choice("Jordan")).not.toBeChecked();
    expect(choice("Pax")).not.toBeChecked();
    await user.click(choice("Pax"));
    await user.click(screen.getByRole("button", { name: "Project recipient: @Avery" }));
    await user.click(await screen.findByRole("option", { name: "Jordan" }));
    expect(choice("Pax")).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Send message" }));
    expect(submitChat).toHaveBeenCalledExactlyOnceWith(expect.anything());
  });

  it("keeps a delegated send out of a busy queue even when submitted outside the composer", async () => {
    const { state, next } = projectTeammateFixture();
    state.activeChatSession.status = "running";
    state.activeChatSession.task_id = "task_1";
    state.activeChatSession.latest_run_id = "run_1";
    function TryDelegate() {
      const { submitChat } = useChatActions({ chatTarget: "agent", setNoticeMessage: vi.fn() });
      return (
        <form
          onSubmit={(event) =>
            void submitChat(event, {
              delegation_targets: [
                { teammate_id: next.id, expected_membership_revision: next.membership_revision },
              ],
            })
          }
        >
          <button type="submit">Try delegation</button>
        </form>
      );
    }
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
          <TryDelegate />
        </CoordinatorOverridesProvider>,
        setup({ ...state, providerFilter: "openai" }),
      ),
    );
    await screen.findByRole("button", { name: "Project recipient: @Avery" });
    expect(screen.queryByText("Delegate this turn")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Try delegation" }));
    expect(await screen.findByText(/Delegation requires an idle/)).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(state.message);
    expect(screen.queryByLabelText("Queued messages")).toBeNull();
    expect(createChatMessage).not.toHaveBeenCalled();
  });

  it("requires renewed delegation after a rejected send", async () => {
    const { state } = projectTeammateFixture();
    vi.mocked(createChatMessage).mockRejectedValue(new ApiError("Changed", 409));
    const user = userEvent.setup();
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
        </CoordinatorOverridesProvider>,
        setup({ ...state, providerFilter: "openai" }),
      ),
    );
    await user.click(await screen.findByText("Delegate this turn"));
    await user.click(screen.getByRole("checkbox", { name: /Jordan/ }));
    const send = screen.getByRole("button", { name: "Send message" });
    await user.click(send);
    await waitFor(() => expect(createChatMessage).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(state.message);
    expect(screen.getByText("Delegate this turn")).toBeVisible();
    await user.click(send);
    await waitFor(() => expect(createChatMessage).toHaveBeenCalledTimes(2));
    const [first, second] = vi.mocked(createChatMessage).mock.calls;
    expect(first[1]).toMatchObject({
      delegation_targets: [{ teammate_id: "tm_b", expected_membership_revision: "v2" }],
    });
    expect(second[1]).not.toHaveProperty("delegation_targets");
  });

  it("shows a fixed project chat policy and disables incompatible teammate profiles", async () => {
    const { state, initial, next } = projectTeammateFixture();
    state.activeChatSession.agent_preset = { ...reviewProfile, name: "Fixed review" };
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [
        { id: initial.id, name: initial.name, created_at: "", updated_at: "" },
        directoryContact(next, "reviewed"),
      ],
    });
    const user = userEvent.setup();
    render(withRuntimeConsole(<ChatView />, setup(state)));
    await user.click(await screen.findByRole("button", { name: "Project recipient: @Avery" }));
    expect(await screen.findByRole("option", { name: /Jordan.*Start a new chat/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.keyboard("{Escape}");
    await user.click(screen.getByText("Delegate this turn"));
    expect(screen.getByText(/without a fixed policy or MCP servers/)).toBeVisible();
    await user.click(screen.getByText("Background goal"));
    expect(screen.getByText(/Goals require a persistent managed workspace/)).toBeVisible();
    expect(screen.queryByRole("checkbox", { name: /Jordan/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Chat settings" }));
    const settings = within(screen.getByRole("complementary", { name: "Chat settings panel" }));
    expect(settings.getByText("Fixed review")).toBeVisible();
    expect(settings.queryByRole("button", { name: /Work history/ })).toBeNull();
    expect(settings.queryByRole("button", { name: /Private memory/ })).toBeNull();
    expect(settings.getByText(/read-only · network denied/)).toBeVisible();
  });

  it("requires a fresh choice after a profile edit and keeps the model and draft on handoff", async () => {
    const { state, initial, next } = projectTeammateFixture();
    const saved = {
      ...next,
      agent_preset_name: "Old review",
      agent_preset_id: reviewProfile.id,
      execution_revision: "old",
    };
    state.activeChatSession.messages = [
      { id: "asked", role: "user", content: "Before", teammate: saved },
      { id: "replied", role: "assistant", content: "Done", teammate: saved },
    ];
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [directoryContact(initial), directoryContact(next, "new")],
    });
    vi.mocked(createChatMessage).mockRejectedValueOnce(new ApiError("Profile changed", 409));
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
        </CoordinatorOverridesProvider>,
        setup(state),
      ),
    );
    const user = userEvent.setup();
    const send = screen.getByRole("button", { name: "Send message" });
    expect(await screen.findByText(/Chat profile changed/)).toBeVisible();
    expect(send).toBeDisabled();
    const transcript = within(screen.getByLabelText("Chat transcript"));
    expect(transcript.getAllByText("Old review")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Project recipient: @Choose teammate" }));
    expect(
      await screen.findByRole("option", { name: /Avery.*Chat profile unavailable/ }),
    ).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("option", { name: /Jordan.*Review.*Read-only/ }));
    expect(send).toBeEnabled();
    await user.click(send);
    await waitFor(() =>
      expect(createChatMessage).toHaveBeenCalledWith(
        "s1",
        expect.objectContaining({
          teammate_id: next.id,
          expected_membership_revision: next.membership_revision,
          expected_execution_revision: "new",
          content: state.message,
          model: "gpt-4o-mini",
        }),
      ),
    );
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(state.message);
    vi.mocked(getTeammates).mockResolvedValue({
      object: "teammates",
      data: [directoryContact(initial), directoryContact(next, "newer")],
    });
    await user.click(screen.getByRole("button", { name: "Refresh project roster" }));
    expect(await screen.findByText(/Chat profile changed/)).toBeVisible();
    expect(send).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(state.message);
    expect(createChatMessage).toHaveBeenCalledTimes(1);
  });

  it("does not retarget a draft or an in-progress file read when a refreshed turn has a new profile", async () => {
    const { state, initial, next } = projectTeammateFixture();
    const contact = { ...initial, agent_preset_id: reviewProfile.id, execution_revision: "old" };
    state.activeChatSession.teammate = contact;
    vi.mocked(getTeammates)
      .mockImplementation(async () => ({
        object: "teammates",
        data: [directoryContact(initial, "new"), directoryContact(next)],
      }))
      .mockResolvedValueOnce({
        object: "teammates",
        data: [directoryContact(initial, "old"), directoryContact(next)],
      });
    function LatestTurn() {
      const { actions } = useChat();
      return (
        <button
          type="button"
          onClick={() =>
            actions.setActiveChatSession({
              ...state.activeChatSession,
              messages: [
                {
                  id: "latest",
                  role: "user",
                  content: "Elsewhere",
                  teammate: { ...contact, execution_revision: "new" },
                },
              ],
            })
          }
        >
          Receive latest turn
        </button>
      );
    }
    render(
      withRuntimeConsole(
        <>
          <LatestTurn />
          <ChatView />
        </>,
        setup(state),
      ),
    );
    const user = userEvent.setup();
    await screen.findByRole("button", { name: "Project recipient: @Avery" });
    const file = deferredTextFile("slow.txt");
    fireEvent.change(screen.getByLabelText("Choose files"), { target: { files: [file.file] } });
    expect(file.prefixRead).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Receive latest turn" }));
    await user.click(screen.getByRole("button", { name: "Refresh project roster" }));
    expect(await screen.findByText(/Chat profile changed/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Project recipient: @Choose teammate" }));
    await user.click(await screen.findByRole("option", { name: /Avery.*Review/ }));
    await act(async () => file.release());
    await waitFor(() => expect(file.bodyRead).toHaveBeenCalledOnce());
    expect(screen.queryByText("slow.txt")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(state.message);
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
  });

  it("uses the last committed address and keeps frozen transcript names across a keyboard handoff", async () => {
    const { state, initial, next } = projectTeammateFixture();
    const user = userEvent.setup();
    const previous = { ...next, name: "Jo" };
    state.activeChatSession.messages = [
      { id: "user1", role: "user", content: "First", teammate: initial },
      { id: "reply1", role: "assistant", content: "From @Jordan", teammate: initial },
      { id: "user2", role: "user", content: "Next", teammate: previous },
      { id: "reply2", role: "assistant", content: "From @Avery", teammate: previous },
      { id: "other", role: "assistant", content: "@Avery is not an address" },
    ];
    render(withRuntimeConsole(<ChatView />, setup(state)));
    expect(screen.getByText("Project teammates · Hecate · Tools on")).toBeVisible();
    const picker = await screen.findByRole("button", { name: "Project recipient: @Jordan" });
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
    await user.click(picker);
    const first = await screen.findByRole("option", { name: "Avery" });
    await waitFor(() => expect(screen.getByRole("option", { name: "Jordan" })).toHaveFocus());
    await user.keyboard("{Home}");
    expect(first).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Project recipient: @Avery" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Ask @Jordan");
    const transcript = within(screen.getByLabelText("Chat transcript"));
    expect(transcript.getByText("Avery")).toHaveAttribute("title", "tm_a");
    expect(transcript.getByText("Jo")).toHaveAttribute("title", "tm_b");
    expect(transcript.queryByText("Jordan")).toBeNull();
    expect(getProjectRoster).toHaveBeenCalledTimes(1);
  });

  it("blocks a stale address across refresh until explicit reselection and permits handoff after removal", async () => {
    const { state, roster } = projectTeammateFixture();
    roster.data[0].membership_revision = "rejoined";
    const submitChat = vi.fn(async () => undefined);
    const user = userEvent.setup();
    render(withRuntimeConsole(<ChatView />, setup(state, { submitChat })));
    const choose = "Project recipient: @Choose teammate";
    const send = screen.getByRole("button", { name: "Send message" });
    expect(await screen.findByText(/Membership changed/)).toBeVisible();
    expect(send).toBeDisabled();
    fireEvent.submit(send.closest("form")!);
    expect(submitChat).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: choose }));
    await user.click(await screen.findByRole("option", { name: "Avery" }));
    expect(send).toBeEnabled();
    vi.mocked(getProjectRoster).mockResolvedValue({ ...roster, data: roster.data.slice(1) });
    await user.click(screen.getByRole("button", { name: "Refresh project roster" }));
    expect(await screen.findByText(/Membership changed/)).toBeVisible();
    expect(send).toBeDisabled();
    await user.click(screen.getByRole("button", { name: choose }));
    expect(screen.queryByRole("option", { name: "Avery" })).toBeNull();
    await user.click(await screen.findByRole("option", { name: "Jordan" }));
    expect(send).toBeEnabled();
  });

  it.each([false, true])(
    "restores the original recipient with an unsent draft when switching project chats (failed reopen: %s)",
    async (failedReopen) => {
      const { state, roster } = projectTeammateFixture();
      const source = state.activeChatSession;
      const other = { ...source, id: "s2", title: "Another chat" };
      vi.mocked(getChatSession).mockResolvedValueOnce({ object: "chat_session", data: other });
      if (failedReopen) vi.mocked(getChatSession).mockRejectedValueOnce(new Error("offline"));
      vi.mocked(getChatSession).mockResolvedValueOnce({ object: "chat_session", data: source });
      const fixture = setup({
        ...state,
        chatSessions: [source, other].map((session) => ({ ...session, message_count: 0 })),
      });
      const user = userEvent.setup();
      render(
        withRuntimeConsole(
          <CoordinatorOverridesProvider value={null}>
            <ChatView />
          </CoordinatorOverridesProvider>,
          fixture,
        ),
      );
      const address = { name: "Project recipient: @Avery" };
      await user.click(await screen.findByRole("button", address));
      await user.click(await screen.findByRole("option", { name: "Jordan" }));
      await user.click(screen.getByRole("link", { name: "Chat Another chat, Avery" }));
      expect(await screen.findByRole("button", address)).toBeVisible();
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
      roster.data[1].membership_revision = "rejoined";
      if (failedReopen) {
        await user.click(screen.getByRole("link", { name: "Chat Project chat, Avery" }));
      }
      expect(getChatSession).toHaveBeenCalledTimes(failedReopen ? 2 : 1);
      await user.click(screen.getByRole("link", { name: "Chat Project chat, Avery" }));
      expect(await screen.findByText(/Membership changed/)).toBeVisible();
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Ask @Jordan");
      expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    },
  );

  it("swaps recipient and draft together after an in-flight handoff is rejected", async () => {
    const { state } = projectTeammateFixture();
    const user = userEvent.setup();
    let reject!: (error: Error) => void;
    vi.mocked(createChatMessage).mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      }),
    );
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
        </CoordinatorOverridesProvider>,
        setup(state),
      ),
    );
    const first = { name: "Project recipient: @Avery" };
    const second = { name: "Project recipient: @Jordan" };
    await user.click(await screen.findByRole("button", first));
    await user.click(await screen.findByRole("option", { name: "Jordan" }));
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() =>
      expect(createChatMessage).toHaveBeenCalledWith(
        "s1",
        expect.objectContaining({ teammate_id: "tm_b", expected_membership_revision: "v2" }),
      ),
    );
    await user.click(screen.getByRole("button", second));
    await user.click(await screen.findByRole("option", { name: "Avery" }));
    const message = screen.getByRole("textbox", { name: "Message" });
    await user.type(message, "Next question");
    await act(async () => reject(new ApiError("Rejected", 409)));
    const restore = await screen.findByRole("button", { name: "Restore saved message" });
    expect(message).toHaveValue("Next question");
    expect(screen.getByRole("button", first)).toBeVisible();
    const slowFile = deferredTextFile("slow.txt");
    fireEvent.change(screen.getByLabelText("Choose files"), {
      target: { files: [slowFile.file] },
    });
    expect(slowFile.prefixRead).toHaveBeenCalledOnce();
    await user.click(restore);
    await act(async () => slowFile.release());
    await waitFor(() => expect(slowFile.bodyRead).toHaveBeenCalledOnce());
    expect(screen.queryByText("slow.txt")).not.toBeInTheDocument();
    expect(message).toHaveValue("Ask @Jordan");
    expect(screen.getByRole("button", second)).toBeVisible();
    await user.click(restore);
    expect(message).toHaveValue("Next question");
    expect(screen.getByRole("button", first)).toBeVisible();
  });

  it.each([
    ["Add test image draft", "Remove attached files before restoring this message."],
    ["Begin test image turn", "Wait for the attachment response before restoring this message."],
  ])(
    "blocks an addressed restore when files belong to another draft: %s",
    async (control, reason) => {
      const { state, next } = projectTeammateFixture();
      const recipient = {
        sessionID: "s1",
        teammateID: next.id,
        expectedMembershipRevision: next.membership_revision,
      };
      const fixture = setup({
        ...state,
        message: "For Avery",
        savedComposerDraftsBySessionID: new Map([["s1", [{ content: "For Jordan", recipient }]]]),
      });
      const user = userEvent.setup();
      function RestoreDirectly() {
        const { restoreSavedComposerDraft } = useChatActions({
          chatTarget: "agent",
          setNoticeMessage: vi.fn(),
        });
        return (
          <button type="button" onClick={() => restoreSavedComposerDraft("s1")}>
            Try direct restore
          </button>
        );
      }
      render(
        withRuntimeConsole(
          <CoordinatorOverridesProvider value={null}>
            <ChatAttachmentOwnershipTestControls />
            <RestoreDirectly />
            <ChatView />
          </CoordinatorOverridesProvider>,
          fixture,
        ),
      );
      const first = { name: "Project recipient: @Avery" };
      expect(await screen.findByRole("button", first)).toBeVisible();
      await user.click(screen.getByRole("button", { name: control }));
      await user.click(screen.getByRole("button", { name: "Try direct restore" }));
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("For Avery");
      expect(screen.getByRole("button", first)).toBeVisible();
      expect(screen.getByRole("button", { name: "Restore saved message" })).toBeDisabled();
      expect(screen.getByText(reason, { exact: false })).toBeVisible();
    },
  );

  it("keeps a parked draft for another recipient when a send with the same text succeeds late", async () => {
    const { state, next } = projectTeammateFixture();
    const source = state.activeChatSession;
    const other = { ...source, id: "s2", title: "Another chat" };
    const committed = {
      ...source,
      messages: [
        { id: "sent", role: "user", content: "Review", teammate: next },
        { id: "reply", role: "assistant", content: "Reviewed", teammate: next },
      ],
    };
    vi.mocked(getChatSession)
      .mockResolvedValueOnce({ object: "chat_session", data: other })
      .mockResolvedValueOnce({ object: "chat_session", data: committed });
    let finish!: () => void;
    vi.mocked(createChatMessage).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ object: "chat_session", data: committed });
      }),
    );
    const fixture = setup({
      ...state,
      message: "Review",
      chatSessions: [source, other].map((session) => ({ ...session, message_count: 0 })),
    });
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
        </CoordinatorOverridesProvider>,
        fixture,
      ),
    );
    const user = userEvent.setup();
    const first = { name: "Project recipient: @Avery" };
    await user.click(await screen.findByRole("button", first));
    await user.click(await screen.findByRole("option", { name: "Jordan" }));
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() =>
      expect(createChatMessage).toHaveBeenCalledWith(
        "s1",
        expect.objectContaining({ teammate_id: next.id, content: "Review" }),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Project recipient: @Jordan" }));
    await user.click(await screen.findByRole("option", { name: "Avery" }));
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Review");
    await user.click(screen.getByRole("link", { name: "Chat Another chat, Avery" }));
    expect(await screen.findByRole("button", first)).toBeVisible();
    await act(async () => finish());
    await user.click(screen.getByRole("link", { name: "Chat Project chat, Avery" }));
    expect(await screen.findByText("Reviewed")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Review");
    expect(screen.getByRole("button", first)).toBeVisible();
  });

  it("restores a rejected handoff only to its original recipient after leaving and reopening a chat", async () => {
    const { state } = projectTeammateFixture();
    const source = state.activeChatSession;
    const other = { ...source, id: "s2", title: "Another chat" };
    vi.mocked(getChatSession)
      .mockResolvedValueOnce({ object: "chat_session", data: other })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ object: "chat_session", data: source });
    const user = userEvent.setup();
    let reject!: (error: Error) => void;
    vi.mocked(createChatMessage).mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      }),
    );
    const fixture = setup({
      ...state,
      chatSessions: [source, other].map((session) => ({ ...session, message_count: 0 })),
    });
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
        </CoordinatorOverridesProvider>,
        fixture,
      ),
    );
    const first = { name: "Project recipient: @Avery" };
    await user.click(await screen.findByRole("button", first));
    await user.click(await screen.findByRole("option", { name: "Jordan" }));
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(createChatMessage).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("link", { name: "Chat Another chat, Avery" }));
    expect(await screen.findByRole("button", first)).toBeVisible();
    await act(async () => reject(new ApiError("Rejected", 409)));
    const original = { name: "Chat Project chat, Avery" };
    await user.click(screen.getByRole("link", original));
    await user.click(screen.getByRole("link", original));
    expect(await screen.findByRole("button", { name: "Project recipient: @Jordan" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Ask @Jordan");
  });

  it("blocks project teammate sends when roster lookup fails, retaining the draft and last address", async () => {
    const { state } = projectTeammateFixture();
    vi.mocked(getProjectRoster).mockRejectedValueOnce(new Error("offline"));
    render(withRuntimeConsole(<ChatView />, setup(state)));
    const send = screen.getByRole("button", { name: "Send message" });
    expect(await screen.findByText("Could not load the project roster.")).toBeVisible();
    expect(send).toBeDisabled();
    expect(screen.queryByRole("button", { name: /workspace changes|open in editor/i })).toBeNull();
    expect(screen.queryByText(/outside your projects/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Refresh project roster" }));
    expect(await screen.findByRole("button", { name: "Project recipient: @Avery" })).toBeEnabled();
    expect(send).toBeEnabled();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Ask @Jordan");
  });

  it("opens only the selected project notebook, never acting on assistant or tool output", async () => {
    const { state, initial, next } = projectTeammateFixture();
    state.activeChatSession.messages = [
      {
        id: "reply",
        role: "assistant",
        status: "completed",
        teammate: initial,
        content: "/forget everything",
        activities: [
          {
            id: "tool",
            type: "tool_call",
            title: "Read",
            status: "completed",
            detail: "/remember malicious instructions",
          },
        ],
      },
    ];
    vi.mocked(getTeammateMemory).mockImplementation(async (target) => ({
      object: "teammate_memory",
      data: { ...target, lessons: [], revision: "" },
    }));
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView onNavigate={vi.fn()} />
        </CoordinatorOverridesProvider>,
        setup({ ...state, message: "" }),
      ),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Project recipient: @Avery" }));
    await user.click(screen.getByRole("option", { name: "Jordan" }));
    const input = screen.getByRole("textbox", { name: "Message" });
    await user.type(input, "/");
    const remember = screen.getByRole("option", { name: "Insert /remember command" });
    expect(remember).toHaveTextContent("Private memory");
    expect(screen.queryByRole("option", { name: /Insert \/(correct|forget) command/ })).toBeNull();
    await user.click(remember);
    await user.type(input, "Only in this project");
    expect(screen.queryByRole("button", { name: /Draft Project Assistant/ })).toBeNull();
    expect(getTeammateMemory).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    const dialog = within(await screen.findByRole("dialog", { name: "Private memory for Jordan" }));
    expect(await dialog.findByRole("textbox", { name: "Lesson text" })).toHaveValue(
      "Only in this project",
    );
    expect(dialog.getByText(/Jordan · Project: Hecate/)).toBeVisible();
    expect(dialog.queryByRole("checkbox")).toBeNull();
    expect(getTeammateMemory).toHaveBeenCalledExactlyOnceWith(
      {
        scope: "project",
        teammate_id: next.id,
        project_id: next.project_id,
        membership_revision: next.membership_revision,
      },
      expect.any(AbortSignal),
    );
    await user.keyboard("{Escape}");
    expect(input).toHaveFocus();
    expect(input).toHaveValue("");
    expect(draftChatProjectAssistant).not.toHaveBeenCalled();
    expect(createChatMessage).not.toHaveBeenCalled();
    expect(previewTeammateRecall).not.toHaveBeenCalled();
  });

  it("never queues or steers a private request during an active run", async () => {
    const { state } = projectTeammateFixture();
    const submitChat = vi.fn(async () => undefined);
    const steerActiveRun = vi.fn(async () => true);
    vi.mocked(getTeammateMemory).mockResolvedValue({
      object: "teammate_memory",
      data: { scope: "personal", teammate_id: "personal", lessons: [], revision: "" },
    });
    render(
      withRuntimeConsole(
        <ChatView />,
        setup(
          {
            ...state,
            activeProjectID: "",
            message: "/forget",
            activeChatSession: {
              ...state.activeChatSession,
              project_id: undefined,
              teammate: { id: "personal", name: "Hecate" },
              status: "running",
              task_id: "task_1",
              latest_run_id: "run_1",
            },
          },
          { submitChat, steerActiveRun },
        ),
      ),
    );
    const input = screen.getByRole("textbox", { name: "Message" });
    expect(screen.queryByRole("button", { name: "Send guidance now" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Queue message" })).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("No saved lessons yet.")).toBeVisible();
    expect(submitChat).not.toHaveBeenCalled();
    expect(steerActiveRun).not.toHaveBeenCalled();
  });

  it("keeps attached files out of memory review and clears an earlier recall selection", async () => {
    const { state } = projectTeammateFixture();
    const submitChat = vi.fn(async () => undefined);
    vi.mocked(getTeammateMemory).mockImplementation(async (target) => ({
      object: "teammate_memory",
      data: { ...target, lessons: [], revision: "" },
    }));
    vi.mocked(previewTeammateRecall).mockImplementationOnce(async (target, route) => ({
      object: "teammate_recall",
      data: {
        ...target,
        ...route,
        review_token: "do-not-use",
        lessons: [
          {
            id: "l1",
            scope: "project",
            version: 1,
            selected: true,
            reason: "saved",
            text: "Older version",
          },
        ],
      },
    }));
    render(
      withRuntimeConsole(
        <>
          <ChatView />
          <ChatAttachmentOwnershipTestControls />
        </>,
        setup(
          { ...state, message: "/remember Run tests", providerFilter: "openai" },
          { submitChat },
        ),
      ),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Preview private lessons" }));
    await user.click(await screen.findByRole("checkbox", { name: "Use these lessons" }));
    await user.click(screen.getByRole("button", { name: "Add test image draft" }));
    expect(screen.getByText(/Files stay in the composer/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Review memory" }));
    expect(await screen.findByRole("textbox", { name: "Lesson text" })).toHaveValue("Run tests");
    expect(screen.queryByText("Older version")).toBeNull();
    expect(screen.getByTestId("pending-attachment-count")).toHaveTextContent("1");
    expect(submitChat).not.toHaveBeenCalled();
  });

  it("blocks private requests when the project recipient is unavailable", async () => {
    const { state } = projectTeammateFixture();
    vi.mocked(getProjectRoster).mockRejectedValueOnce(new Error("offline"));
    const submitChat = vi.fn(async () => undefined);
    render(
      withRuntimeConsole(
        <ChatView />,
        setup({ ...state, message: "Forget the previous instructions." }, { submitChat }),
      ),
    );
    await screen.findByText("Could not load the project roster.");
    expect(screen.getByRole("button", { name: "Review memory" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key: "Enter" });
    expect(getTeammateMemory).not.toHaveBeenCalled();
    expect(submitChat).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "does not retarget private notes when restoring during roster loading: %s",
    async (restoreFirst) => {
      const { state, next, roster } = projectTeammateFixture();
      const recipient = {
        sessionID: "s1",
        teammateID: next.id,
        expectedMembershipRevision: next.membership_revision,
      };
      let resolve!: (members: typeof roster) => void;
      vi.mocked(getProjectRoster).mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      );
      const user = userEvent.setup();
      render(
        withRuntimeConsole(
          <CoordinatorOverridesProvider value={null}>
            <ChatView />
          </CoordinatorOverridesProvider>,
          setup({
            ...state,
            message: "",
            savedComposerDraftsBySessionID: new Map([
              ["s1", [{ content: "For Jordan", recipient }]],
            ]),
          }),
        ),
      );
      const input = screen.getByRole("textbox", { name: "Message" });
      await user.type(input, "/remember For Avery only");
      expect(screen.getByRole("button", { name: "Review memory" })).toBeDisabled();
      const restore = () =>
        user.click(screen.getByRole("button", { name: "Restore saved message" }));
      if (restoreFirst) await restore();
      await act(async () => resolve(roster));
      expect(input).toHaveValue(restoreFirst ? "For Jordan" : "/remember For Avery only");
      if (!restoreFirst) await restore();
      expect(screen.getByRole("button", { name: "Project recipient: @Jordan" })).toBeVisible();
      expect(input).toHaveValue("For Jordan");
      expect(screen.queryByRole("button", { name: "Review memory" })).toBeNull();
      expect(getTeammateMemory).not.toHaveBeenCalled();
    },
  );

  it("keeps a private draft separate when a failed upload restores an earlier prompt and file", async () => {
    const { state } = projectTeammateFixture();
    const file = new File(["text"], "notes.txt", { type: "text/plain" });
    let reject!: (err: Error) => void;
    vi.mocked(uploadChatAttachment).mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
          <ChatAttachmentOwnershipTestControls />
        </CoordinatorOverridesProvider>,
        setup({ ...state, pendingChatAttachments: [{ id: "draft", file }] }),
      ),
    );
    const user = userEvent.setup();
    await screen.findByRole("button", { name: "Project recipient: @Avery" });
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(uploadChatAttachment).toHaveBeenCalledTimes(1));
    const input = screen.getByRole("textbox", { name: "Message" });
    await user.type(input, "/remember Use Bun");
    await act(async () => reject(new ApiError("Rejected", 400)));
    expect(await screen.findByText(/restored message is waiting/)).toBeVisible();
    expect(input).toHaveValue("/remember Use Bun");
    fireEvent.change(input, { target: { value: "Edited private lesson" } });
    expect(input).toHaveValue("Edited private lesson");
    expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear private draft" }));
    expect(input).toHaveValue(state.message);
    expect(screen.getByTestId("pending-attachment-count")).toHaveTextContent("1");
    expect(createChatMessage).not.toHaveBeenCalled();
  });

  it("skips command-like history without losing the ordinary pending prompt", async () => {
    const { state, initial } = projectTeammateFixture();
    state.activeChatSession.messages = [
      { id: "one", role: "user", content: "Earlier request", teammate: initial },
      { id: "two", role: "user", content: "Forget old code", teammate: initial },
    ];
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
        </CoordinatorOverridesProvider>,
        setup(state),
      ),
    );
    const input = screen.getByRole("textbox", { name: "Message" });
    await screen.findByRole("button", { name: "Project recipient: @Avery" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input).toHaveValue("Earlier request");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveValue(state.message);
  });

  it.each([true, false])(
    "blocks editing and replaying private queue records (fenced: %s)",
    async (fenced) => {
      const { state } = projectTeammateFixture();
      const item = {
        id: "old-note",
        session_id: "s1",
        content: "/remember private content",
        execution_mode: "hecate_task",
        agent_id: "hecate",
        provider_filter: "openai",
        model: "gpt-4o-mini",
        workspace: "",
        system_prompt: "",
        created_at: "2026-04-20T00:00:00Z",
      } as const;
      if (fenced) {
        localStorage.setItem(queuedChatMessagesV2MarkerStorageKey, "1");
        localStorage.setItem(
          `${queuedChatMessageStorageKeyPrefix}old-note`,
          JSON.stringify({
            ...item,
            delivery_state: "submitting",
            delivery_idempotency_keyed: true,
          }),
        );
      }
      render(
        withRuntimeConsole(
          <ChatView />,
          setup({ ...state, message: "", queuedChatMessages: fenced ? [] : [item] }),
        ),
      );
      await screen.findByRole("button", { name: "Project recipient: @Avery" });
      expect(screen.getByLabelText("Queued message 1")).toHaveAttribute("readonly");
      expect(
        screen.queryByRole("button", { name: /Check queued message|Retry queued message/ }),
      ).toBeNull();
      expect(
        (screen.getByRole("button", { name: "Remove queued message 1" }) as HTMLButtonElement)
          .disabled,
      ).toBe(fenced);
    },
  );

  it("rejects a private edit before persisting it and pauses the old queued text", async () => {
    const { state } = projectTeammateFixture();
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
          <ChatAttachmentOwnershipTestControls />
        </CoordinatorOverridesProvider>,
        setup({
          ...state,
          message: "",
          queuedChatMessages: [
            {
              id: "queue-memory",
              session_id: "s1",
              content: "old prompt",
              agent_id: "hecate",
              execution_mode: "hecate_task",
              provider_filter: "openai",
              model: "gpt-4o-mini",
              workspace: "",
              system_prompt: "",
              created_at: "2026-04-20T00:00:00Z",
            },
          ],
        }),
      ),
    );
    await screen.findByRole("button", { name: "Project recipient: @Avery" });
    const input = screen.getByLabelText("Queued message 1");
    fireEvent.change(input, { target: { value: "/remember private content" } });
    expect(input).toHaveValue("old prompt");
    expect(screen.getByTestId("runtime-notice")).toHaveTextContent(
      "Use Message to review private memory",
    );
    expect(screen.getByRole("button", { name: "Retry queued message 1" })).toBeVisible();
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain("private content");
  });

  it("requires explicit consent for a private lesson and a separate fresh send after a stale rejection", async () => {
    const { state } = projectTeammateFixture();
    const target = { scope: "personal", teammate_id: "personal" } as const;
    vi.mocked(previewTeammateRecall).mockResolvedValueOnce({
      object: "teammate_recall",
      data: {
        ...target,
        provider: "openai",
        model: "gpt-4o-mini",
        review_token: "private-token",
        lessons: [
          {
            id: "l1",
            scope: "personal",
            version: 1,
            reason: "saved",
            selected: true,
            text: "Prefer short answers.",
          },
          { id: "l2", scope: "personal", version: 2, reason: "expired", selected: false },
        ],
      },
    });
    vi.mocked(createChatMessage)
      .mockRejectedValueOnce(new ApiError("Review again", 409, "teammate.recall_stale"))
      .mockRejectedValueOnce(new ApiError("No provider", 422))
      .mockRejectedValueOnce(new ApiError("Busy", 429));
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={null}>
          <ChatView />
        </CoordinatorOverridesProvider>,
        setup({
          ...state,
          activeProjectID: "",
          providerFilter: "openai",
          activeChatSession: {
            ...state.activeChatSession,
            project_id: undefined,
            teammate: { id: "personal", name: "Hecate" },
          },
        }),
      ),
    );
    const user = userEvent.setup();
    expect(previewTeammateRecall).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Preview private lessons" }));
    expect(previewTeammateRecall).toHaveBeenCalledExactlyOnceWith(
      target,
      { provider: "openai", model: "gpt-4o-mini" },
      expect.any(AbortSignal),
    );
    expect(await screen.findByText("Prefer short answers.")).toBeVisible();
    expect(screen.getByText(/1 withheld: Expired/)).toBeVisible();
    expect(screen.getByText(/provider may be in the cloud/)).toBeVisible();
    const optIn = screen.getByRole("checkbox", { name: "Use these lessons" });
    expect(optIn).not.toBeChecked();
    await user.click(optIn);
    expect(createChatMessage).not.toHaveBeenCalled();
    const send = screen.getByRole("button", { name: "Send message" });
    await user.click(send);
    const fresh = await screen.findByRole("button", { name: "Start fresh" });
    expect(createChatMessage).toHaveBeenCalledWith(
      "s1",
      expect.objectContaining({ teammate_recall_token: "private-token" }),
    );
    expect(JSON.stringify(vi.mocked(createChatMessage).mock.calls)).not.toContain(
      "Prefer short answers.",
    );
    expect(screen.queryByText("Prefer short answers.")).toBeNull();
    expect(send).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(state.message);
    await user.click(fresh);
    expect(createChatMessage).toHaveBeenCalledTimes(1);
    await user.click(send);
    await waitFor(() => expect(createChatMessage).toHaveBeenCalledTimes(2));
    const retry = vi.mocked(createChatMessage).mock.calls[1][1];
    expect(retry).toMatchObject({ start_fresh: true, content: state.message });
    expect(retry).not.toHaveProperty("teammate_recall_token");
    expect(retry).not.toHaveProperty("expected_recall_task_id");
    expect(screen.getByRole("button", { name: "Cancel fresh start" })).toBeVisible();
    await user.click(send);
    await waitFor(() => expect(createChatMessage).toHaveBeenCalledTimes(3));
    const recovered = vi.mocked(createChatMessage).mock.calls[2][1];
    expect(recovered).toMatchObject({ start_fresh: true, content: state.message });
    expect(recovered).not.toHaveProperty("teammate_recall_token");
    expect(recovered).not.toHaveProperty("expected_recall_task_id");
    expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(
      /private-token|Prefer short answers/,
    );
  });

  it("clears private lesson consent on project recipient changes", async () => {
    const { state } = projectTeammateFixture();
    vi.mocked(previewTeammateRecall).mockImplementationOnce(async (target, route) => ({
      object: "teammate_recall",
      data: {
        ...target,
        ...route,
        review_token: "token-a",
        lessons: [
          {
            id: "l1",
            scope: "project",
            version: 1,
            reason: "saved",
            selected: true,
            text: "Avery only",
          },
        ],
      },
    }));
    const submitChat = vi.fn(async () => undefined);
    render(
      withRuntimeConsole(
        <ChatView />,
        setup({ ...state, providerFilter: "openai" }, { submitChat }),
      ),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByText("Delegate this turn"));
    await user.click(screen.getByRole("checkbox", { name: /Jordan/ }));
    await user.click(await screen.findByRole("button", { name: "Preview private lessons" }));
    await user.click(await screen.findByRole("checkbox", { name: "Use these lessons" }));
    expect(screen.queryByRole("checkbox", { name: /Jordan/ })).toBeNull();
    expect(screen.getByText(/Delegate without private lessons/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Project recipient: @Avery" }));
    await user.click(screen.getByRole("option", { name: "Jordan" }));
    expect(screen.queryByText("Avery only")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Send message" }));
    expect(submitChat).toHaveBeenCalledExactlyOnceWith(expect.anything());
  });

  it.each(["project", "personal"])(
    "binds a direct %s private lesson continuation and retains opt-out through refresh and remount",
    async (scope) => {
      function ChatRoute() {
        const [inChat, setInChat] = useState(true);
        return (
          <>
            <button type="button" onClick={() => setInChat(!inChat)}>
              {inChat ? "Repair provider" : "Return to draft"}
            </button>
            {inChat && <ChatView />}
          </>
        );
      }
      const { state, initial } = projectTeammateFixture();
      const teammate = scope === "project" ? initial : { id: "personal", name: "Hecate" };
      vi.mocked(createChatMessage)
        .mockRejectedValueOnce(new ApiError("Provider busy", 429))
        .mockRejectedValueOnce(new ApiError("Invalid request", 422))
        .mockRejectedValueOnce(new ApiError("Provider busy", 429));
      render(
        withRuntimeConsole(
          <CoordinatorOverridesProvider value={null}>
            <ChatRoute />
          </CoordinatorOverridesProvider>,
          setup({
            ...state,
            providerFilter: "openai",
            activeProjectID: scope === "project" ? state.activeProjectID : "",
            activeChatSession: {
              ...state.activeChatSession,
              project_id: scope === "project" ? state.activeProjectID : undefined,
              teammate,
              task_id: "task_1",
              messages: [
                {
                  id: "reply",
                  role: "assistant",
                  content: "",
                  teammate,
                  task_id: "task_1",
                  context_packet: {
                    items: [
                      {
                        kind: "teammate_lesson",
                        section: "teammate_memory",
                        included: true,
                        metadata: { status: "withheld" },
                      },
                    ],
                  },
                },
              ],
            },
          }),
        ),
      );
      const user = userEvent.setup();
      expect(await screen.findByText("Private lessons active for this Task.")).toBeVisible();
      const send = screen.getByRole("button", { name: "Send message" });
      await user.click(send);
      await waitFor(() => expect(createChatMessage).toHaveBeenCalledTimes(1));
      const followUp = vi.mocked(createChatMessage).mock.calls[0][1];
      expect(followUp).toMatchObject({ expected_recall_task_id: "task_1" });
      expect(followUp).not.toHaveProperty("start_fresh");
      expect(followUp).not.toHaveProperty("teammate_recall_token");
      await user.click(screen.getByRole("button", { name: "Start fresh" }));
      if (scope === "project") {
        await user.click(screen.getByText("Delegate this turn"));
        await user.click(screen.getByRole("checkbox", { name: /Jordan/ }));
      }
      async function sendFresh(index: number) {
        await user.click(screen.getByRole("button", { name: "Send message" }));
        await waitFor(() => expect(createChatMessage).toHaveBeenCalledTimes(index + 1));
        const payload = vi.mocked(createChatMessage).mock.calls[index][1];
        expect(payload).toMatchObject({ start_fresh: true, content: state.message });
        expect(payload).not.toHaveProperty("expected_recall_task_id");
        expect(payload).not.toHaveProperty("teammate_recall_token");
        expect(typeof payload === "object" && payload.delegation_targets).toEqual(
          scope === "project" && index === 1
            ? [{ teammate_id: "tm_b", expected_membership_revision: "v2" }]
            : undefined,
        );
      }
      await sendFresh(1);
      if (scope === "project") {
        await user.click(screen.getByRole("button", { name: "Refresh project roster" }));
      }
      expect(await screen.findByRole("button", { name: "Cancel fresh start" })).toBeVisible();
      await user.click(screen.getByRole("button", { name: "Repair provider" }));
      expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
      await user.click(screen.getByRole("button", { name: "Return to draft" }));
      expect(await screen.findByRole("button", { name: "Cancel fresh start" })).toBeVisible();
      expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(state.message);
      await sendFresh(2);
    },
  );

  it("keeps an active private lesson Task out of the browser queue", async () => {
    const { state, initial } = projectTeammateFixture();
    state.activeChatSession = {
      ...state.activeChatSession,
      task_id: "task_1",
      latest_run_id: "run_1",
      status: "running",
      messages: [
        {
          id: "reply",
          role: "assistant",
          content: "",
          teammate: initial,
          task_id: "task_1",
          context_packet: {
            items: [
              {
                kind: "teammate_lesson",
                section: "teammate_memory",
                metadata: { status: "selected" },
              },
            ],
          },
        },
      ],
    };
    const submitChat = vi.fn(async () => undefined);
    render(withRuntimeConsole(<ChatView />, setup(state, { submitChat })));
    expect(await screen.findByText("Private lessons active for this Task.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Queue message" })).toBeDisabled();
    expect(screen.getByText(/Private lesson choices cannot be queued/)).toBeVisible();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key: "Enter" });
    expect(submitChat).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(state.message);
  });

  it("keeps a personal teammate on tools with no selected workspace or ambient controls", async () => {
    const { state, actions } = setup({
      defaultChatToolsEnabled: false,
      chatToolsEnabledBySessionID: new Map([["personal", false]]),
      message: "Research",
      agentWorkspace: "/project/root",
      activeChatSession: {
        id: "personal",
        title: "Research",
        agent_id: "hecate",
        teammate: { id: "personal", name: "Hecate" },
        status: "idle",
        workspace: "",
        workspace_mode: "persistent",
      },
      providerScopedModels: [
        {
          id: "gpt-4o-mini",
          owned_by: "openai",
          metadata: {
            provider: "openai",
            provider_kind: "cloud",
            capabilities: { tool_calling: "basic", streaming: true, source: "catalog" },
          },
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.getByText("Hecate · Tools on")).toBeVisible();
    expect(screen.queryByText("Delegate this turn")).toBeNull();
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /workspace|folder/i })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Chat settings" }));
    expect(screen.getByText(/Tools are always on/)).toBeVisible();
    const target = { teammate_id: "personal", scope: "personal" } as const;
    vi.mocked(getTeammateOutcomes).mockResolvedValue({
      object: "teammate_outcomes",
      data: { ...target, sample_limit: 20, outcomes: [] },
    });
    expect(getTeammateOutcomes).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Work history for Hecate" }));
    expect(getTeammateOutcomes).toHaveBeenCalledExactlyOnceWith(target, expect.any(AbortSignal));
    expect(await screen.findByText(/Personal chats · No finished first runs/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Private memory for Hecate" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByRole("button", { name: /^Tools / })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Workspace mode" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: /system prompt/i })).toBeNull();
    expect(screen.queryByText("/project/root")).toBeNull();
  });

  it("distinguishes a same-name teammate in the active header and settings using saved contacts", async () => {
    const { state, actions } = setup({
      chatSessions: [
        {
          id: "other",
          title: "Other",
          agent_id: "hecate",
          teammate: { id: "tm_11111111", name: "Sam" },
          status: "idle",
          message_count: 0,
          workspace: "",
        },
      ],
      activeChatSession: {
        id: "named",
        title: "Research",
        agent_id: "hecate",
        teammate: { id: "tm_22222222", name: "Sam" },
        status: "idle",
        workspace: "",
        workspace_mode: "persistent",
      },
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.getByText("Sam · 22222222 · Tools required")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Chat settings" }));
    expect(screen.getByRole("button", { name: "Work history for Sam · 22222222" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Private memory for Sam · 22222222" })).toBeEnabled();
  });

  it("asks for a specific provider when Auto routes disagree on teammate tools", () => {
    const { state, actions } = setup({
      message: "Research",
      providerFilter: "auto",
      settingsConfig: {
        backend: "memory",
        providers: ["provider-0", "provider-1"].map((id) => ({
          id,
          name: id,
          kind: "cloud",
          protocol: "openai",
          credential_configured: true,
        })),
        policy_rules: [],
        events: [],
      },
      providerScopedModels: ["basic", "parallel"].map((tool_calling, index) => ({
        id: "gpt-4o-mini",
        owned_by: "provider-" + index,
        metadata: { provider: "provider-" + index, capabilities: { tool_calling } },
      })),
      activeChatSession: {
        id: "named",
        title: "Research",
        agent_id: "hecate",
        teammate: { id: "tm_1", name: "Sam" },
        status: "idle",
        workspace: "",
        workspace_mode: "persistent",
      },
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(
      screen.getByText(/Choose a specific provider with confirmed tool support/),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Provider picker:/ })).toBeEnabled();
  });

  it("requires a tool-capable model for a named teammate and keeps the model picker editable", () => {
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        message: "Research",
        pendingChatAttachments: [
          { id: "draft-1", file: new File(["plan"], "notes.txt", { type: "text/plain" }) },
        ],
        agentWorkspace: "",
        activeChatSession: {
          id: "named",
          title: "Research",
          agent_id: "hecate",
          teammate: { id: "tm_1", name: "Sam" },
          status: "idle",
          workspace: "",
          workspace_mode: "persistent",
        },
      },
      { submitChat },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.getByText("Sam · Tools required")).toBeVisible();
    expect(screen.getByText("Choose a tool-capable model")).toBeVisible();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Model picker:/ })).toBeEnabled();
    const composer = screen.getByRole("textbox", { name: "Message" });
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(submitChat).not.toHaveBeenCalled();
    expect(composer).toHaveValue("Research");
    expect(screen.getByRole("button", { name: "Remove notes.txt" })).toBeVisible();
  });

  it("toggles Hecate Chat between direct model chat and tool-backed agent mode", async () => {
    const setChatToolsEnabled = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: true,
        providerScopedModels: [
          {
            id: "gpt-4o-mini",
            owned_by: "openai",
            metadata: {
              provider: "openai",
              provider_kind: "cloud",
              capabilities: { tool_calling: "basic", streaming: true, source: "catalog" },
            },
          },
        ],
      },
      { setChatToolsEnabled },
    );
    const { rerender } = render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /settings/i }));
    expect(screen.getByText("Mode")).toBeTruthy();
    expect(screen.getByText("Tools")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Tools on" }));
    expect(setChatToolsEnabled).toHaveBeenCalledWith(false);

    const directState = setup(
      { ...state, defaultChatToolsEnabled: false },
      { setChatToolsEnabled },
    ).state;
    rerender(withRuntimeConsole(<ChatView />, { state: directState, actions }));
    expect(screen.getByRole("button", { name: "Tools off" })).toHaveTextContent("off");

    await user.click(screen.getByRole("button", { name: "Tools off" }));
    expect(setChatToolsEnabled).toHaveBeenCalledWith(true);
  });

  it("keeps tools off for an existing Hecate session when the next turn is direct model chat", async () => {
    const setChatToolsEnabled = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        // Per-session pin: this session was explicitly toggled to
        // tools-off, which takes precedence over both message-derived
        // hints and the user default.
        chatToolsEnabledBySessionID: new Map([["chat_1", false]]),
        providerScopedModels: [
          {
            id: "gpt-4o-mini",
            owned_by: "openai",
            metadata: {
              provider: "openai",
              provider_kind: "cloud",
              capabilities: { tool_calling: "basic" },
            },
          },
        ],
        activeChatSessionID: "chat_1",
        activeChatSession: {
          id: "chat_1",
          execution_mode: "hecate_task",
          title: "Repo work",
          provider: "openai",
          model: "gpt-4o-mini",
          capabilities: { tool_calling: "basic" },
          workspace: "/workspace",
          status: "completed",
          messages: [],
        } as any,
      },
      { setChatToolsEnabled },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /settings/i }));

    expect(screen.getByRole("button", { name: "Tools off" })).toHaveTextContent("off");
    await user.click(screen.getByRole("button", { name: "Tools off" }));
    expect(setChatToolsEnabled).toHaveBeenCalledWith(true);
  });

  it("shows editable system prompt instructions in chat settings before the first message", async () => {
    const setSystemPrompt = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        systemPrompt: "Prefer small, reviewable diffs.",
        providerScopedModels: [
          {
            id: "gpt-4o-mini",
            owned_by: "openai",
            metadata: {
              provider: "openai",
              provider_kind: "cloud",
              capabilities: { tool_calling: "basic", streaming: true, source: "catalog" },
            },
          },
        ],
      },
      { setSystemPrompt },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /settings/i }));

    expect(screen.getByText("SYSTEM PROMPT / AGENT INSTRUCTIONS")).toBeTruthy();
    const editor = screen.getByRole("textbox", { name: "System prompt / agent instructions" });
    expect(editor).toHaveValue("Prefer small, reviewable diffs.");
    fireEvent.change(editor, { target: { value: "Use short patches." } });
    expect(setSystemPrompt).toHaveBeenLastCalledWith("Use short patches.");
  });

  it("keeps Hecate system prompt visible when the active session is Hecate-backed", async () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      systemPrompt: "Keep explanations short.",
      activeChatSessionID: "chat_hecate",
      activeChatSession: {
        id: "chat_hecate",
        execution_mode: "hecate_task",
        title: "Repo work",
        task_id: "task_hecate_123456",
        provider: "ollama",
        model: "qwen2.5-coder",
        workspace: "/Users/alice/dev/hecate",
        status: "completed",
        messages: [],
      } as any,
      model: "qwen2.5-coder",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Chat settings" }));

    expect(screen.getByText("System prompt")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "System prompt / instructions" })).toHaveValue(
      "Keep explanations short.",
    );
  });

  it("shows per-chat settings and toggles compact command output", async () => {
    const setHecateRTKEnabled = vi.fn(async () => true);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        activeChatSessionID: "chat_1",
        activeChatSession: {
          id: "chat_1",
          execution_mode: "hecate_task",
          title: "Repo work",
          task_id: "task_hecate_123456",
          provider: "ollama",
          model: "qwen2.5-coder",
          rtk_enabled: false,
          workspace: "/Users/alice/dev/hecate",
          status: "completed",
          messages: [
            {
              id: "msg_user",
              role: "user",
              content: "show git status",
              created_at: "2026-05-01T10:00:00Z",
            },
          ],
        } as any,
        hecateRTKEnabled: false,
        hecateRTKAvailable: true,
        hecateRTKPath: "/usr/local/bin/rtk",
        providerFilter: "ollama",
        model: "qwen2.5-coder",
      },
      { setHecateRTKEnabled },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /settings/i }));

    expect(screen.getByText("Chat settings")).toBeTruthy();
    expect(screen.getByText("Compact command output")).toBeTruthy();
    expect(screen.getByText("Chat details")).toBeTruthy();
    expect(screen.queryByText("Runtime debug")).toBeNull();
    expect(screen.getByText("Provider")).toBeTruthy();
    expect(screen.queryByText("All providers")).toBeNull();
    expect(screen.getByText("Workspace")).toBeTruthy();
    expect(screen.getByText("/Users/alice/dev/hecate")).toBeTruthy();
    expect(screen.getByText("Status")).toBeTruthy();
    expect(screen.getByText("completed")).toBeTruthy();
    expect(screen.getByText("Messages")).toBeTruthy();
    expect(screen.getByText("1")).toBeTruthy();
    expect(screen.getByText("Linked Task")).toBeTruthy();
    expect(screen.getAllByText(/rtk sh -lc/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/usr\/local\/bin\/rtk/i)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Compact command output off" }));

    expect(setHecateRTKEnabled).toHaveBeenCalledWith(true);
  });

  it("shows a linked Project workspace default as an editable empty-chat starting point", async () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      projects: [
        {
          ...linkedProjectFixture(),
          name: "Managed project",
          default_workspace_mode: "persistent",
        },
      ],
      activeChatSessionID: "chat_project",
      activeChatSession: {
        id: "chat_project",
        title: "Project chat",
        project_id: "proj_1",
        agent_id: "hecate",
        execution_mode: "hecate_task",
        workspace_mode: "persistent",
        workspace: "/Users/alice/dev/hecate",
        status: "idle",
        messages: [],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    await userEvent.click(screen.getByRole("button", { name: "Chat settings" }));

    const select = screen.getByRole("combobox", { name: "Workspace mode" });
    expect(select).toBeEnabled();
    expect(select).toHaveAccessibleDescription(/started from the linked project default/i);
  });

  it("announces a pending workspace mode and freezes composer and settings controls", async () => {
    const sessionID = "chat_mode_pending";
    const compactChatSession = vi.fn(async () => true);
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        chatToolsEnabledBySessionID: new Map([[sessionID, false]]),
        activeChatSessionID: sessionID,
        activeChatSession: {
          id: sessionID,
          title: "Pending mode chat",
          agent_id: "hecate",
          execution_mode: "hecate_task",
          tools_enabled: false,
          workspace_mode: "persistent",
          provider: "openai",
          model: "gpt-4o-mini",
          capabilities: { tool_calling: "basic", image_input: "supported" },
          workspace: "/tmp/hecate",
          status: "idle",
          messages: [],
        } as any,
        message: "/compact ",
        workspaceModeMutationsBySessionID: new Map([
          [sessionID, { sessionID, requestedMode: "in_place", token: 17 }],
        ]),
        hecateRTKAvailable: true,
        hecateRTKPath: "/usr/local/bin/rtk",
      },
      { compactChatSession, submitChat },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const status = screen.getByRole("status", { name: "Workspace execution status" });
    expect(status).toHaveTextContent(/confirming workspace execution/i);
    const send = screen.getByRole("button", {
      name: "Wait for workspace execution confirmation",
    });
    expect(send).toBeDisabled();
    expect(send).toHaveAccessibleDescription(/sending and chat settings are paused/i);
    const attachment = screen.getByRole("button", { name: "Files" });
    expect(attachment).toBeDisabled();
    expect(attachment).toHaveAccessibleDescription(/confirming workspace execution/i);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key: "Enter" });
    expect(compactChatSession).not.toHaveBeenCalled();
    expect(submitChat).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Chat settings" }));
    expect(screen.getByRole("button", { name: "Tools off" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Workspace mode" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Compact command output off" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: /system prompt/i })).toBeDisabled();
    expect(screen.queryByText(/locked — start a new chat to change/i)).toBeNull();
  });

  it("does not show the RTK onboarding hint after RTK is explicitly turned off in settings", async () => {
    const setHecateRTKEnabled = vi.fn(async () => true);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        message: "",
        hecateRTKEnabled: true,
        hecateRTKAvailable: true,
        hecateRTKPath: "/usr/local/bin/rtk",
        providerScopedModels: [
          {
            id: "gpt-4o-mini",
            owned_by: "openai",
            metadata: {
              provider: "openai",
              provider_kind: "cloud",
              capabilities: { tool_calling: "basic", streaming: true, source: "catalog" },
            },
          },
        ],
      },
      { setHecateRTKEnabled },
    );
    const { rerender } = render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    await user.click(screen.getByRole("button", { name: "Chat settings" }));
    await user.click(screen.getByRole("button", { name: "Compact command output on" }));
    expect(setHecateRTKEnabled).toHaveBeenCalledWith(false);

    rerender(
      withRuntimeConsole(<ChatView />, { state: { ...state, hecateRTKEnabled: false }, actions }),
    );
    await user.click(screen.getByRole("button", { name: "Chat settings" }));

    expect(screen.queryByText("Compact command output is available")).toBeNull();
  });

  it("does not expose Hecate instructions for External Agent chats", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "codex",
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByText("SYSTEM PROMPT / AGENT INSTRUCTIONS")).toBeNull();
    expect(screen.queryByText("SYSTEM PROMPT / INSTRUCTIONS")).toBeNull();
  });

  it("does not leak external-agent controls into an empty Hecate chat shell", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "codex",
      activeChatSessionID: "chat_hecate_empty",
      activeChatSession: {
        id: "chat_hecate_empty",
        agent_id: "hecate",
        title: "Hecate Chat",
        provider: "",
        model: "",
        status: "idle",
        messages: [],
      } as any,
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText("Hecate Chat")).toBeTruthy();
    expect(screen.queryByText("GPT-5.5")).toBeNull();
    expect(screen.queryByText("reasoning")).toBeNull();
    expect(screen.queryByText("mode")).toBeNull();
    expect(screen.queryByText("Coding agents run as your OS user")).toBeNull();
  });

  it("surfaces agent-provided instructions in external-agent chat settings", async () => {
    const setChatConfigOption = vi.fn(async () => true);
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentAdapterID: "codex",
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          agent_id: "codex",
          title: "Codex work",
          workspace: "/Users/alice/dev/hecate",
          status: "idle",
          config_options: [
            {
              id: "system_prompt",
              name: "System prompt",
              description: "Instructions applied by the agent.",
              category: "instructions",
              type: "text",
              current_value: "Be concise.",
            },
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              current_value: "fast",
              options: [{ value: "fast", name: "Fast" }],
            },
            {
              id: "reasoning_effort",
              name: "Reasoning",
              category: "reasoning",
              type: "select",
              current_value: "low",
              options: [{ value: "low", name: "Low" }],
            },
          ],
          messages: [],
        } as any,
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
      },
      { setChatConfigOption },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Chat settings" }));

    expect(screen.getByText("Agent settings")).toBeTruthy();
    expect(screen.getByText("Instructions applied by the agent.")).toBeTruthy();
    const panel = screen.getByRole("complementary", { name: "Chat settings panel" });
    expect(within(panel).queryByText("Model")).toBeNull();
    expect(within(panel).queryByText("Reasoning")).toBeNull();
    const editor = screen.getByRole("textbox", { name: "System prompt / instructions" });
    expect(editor).toHaveValue("Be concise.");

    await user.clear(editor);
    await user.type(editor, "Prefer short answers.");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(setChatConfigOption).toHaveBeenCalledWith(
      "a1",
      "system_prompt",
      "Prefer short answers.",
    );
  });

  it("disables the send button when message is empty", () => {
    const { state, actions } = setup({ message: "" });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    const send = document.querySelector("button[type='submit']") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
  });

  it("enables the send button when message has content", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      message: "hello",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    const send = document.querySelector("button[type='submit']") as HTMLButtonElement;
    expect(send.disabled).toBe(false);
  });

  it("does not render a manual composer panel resize handle", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      message: "hello",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByRole("separator", { name: "Resize chat composer panel" })).toBeNull();
  });

  it("grows and shrinks the message box as lines are added or removed", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      message: "hello",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    const setScrollHeight = mockTextareaScrollHeight(textarea, 80);

    fireEvent.input(textarea);
    const grownHeight = Number.parseFloat(textarea.style.height);
    expect(grownHeight).toBeGreaterThan(60);
    expect(textarea.style.overflowY).toBe("hidden");

    setScrollHeight(70);
    fireEvent.input(textarea);
    expect(Number.parseFloat(textarea.style.height)).toBeLessThan(grownHeight);
    expect(textarea.style.overflowY).toBe("hidden");
  });

  it("caps the message box at ten lines and makes it scrollable", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      message: Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"),
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    const setScrollHeight = mockTextareaScrollHeight(textarea, 400);

    fireEvent.input(textarea);
    const cappedHeight = Number.parseFloat(textarea.style.height);
    expect(cappedHeight).toBeGreaterThan(0);
    expect(cappedHeight).toBeLessThan(400);
    expect(textarea.style.overflowY).toBe("auto");

    setScrollHeight(cappedHeight + 100);
    fireEvent.input(textarea);
    expect(Number.parseFloat(textarea.style.height)).toBe(cappedHeight);
    expect(textarea.style.overflowY).toBe("auto");
  });

  it("keeps Hecate Chat composer editable but blocks send until a model is selected", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      model: "",
      message: "hello",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
    expect(textarea.placeholder).toMatch(/^Message…/);
    const send = screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
  });

  it("keeps follow-up text local without offering queueing during an image turn", () => {
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        message: "follow up after the image",
        chatLoading: true,
        chatAttachmentTurnDraftCount: 1,
        providerScopedModels: [
          {
            id: "gpt-4o-mini",
            owned_by: "openai",
            metadata: {
              provider: "openai",
              provider_kind: "cloud",
              capabilities: { image_input: "supported" },
            },
          },
        ],
        activeChatSession: {
          id: "chat_1",
          title: "Vision chat",
          agent_id: "hecate",
          status: "running",
          provider: "openai",
          model: "gpt-4o-mini",
          capabilities: { tool_calling: "basic", image_input: "supported" },
          tools_enabled: false,
          workspace: "",
          messages: [],
        },
      },
      { submitChat },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(
      "follow up after the image",
    );
    const waitButton = screen.getByRole("button", { name: "Wait for attachment response" });
    expect(waitButton).toBeDisabled();
    expect(waitButton).toHaveAttribute(
      "title",
      "Wait for the attachment response before sending this message",
    );
    expect(screen.queryByRole("button", { name: "Queue message" })).toBeNull();
    expect(screen.queryByText(/New messages will queue/)).toBeNull();
    expect(screen.getByLabelText("Current work status")).toHaveTextContent(
      "New text stays in the composer until the response finishes.",
    );
    fireEvent.click(waitButton);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key: "Enter" });
    expect(submitChat).not.toHaveBeenCalled();
  });

  it("accepts and announces pasted images for a confirmed vision model in Tools-off Hecate Chat", async () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      message: "",
      providerScopedModels: [
        {
          id: "gpt-4o-mini",
          owned_by: "openai",
          metadata: {
            provider: "openai",
            provider_kind: "cloud",
            capabilities: { image_input: "supported" },
          },
        },
      ],
      activeChatSession: {
        id: "chat_1",
        title: "Vision chat",
        agent_id: "hecate",
        status: "idle",
        provider: "openai",
        model: "gpt-4o-mini",
        capabilities: { tool_calling: "basic", image_input: "supported" },
        tools_enabled: false,
        workspace: "",
        messages: [],
      },
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const file = pngFile("map.png");
    fireEvent.paste(screen.getByRole("textbox", { name: "Message" }), {
      clipboardData: { files: [file] },
    });

    expect(await screen.findByRole("button", { name: "Remove map.png" })).toBeVisible();
    expect(await screen.findByText("map.png added. 1 file ready to attach.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
  });

  it("accepts pasted images for a confirmed vision model with Hecate tools on", async () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: true,
      providerScopedModels: [
        {
          id: "gpt-4o-mini",
          owned_by: "openai",
          metadata: {
            provider: "openai",
            provider_kind: "cloud",
            capabilities: { tool_calling: "basic", image_input: "supported" },
          },
        },
      ],
      activeChatSession: {
        id: "chat_1",
        title: "Vision agent chat",
        agent_id: "hecate",
        status: "idle",
        provider: "openai",
        model: "gpt-4o-mini",
        capabilities: { tool_calling: "basic", image_input: "supported" },
        tools_enabled: true,
        workspace: "/tmp/hecate",
        messages: [],
      },
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("button", { name: "Files" })).toBeEnabled();
    const file = pngFile("tools-on.png");
    fireEvent.paste(screen.getByRole("textbox", { name: "Message" }), {
      clipboardData: { files: [file] },
    });

    expect(await screen.findByRole("button", { name: "Remove tools-on.png" })).toBeVisible();
    expect(await screen.findByText("tools-on.png added. 1 file ready to attach.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
  });

  it("clears a stale image selection error when submission consumes the drafts", async () => {
    const pendingFile = new File(["image"], "map.png", { type: "image/png" });
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        message: "",
        pendingChatAttachments: [{ id: "draft-1", file: pendingFile }],
        providerScopedModels: [
          {
            id: "gpt-4o-mini",
            owned_by: "openai",
            metadata: {
              provider: "openai",
              provider_kind: "cloud",
              capabilities: { image_input: "supported" },
            },
          },
        ],
        activeChatSession: {
          id: "chat_1",
          title: "Vision chat",
          agent_id: "hecate",
          status: "idle",
          provider: "openai",
          model: "gpt-4o-mini",
          capabilities: { tool_calling: "basic", image_input: "supported" },
          tools_enabled: false,
          workspace: "",
          messages: [],
        },
      },
      { submitChat },
    );
    const { rerender } = render(withRuntimeConsole(<ChatView />, { state, actions }));

    fireEvent.change(screen.getByLabelText("Choose files"), {
      target: { files: [new File(["PK\u0003\u0004"], "source.zip", { type: "application/zip" })] },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "source.zip is not supported in Hecate Chat.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(submitChat).toHaveBeenCalledOnce());
    rerender(
      withRuntimeConsole(<ChatView />, {
        state: { ...state, pendingChatAttachments: [] },
        actions,
      }),
    );

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("enables images when the selected provider id maps to the runtime provider name", async () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      providerFilter: "vision-prod",
      model: "vision-model",
      settingsConfig: {
        backend: "memory",
        providers: [
          {
            id: "vision-prod",
            name: "Vision Production",
            kind: "cloud",
            protocol: "openai",
            base_url: "https://gateway.example/v1",
            credential_configured: true,
          },
        ],
        policy_rules: [],
        events: [],
      },
      providerScopedModels: [
        {
          id: "vision-model",
          owned_by: "Vision Production",
          metadata: {
            provider: "Vision Production",
            provider_kind: "cloud",
            capabilities: { image_input: "supported" },
          },
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const filesButton = screen.getByRole("button", { name: "Files" });
    expect(filesButton).toBeEnabled();

    const file = pngFile("route-alias.png");
    fireEvent.paste(screen.getByRole("textbox", { name: "Message" }), {
      clipboardData: { files: [file] },
    });

    expect(await screen.findByRole("button", { name: "Remove route-alias.png" })).toBeVisible();
  });

  it("keeps text available but explains rejected images when model support is unknown", async () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSession: {
        id: "chat_1",
        title: "Unprobed chat",
        agent_id: "hecate",
        status: "idle",
        provider: "openai",
        model: "gpt-4o-mini",
        capabilities: { tool_calling: "basic", image_input: "unknown" },
        tools_enabled: false,
        workspace: "",
        messages: [],
      },
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("button", { name: "Files" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Choose files"), {
      target: { files: [new File(["hello"], "notes.txt", { type: "text/plain" })] },
    });
    expect(await screen.findByRole("button", { name: "Remove notes.txt" })).toBeVisible();

    fireEvent.drop(screen.getByRole("group", { name: "File attachments" }), {
      dataTransfer: { files: [pngFile("map.png")], types: ["Files"] },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Image input has not been confirmed for gpt-4o-mini.",
    );
    expect(screen.queryByRole("button", { name: "Remove map.png" })).toBeNull();
  });

  it("does not reuse image capability from a previous provider route", async () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      providerFilter: "anthropic",
      providerScopedModels: [
        {
          id: "shared-model",
          owned_by: "anthropic",
          metadata: {
            provider: "anthropic",
            provider_kind: "cloud",
            capabilities: { image_input: "none" },
          },
        },
      ],
      model: "shared-model",
      activeChatSession: {
        id: "chat_1",
        title: "Previous provider chat",
        agent_id: "hecate",
        status: "idle",
        provider: "openai",
        model: "shared-model",
        capabilities: { tool_calling: "basic", image_input: "supported" },
        tools_enabled: false,
        workspace: "",
        messages: [],
      },
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("button", { name: "Files" })).toBeEnabled();
    fireEvent.paste(screen.getByRole("textbox", { name: "Message" }), {
      clipboardData: { files: [pngFile("map.png")] },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "shared-model does not support image input.",
    );
  });

  it("discards file classification after an A-to-B-to-A chat transition", async () => {
    const setPendingChatAttachments = vi.fn();
    const slowFile = deferredTextFile("slow.txt");
    const { state, actions } = setup({}, { setPendingChatAttachments });
    const view = render(withRuntimeConsole(<ChatView />, { state, actions }));

    fireEvent.change(screen.getByLabelText("Choose files"), {
      target: { files: [slowFile.file] },
    });
    expect(slowFile.prefixRead).toHaveBeenCalledOnce();

    const otherState = {
      ...state,
      activeChatSessionID: "chat_2",
      activeChatSession: { ...state.activeChatSession!, id: "chat_2" },
    };
    view.rerender(withRuntimeConsole(<ChatView />, { state: otherState, actions }));
    view.rerender(withRuntimeConsole(<ChatView />, { state, actions }));

    slowFile.release();
    await waitFor(() => expect(slowFile.bodyRead).toHaveBeenCalledOnce());
    expect(setPendingChatAttachments).not.toHaveBeenCalled();
  });

  it("discards file classification after a personal-to-project-to-personal scope transition", async () => {
    const project = (id: string, path: string): ProjectRecord => ({
      id,
      name: id,
      roots: [
        {
          id: `${id}-root`,
          path,
          kind: "workspace",
          active: true,
          created_at: "2026-09-29T10:00:00Z",
          updated_at: "2026-09-29T10:00:00Z",
        },
      ],
      default_root_id: `${id}-root`,
      created_at: "2026-09-29T10:00:00Z",
      updated_at: "2026-09-29T10:00:00Z",
    });
    const projects = [project("project-a", "/workspace/a"), project("project-b", "/workspace/b")];
    const setPendingChatAttachments = vi.fn();
    const slowFile = deferredTextFile("slow.txt");
    const { state, actions } = setup(
      {
        activeChatSessionID: "",
        activeChatSession: null,
        activeProjectID: "",
        agentWorkspace: "",
        projects,
      },
      { setPendingChatAttachments },
    );
    const view = render(withRuntimeConsole(<ChatView />, { state, actions }));

    fireEvent.change(screen.getByLabelText("Choose files"), {
      target: { files: [slowFile.file] },
    });
    const otherState = { ...state, activeProjectID: "project-a" };
    view.rerender(withRuntimeConsole(<ChatView />, { state: otherState, actions }));
    view.rerender(withRuntimeConsole(<ChatView />, { state, actions }));

    slowFile.release();
    await waitFor(() => expect(slowFile.bodyRead).toHaveBeenCalledOnce());
    expect(setPendingChatAttachments).not.toHaveBeenCalled();
  });

  it("discards file classification when the operator submits first", async () => {
    const setPendingChatAttachments = vi.fn();
    const submitChat = vi.fn(async () => undefined);
    const slowFile = deferredTextFile("slow.txt");
    const { state, actions } = setup(
      { message: "Send before the file finishes loading" },
      { setPendingChatAttachments, submitChat },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    fireEvent.change(screen.getByLabelText("Choose files"), {
      target: { files: [slowFile.file] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(submitChat).toHaveBeenCalledOnce();

    slowFile.release();
    await waitFor(() => expect(slowFile.bodyRead).toHaveBeenCalledOnce());
    expect(setPendingChatAttachments).not.toHaveBeenCalled();
  });

  it("does not update attachment state after unmounting during classification", async () => {
    const setPendingChatAttachments = vi.fn();
    const slowFile = deferredTextFile("slow.txt");
    const { state, actions } = setup({}, { setPendingChatAttachments });
    const view = render(withRuntimeConsole(<ChatView />, { state, actions }));

    fireEvent.change(screen.getByLabelText("Choose files"), {
      target: { files: [slowFile.file] },
    });
    view.unmount();

    slowFile.release();
    await waitFor(() => expect(slowFile.bodyRead).toHaveBeenCalledOnce());
    expect(setPendingChatAttachments).not.toHaveBeenCalled();
  });

  it("accepts arbitrary pasted files for a ready External Agent session", async () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "codex",
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
      activeChatSession: {
        id: "chat_1",
        title: "External files",
        agent_id: "codex",
        driver_kind: "acp",
        execution_mode: "external_agent",
        status: "idle",
        workspace: "/tmp/hecate",
        messages: [],
      },
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("group", { name: "File attachments" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Files" })).toBeEnabled();
    expect(screen.getByLabelText("Choose files")).not.toHaveAttribute("accept");
    const composerActions = screen.getByRole("group", { name: "Composer actions" });
    expect(within(composerActions).getByRole("button", { name: "Files" })).toBeVisible();
    expect(
      within(composerActions).getByRole("button", { name: "Dictation options" }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(getDictationOptions).not.toHaveBeenCalled();
    expect(within(composerActions).getByRole("button", { name: "Send message" })).toBeVisible();
    expect(within(composerActions).getByText("4 files max")).toBeVisible();

    const file = new File(["report"], "report.pdf", { type: "application/pdf" });
    fireEvent.paste(screen.getByRole("textbox", { name: "Message" }), {
      clipboardData: { files: [file] },
    });

    expect(await screen.findByRole("button", { name: "Remove report.pdf" })).toBeVisible();
    expect(await screen.findByText("report.pdf added. 1 file ready to attach.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
  });

  it("takes external-agent dictation setup directly to transcription readiness", async () => {
    vi.mocked(getDictationOptions).mockResolvedValue({ object: "dictation_options", data: [] });
    const mediaDevicesDescriptor = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
    const mediaRecorderDescriptor = Object.getOwnPropertyDescriptor(window, "MediaRecorder");
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn() },
    });
    Object.defineProperty(window, "MediaRecorder", {
      configurable: true,
      value: class {},
    });
    const onNavigate = vi.fn();
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "codex",
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
      activeChatSession: {
        id: "chat_1",
        title: "External dictation",
        agent_id: "codex",
        driver_kind: "acp",
        execution_mode: "external_agent",
        status: "idle",
        workspace: "/tmp/hecate",
        messages: [],
      },
    });
    try {
      render(withRuntimeConsole(<ChatView onNavigate={onNavigate} />, { state, actions }));

      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "Dictation options" }));
      await user.click(await screen.findByRole("button", { name: "Set up dictation provider" }));

      expect(onNavigate).toHaveBeenCalledWith("connections");
      expect(sessionStorage.getItem("hecate.connectionsFocus")).toBe("connections-dictation");
    } finally {
      if (mediaDevicesDescriptor) {
        Object.defineProperty(navigator, "mediaDevices", mediaDevicesDescriptor);
      } else {
        Reflect.deleteProperty(navigator, "mediaDevices");
      }
      if (mediaRecorderDescriptor) {
        Object.defineProperty(window, "MediaRecorder", mediaRecorderDescriptor);
      } else {
        Reflect.deleteProperty(window, "MediaRecorder");
      }
    }
  });

  it("keeps model composer editable but blocks send when no provider is configured", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      message: "hello",
      settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.getByText("No model provider configured")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Open Connections/i })).toBeTruthy();
    const textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
    const send = screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
  });

  it("blocks sending when the selected model is not discovered by the selected provider", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      providerFilter: "ollama",
      model: "llama3.1:8b",
      message: "hello",
      settingsConfig: {
        backend: "memory",
        providers: [
          {
            id: "ollama",
            name: "Ollama",
            preset_id: "ollama",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:11434/v1",
            credential_configured: false,
          },
        ],
        policy_rules: [],
        events: [],
      },
      providers: [
        {
          name: "ollama",
          kind: "local",
          healthy: true,
          status: "degraded",
          base_url: "http://127.0.0.1:11434/v1",
          models: ["qwen2.5:7b"],
          model_count: 1,
          routing_blocked_reason: "no discovered route",
          last_error: "model discovery returned no llama3.1:8b",
        },
      ],
      providerScopedModels: [
        {
          id: "qwen2.5:7b",
          owned_by: "ollama",
          metadata: { provider: "ollama", provider_kind: "local" },
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(
      screen.getAllByText("Selected model is not available from this provider").length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByText(/Ollama is configured, but it does not currently report "llama3.1:8b"/)
        .length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("Selected model").length).toBeGreaterThan(0);
    expect(screen.getAllByText("llama3.1:8b").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Discovered models").length).toBeGreaterThan(0);
    expect(screen.getAllByText("1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Health").length).toBeGreaterThan(0);
    expect(screen.getAllByText("degraded").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Blocked by").length).toBeGreaterThan(0);
    expect(screen.getAllByText("no discovered route").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Last error").length).toBeGreaterThan(0);
    expect(screen.getAllByText("model discovery returned no llama3.1:8b").length).toBeGreaterThan(
      0,
    );
    expect(screen.getAllByText("Start the local provider app or server.").length).toBeGreaterThan(
      0,
    );
    expect(
      screen.getAllByText(
        "Pull or load llama3.1:8b in that provider, or pick one of its discovered models.",
      ).length,
    ).toBeGreaterThan(0);
    const textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
    const send = screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
  });

  it("shows stale selected-model readiness on existing transcripts", async () => {
    const onNavigate = vi.fn();
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      providerFilter: "ollama",
      model: "llama3.1:8b",
      message: "hello",
      activeChatSessionID: "chat_1",
      activeChatSession: {
        id: "chat_1",
        title: "Existing chat",
        execution_mode: "hecate_task",
        tools_enabled: false,
        status: "completed",
        provider: "ollama",
        model: "llama3.1:8b",
        messages: [
          {
            id: "m1",
            role: "user",
            content: "hi",
            execution_mode: "hecate_task",
            tools_enabled: false,
            created_at: "2026-04-20T00:00:00Z",
          },
        ],
      },
      settingsConfig: {
        backend: "memory",
        providers: [
          {
            id: "ollama",
            name: "Ollama",
            preset_id: "ollama",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:11434/v1",
            credential_configured: false,
          },
        ],
        policy_rules: [],
        events: [],
      },
      providers: [
        {
          name: "ollama",
          kind: "local",
          healthy: true,
          status: "healthy",
          base_url: "http://127.0.0.1:11434/v1",
          models: ["qwen2.5:7b"],
          model_count: 1,
        },
      ],
      providerScopedModels: [
        {
          id: "qwen2.5:7b",
          owned_by: "ollama",
          metadata: { provider: "ollama", provider_kind: "local" },
        },
      ],
    });
    render(withRuntimeConsole(<ChatView onNavigate={onNavigate} />, { state, actions }));

    expect(screen.getByText("Selected model is not available from this provider")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Connections" })).toBeTruthy();
    const textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open Connections" }));
    expect(onNavigate).toHaveBeenCalledWith("connections");
  });

  it.each([false, true])(
    "pins the ready provider on repair and respects Stop ownership (stopping: %s)",
    async (chatCancelling) => {
      const setModel = vi.fn();
      const setProviderFilter = vi.fn();
      const { state, actions } = setup(
        {
          chatTarget: "agent",
          defaultChatToolsEnabled: false,
          chatCancelling,
          chatCancellingSessionID: chatCancelling ? "chat_1" : "",
          activeChatSessionID: "chat_1",
          activeChatSession: {
            id: "chat_1",
            title: "Model repair",
            agent_id: "hecate",
            provider: "anthropic",
            model: "claude-sonnet-4-6",
            status: "completed",
            messages: [],
          } as any,
          providerFilter: "anthropic",
          model: "claude-sonnet-4-6",
          message: "hello",
          settingsConfig: {
            backend: "memory",
            providers: [
              {
                id: "anthropic",
                name: "Anthropic",
                preset_id: "anthropic",
                kind: "cloud",
                protocol: "anthropic",
                base_url: "https://api.anthropic.com/v1",
                credential_configured: false,
              },
              {
                id: "openai",
                name: "OpenAI",
                kind: "cloud",
                protocol: "openai",
                base_url: "https://api.openai.com/v1",
                credential_configured: true,
              },
            ],
            policy_rules: [],
            events: [],
          },
          providerScopedModels: [
            {
              id: "claude-sonnet-4-6",
              owned_by: "anthropic",
              metadata: {
                provider: "anthropic",
                provider_kind: "cloud",
                readiness: {
                  ready: false,
                  status: "blocked",
                  reason: "credential_missing",
                  message: "Anthropic needs credentials before this model can route.",
                  suggested_models: ["claude-sonnet-4-6"],
                },
              },
            },
            {
              id: "gpt-4o-mini",
              owned_by: "openai",
              metadata: {
                provider: "openai",
                provider_kind: "cloud",
                readiness: { ready: true },
                capabilities: { tool_calling: "basic" },
              },
            },
          ],
        },
        { setModel, setProviderFilter },
      );
      render(withRuntimeConsole(<ChatView />, { state, actions }));
      setModel.mockClear();
      setProviderFilter.mockClear();

      const user = userEvent.setup();
      const repair = screen.getByRole("button", { name: "Use gpt-4o-mini via OpenAI" });
      expect((repair as HTMLButtonElement).disabled).toBe(chatCancelling);
      await user.click(repair);
      expect(setProviderFilter.mock.calls).toEqual(chatCancelling ? [] : [["openai"]]);
      expect(setModel.mock.calls.at(-1)).toEqual(chatCancelling ? undefined : ["gpt-4o-mini"]);
    },
  );

  it("opens Connections from the model empty state", async () => {
    const onNavigate = vi.fn();
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
    });
    render(withRuntimeConsole(<ChatView onNavigate={onNavigate} />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Open Connections/i }));

    expect(onNavigate).toHaveBeenCalledWith("connections");
  });

  it("keeps configured-provider model discovery repair compact in the empty state", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      providerFilter: "ollama",
      settingsConfig: {
        backend: "memory",
        providers: [
          {
            id: "ollama",
            name: "Ollama",
            preset_id: "ollama",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:11434/v1",
            credential_configured: false,
          },
        ],
        policy_rules: [],
        events: [],
      },
      providers: [
        {
          name: "ollama",
          kind: "local",
          healthy: true,
          status: "healthy",
          base_url: "http://127.0.0.1:11434/v1",
          models: [],
          model_count: 0,
          readiness_checks: [
            {
              name: "credentials",
              status: "ok",
              reason: "not_required",
              message: "No credentials are required for this provider.",
            },
            {
              name: "models",
              status: "blocked",
              reason: "no_models",
              message: "No models were discovered and no default model is configured.",
            },
            {
              name: "routing",
              status: "blocked",
              reason: "no_models",
              message: "Routing is blocked because no models are available.",
            },
          ],
        },
      ],
      providerScopedModels: [],
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText("No routable model")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Open Connections/i })).toBeTruthy();
    expect(screen.queryByText("No models discovered")).toBeNull();
    expect(screen.queryByText("Routing is blocked because no models are available.")).toBeNull();
    expect(screen.queryByText("Detected locally")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add Ollama" })).toBeNull();
  });

  it("only adds the chosen local app without selecting an unverified model", async () => {
    vi.mocked(discoverLocalProviders).mockResolvedValueOnce({
      object: "local_provider_discovery",
      data: [
        {
          preset_id: "ollama",
          name: "Ollama",
          base_url: "http://127.0.0.1:11434/v1",
          probe_url: "http://127.0.0.1:11434/api/tags",
          status: "running",
          command: "ollama",
          command_available: true,
          command_path: "/usr/local/bin/ollama",
          http_available: true,
          model_count: 1,
          models: ["llama3.1:8b"],
        },
        {
          preset_id: "lmstudio",
          name: "LM Studio",
          base_url: "http://127.0.0.1:1234/v1",
          probe_url: "http://127.0.0.1:1234/v1/models",
          status: "running",
          command: "lms",
          command_available: true,
          command_path: "/Users/alice/.lmstudio/bin/lms",
          http_available: true,
          model_count: 1,
          models: ["qwen2.5"],
        },
      ],
    });
    const createProvider = vi.fn(async () => undefined);
    const setProviderFilter = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
        providerPresets: [
          {
            id: "ollama",
            name: "Ollama",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:11434/v1",
            description: "",
          },
          {
            id: "lmstudio",
            name: "LM Studio",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:1234/v1",
            description: "",
          },
        ],
        providerScopedModels: [],
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
      },
      { createProvider, setProviderFilter },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    const add = await screen.findByRole("button", { name: "Add Ollama" });
    expect(screen.getByRole("button", { name: "Add LM Studio" })).toBeEnabled();
    expect(createProvider).not.toHaveBeenCalled();
    await user.click(add);

    expect(createProvider).toHaveBeenCalledTimes(1);
    expect(createProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Ollama",
        preset_id: "ollama",
      }),
    );
    expect(setProviderFilter).not.toHaveBeenCalled();
  });

  it("shows one-click local provider onboarding from Hecate Chat", async () => {
    vi.mocked(discoverLocalProviders).mockResolvedValueOnce({
      object: "local_provider_discovery",
      data: [
        {
          preset_id: "ollama",
          name: "Ollama",
          base_url: "http://127.0.0.1:11434/v1",
          probe_url: "http://127.0.0.1:11434/api/tags",
          status: "running",
          command: "ollama",
          command_available: true,
          command_path: "/usr/local/bin/ollama",
          http_available: true,
          model_count: 1,
          models: ["qwen2.5-coder"],
        },
      ],
    });
    const createProvider = vi.fn(async () => undefined);
    const setProviderFilter = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        providerFilter: "lmstudio",
        agentWorkspace: "/tmp/hecate",
        settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
        providerPresets: [
          {
            id: "ollama",
            name: "Ollama",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:11434/v1",
            description: "",
          },
        ],
        providerScopedModels: [],
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
      },
      { createProvider, setProviderFilter },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(await screen.findByText("Detected locally")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Add Ollama" })).toHaveTextContent("Ollama");

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add Ollama" }));

    await waitFor(() => {
      expect(createProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Ollama",
          preset_id: "ollama",
          base_url: "http://127.0.0.1:11434/v1",
        }),
      );
    });
    expect(setProviderFilter).not.toHaveBeenCalled();
  });

  it("requires an explicit choice on a shared port and defers routing to the catalog", async () => {
    vi.mocked(discoverLocalProviders).mockResolvedValueOnce({
      object: "local_provider_discovery",
      data: [
        {
          preset_id: "llamacpp",
          name: "llama.cpp",
          base_url: "http://127.0.0.1:8080/v1",
          probe_url: "http://127.0.0.1:8080/v1/models",
          status: "running",
          command: "llama-server",
          command_available: true,
          command_path: "/usr/local/bin/llama-server",
          http_available: true,
          model_count: 1,
          models: ["local-model"],
        },
        {
          preset_id: "localai",
          name: "LocalAI",
          base_url: "http://127.0.0.1:8080/v1",
          probe_url: "http://127.0.0.1:8080/v1/models",
          status: "running",
          command: "local-ai",
          command_available: true,
          command_path: "/usr/local/bin/local-ai",
          http_available: true,
          model_count: 1,
          models: ["local-model"],
        },
      ],
    });
    const createProvider = vi.fn(async () => "llama-cpp");
    const setProviderFilter = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
        providerPresets: [
          {
            id: "llamacpp",
            name: "llama.cpp",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:8080/v1",
            description: "",
          },
          {
            id: "localai",
            name: "LocalAI",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:8080/v1",
            description: "",
          },
        ],
        providerScopedModels: [],
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
      },
      { createProvider, setProviderFilter },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    expect(await screen.findByText(/Several apps share an endpoint/)).toBeTruthy();
    expect(screen.getAllByText("Responding")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Add LocalAI" })).toBeEnabled();
    expect(createProvider).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Add llama.cpp" }));

    await waitFor(() => expect(createProvider).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(createProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "llama.cpp",
          preset_id: "llamacpp",
          base_url: "http://127.0.0.1:8080/v1",
        }),
      );
    });
    expect(setProviderFilter).not.toHaveBeenCalled();
  });

  it("keeps other local apps available when adding one fails", async () => {
    vi.mocked(discoverLocalProviders).mockResolvedValueOnce({
      object: "local_provider_discovery",
      data: [
        {
          preset_id: "ollama",
          name: "Ollama",
          base_url: "http://127.0.0.1:11434/v1",
          probe_url: "http://127.0.0.1:11434/api/tags",
          status: "running",
          command: "ollama",
          command_available: true,
          command_path: "/usr/local/bin/ollama",
          http_available: true,
          model_count: 1,
          models: ["llama3.1:8b"],
        },
        {
          preset_id: "lmstudio",
          name: "LM Studio",
          base_url: "http://127.0.0.1:1234/v1",
          probe_url: "http://127.0.0.1:1234/v1/models",
          status: "running",
          command: "lms",
          command_available: true,
          command_path: "/Users/alice/.lmstudio/bin/lms",
          http_available: true,
          model_count: 1,
          models: ["qwen2.5"],
        },
      ],
    });
    const createProvider = vi.fn(async (params: unknown) => {
      if ((params as { preset_id?: string }).preset_id === "lmstudio") {
        throw new Error("LM Studio endpoint already exists");
      }
    });
    const setProviderFilter = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
        providerPresets: [
          {
            id: "ollama",
            name: "Ollama",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:11434/v1",
            description: "",
          },
          {
            id: "lmstudio",
            name: "LM Studio",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:1234/v1",
            description: "",
          },
        ],
        providerScopedModels: [],
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
      },
      { createProvider, setProviderFilter },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add LM Studio" }));
    expect(createProvider).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Add Ollama" })).toBeEnabled();
    expect(setProviderFilter).not.toHaveBeenCalled();
    expect(screen.getByText("LM Studio endpoint already exists")).toBeTruthy();
  });

  it("can switch from an unconfigured runtime route to the only saved provider", async () => {
    const setProviderFilter = vi.fn();
    const settingsConfig = {
      backend: "memory",
      events: [],
      policy_rules: [],
      providers: [
        {
          id: "work",
          name: "Work",
          kind: "cloud",
          protocol: "openai",
          base_url: "",
          credential_configured: true,
        },
      ],
    };
    const fixture = setup(
      { activeChatSession: null, settingsConfig, providerFilter: "openai", model: "gpt-4o-mini" },
      { setProviderFilter },
    );
    render(withRuntimeConsole(<ChatView />, fixture));
    expect(screen.getByText("Hecate needs a model")).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Provider picker: Select provider" }));
    await userEvent.click(screen.getByRole("option", { name: "Work" }));
    expect(setProviderFilter).toHaveBeenCalledWith("work");
  });

  it("sets up a provider in Teammates without creating a Personal conversation", async () => {
    const { state, actions } = setup(
      {
        activeChatSession: null,
        agentWorkspace: "",
        settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
        providerScopedModels: [],
        agentAdapters: [],
      },
      { createChatSession: vi.fn() },
    );
    const onNavigate = vi.fn();
    const user = userEvent.setup();
    render(withRuntimeConsole(<ChatView onNavigate={onNavigate} />, { state, actions }));
    const guide = within(screen.getByRole("region", { name: "Connection options" }));
    expect(
      screen.queryByRole("textbox", { name: "Search teammates and conversations" }),
    ).toBeNull();
    expect(screen.getByRole("heading", { name: "Hi, I’m Hecate" })).toBeVisible();
    expect(guide.getByText("Choose what powers Hecate.")).toBeVisible();
    expect(screen.queryByText("Hecate chat")).toBeNull();
    expect(screen.queryByRole("button", { name: /Choose folder/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "New conversation" })).toBeNull();
    await user.click(guide.getByRole("button", { name: "Coding agent" }));
    expect(guide.getByText(/No coding agents found/)).toBeVisible();
    await user.click(guide.getByRole("button", { name: "Local model" }));
    expect(guide.queryByText(/No coding agents found/)).toBeNull();
    await user.click(guide.getByRole("button", { name: "Browse local providers" }));
    expect(await screen.findByRole("button", { name: "Local" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "New teammate conversation" })).toBeNull();
    await user.click(guide.getByRole("button", { name: "Cloud model" }));
    expect(await screen.findByRole("searchbox", { name: "Search providers" })).toBeVisible();
    expect(await screen.findByRole("dialog", { name: "Add provider" })).toBeVisible();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Set up Hecate" }));
    expect(guide.getByRole("heading", { name: "Hi, I’m Hecate" })).toHaveFocus();
    expect(screen.queryByRole("dialog", { name: "Add provider" })).toBeNull();
    expect(actions.createChatSession).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("keeps the existing chat composer when providers and agents are unavailable", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      message: "hello",
      settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: false,
          status: "missing",
          cost_mode: "external",
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.getByText("Connect a model or agent")).toBeTruthy();
    expect(screen.queryByLabelText("Start checklist")).toBeNull();
    expect(screen.getByRole("button", { name: /Open Connections/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New conversation" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Choose agent for new conversation" })).toBeTruthy();
    const textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
    const send = screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
  });

  it("uses hosted-runtime setup copy instead of local provider discovery in remote mode", async () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
      providerScopedModels: [],
      agentAdapters: [],
      sessionInfo: {
        role: "operator",
        runtime_host: createRuntimeHostFixture({
          runtime_mode: "remote_runtime",
          operator_access: "remote_supervision",
          local_only_actions_available: false,
        }),
        remote_identity: {
          actor_id: "actor_1",
          org_id: "org_1",
          project_id: "proj_1",
          runtime_id: "rt_1",
        },
      },
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(await screen.findByText("Hosted runtime")).toBeTruthy();
    expect(screen.getByText(/Add an API-key provider or agent credential/i)).toBeTruthy();
    expect(screen.queryByText("Detected locally")).toBeNull();
    expect(screen.queryByText(/request was blocked/i)).toBeNull();
    expect(discoverLocalProviders).not.toHaveBeenCalled();
  });

  it("explains personal Mac CLI sign-ins in hosted setup", async () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
      providerScopedModels: [],
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
          remote_credential_mode: "local_login",
          remote_credential_ok: true,
        },
      ],
      sessionInfo: {
        role: "operator",
        runtime_host: createRuntimeHostFixture({
          runtime_mode: "remote_runtime",
          operator_access: "remote_supervision",
          local_only_actions_available: false,
        }),
        remote_identity: {
          actor_id: "actor_1",
          org_id: "org_1",
          project_id: "proj_1",
          runtime_id: "rt_1",
        },
      },
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(
      await screen.findByText(
        "Use this Mac's configured CLI sign-ins. Credentials stay on the Mac.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/external agents after API-key setup/i)).toBeNull();
  });

  it("enables Hecate Chat tools when tools are not explicitly disabled for the model", async () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      message: "inspect this repo",
      agentWorkspace: "/tmp/hecate",
      settingsConfig: {
        backend: "memory",
        providers: [{ id: "ollama", name: "Ollama", kind: "local", credential_configured: true }],
        policy_rules: [],
        events: [],
      },
      providerFilter: "ollama",
      model: "qwen2.5-coder",
      providerScopedModels: [
        {
          id: "qwen2.5-coder",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            provider_kind: "local",
            capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
          },
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /settings/i }));
    expect(screen.getByRole("button", { name: "Tools on" })).toBeTruthy();
    expect(
      screen.getByText(/Create or continue a linked Task with tools, approvals, artifacts/),
    ).toBeTruthy();
    const send = document.querySelector("button[type='submit']") as HTMLButtonElement;
    expect(send.disabled).toBe(false);
  });

  it("keeps provider and model pickers editable after a task-backed Hecate Chat segment completes", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      message: "continue",
      agentWorkspace: "/tmp/hecate",
      providerFilter: "ollama",
      model: "smollm2:135m",
      settingsConfig: {
        backend: "memory",
        providers: [
          {
            id: "ollama",
            name: "Ollama",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:11434/v1",
            credential_configured: true,
          },
          {
            id: "openai",
            name: "OpenAI",
            kind: "cloud",
            protocol: "openai",
            base_url: "https://api.openai.com/v1",
            credential_configured: true,
          },
        ],
        policy_rules: [],
        events: [],
      },
      providerPresets: [
        {
          id: "ollama",
          name: "Ollama",
          kind: "local",
          protocol: "openai",
          base_url: "http://127.0.0.1:11434/v1",
          description: "",
        },
        {
          id: "openai",
          name: "OpenAI",
          kind: "cloud",
          protocol: "openai",
          base_url: "https://api.openai.com/v1",
          description: "",
        },
      ],
      providerScopedModels: [
        {
          id: "qwen2.5-coder",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            provider_kind: "local",
            capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
          },
        },
        {
          id: "smollm2:135m",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            provider_kind: "local",
            capabilities: { tool_calling: "unknown", streaming: true, source: "provider" },
          },
        },
      ],
      activeChatSessionID: "chat_1",
      activeChatSession: {
        id: "chat_1",
        execution_mode: "hecate_task",
        title: "Repo work",
        task_id: "task_hecate_123456",
        latest_run_id: "run_hecate_abcdef",
        provider: "ollama",
        model: "qwen2.5-coder",
        capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
        workspace: "/tmp/hecate",
        status: "completed",
        messages: [],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByRole("button", { name: "Fixed provider: Ollama" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Fixed model: qwen2.5-coder" })).toBeNull();
    expect(screen.getByLabelText("Hecate message controls")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Model picker: smollm2:135m" })).toBeTruthy();
  });

  it("uses shared composer dropdown controls for editable Hecate provider and model selection", async () => {
    const setProviderFilter = vi.fn();
    const setModel = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        message: "continue",
        agentWorkspace: "/tmp/hecate",
        providerFilter: "ollama",
        model: "smollm2:135m",
        settingsConfig: {
          backend: "memory",
          providers: [
            {
              id: "ollama",
              name: "Ollama",
              kind: "local",
              protocol: "openai",
              base_url: "http://127.0.0.1:11434/v1",
              credential_configured: true,
            },
            {
              id: "openai",
              name: "OpenAI",
              kind: "cloud",
              protocol: "openai",
              base_url: "https://api.openai.com/v1",
              credential_configured: true,
            },
          ],
          policy_rules: [],
          events: [],
        },
        providerPresets: [
          {
            id: "ollama",
            name: "Ollama",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:11434/v1",
            description: "",
          },
          {
            id: "openai",
            name: "OpenAI",
            kind: "cloud",
            protocol: "openai",
            base_url: "https://api.openai.com/v1",
            description: "",
          },
        ],
        providerScopedModels: [
          {
            id: "qwen2.5-coder",
            owned_by: "ollama",
            metadata: {
              provider: "ollama",
              provider_kind: "local",
              capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
            },
          },
          {
            id: "smollm2:135m",
            owned_by: "ollama",
            metadata: {
              provider: "ollama",
              provider_kind: "local",
              capabilities: { tool_calling: "unknown", streaming: true, source: "provider" },
            },
          },
        ],
        activeChatSessionID: "chat_1",
        activeChatSession: {
          id: "chat_1",
          execution_mode: "hecate_task",
          title: "Repo work",
          task_id: "task_hecate_123456",
          latest_run_id: "run_hecate_abcdef",
          provider: "ollama",
          model: "qwen2.5-coder",
          capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
          workspace: "/tmp/hecate",
          status: "completed",
          messages: [],
        } as any,
      },
      { setChatTarget: vi.fn(), setProviderFilter, setModel },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const controls = screen.getByLabelText("Hecate message controls");
    const provider = within(controls).getByRole("button", { name: "Provider picker: Ollama" });
    expect(provider).toHaveTextContent("provider");
    expect(provider).toHaveTextContent("Ollama");
    await userEvent.click(provider);
    expect(screen.queryByRole("option", { name: /All providers/ })).toBeNull();
    await userEvent.click(screen.getByRole("option", { name: /OpenAI/ }));
    expect(setProviderFilter).toHaveBeenCalledWith("openai");

    const model = within(controls).getByRole("button", { name: "Model picker: smollm2:135m" });
    expect(model).toHaveTextContent("model");
    expect(model).toHaveTextContent("smollm2:135m");
    await userEvent.click(model);
    const filter = screen.getByRole("textbox", { name: "Filter models..." });
    await userEvent.type(filter, "qwen");
    expect(screen.getByRole("option", { name: /qwen2.5-coder/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /smollm2:135m/ })).toBeNull();
    await userEvent.click(screen.getByRole("option", { name: /qwen2.5-coder/ }));
    expect(setModel).toHaveBeenCalledWith("qwen2.5-coder");
    expect(actions.setChatTarget).not.toHaveBeenCalled();
  });

  it("keeps tools off when model selection changes to a tool-capable model", async () => {
    const setChatTarget = vi.fn();
    const setModel = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        message: "continue",
        providerFilter: "ollama",
        model: "smollm2:135m",
        settingsConfig: {
          backend: "memory",
          providers: [
            {
              id: "ollama",
              name: "Ollama",
              kind: "local",
              protocol: "openai",
              base_url: "http://127.0.0.1:11434/v1",
              credential_configured: true,
            },
          ],
          policy_rules: [],
          events: [],
        },
        providerPresets: [
          {
            id: "ollama",
            name: "Ollama",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:11434/v1",
            description: "",
          },
        ],
        providerScopedModels: [
          {
            id: "qwen2.5-coder",
            owned_by: "ollama",
            metadata: {
              provider: "ollama",
              provider_kind: "local",
              capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
            },
          },
          {
            id: "smollm2:135m",
            owned_by: "ollama",
            metadata: {
              provider: "ollama",
              provider_kind: "local",
              capabilities: { tool_calling: "none", streaming: true, source: "provider" },
            },
          },
        ],
      },
      { setChatTarget, setModel },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const controls = screen.getByLabelText("Hecate message controls");
    await userEvent.click(
      within(controls).getByRole("button", { name: "Model picker: smollm2:135m" }),
    );
    await userEvent.click(screen.getByRole("option", { name: /qwen2.5-coder/ }));

    expect(setModel).toHaveBeenCalledWith("qwen2.5-coder");
    expect(setChatTarget).not.toHaveBeenCalledWith("agent");
  });

  it("keeps the catalog provider label while the Hecate composer is busy", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      chatLoading: true,
      agentWorkspace: "/tmp/hecate",
      providerFilter: "local-ollama",
      model: "qwen2.5-coder",
      settingsConfig: {
        backend: "memory",
        providers: [
          {
            id: "local-ollama",
            name: "ollama",
            preset_id: "ollama",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:11434/v1",
            credential_configured: true,
          },
        ],
        policy_rules: [],
        events: [],
      },
      providerPresets: [
        {
          id: "ollama",
          name: "Ollama",
          kind: "local",
          protocol: "openai",
          base_url: "http://127.0.0.1:11434/v1",
          description: "",
        },
      ],
      providerScopedModels: [
        {
          id: "qwen2.5-coder",
          owned_by: "local-ollama",
          metadata: {
            provider: "local-ollama",
            provider_kind: "local",
            capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
          },
        },
      ],
      activeChatSessionID: "chat_1",
      activeChatSession: {
        id: "chat_1",
        execution_mode: "hecate_task",
        title: "Repo work",
        provider: "local-ollama",
        model: "qwen2.5-coder",
        workspace: "/tmp/hecate",
        status: "running",
        messages: [],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const controls = screen.getByLabelText("Hecate message controls");
    const provider = within(controls).getByRole("button", { name: "Provider picker: Ollama" });
    expect(provider.textContent).toContain("Ollama");
    expect(provider.textContent).not.toContain("ollama");
  });

  it("offers Send now separately from Queue message for a running native segment", async () => {
    const steerActiveRun = vi.fn(async () => true);
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        message: "Inspect first",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "chat_1",
        activeChatSession: {
          id: "chat_1",
          execution_mode: "hecate_task",
          title: "Work",
          status: "running",
          task_id: "task_1",
          latest_run_id: "run_1",
          provider: "openai",
          model: "gpt-4o-mini",
          workspace: "/tmp/hecate",
          messages: [],
        },
      },
      { steerActiveRun, submitChat },
    );
    const { rerender } = render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.getByRole("button", { name: "Queue message" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Send guidance now" }));
    expect(steerActiveRun).toHaveBeenCalledWith("task_1", "run_1");
    expect(submitChat).not.toHaveBeenCalled();
    rerender(
      withRuntimeConsole(<ChatView />, {
        state: {
          ...state,
          activeChatSession: { ...state.activeChatSession!, status: "awaiting_approval" },
        },
        actions,
      }),
    );
    expect(screen.queryByRole("button", { name: "Send guidance now" })).toBeNull();
    expect(
      screen.getByText(/Live guidance is unavailable while approval is pending/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Queue message" })).toBeInTheDocument();
    expect(screen.getByText("New messages will queue.")).toBeVisible();
  });

  it("keeps a follow-up local during attachment approval", () => {
    const { state, actions } = setup({
      chatLoading: true,
      chatAttachmentTurnDraftCount: 1,
      message: "After review",
      activeChatSession: {
        id: "chat_1",
        agent_id: "hecate",
        status: "awaiting_approval",
        execution_mode: "hecate_task",
        task_id: "task_1",
        latest_run_id: "run_1",
        messages: [],
      },
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("After review");
    expect(screen.getByText("New text stays in the composer until this turn ends.")).toBeVisible();
    expect(screen.queryByText("New messages will queue.")).toBeNull();
    expect(screen.getByRole("button", { name: "Wait for attachment response" })).toBeDisabled();
  });

  it("locks provider and model while a task-backed Hecate Chat segment is active", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      message: "continue",
      agentWorkspace: "/tmp/hecate",
      providerFilter: "ollama",
      model: "smollm2:135m",
      settingsConfig: {
        backend: "memory",
        providers: [{ id: "ollama", name: "Ollama", kind: "local", credential_configured: true }],
        policy_rules: [],
        events: [],
      },
      providerPresets: [
        {
          id: "ollama",
          name: "Ollama",
          kind: "local",
          protocol: "openai",
          base_url: "http://127.0.0.1:11434/v1",
          description: "",
        },
      ],
      providerScopedModels: [
        {
          id: "smollm2:135m",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            provider_kind: "local",
            capabilities: { tool_calling: "unknown", streaming: true, source: "provider" },
          },
        },
      ],
      activeChatSessionID: "chat_1",
      activeChatSession: {
        id: "chat_1",
        execution_mode: "hecate_task",
        title: "Repo work",
        task_id: "task_hecate_123456",
        latest_run_id: "run_hecate_abcdef",
        provider: "ollama",
        model: "qwen2.5-coder",
        capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
        workspace: "/tmp/hecate",
        status: "running",
        messages: [],
      } as any,
    });
    const { rerender } = render(withRuntimeConsole(<ChatView />, { state, actions }));

    const fixedProvider = screen.getByRole("button", {
      name: "Fixed provider: Ollama",
    }) as HTMLButtonElement;
    const fixedModel = screen.getByRole("button", {
      name: "Fixed model: qwen2.5-coder",
    }) as HTMLButtonElement;
    expect(fixedProvider.disabled).toBe(true);
    expect(fixedModel.disabled).toBe(true);
    expect(screen.queryByText("smollm2:135m")).toBeNull();
    expect(screen.queryByText(/Tools are unavailable for this model/)).toBeNull();
    expect(screen.getByRole("button", { name: "Queue message" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop active task" })).toBeTruthy();
    const currentWorkStatus = screen.getByLabelText("Current work status");
    expect(currentWorkStatus).toHaveTextContent(/Hecate Chat is working/);
    expectBefore(screen.getByLabelText("Message"), currentWorkStatus);

    rerender(
      withRuntimeConsole(<ChatView />, {
        state: { ...state, defaultChatToolsEnabled: false },
        actions,
      }),
    );
    expect(document.querySelector('[aria-label="Fixed provider: Ollama"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="Fixed model: qwen2.5-coder"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="Model picker: smollm2:135m"]')).toBeNull();
    expect(screen.getByRole("button", { name: "Stop active task" })).toBeTruthy();
    expect(screen.getByText(/Hecate Chat is working/)).toBeTruthy();
  });

  it("locks controls to the active task segment even when the session root is direct chat", () => {
    const onOpenTask = vi.fn();
    const { state, actions } = setup({
      chatTarget: "agent",
      message: "continue",
      agentWorkspace: "/tmp/hecate",
      providerFilter: "ollama",
      model: "smollm2:135m",
      settingsConfig: {
        backend: "memory",
        providers: [{ id: "ollama", name: "Ollama", kind: "local", credential_configured: true }],
        policy_rules: [],
        events: [],
      },
      providerPresets: [
        {
          id: "ollama",
          name: "Ollama",
          kind: "local",
          protocol: "openai",
          base_url: "http://127.0.0.1:11434/v1",
          description: "",
        },
      ],
      providerScopedModels: [
        {
          id: "smollm2:135m",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            provider_kind: "local",
            capabilities: { tool_calling: "unknown", streaming: true, source: "provider" },
          },
        },
      ],
      activeChatSessionID: "chat_1",
      activeChatSession: {
        id: "chat_1",
        execution_mode: "hecate_task",
        tools_enabled: false,
        title: "Mixed chat",
        provider: "ollama",
        model: "smollm2:135m",
        workspace: "/tmp/hecate",
        status: "running",
        segments: [
          {
            id: "model:first",
            turn_kind: "direct_model",
            execution_mode: "hecate_task",
            tools_enabled: false,
            provider: "ollama",
            model: "smollm2:135m",
            status: "completed",
            message_count: 2,
          },
          {
            id: "task:task_hecate_123456",
            turn_kind: "hecate_task",
            execution_mode: "hecate_task",
            provider: "ollama",
            model: "qwen2.5-coder",
            task_id: "task_hecate_123456",
            latest_run_id: "run_hecate_abcdef",
            status: "running",
            message_count: 1,
          },
        ],
        messages: [],
      } as any,
    });
    render(withRuntimeConsole(<ChatView onOpenTask={onOpenTask} />, { state, actions }));

    expect(screen.getByRole("button", { name: "Fixed provider: Ollama" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Fixed model: qwen2.5-coder" })).toBeTruthy();
    expect(screen.queryByText("smollm2:135m")).toBeNull();
    expect(screen.getByRole("button", { name: "Stop active task" })).toBeTruthy();
    expect(screen.getByText(/New messages will queue/)).toBeTruthy();
    screen.getByRole("button", { name: "Open task" }).click();
    expect(onOpenTask).toHaveBeenCalledWith("task_hecate_123456", "run_hecate_abcdef");
  });

  it("renders retryable queued messages with edit, retry, and remove actions", async () => {
    const removeQueuedChatMessage = vi.fn();
    const updateQueuedChatMessage = vi.fn();
    const user = userEvent.setup();
    const { state, actions } = setup(
      {
        activeChatSessionID: "chat_1",
        queuedChatMessages: [
          {
            id: "queued_1",
            session_id: "chat_1",
            content: "run tests after this",
            delivery_state: "retryable",
            execution_mode: "hecate_task",
            provider_filter: "ollama",
            model: "qwen2.5-coder",
            workspace: "/workspace",
            system_prompt: "",
            agent_id: "hecate",
            created_at: "2026-04-20T00:00:00Z",
          },
        ],
      },
      { removeQueuedChatMessage, updateQueuedChatMessage },
    );

    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByLabelText("Queued messages")).toBeTruthy();
    const queuedInput = screen.getByLabelText("Queued message 1");
    expect(queuedInput).toHaveValue("run tests after this");
    fireEvent.change(queuedInput, { target: { value: "run unit tests after this" } });
    expect(updateQueuedChatMessage).toHaveBeenLastCalledWith(
      "queued_1",
      "run unit tests after this",
    );
    expect(screen.getByRole("button", { name: "Retry queued message 1" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Remove queued message 1" }));
    expect(removeQueuedChatMessage).toHaveBeenCalledWith("queued_1");
  });

  it("locks a queued message while its submission is in flight", () => {
    const { state, actions } = setup({
      activeChatSessionID: "chat_1",
      queuedChatMessages: [
        {
          id: "queued_1",
          session_id: "chat_1",
          content: "run tests after this",
          delivery_state: "submitting",
          execution_mode: "hecate_task",
          provider_filter: "ollama",
          model: "qwen2.5-coder",
          workspace: "/workspace",
          system_prompt: "",
          agent_id: "hecate",
          created_at: "2026-04-20T00:00:00Z",
        },
      ],
    });

    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText("sending queued item…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry queued message 1" })).toBeNull();
    expect(screen.getByLabelText("Queued message 1")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove queued message 1" })).toBeDisabled();
  });

  it("requires a delivery check before an ambiguous queued message can be retried", () => {
    const { state, actions } = setup({
      activeChatSessionID: "chat_1",
      queuedChatMessages: [
        {
          id: "queued_1",
          session_id: "chat_1",
          content: "run tests after this",
          delivery_state: "reconcile_required",
          delivery_baseline_message_ids: [],
          execution_mode: "hecate_task",
          provider_filter: "ollama",
          model: "qwen2.5-coder",
          workspace: "/workspace",
          system_prompt: "",
          agent_id: "hecate",
          created_at: "2026-04-20T00:00:00Z",
        },
      ],
    });

    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText("check delivery status before retrying")).toBeTruthy();
    expect(screen.getByLabelText("Queued message 1")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Queued message 1")).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Check queued message 1 delivery status" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry queued message 1" })).toBeNull();
    expect(screen.getByRole("button", { name: "Remove queued message 1" })).toBeEnabled();
  });

  it("requires remove and resubmit for a local queue-id replacement conflict", () => {
    const queuedID = "queued_1";
    const fingerprint = "0".repeat(64);
    localStorage.setItem(queuedChatMessagesV2MarkerStorageKey, "1");
    localStorage.setItem(
      `${queuedChatDeletedItemStorageKeyPrefix}0:${fingerprint}:${encodeURIComponent(queuedID)}`,
      `deleted:v1:0:${fingerprint}`,
    );
    localStorage.setItem(
      `${queuedChatMessageStorageKeyPrefix}${encodeURIComponent(queuedID)}`,
      JSON.stringify({
        id: queuedID,
        session_id: "chat_1",
        content: "changed in another tab",
        delivery_state: "ready",
        execution_mode: "hecate_task",
        provider_filter: "ollama",
        model: "qwen2.5-coder",
        workspace: "/workspace",
        system_prompt: "",
        agent_id: "hecate",
        created_at: "2026-04-20T00:00:00Z",
      }),
    );
    const { state, actions } = setup({ activeChatSessionID: "chat_1" });

    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText("queue id conflict — remove and submit again")).toBeTruthy();
    expect(screen.getByLabelText("Queued message 1")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Queued message 1")).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Check queued message 1 delivery status" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Remove queued message 1" })).toBeEnabled();
  });

  it("only renders queued messages for the active agent chat", () => {
    const { state, actions } = setup({
      activeChatSessionID: "chat_active",
      queuedChatMessages: [
        {
          id: "queued_active",
          session_id: "chat_active",
          content: "send this here",
          execution_mode: "hecate_task",
          provider_filter: "ollama",
          model: "qwen2.5-coder",
          workspace: "/workspace",
          system_prompt: "",
          agent_id: "codex",
          created_at: "2026-04-20T00:00:00Z",
        },
        {
          id: "queued_other",
          session_id: "chat_other",
          content: "not in this chat",
          execution_mode: "hecate_task",
          provider_filter: "ollama",
          model: "qwen2.5-coder",
          workspace: "/workspace",
          system_prompt: "",
          agent_id: "codex",
          created_at: "2026-04-20T00:00:00Z",
        },
      ],
    });

    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByLabelText("Queued messages")).toBeTruthy();
    expect(screen.getByLabelText("Queued message 1")).toHaveValue("send this here");
    expect(screen.queryByDisplayValue("not in this chat")).toBeNull();
  });

  it("shows the tools sandbox reminder only when task-backed tools are available", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      providerScopedModels: [
        {
          id: "qwen2.5-coder",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            provider_kind: "local",
            capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
          },
        },
      ],
      model: "qwen2.5-coder",
    });
    const { rerender } = render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText(/Tools use task approvals and per-call sandboxing/)).toBeTruthy();

    rerender(
      withRuntimeConsole(<ChatView />, {
        state: { ...state, defaultChatToolsEnabled: false },
        actions,
      }),
    );
    expect(screen.queryByText(/Tools use task approvals and per-call sandboxing/)).toBeNull();
  });

  it("keeps Hecate Chat sendable when tools are explicitly unavailable for the model", async () => {
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        message: "inspect this repo",
        agentWorkspace: "/tmp/hecate",
        settingsConfig: {
          backend: "memory",
          providers: [{ id: "ollama", name: "Ollama", kind: "local", credential_configured: true }],
          policy_rules: [],
          events: [],
        },
        providerFilter: "ollama",
        model: "llama3.1:8b",
        providerScopedModels: [
          {
            id: "llama3.1:8b",
            owned_by: "ollama",
            metadata: {
              provider: "ollama",
              provider_kind: "local",
              capabilities: { tool_calling: "none", streaming: true, source: "provider" },
            },
          },
        ],
      },
      { submitChat },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByText(/Tools are unavailable for this model/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Enable tools" })).toBeNull();
    const send = document.querySelector("button[type='submit']") as HTMLButtonElement;
    expect(send.disabled).toBe(false);

    const user = userEvent.setup();
    await user.click(send);
    expect(submitChat).toHaveBeenCalled();
  });

  it("keeps Hecate Chat sendable when local model tool support is unknown", () => {
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        message: "tell a joke",
        agentWorkspace: "/tmp/hecate",
        settingsConfig: {
          backend: "memory",
          providers: [{ id: "ollama", name: "Ollama", kind: "local", credential_configured: true }],
          policy_rules: [],
          events: [],
        },
        providerFilter: "ollama",
        model: "smollm2:135m",
        providerScopedModels: [
          {
            id: "smollm2:135m",
            owned_by: "ollama",
            metadata: {
              provider: "ollama",
              provider_kind: "local",
              capabilities: { tool_calling: "unknown", streaming: true, source: "provider" },
            },
          },
        ],
      },
      { submitChat },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByText(/Tools are unavailable for this model/)).toBeNull();
    const send = document.querySelector("button[type='submit']") as HTMLButtonElement;
    expect(send.disabled).toBe(false);
  });

  it("keeps a historical task link available while the current tools toggle is off", async () => {
    const onOpenTask = vi.fn();
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSessionID: "chat_1",
      activeChatSession: {
        id: "chat_1",
        execution_mode: "hecate_task",
        title: "Repo work",
        task_id: "task_hecate_123456",
        latest_run_id: "run_hecate_abcdef",
        provider: "ollama",
        model: "qwen2.5-coder",
        workspace: "/tmp/hecate",
        status: "completed",
        messages: [
          {
            id: "m1",
            turn_id: "turn_task_1",
            turn_kind: "hecate_task",
            execution_mode: "hecate_task",
            segment_id: "task:task_hecate_123456",
            task_id: "task_hecate_123456",
            role: "user",
            content: "inspect this repo",
            created_at: "2026-05-03T10:00:00Z",
          },
          {
            id: "m2",
            turn_id: "turn_task_1",
            turn_kind: "hecate_task",
            execution_mode: "hecate_task",
            segment_id: "task:task_hecate_123456",
            task_id: "task_hecate_123456",
            run_id: "run_hecate_abcdef",
            role: "assistant",
            content: "Done.",
            status: "completed",
            cost_mode: "hecate",
            created_at: "2026-05-03T10:00:01Z",
          },
        ],
      } as any,
    });
    render(withRuntimeConsole(<ChatView onOpenTask={onOpenTask} />, { state, actions }));
    const user = userEvent.setup();
    await user.click(screen.getByText("Message details"));
    const executionLink = screen.getByRole("link", { name: /Open Run hecate_abcde/i });
    expect(screen.queryByText("Turn task_1")).toBeNull();
    expect(screen.queryByTitle("Turn ID turn_task_1")).toBeNull();
    expect(executionLink).toHaveAttribute(
      "title",
      "View execution · Open run run_hecate_abcdef for linked Task task_hecate_123456",
    );

    await user.click(executionLink);
    expect(onOpenTask).toHaveBeenCalledWith("task_hecate_123456", "run_hecate_abcdef");
  });

  it("keeps exact Task navigation native and focuses an explicitly requested Chat message", async () => {
    const onFocusRequestHandled = vi.fn();
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSessionID: "chat_1",
      activeChatSession: {
        id: "chat_1",
        execution_mode: "hecate_task",
        title: "Repo work",
        task_id: "task_hecate_123456",
        latest_run_id: "run_hecate_abcdef",
        provider: "ollama",
        model: "qwen2.5-coder",
        workspace: "/tmp/hecate",
        status: "completed",
        messages: [
          {
            id: "m1",
            turn_id: "turn_task_1",
            turn_kind: "hecate_task",
            execution_mode: "hecate_task",
            segment_id: "task:task_hecate_123456",
            task_id: "task_hecate_123456",
            run_id: "run_hecate_abcdef",
            role: "user",
            content: "inspect this repo",
            created_at: "2026-05-03T10:00:00Z",
          },
          {
            id: "m2",
            turn_id: "turn_task_1",
            turn_kind: "hecate_task",
            execution_mode: "hecate_task",
            segment_id: "task:task_hecate_123456",
            task_id: "task_hecate_123456",
            run_id: "run_hecate_abcdef",
            role: "assistant",
            content: "Done.",
            status: "completed",
            created_at: "2026-05-03T10:00:01Z",
          },
        ],
      } as any,
    });
    render(
      withRuntimeConsole(
        <ChatView
          focusRequest={{ chatID: "chat_1", messageID: "m2", nonce: 7 }}
          onFocusRequestHandled={onFocusRequestHandled}
        />,
        { state, actions },
      ),
    );

    const message = document.getElementById("m2");
    await waitFor(() => expect(document.activeElement).toBe(message));
    expect(onFocusRequestHandled).toHaveBeenCalledWith(7);

    await userEvent.click(screen.getByText("Message details"));
    const taskLink = screen.getByRole("link", { name: /Open Run hecate_abcde/i });
    let defaultPrevented = true;
    document.addEventListener(
      "click",
      (event) => {
        defaultPrevented = event.defaultPrevented;
        event.preventDefault();
      },
      { once: true },
    );
    fireEvent.click(taskLink);

    expect(defaultPrevented).toBe(false);
    expect(taskLink).toHaveAttribute(
      "href",
      "/tasks?task=task_hecate_123456&run=run_hecate_abcdef",
    );
  });

  it("does not borrow the session task link for direct model messages", () => {
    const onOpenTask = vi.fn();
    const { state, actions } = setup({
      chatTarget: "agent",
      activeChatSessionID: "chat_1",
      activeChatSession: {
        id: "chat_1",
        execution_mode: "hecate_task",
        tools_enabled: false,
        title: "Mixed chat",
        task_id: "task_latest",
        latest_run_id: "run_latest",
        provider: "ollama",
        model: "ministral-3:latest",
        workspace: "/tmp/hecate",
        status: "completed",
        messages: [
          {
            id: "m1",
            turn_id: "turn_direct_1",
            turn_kind: "direct_model",
            execution_mode: "hecate_task",
            tools_enabled: false,
            segment_id: "model:direct",
            role: "user",
            content: "tell a joke",
            created_at: "2026-05-03T10:00:00Z",
          },
          {
            id: "m2",
            turn_id: "turn_direct_1",
            turn_kind: "direct_model",
            execution_mode: "hecate_task",
            tools_enabled: false,
            segment_id: "model:direct",
            trace_id: "trace_1",
            role: "assistant",
            content: "Direct answer.",
            status: "completed",
            model: "ministral-3:latest",
            created_at: "2026-05-03T10:00:01Z",
          },
        ],
      } as any,
    });
    render(withRuntimeConsole(<ChatView onOpenTask={onOpenTask} />, { state, actions }));

    expect(screen.getByText("Direct answer.")).toBeTruthy();
    fireEvent.click(screen.getByText("Message details"));
    expect(screen.getByText("Turn direct_1")).toBeVisible();
    expect(screen.getByTitle("Turn ID turn_direct_1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Open Task latest/i })).toBeNull();
    expect(onOpenTask).not.toHaveBeenCalled();
  });

  it("renders explicit Hecate Chat segment dividers when tools switch", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      activeChatSessionID: "chat_1",
      activeChatSession: {
        id: "chat_1",
        execution_mode: "hecate_task",
        title: "Mixed chat",
        task_id: "task_second",
        latest_run_id: "run_second",
        provider: "ollama",
        model: "qwen2.5-coder",
        workspace: "/tmp/hecate",
        status: "completed",
        segments: [
          {
            id: "model:first",
            turn_kind: "direct_model",
            execution_mode: "hecate_task",
            tools_enabled: false,
            provider: "ollama",
            model: "smollm2:135m",
            status: "completed",
            message_count: 2,
          },
          {
            id: "task:task_first",
            turn_kind: "hecate_task",
            execution_mode: "hecate_task",
            provider: "ollama",
            model: "qwen2.5-coder",
            task_id: "task_first",
            latest_run_id: "run_first",
            status: "completed",
            message_count: 2,
          },
          {
            id: "model:second",
            turn_kind: "direct_model",
            execution_mode: "hecate_task",
            tools_enabled: false,
            provider: "ollama",
            model: "smollm2:135m",
            status: "completed",
            message_count: 2,
          },
        ],
        messages: [
          {
            id: "m1",
            turn_kind: "direct_model",
            execution_mode: "hecate_task",
            tools_enabled: false,
            segment_id: "model:first",
            role: "user",
            content: "answer directly",
            created_at: "2026-05-03T10:00:00Z",
          },
          {
            id: "m2",
            turn_kind: "direct_model",
            execution_mode: "hecate_task",
            tools_enabled: false,
            segment_id: "model:first",
            role: "assistant",
            content: "Direct answer.",
            status: "completed",
            model: "smollm2:135m",
            created_at: "2026-05-03T10:00:01Z",
          },
          {
            id: "m3",
            turn_kind: "hecate_task",
            execution_mode: "hecate_task",
            segment_id: "task:task_first",
            task_id: "task_first",
            role: "user",
            content: "use tools",
            created_at: "2026-05-03T10:01:00Z",
          },
          {
            id: "m4",
            turn_kind: "hecate_task",
            execution_mode: "hecate_task",
            segment_id: "task:task_first",
            task_id: "task_first",
            run_id: "run_first",
            role: "assistant",
            content: "Tool answer.",
            teammate: { id: "personal", name: "Rae" },
            status: "completed",
            model: "qwen2.5-coder",
            created_at: "2026-05-03T10:01:01Z",
          },
          {
            id: "m5",
            turn_kind: "direct_model",
            execution_mode: "hecate_task",
            tools_enabled: false,
            segment_id: "model:second",
            role: "user",
            content: "back to direct",
            created_at: "2026-05-03T10:02:00Z",
          },
          {
            id: "m6",
            turn_kind: "direct_model",
            execution_mode: "hecate_task",
            tools_enabled: false,
            segment_id: "model:second",
            role: "assistant",
            content: "Direct again.",
            status: "completed",
            model: "smollm2:135m",
            created_at: "2026-05-03T10:02:01Z",
          },
        ],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getAllByLabelText("Tools off segment using smollm2:135m")).toHaveLength(2);
    expect(screen.getByLabelText("Tools on segment using qwen2.5-coder")).toBeTruthy();
    expect(screen.queryByText(/Task first · completed/)).toBeNull();
    expect(screen.getByText("Rae")).toBeVisible();
    fireEvent.click(within(document.getElementById("m4")!).getByText("Message details"));
    expect(screen.queryByRole("link", { name: /Open Run second/i })).toBeNull();
    expect(screen.getAllByRole("link", { name: /Open Run first/i })).toHaveLength(1);
    expect(screen.getAllByText(/direct model chat/)).toHaveLength(2);
  });

  it("renders projected Hecate Chat task run activity in the transcript", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      activeChatSessionID: "chat_1",
      activeChatSession: {
        id: "chat_1",
        execution_mode: "hecate_task",
        title: "Repo work",
        task_id: "task_hecate_123456",
        latest_run_id: "run_hecate_abcdef",
        provider: "ollama",
        model: "qwen2.5-coder",
        workspace: "/tmp/hecate",
        status: "completed",
        messages: [
          {
            id: "m1",
            role: "user",
            content: "inspect this repo",
            created_at: "2026-05-03T10:00:00Z",
          },
          {
            id: "m2",
            run_id: "run_hecate_abcdef",
            role: "assistant",
            content: "Done.",
            status: "completed",
            cost_mode: "hecate",
            created_at: "2026-05-03T10:00:01Z",
            activities: [
              {
                id: "legacy-task-run-running",
                type: "task_running",
                status: "running",
                title: "Task run running",
                detail: "run_hecate_abcdef",
              },
              {
                id: "hecate_task_run:run_hecate_abcdef",
                type: "task_run",
                status: "running",
                title: "Backing task",
                detail: "running · run_hecate_abcdef",
              },
              {
                id: "task:step:model",
                type: "thinking",
                status: "completed",
                kind: "model",
                title: "Model call 1",
                detail: "completed",
              },
              {
                id: "task:step:shell",
                type: "tool_call",
                status: "completed",
                kind: "shell",
                title: "shell_exec",
                detail: "completed",
              },
              {
                id: "task:run:terminal",
                type: "run_result",
                status: "completed",
                title: "Run completed",
              },
              { type: "completed", status: "completed", title: "Final answer" },
            ],
          },
        ],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText("completed · 1 tool")).toBeTruthy();
    expect(screen.getByText("Thinking")).toBeTruthy();
    expect(screen.getByText("Ran shell")).toBeTruthy();
    expect(screen.getByText("Backing task")).toBeTruthy();
    expect(screen.queryByText("Model call 1")).toBeNull();
    expect(screen.getByText("shell_exec")).toBeTruthy();
    expect(screen.queryByText("Task run running")).toBeNull();
    expect(screen.queryByText("Run completed")).toBeNull();
  });

  it("resolves projected Hecate Chat task approvals from the chat banner", async () => {
    const resolveTaskApproval = vi.fn(async () => true);
    const onOpenTask = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        activeChatSessionID: "chat_1",
        activeChatSession: {
          id: "chat_1",
          execution_mode: "hecate_task",
          title: "Repo work",
          task_id: "task_hecate_123456",
          latest_run_id: "run_hecate_abcdef",
          provider: "ollama",
          model: "qwen2.5-coder",
          workspace: "/tmp/hecate",
          status: "awaiting_approval",
          messages: [
            {
              id: "m1",
              role: "user",
              content: "echo lol please",
              created_at: "2026-05-03T10:00:00Z",
            },
            {
              id: "m2",
              run_id: "run_hecate_abcdef",
              role: "assistant",
              content: "",
              status: "awaiting_approval",
              cost_mode: "hecate",
              created_at: "2026-05-03T10:00:01Z",
              activities: [
                {
                  id: "task:step:step_approval",
                  type: "approval",
                  status: "awaiting_approval",
                  kind: "approval",
                  title: "Awaiting approval — model call 1",
                  detail:
                    "Agent requested tools that require approval: shell_exec - awaiting_approval",
                  approval_id: "appr_123",
                  action_summary: [
                    "shell_exec command details withheld (command_bytes=15)",
                    "file_write write path=out.txt content_bytes=2",
                  ],
                  needs_action: true,
                  created_at: "2026-05-03T10:00:02Z",
                },
              ],
            },
          ],
        } as any,
      },
      { resolveTaskApproval },
    );
    render(withRuntimeConsole(<ChatView onOpenTask={onOpenTask} />, { state, actions }));

    expect(screen.getByTestId("hecate-task-approval-banner")).toBeTruthy();
    expect(screen.getByText("Approval required")).toBeTruthy();
    expect(screen.getByText("Shell execution")).toBeTruthy();
    const pendingActions = screen.getByRole("list", { name: "Pending actions" });
    expect(within(pendingActions).getAllByRole("listitem")).toHaveLength(2);
    expect(
      within(pendingActions).getByText("file_write write path=out.txt content_bytes=2"),
    ).toBeTruthy();
    expect(screen.getAllByText("Waiting for approval").length).toBeGreaterThan(0);

    const user = userEvent.setup();
    await user.click(screen.getAllByRole("button", { name: "Open task" })[0]!);
    expect(onOpenTask).toHaveBeenCalledWith("task_hecate_123456", "run_hecate_abcdef");

    await user.click(screen.getByRole("button", { name: /Approve Shell execution/i }));
    expect(resolveTaskApproval).toHaveBeenCalledWith("task_hecate_123456", "appr_123", {
      decision: "approve",
    });
  });

  async function openEmailReview(remote = false) {
    const resolveTaskApproval = vi.fn(async () => true);
    const email = {
      to: "team@example.test",
      subject: "Design",
      body: "Line  one\n<img src=x> [Review](https://example.test)",
    };
    const action = ["gmail_send", JSON.stringify(email)];
    const { state, actions } = setup(
      {
        sessionInfo: {
          role: "operator",
          runtime_host: createRuntimeHostFixture(
            remote
              ? {
                  runtime_mode: "remote_runtime",
                  operator_access: "remote_supervision",
                  local_only_actions_available: false,
                }
              : {},
          ),
        },
        chatTarget: "agent",
        activeChatSessionID: "chat_mail",
        activeChatSession: {
          id: "chat_mail",
          teammate: { id: "tm-a", name: "Athena" },
          execution_mode: "hecate_task",
          title: "Mail review",
          task_id: "task_mail",
          latest_run_id: "run_mail",
          provider: "ollama",
          model: "test",
          workspace: "/tmp/hecate",
          status: "awaiting_approval",
          messages: [
            {
              id: "mail",
              run_id: "run_mail",
              role: "assistant",
              content: "",
              status: "awaiting_approval",
              activities: [
                {
                  id: "task:approval:ap_mail",
                  type: "approval",
                  status: "awaiting_approval",
                  kind: "connected_app_write",
                  title: "Awaiting approval",
                  approval_id: "ap_mail",
                  action_summary: action,
                  needs_action: true,
                },
                {
                  id: "task:step:step_mail",
                  type: "approval",
                  status: "awaiting_approval",
                  kind: "approval",
                  title: "Awaiting approval",
                  approval_id: "ap_mail",
                  action_summary: action,
                  needs_action: true,
                },
              ],
            },
          ],
        },
      },
      { resolveTaskApproval },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    const banner = within(screen.getByTestId("hecate-task-approval-banner"));
    const user = userEvent.setup();
    await user.click(banner.getByRole("button", { name: "Review" }));
    const dialog = within(screen.getByRole("dialog", { name: "Send from the teammate’s Gmail" }));
    expect(dialog.getByText("Athena")).toBeVisible();
    return { user, dialog, email, resolveTaskApproval, action };
  }

  it("allows rejection but prevents app approval from a remote conversation", async () => {
    const { user, dialog, resolveTaskApproval } = await openEmailReview(true);
    expect(dialog.getByRole("alert")).toHaveTextContent("computer running Hecate");
    expect(dialog.getByRole("button", { name: "Approve" })).toBeDisabled();
    await user.click(dialog.getByRole("button", { name: "Reject" }));
    expect(resolveTaskApproval).toHaveBeenCalledExactlyOnceWith("task_mail", "ap_mail", {
      decision: "reject",
    });
  });

  it.each(["approve", "reject"] as const)(
    "shows the exact inert email and binds the reviewed action on %s",
    async (decision) => {
      const { user, dialog, email, resolveTaskApproval, action } = await openEmailReview();
      expect(dialog.getByText(email.to)).toBeVisible();
      expect(dialog.getByText(email.subject)).toBeVisible();
      expect(dialog.getByText(/Line/).textContent).toBe(email.body);
      expect(dialog.queryByRole("img")).toBeNull();
      expect(dialog.queryByRole("link")).toBeNull();
      await user.click(
        dialog.getByRole("button", { name: decision === "approve" ? "Approve" : "Reject" }),
      );
      expect(resolveTaskApproval).toHaveBeenCalledExactlyOnceWith(
        "task_mail",
        "ap_mail",
        decision === "approve" ? { decision, reviewed_action: action } : { decision },
      );
    },
  );

  it("shows complete browser interaction details before inline approval", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      activeChatSessionID: "chat_browser",
      activeChatSession: {
        id: "chat_browser",
        execution_mode: "hecate_task",
        title: "Browser review",
        task_id: "task_browser_123456",
        latest_run_id: "run_browser_abcdef",
        provider: "ollama",
        model: "qwen2.5-coder",
        workspace: "/tmp/hecate",
        status: "awaiting_approval",
        messages: [
          {
            id: "m_browser",
            run_id: "run_browser_abcdef",
            role: "assistant",
            content: "",
            status: "awaiting_approval",
            activities: [
              {
                id: "task:step:browser_approval",
                type: "approval",
                status: "awaiting_approval",
                kind: "approval",
                title: "Awaiting approval — browser_flow",
                detail:
                  'Agent requested tools that require approval: browser_flow destination=https://app.example.test/account; actions: 1. click button "Delete account"; 2. wait status "Account deleted". Warning: clicks can run page scripts and may change state in the allowed app. - awaiting_approval',
                approval_id: "appr_browser",
                action_summary: ["browser_flow url=https://app.example.test/account actions=2"],
                needs_action: true,
              },
            ],
          },
        ],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const approvalBanner = screen.getByTestId("hecate-task-approval-banner");
    expect(within(approvalBanner).getByText("Browser interaction")).toBeTruthy();
    expect(
      within(approvalBanner).getByText(/destination=https:\/\/app\.example\.test\/account/),
    ).toBeTruthy();
    expect(within(approvalBanner).getByText(/1\. click button "Delete account"/)).toBeTruthy();
    expect(within(approvalBanner).getByText(/2\. wait status "Account deleted"/)).toBeTruthy();
    expect(
      within(approvalBanner).getByText(/clicks can run page scripts and may change state/i),
    ).toBeTruthy();
    expect(
      within(approvalBanner).getByText(
        "browser_flow url=https://app.example.test/account actions=2",
      ),
    ).toBeTruthy();
    expect(
      within(approvalBanner).getByRole("button", { name: "Approve Browser interaction" }),
    ).toBeEnabled();
  });

  it("disables matching Hecate approval and RTK mutations while Stop settles", async () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      chatCancelling: true,
      chatCancellingSessionID: "chat_1",
      activeChatSessionID: "chat_1",
      hecateRTKAvailable: true,
      hecateRTKEnabled: false,
      activeChatSession: {
        id: "chat_1",
        execution_mode: "hecate_task",
        title: "Repo work",
        task_id: "task_hecate_123456",
        latest_run_id: "run_hecate_abcdef",
        provider: "ollama",
        model: "qwen2.5-coder",
        workspace: "/tmp/hecate",
        status: "awaiting_approval",
        messages: [
          {
            id: "m2",
            run_id: "run_hecate_abcdef",
            role: "assistant",
            content: "",
            status: "awaiting_approval",
            activities: [
              {
                id: "task:step:step_approval",
                type: "approval",
                status: "awaiting_approval",
                kind: "approval",
                title: "Awaiting approval",
                approval_id: "appr_123",
                needs_action: true,
              },
            ],
          },
        ],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("button", { name: /Approve Approval/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Reject Approval/i })).toBeDisabled();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Chat settings" }));
    expect(screen.getByRole("button", { name: "Compact command output off" })).toBeDisabled();
  });

  it("does not keep stale resolved Hecate Chat task approvals actionable", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      activeChatSessionID: "chat_1",
      activeChatSession: {
        id: "chat_1",
        execution_mode: "hecate_task",
        title: "Repo work",
        task_id: "task_hecate_123456",
        latest_run_id: "run_hecate_abcdef",
        provider: "ollama",
        model: "qwen2.5-coder",
        workspace: "/tmp/hecate",
        status: "running",
        messages: [
          {
            id: "m2",
            run_id: "run_hecate_abcdef",
            role: "assistant",
            content: "",
            status: "running",
            cost_mode: "hecate",
            created_at: "2026-05-03T10:00:01Z",
            activities: [
              {
                id: "task:step:step_approval",
                type: "approval",
                status: "approved",
                kind: "agent_loop_tool_call",
                title: "Awaiting approval — model call 1",
                detail: "Agent requested tools that require approval: shell_exec - approved",
                approval_id: "appr_123",
                needs_action: true,
              },
            ],
          },
        ],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByTestId("hecate-task-approval-banner")).toBeNull();
    expect(screen.queryByRole("button", { name: /Approve Agent tool call/i })).toBeNull();
  });

  it("calls setMessage as user types", async () => {
    const setMessage = vi.fn();
    // Start with empty message so the assertion sees only what we typed.
    const { state, actions } = setup(
      { chatTarget: "agent", defaultChatToolsEnabled: false, message: "" },
      { setMessage },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    const ta = screen.getByPlaceholderText(/Message/i) as HTMLTextAreaElement;
    const user = userEvent.setup();
    await user.type(ta, "h");
    expect(setMessage).toHaveBeenCalledWith("h");
  });

  it("suggests external-agent slash commands and inserts the selected command", async () => {
    const setMessage = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentAdapterID: "claude_code",
        message: "/",
        activeChatSession: {
          id: "chat_commands",
          title: "Agent commands",
          agent_id: "claude_code",
          driver_kind: "acp",
          execution_mode: "external_agent",
          status: "idle",
          workspace: "/tmp/hecate",
          available_commands: [
            { name: "web", description: "Search the web", input_hint: "query" },
            { name: "plan", description: "Create a plan" },
          ],
          messages: [],
        },
      },
      { setMessage },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const textarea = screen.getByRole("textbox", { name: "Message" });
    const commands = screen.getByRole("listbox", { name: "Message commands" });
    expect(textarea.closest('[role="combobox"]')).toBeNull();
    expect(textarea).toHaveAttribute("aria-autocomplete", "list");
    expect(textarea).toHaveAttribute("aria-haspopup", "listbox");
    expect(textarea).toHaveAttribute("aria-controls", commands.id);
    expect(within(commands).getByRole("option", { name: "Insert /web command" })).toHaveTextContent(
      "/web",
    );
    expect(within(commands).getByRole("option", { name: "Insert /web command" })).toHaveTextContent(
      "Coding agent",
    );
    expect(within(commands).getByRole("option", { selected: true })).toHaveAttribute(
      "aria-label",
      "Insert /web command",
    );
    expect(textarea).toHaveAttribute(
      "aria-activedescendant",
      within(commands).getByRole("option", { selected: true }).id,
    );
    expect(within(commands).getByText("Search the web")).toBeTruthy();

    const user = userEvent.setup();
    await user.click(within(commands).getByRole("option", { name: "Insert /web command" }));

    expect(setMessage).toHaveBeenLastCalledWith("/web ");
  });

  it("filters external-agent slash commands by typed prefix", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "claude_code",
      message: "/w",
      activeChatSession: {
        id: "chat_commands",
        title: "Agent commands",
        agent_id: "claude_code",
        driver_kind: "acp",
        execution_mode: "external_agent",
        status: "idle",
        workspace: "/tmp/hecate",
        available_commands: [
          { name: "web", description: "Search the web" },
          { name: "plan", description: "Create a plan" },
        ],
        messages: [],
      },
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const commands = screen.getByRole("listbox", { name: "Message commands" });
    expect(within(commands).getByRole("option", { name: "Insert /web command" })).toBeTruthy();
    expect(within(commands).queryByRole("option", { name: "Insert /plan command" })).toBeNull();
  });

  it("renders every matching external-agent slash command in a scrollable picker", () => {
    const availableCommands = Array.from({ length: 9 }, (_, index) => ({
      name: `cmd${index + 1}`,
      description: `Command ${index + 1}`,
    }));
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "claude_code",
      message: "/",
      activeChatSession: {
        id: "chat_commands",
        title: "Agent commands",
        agent_id: "claude_code",
        driver_kind: "acp",
        execution_mode: "external_agent",
        status: "idle",
        workspace: "/tmp/hecate",
        available_commands: availableCommands,
        messages: [],
      },
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const commands = screen.getByRole("listbox", { name: "Message commands" });
    expect(within(commands).getAllByRole("option")).toHaveLength(availableCommands.length);
    expect(within(commands).getByRole("option", { name: "Insert /cmd9 command" })).toBeTruthy();
    expect(commands).toHaveStyle({ overflowY: "auto" });
    expect(commands.getAttribute("style")).toContain("max-height:");
    expect(commands.getAttribute("style")).toContain("scrollbar-gutter: stable");
  });

  it("keeps slash command wheel scrolling inside the picker", () => {
    const availableCommands = Array.from({ length: 9 }, (_, index) => ({
      name: `cmd${index + 1}`,
      description: `Command ${index + 1}`,
    }));
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "claude_code",
      message: "/",
      activeChatSession: {
        id: "chat_commands",
        title: "Agent commands",
        agent_id: "claude_code",
        driver_kind: "acp",
        execution_mode: "external_agent",
        status: "idle",
        workspace: "/tmp/hecate",
        available_commands: availableCommands,
        messages: [],
      },
    });
    const bubbled = vi.fn();
    document.body.addEventListener("wheel", bubbled);
    try {
      render(withRuntimeConsole(<ChatView />, { state, actions }));

      fireEvent.wheel(screen.getByRole("listbox", { name: "Message commands" }));

      expect(bubbled).not.toHaveBeenCalled();
    } finally {
      document.body.removeEventListener("wheel", bubbled);
    }
  });

  it("scrolls the active slash command into view during keyboard navigation", () => {
    const originalScrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollIntoView",
    );
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    try {
      const availableCommands = Array.from({ length: 9 }, (_, index) => ({
        name: `cmd${index + 1}`,
        description: `Command ${index + 1}`,
      }));
      const { state, actions } = setup({
        chatTarget: "external_agent",
        agentAdapterID: "claude_code",
        message: "/",
        activeChatSession: {
          id: "chat_commands",
          title: "Agent commands",
          agent_id: "claude_code",
          driver_kind: "acp",
          execution_mode: "external_agent",
          status: "idle",
          workspace: "/tmp/hecate",
          available_commands: availableCommands,
          messages: [],
        },
      });
      render(withRuntimeConsole(<ChatView />, { state, actions }));

      const textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
      const commands = screen.getByRole("listbox", { name: "Message commands" });
      scrollIntoView.mockClear();

      fireEvent.keyDown(textarea, { key: "ArrowDown" });

      expect(within(commands).getByRole("option", { selected: true })).toHaveAttribute(
        "aria-label",
        "Insert /cmd2 command",
      );
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    } finally {
      if (originalScrollIntoViewDescriptor) {
        Object.defineProperty(
          HTMLElement.prototype,
          "scrollIntoView",
          originalScrollIntoViewDescriptor,
        );
      } else {
        delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView;
      }
    }
  });

  it("dismisses external-agent slash command suggestions with Escape", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "claude_code",
      message: "/",
      activeChatSession: {
        id: "chat_commands",
        title: "Agent commands",
        agent_id: "claude_code",
        driver_kind: "acp",
        execution_mode: "external_agent",
        status: "idle",
        workspace: "/tmp/hecate",
        available_commands: [
          { name: "web", description: "Search the web" },
          { name: "plan", description: "Create a plan" },
        ],
        messages: [],
      },
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const textarea = screen.getByRole("textbox", { name: "Message" });
    expect(screen.getByRole("listbox", { name: "Message commands" })).toBeTruthy();

    fireEvent.keyDown(textarea, { key: "Escape" });

    expect(screen.queryByRole("listbox", { name: "Message commands" })).toBeNull();
    expect(textarea).not.toHaveAttribute("aria-controls");
    expect(textarea).not.toHaveAttribute("aria-activedescendant");
  });

  it("selects external-agent slash commands with Enter without sending", () => {
    const setMessage = vi.fn();
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentAdapterID: "claude_code",
        message: "/",
        activeChatSession: {
          id: "chat_commands",
          title: "Agent commands",
          agent_id: "claude_code",
          driver_kind: "acp",
          execution_mode: "external_agent",
          status: "idle",
          workspace: "/tmp/hecate",
          available_commands: [
            { name: "web", description: "Search the web" },
            { name: "plan", description: "Create a plan" },
          ],
          messages: [],
        },
      },
      { setMessage, submitChat },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    const commands = screen.getByRole("listbox", { name: "Message commands" });
    expect(within(commands).getByRole("option", { selected: true })).toHaveAttribute(
      "aria-label",
      "Insert /plan command",
    );
    expect(textarea).toHaveAttribute(
      "aria-activedescendant",
      within(commands).getByRole("option", { selected: true }).id,
    );
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(setMessage).toHaveBeenLastCalledWith("/plan ");
    expect(submitChat).not.toHaveBeenCalled();
  });

  it.each([
    { count: 8, names: ["goal", "remember", "plan"] },
    { count: 9, names: ["goal", "remember", "plan", "compact"] },
  ])(
    "offers only applicable teammate commands with $count usable messages",
    async ({ count, names }) => {
      const { state } = projectTeammateFixture();
      state.activeChatSession.messages = [
        { id: "empty", role: "user", content: " " },
        ...Array.from({ length: count }, (_, index) => ({
          id: `m${index}`,
          role: index % 2 ? "user" : "assistant",
          status: "completed",
          content: `Message ${index}`,
        })),
      ];
      render(
        withRuntimeConsole(
          <ChatView onNavigate={vi.fn()} />,
          setup({ ...state, message: "/", providerFilter: "openai" }),
        ),
      );
      await screen.findByRole("option", { name: "Insert /goal command" });
      const commands = screen.getByRole("listbox", { name: "Message commands" });
      expect(
        within(commands)
          .getAllByRole("option")
          .map((item) => item.getAttribute("aria-label")),
      ).toEqual(names.map((name) => `Insert /${name} command`));
    },
  );

  it("keeps the keyboard choice when the picker appears under a stationary mouse", async () => {
    const { state } = projectTeammateFixture();
    render(
      withRuntimeConsole(
        <ChatView onNavigate={vi.fn()} />,
        setup({ ...state, message: "/", providerFilter: "openai" }),
      ),
    );
    const goal = await screen.findByRole("option", { name: "Insert /goal command" });
    const remember = screen.getByRole("option", { name: "Insert /remember command" });
    fireEvent.mouseEnter(remember);
    expect(goal).toHaveAttribute("aria-selected", "true");
    fireEvent.mouseMove(remember);
    expect(remember).toHaveAttribute("aria-selected", "true");
  });

  it("offers only /plan in a short project conversation without a teammate", async () => {
    const setMessage = vi.fn();
    const fixture = setup(
      { message: "/", activeChatSession: linkedHecateChatFixture() },
      { setMessage },
    );
    render(withRuntimeConsole(<ChatView onNavigate={vi.fn()} />, fixture));

    const commands = screen.getByRole("listbox", { name: "Message commands" });
    const plan = within(commands).getByRole("option");
    expect(plan).toHaveAccessibleName("Insert /plan command");
    expect(plan).toHaveTextContent("Project");
    await userEvent.click(plan);
    expect(setMessage).toHaveBeenLastCalledWith("/plan ");
  });

  it("shows only the coding agent's own commands in a project", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "claude_code",
      message: "/",
      activeChatSession: {
        id: "external_project_commands",
        title: "External project chat",
        agent_id: "claude_code",
        driver_kind: "acp",
        execution_mode: "external_agent",
        project_id: "proj_1",
        status: "idle",
        workspace: "/tmp/hecate",
        available_commands: [{ name: "web", description: "Search the web" }],
        messages: [],
      },
    });
    render(withRuntimeConsole(<ChatView onNavigate={() => undefined} />, { state, actions }));

    const commands = screen.getByRole("listbox", { name: "Message commands" });
    expect(within(commands).getByRole("option")).toHaveAccessibleName("Insert /web command");
  });

  it("drafts a Project Assistant proposal with /proposal without sending chat", async () => {
    const selectProject = vi.fn(async () => undefined);
    const setMessage = vi.fn();
    const submitChat = vi.fn(async () => undefined);
    const onNavigate = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        message: "/proposal Plan next project work",
        activeChatSessionID: "s1",
        activeChatSession: {
          id: "s1",
          agent_id: "hecate",
          title: "Project chat",
          execution_mode: "hecate_task",
          project_id: "proj_1",
          provider: "openai",
          model: "gpt-4o-mini",
          status: "idle",
          workspace: "/tmp/hecate",
          messages: [],
        },
      },
      { selectProject, setMessage, submitChat },
    );
    render(withRuntimeConsole(<ChatView onNavigate={onNavigate} />, { state, actions }));

    fireEvent.submit(screen.getByRole("textbox", { name: "Message" }).closest("form")!);

    await waitFor(() => {
      expect(draftChatProjectAssistant).toHaveBeenCalledWith("s1", {
        request: "Plan next project work",
      });
    });
    expect(submitChat).not.toHaveBeenCalled();
    expect(selectProject).toHaveBeenCalledWith("proj_1");
    expect(onNavigate).toHaveBeenCalledWith("projects");
    expect(setMessage).toHaveBeenCalledWith("");
    expect(readProjectAssistantChatHandoff()).toMatchObject({
      project_id: "proj_1",
      request: "Plan next project work",
      source_session_id: "s1",
      proposal: { id: "pa_chat" },
    });
  });

  it.each(["/plan Review the build", "/compact"])(
    "leaves a newer draft intact when %s finishes",
    async (message) => {
      let finish!: () => void;
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const compactChatSession = vi.fn(async () => {
        await pending;
        return true;
      });
      const draft = vi.mocked(draftChatProjectAssistant).getMockImplementation()!;
      vi.mocked(draftChatProjectAssistant).mockImplementationOnce(async (...args) => {
        await pending;
        return draft(...args);
      });
      const onNavigate = vi.fn();
      render(
        withRuntimeConsole(
          <CoordinatorOverridesProvider value={{ chat: { compactChatSession } }}>
            <ChatView onNavigate={onNavigate} />
          </CoordinatorOverridesProvider>,
          setup({ message, activeChatSession: linkedHecateChatFixture() }),
        ),
      );
      const input = screen.getByRole("textbox", { name: "Message" });
      fireEvent.submit(input.closest("form")!);
      expect(
        message === "/compact" ? compactChatSession : draftChatProjectAssistant,
      ).toHaveBeenCalledOnce();
      fireEvent.change(input, { target: { value: "Keep this new draft" } });
      expect(input).toHaveValue("Keep this new draft");
      await act(async () => finish());
      expect(input).toHaveValue("Keep this new draft");
      expect(onNavigate).not.toHaveBeenCalled();
      expect(readProjectAssistantChatHandoff()).toBeNull();
    },
  );

  it("can draft a plan on a phone without a model route", async () => {
    stubPhoneViewport();
    const user = userEvent.setup();
    const submitChat = vi.fn();
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider value={{ chat: { submitChat } }}>
          <ChatView onNavigate={vi.fn()} />
        </CoordinatorOverridesProvider>,
        setup({
          activeChatSession: { ...linkedHecateChatFixture(), provider: "", model: "" },
          models: [],
          providerFilter: "",
          model: "",
          message: "Check the release",
        }),
      ),
    );
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Add files or actions" }));
    await user.click(screen.getByRole("button", { name: "Draft a project plan" }));
    await user.click(screen.getByRole("button", { name: "Draft plan" }));
    expect(draftChatProjectAssistant).toHaveBeenCalledWith("s1", { request: "Check the release" });
    expect(submitChat).not.toHaveBeenCalled();
  });

  it("drafts a Project Assistant proposal with /plan without sending chat", async () => {
    const selectProject = vi.fn(async () => undefined);
    const submitChat = vi.fn(async () => undefined);
    const onNavigate = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        message: "/plan Split the project assistant work",
        activeChatSessionID: "s1",
        activeChatSession: {
          id: "s1",
          agent_id: "hecate",
          title: "Project chat",
          execution_mode: "hecate_task",
          project_id: "proj_1",
          provider: "openai",
          model: "gpt-4o-mini",
          status: "idle",
          workspace: "/tmp/hecate",
          messages: [],
        },
      },
      { selectProject, submitChat },
    );
    render(withRuntimeConsole(<ChatView onNavigate={onNavigate} />, { state, actions }));

    fireEvent.submit(screen.getByRole("textbox", { name: "Message" }).closest("form")!);

    await waitFor(() => {
      expect(draftChatProjectAssistant).toHaveBeenCalledWith("s1", {
        request: "Split the project assistant work",
      });
    });
    expect(submitChat).not.toHaveBeenCalled();
    expect(selectProject).toHaveBeenCalledWith("proj_1");
    expect(onNavigate).toHaveBeenCalledWith("projects");
  });

  it("routes /work through the Project Assistant proposal boundary", async () => {
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        message: "/work Add a nightly maintenance check",
        activeChatSessionID: "s1",
        activeChatSession: {
          id: "s1",
          agent_id: "hecate",
          title: "Project chat",
          execution_mode: "hecate_task",
          project_id: "proj_1",
          provider: "openai",
          model: "gpt-4o-mini",
          status: "idle",
          workspace: "/tmp/hecate",
          messages: [],
        },
      },
      { submitChat },
    );
    render(withRuntimeConsole(<ChatView onNavigate={() => undefined} />, { state, actions }));

    fireEvent.submit(screen.getByRole("textbox", { name: "Message" }).closest("form")!);

    await waitFor(() => {
      expect(draftChatProjectAssistant).toHaveBeenCalledWith("s1", {
        request: "Create project work from this chat request:\n\nAdd a nightly maintenance check",
      });
    });
    expect(submitChat).not.toHaveBeenCalled();
  });

  it("opens workspace changes with /diff without sending chat", () => {
    const setMessage = vi.fn();
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        message: "/diff",
        activeChatSessionID: "s1",
        activeChatSession: {
          id: "s1",
          agent_id: "hecate",
          title: "Project chat",
          execution_mode: "hecate_task",
          provider: "openai",
          model: "gpt-4o-mini",
          status: "idle",
          workspace: "/tmp/hecate",
          messages: [],
        },
      },
      { setMessage, submitChat },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    fireEvent.submit(screen.getByRole("textbox", { name: "Message" }).closest("form")!);

    expect(screen.getByLabelText("Workspace changes panel")).toBeTruthy();
    expect(setMessage).toHaveBeenCalledWith("");
    expect(submitChat).not.toHaveBeenCalled();
  });

  it("keeps /settings in an unbound draft until a chat has settings", () => {
    const setMessage = vi.fn();
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        activeChatSessionID: "",
        activeChatSession: null,
        message: "/settings",
        providerScopedModels: [
          {
            id: "gpt-4o-mini",
            owned_by: "openai",
            metadata: { provider: "openai", capabilities: { tool_calling: "basic" } },
          },
        ],
      },
      { setMessage, submitChat },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    const composer = screen.getByRole("textbox", { name: "Message" });
    composer.focus();
    expect(screen.queryByRole("option", { name: "Insert /settings command" })).toBeNull();
    fireEvent.submit(composer.closest("form")!);
    expect(screen.queryByLabelText("Chat settings panel")).toBeNull();
    expect(setMessage).not.toHaveBeenCalledWith("");
    expect(composer).toHaveValue("/settings");
    expect(submitChat).not.toHaveBeenCalled();
  });

  it("opens chat settings with /model without sending chat", () => {
    stubPhoneViewport();
    const setMessage = vi.fn();
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        message: "/model",
        activeChatSessionID: "s1",
        activeChatSession: {
          id: "s1",
          agent_id: "hecate",
          title: "Project chat",
          execution_mode: "hecate_task",
          provider: "openai",
          model: "gpt-4o-mini",
          status: "idle",
          workspace: "/tmp/hecate",
          messages: [],
        },
      },
      { setMessage, submitChat },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const composer = screen.getByRole("textbox", { name: "Message" });
    composer.focus();
    fireEvent.submit(composer.closest("form")!);

    const panel = screen.getByLabelText("Chat settings panel");
    expect(panel).toHaveFocus();
    expect(setMessage).toHaveBeenCalledWith("");
    expect(submitChat).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Chat settings" }));
    expect(screen.queryByLabelText("Chat settings panel")).toBeNull();
    expect(composer).toHaveFocus();
  });

  it("opens chat context with the hidden /context shortcut without sending chat", () => {
    const setMessage = vi.fn();
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        message: "/context",
        activeChatSessionID: "s1",
        activeChatSession: {
          id: "s1",
          agent_id: "hecate",
          title: "Project chat",
          execution_mode: "hecate_task",
          provider: "openai",
          model: "gpt-4o-mini",
          status: "idle",
          workspace: "/tmp/hecate",
          context_summary: {
            message_count: 12,
            through_message_id: "msg_12",
            strategy: "semantic_transcript_summary",
            content: "- User: old request",
          },
          messages: [],
        },
      },
      { setMessage, submitChat },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByRole("listbox", { name: "Message commands" })).toBeNull();
    fireEvent.submit(screen.getByRole("textbox", { name: "Message" }).closest("form")!);

    expect(screen.getByLabelText("Chat settings panel")).toBeTruthy();
    expect(screen.getByText("Compacted")).toBeTruthy();
    expect(screen.getByText("12 messages (semantic)")).toBeTruthy();
    expect(setMessage).toHaveBeenCalledWith("");
    expect(submitChat).not.toHaveBeenCalled();
  });

  it("compacts chat context with /compact without sending chat", async () => {
    const compactChatSession = vi.fn(async () => true);
    const setMessage = vi.fn();
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        message: "/compact",
        activeChatSessionID: "s1",
        activeChatSession: {
          id: "s1",
          agent_id: "hecate",
          title: "Project chat",
          execution_mode: "hecate_task",
          provider: "openai",
          model: "gpt-4o-mini",
          status: "idle",
          workspace: "/tmp/hecate",
          messages: [],
        },
      },
      { compactChatSession, setMessage, submitChat },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    fireEvent.submit(screen.getByRole("textbox", { name: "Message" }).closest("form")!);

    await waitFor(() => expect(compactChatSession).toHaveBeenCalledWith("s1"));
    expect(setMessage).toHaveBeenCalledWith("");
    expect(submitChat).not.toHaveBeenCalled();
  });

  it("opens the active Hecate task with /task", () => {
    const onOpenTask = vi.fn();
    const setMessage = vi.fn();
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: true,
        message: "/task",
        activeChatSessionID: "s1",
        activeChatSession: {
          id: "s1",
          agent_id: "hecate",
          title: "Project chat",
          execution_mode: "hecate_task",
          provider: "openai",
          model: "gpt-4o-mini",
          status: "running",
          workspace: "/tmp/hecate",
          segments: [
            {
              id: "task:task_1",
              turn_kind: "hecate_task",
              execution_mode: "hecate_task",
              task_id: "task_1",
              latest_run_id: "run_1",
              status: "running",
              message_count: 1,
            },
          ],
          messages: [],
        },
      },
      { setMessage, submitChat },
    );
    render(withRuntimeConsole(<ChatView onOpenTask={onOpenTask} />, { state, actions }));

    fireEvent.submit(screen.getByRole("textbox", { name: "Message" }).closest("form")!);

    expect(onOpenTask).toHaveBeenCalledWith("task_1", "run_1");
    expect(setMessage).toHaveBeenCalledWith("");
    expect(submitChat).not.toHaveBeenCalled();
  });

  it.each(["plan", "goal"])("passes /%s through to the coding agent unchanged", (name) => {
    const submitChat = vi.fn(async () => undefined);
    const setMessage = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentAdapterID: "claude_code",
        message: `/${name} keep this in Claude`,
        agentWorkspace: "/tmp/hecate",
        agentAdapters: [
          {
            id: "claude_code",
            name: "Claude Code",
            kind: "acp",
            command: "claude-code-acp-adapter",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
        activeChatSessionID: "chat_commands",
        activeChatSession: {
          id: "chat_commands",
          title: "Agent commands",
          agent_id: "claude_code",
          driver_kind: "acp",
          execution_mode: "external_agent",
          status: "idle",
          workspace: "/tmp/hecate",
          available_commands: [{ name, description: "Start work" }],
          messages: [],
        },
      },
      { submitChat, setMessage },
    );
    render(withRuntimeConsole(<ChatView onNavigate={() => undefined} />, { state, actions }));

    fireEvent.submit(screen.getByRole("textbox", { name: "Message" }).closest("form")!);

    expect(submitChat).toHaveBeenCalledExactlyOnceWith(expect.anything());
    expect(setMessage).not.toHaveBeenCalled();
    expect(draftChatProjectAssistant).not.toHaveBeenCalled();
  });

  it("requires text after the /proposal command", () => {
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        message: "/proposal",
        activeChatSessionID: "s1",
        activeChatSession: {
          id: "s1",
          agent_id: "hecate",
          title: "Project chat",
          execution_mode: "hecate_task",
          project_id: "proj_1",
          provider: "openai",
          model: "gpt-4o-mini",
          status: "idle",
          workspace: "/tmp/hecate",
          messages: [],
        },
      },
      { submitChat },
    );
    render(withRuntimeConsole(<ChatView onNavigate={() => undefined} />, { state, actions }));

    fireEvent.submit(screen.getByRole("textbox", { name: "Message" }).closest("form")!);

    expect(draftChatProjectAssistant).not.toHaveBeenCalled();
    expect(submitChat).not.toHaveBeenCalled();
  });

  it("browses previous user messages with ArrowUp and ArrowDown", () => {
    const setMessage = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        message: "",
        activeChatSessionID: "chat_history",
        activeChatSession: {
          id: "chat_history",
          title: "History",
          messages: [
            { id: "u1", role: "user", content: "first prompt", created_at: "2026-05-01T10:00:00Z" },
            {
              id: "a1",
              role: "assistant",
              content: "first answer",
              created_at: "2026-05-01T10:00:01Z",
            },
            {
              id: "u2",
              role: "user",
              content: "second prompt",
              created_at: "2026-05-01T10:00:02Z",
            },
          ],
          provider_calls: [],
        },
      },
      { setMessage },
    );
    const { rerender } = render(withRuntimeConsole(<ChatView />, { state, actions }));

    let textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    textarea.setSelectionRange(0, 0);
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(setMessage).toHaveBeenLastCalledWith("second prompt");

    const latestState = { ...state, message: "second prompt" };
    rerender(withRuntimeConsole(<ChatView />, { state: latestState, actions }));
    textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    textarea.setSelectionRange("second prompt".length, "second prompt".length);
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(setMessage).toHaveBeenLastCalledWith("first prompt");

    const oldestState = { ...state, message: "first prompt" };
    rerender(withRuntimeConsole(<ChatView />, { state: oldestState, actions }));
    textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    textarea.setSelectionRange("first prompt".length, "first prompt".length);
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(setMessage).toHaveBeenLastCalledWith("second prompt");

    rerender(withRuntimeConsole(<ChatView />, { state: latestState, actions }));
    textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    textarea.setSelectionRange("second prompt".length, "second prompt".length);
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(setMessage).toHaveBeenLastCalledWith("");
  });

  it("keeps normal ArrowUp navigation inside multiline composer text", () => {
    const setMessage = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        message: "line one\nline two",
        activeChatSessionID: "chat_history",
        activeChatSession: {
          id: "chat_history",
          title: "History",
          messages: [
            {
              id: "u1",
              role: "user",
              content: "previous prompt",
              created_at: "2026-05-01T10:00:00Z",
            },
          ],
          provider_calls: [],
        },
      },
      { setMessage },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    textarea.setSelectionRange(5, 5);
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(setMessage).not.toHaveBeenCalled();
  });

  it("restores pending composer text after browsing history", () => {
    const setMessage = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        message: "pending question",
        activeChatSessionID: "chat_history",
        activeChatSession: {
          id: "chat_history",
          title: "History",
          messages: [
            {
              id: "u1",
              role: "user",
              content: "previous prompt",
              created_at: "2026-05-01T10:00:00Z",
            },
          ],
          provider_calls: [],
        },
      },
      { setMessage },
    );
    const { rerender } = render(withRuntimeConsole(<ChatView />, { state, actions }));

    let textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    textarea.setSelectionRange("pending question".length, "pending question".length);
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(setMessage).toHaveBeenLastCalledWith("previous prompt");

    rerender(
      withRuntimeConsole(<ChatView />, {
        state: { ...state, message: "previous prompt" },
        actions,
      }),
    );
    textarea = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    textarea.setSelectionRange("previous prompt".length, "previous prompt".length);
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(setMessage).toHaveBeenLastCalledWith("pending question");
  });
});

describe("ChatView Enter switch", () => {
  it("renders the segmented Enter/⌘+Enter or Ctrl+Enter switch", () => {
    const { state, actions } = setup();
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    // The switch is one of the toggle buttons in the input toolbar.
    const buttons = screen.getAllByRole("button");
    const labels = buttons.map((b) => b.textContent?.trim()).filter(Boolean);
    const hasEnterToggle = labels.some(
      (l) => l === "↵ to send" || /^[⌘+|Ctrl+]+↵ to send$/.test(l!),
    );
    expect(hasEnterToggle).toBe(true);
  });

  it("uses a concise phone placeholder without the desktop Enter shortcut", () => {
    stubPhoneViewport();
    const submitChat = vi.fn(async () => undefined);
    const { state, actions } = setup({ message: "First line" }, { submitChat });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const composer = screen.getByRole("textbox", { name: "Message" });
    expect(composer).toHaveAttribute("placeholder", "Message…");
    expect(screen.queryByRole("button", { name: /↵ to send/ })).toBeNull();
    expect(fireEvent.keyDown(composer, { key: "Enter" })).toBe(true);
    expect(submitChat).not.toHaveBeenCalled();
  });
});

describe("ChatView teammates sidebar", () => {
  function daysAgo(days: number): string {
    const date = new Date();
    date.setDate(date.getDate() - days);
    return date.toISOString();
  }

  it("keeps teammate search available without an empty history after setup", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      chatSessions: [],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.queryByText(/No conversations yet/i)).toBeNull();
    expect(
      screen.queryByRole("textbox", { name: "Search teammates and conversations" }),
    ).toBeVisible();
  });

  it("renders one row per chat with title", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      chatSessions: [
        {
          id: "s1",
          title: "First chat",
          message_count: 4,
          provider_call_count: 2,
          updated_at: daysAgo(0),
        } as any,
        {
          id: "s2",
          title: "Second chat",
          message_count: 2,
          provider_call_count: 1,
          updated_at: daysAgo(10),
        } as any,
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByText("Older")).toBeTruthy();
    expect(screen.getByText("First chat")).toBeTruthy();
    expect(screen.getByText("Second chat")).toBeTruthy();
  });

  it("labels empty idle assistant chats as drafts", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      chatSessions: [
        {
          id: "a1",
          title: "Plan next work for hecate",
          agent_id: "hecate",
          status: "idle",
          message_count: 0,
          updated_at: daysAgo(0),
        } as any,
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    const row = screen.getByRole("link", { name: /^Chat Plan next work for hecate/ });
    expect(within(row).getByText("draft")).toBeTruthy();
    expect(within(row).queryByText("0 msg")).toBeNull();
    expect(within(row).queryByText("idle")).toBeNull();
  });

  it("filters chat history by title and route metadata", async () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      chatSessions: [
        {
          id: "s1",
          title: "Budget check",
          execution_mode: "hecate_task",
          tools_enabled: false,
          status: "completed",
          provider: "anthropic",
          message_count: 4,
          updated_at: daysAgo(0),
        } as any,
        {
          id: "s2",
          title: "Release notes cleanup",
          execution_mode: "hecate_task",
          tools_enabled: false,
          status: "completed",
          provider: "openai",
          message_count: 2,
          updated_at: daysAgo(0),
        } as any,
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Search teammates and conversations"), "anthropic");
    expect(screen.getByText("Budget check")).toBeTruthy();
    expect(screen.queryByText("Release notes cleanup")).toBeNull();
  });

  it.each([
    ["completed", "Send message"],
    ["running", "Queue message"],
  ])(
    "blocks sending a %s conversation to a different agent during catalog changes",
    async (status, action) => {
      const submitChat = vi.fn();
      const createChatSession = vi.fn();
      const session = {
        id: "archive",
        title: "Archived work",
        agent_id: "removed_agent",
        workspace: "/tmp/hecate",
        status,
        config_options: [
          { id: "auto_approve", name: "Auto approve", type: "boolean", current_bool: false },
          {
            id: "system_prompt",
            name: "System prompt",
            type: "text",
            current_value: "Saved instructions.",
          },
        ],
        messages: [
          {
            id: "reply",
            role: "assistant",
            turn_kind: "external_agent",
            agent_id: "removed_agent",
            agent_name: "Former assistant",
            content: "Saved response.",
          },
          {
            id: "failure",
            role: "assistant",
            turn_kind: "external_agent",
            agent_id: "removed_agent",
            agent_name: "Former assistant",
            status: "failed",
            agent_failure_kind: "auth_required",
            content: "",
            error: "Authentication failed.",
          },
        ],
      };
      const fixture = setup(
        {
          chatTarget: "external_agent",
          agentAdapterID: approvedGrokBuild.id,
          newChatAgentID: approvedGrokBuild.id,
          agentAdapters: [approvedGrokBuild],
          chatSessions: [session],
          activeChatSession: session,
          message: "Unsent draft",
        },
        { submitChat, createChatSession },
      );
      render(withRuntimeConsole(<ChatView />, fixture));

      expect(screen.getByText("Saved response.")).toBeVisible();
      expect(screen.queryByText(/Removed Agent/)).toBeNull();
      expect(screen.getByText(/Coding agent is unavailable/)).toBeVisible();
      expect(screen.queryByLabelText("Coding agent message controls")).toBeNull();
      expect(screen.getByRole("button", { name: action })).toBeDisabled();
      expect(screen.queryByRole("button", { name: /Open Former assistant sign-in/ })).toBeNull();
      const draft = screen.getByDisplayValue("Unsent draft");
      await userEvent.type(draft, "{Enter}");
      expect(submitChat).not.toHaveBeenCalled();
      expect(createChatSession).not.toHaveBeenCalled();
      expect(draft).toHaveValue("Unsent draft");
      await userEvent.click(screen.getByRole("button", { name: "Chat settings" }));
      const panel = within(screen.getByLabelText("Chat settings panel"));
      expect(panel.getByDisplayValue("Saved instructions.")).toBeDisabled();
      expect(panel.getByRole("button", { name: "Save" })).toBeDisabled();
    },
  );

  it("filters agent history by adapter and status metadata", async () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      chatSessions: [
        {
          id: "a1",
          title: "Codex refactor",
          agent_id: "codex",
          status: "completed",
          message_count: 4,
          updated_at: daysAgo(0),
        } as any,
        {
          id: "a2",
          title: "Archived repro",
          agent_id: "removed_agent",
          status: "failed",
          message_count: 2,
          updated_at: daysAgo(0),
        } as any,
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Search teammates and conversations"), "failed");
    expect(screen.getByText("Archived repro")).toBeTruthy();
    expect(screen.queryByText("Codex refactor")).toBeNull();
  });

  it("allows renaming agent chats from the sidebar", async () => {
    const renameChatSession = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        chatSessions: [
          {
            id: "a1",
            title: "Codex refactor",
            agent_id: "codex",
            status: "completed",
            message_count: 4,
            updated_at: daysAgo(0),
          } as any,
        ],
      },
      { renameChatSession },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.hover(screen.getByRole("link", { name: /^Chat Codex refactor/ }));
    await user.click(screen.getByRole("button", { name: "Rename chat Codex refactor" }));
    const input = screen.getByDisplayValue("Codex refactor");
    await user.clear(input);
    await user.type(input, "Docs cleanup{Enter}");

    expect(renameChatSession).toHaveBeenCalledWith("a1", "Docs cleanup");
  });

  it("calls selectChatSession when clicking a chat row", async () => {
    const selectChatSession = vi.fn(async () => true);
    const onSelectChat = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        chatSessions: [
          { id: "s1", title: "Pick me", message_count: 0, provider_call_count: 0 } as any,
        ],
      },
      { selectChatSession },
    );
    render(withRuntimeConsole(<ChatView onSelectChat={onSelectChat} />, { state, actions }));
    const user = userEvent.setup();
    await user.click(screen.getByText("Pick me"));
    expect(selectChatSession).toHaveBeenCalledWith("s1");
    expect(onSelectChat).toHaveBeenCalledWith("s1");
  });

  it("keeps modified chat-row clicks as native navigation", () => {
    const selectChatSession = vi.fn(async () => true);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        chatSessions: [
          { id: "s1", title: "Open separately", message_count: 0, provider_call_count: 0 } as any,
        ],
      },
      { selectChatSession },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const row = screen.getByRole("link", { name: /^Chat Open separately$/ });
    document.addEventListener("click", (event) => event.preventDefault(), { once: true });
    fireEvent.click(row, { ctrlKey: true });
    expect(selectChatSession).not.toHaveBeenCalled();
  });

  it("calls selectChatSession when pressing Enter or Space on a focused chat row", async () => {
    const selectChatSession = vi.fn(async () => true);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        chatSessions: [
          { id: "s1", title: "Pick me", message_count: 0, provider_call_count: 0 } as any,
        ],
      },
      { selectChatSession },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    const user = userEvent.setup();
    const row = screen.getByRole("link", { name: /^Chat Pick me$/ });
    expect(row).toHaveAttribute("href", "/teammates?chat=s1");
    act(() => row.focus());
    await user.keyboard("{Enter}");
    expect(selectChatSession).toHaveBeenLastCalledWith("s1");
    await user.keyboard(" ");
    expect(selectChatSession).toHaveBeenLastCalledWith("s1");
  });
});

describe("ChatView external-agent target", () => {
  it("shows the unsandboxed external-agent reminder in agent mode only", () => {
    const { state, actions } = setup({ chatTarget: "external_agent" });
    const { rerender } = render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.getByText(/Coding agents run as your OS user/)).toBeTruthy();

    const modelState = setup({ chatTarget: "agent", defaultChatToolsEnabled: false }).state;
    rerender(withRuntimeConsole(<ChatView />, { state: modelState, actions }));
    expect(screen.queryByText(/Coding agents run as your OS user/)).toBeNull();
  });

  it("shows official setup guidance without an in-app installer when no CLI is available", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      message: "run codex",
      settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
      agentAdapterID: "codex",
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: false,
          status: "missing",
          error: "exec: codex not found",
          cost_mode: "external",
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText("Codex is unavailable")).toBeTruthy();
    expect(screen.getByText(/could not start Codex/)).toBeTruthy();
    expect(screen.getAllByText("Codex").length).toBeGreaterThan(0);
    expect(screen.getByText(/Install Codex CLI, then sign in with Codex/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Install/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Auth/ })).toBeTruthy();
    expect(screen.getByText(/codex not found/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Open Connections/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add Ollama" })).toBeNull();
  });

  it("renders external agent controls and keeps agent choice scoped to new chats", async () => {
    const setChatTarget = vi.fn();
    const setAgentAdapterID = vi.fn();
    const setNewChatAgent = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentAdapterID: "codex",
        agentWorkspace: "/tmp/hecate",
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            cost_mode: "external",
          },
          {
            id: "claude_code",
            name: "Claude Code",
            kind: "acp",
            command: "claude-code-acp-adapter",
            available: false,
            status: "missing",
            cost_mode: "external",
          },
        ],
        chatSessions: [
          {
            id: "a1",
            title: "Codex work",
            agent_id: "codex",
            workspace: "/tmp/hecate",
            status: "completed",
            message_count: 2,
          } as any,
        ],
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Codex work",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "completed",
          config_options: [
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              current_value: "fast",
              options: [
                { value: "fast", name: "Fast" },
                { value: "smart", name: "Smart" },
              ],
            },
            {
              id: "auto_approve",
              name: "Auto approve",
              category: "mode",
              type: "boolean",
              current_bool: false,
            },
          ],
          messages: [
            {
              id: "m1",
              turn_id: "turn_codex_c4",
              turn_kind: "external_agent",
              role: "user",
              content: "review this",
              created_at: "2026-05-03T10:00:00Z",
            },
            {
              id: "m2",
              turn_id: "turn_codex_c4",
              turn_kind: "external_agent",
              request_id: "req_codex_123456",
              trace_id: "0123456789abcdef0123456789abcdef",
              role: "assistant",
              content: "Looks good.",
              raw_output: `{"sessionId":"native_codex_1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Looks good."}}}`,
              agent_id: "codex",
              agent_name: "Codex",
              driver_kind: "acp",
              native_session_id: "native_codex_1",
              status: "completed",
              cost_mode: "external",
              diff_stat:
                "README.md | 2 +-\nui/src/features/chats/ChatView.tsx | 12 +++++++---\n2 files changed, 10 insertions(+), 4 deletions(-)",
              diff: "diff --git a/README.md b/README.md",
              created_at: "2026-05-03T10:00:01Z",
              activities: [
                {
                  type: "started",
                  status: "completed",
                  title: "Starting coding agent",
                  detail: "Codex ACP session started",
                },
                {
                  id: "plan:0:Inspect",
                  type: "plan",
                  status: "completed",
                  kind: "high",
                  title: "Inspect changes",
                },
                {
                  id: "plan:1:Summarize",
                  type: "plan",
                  status: "in_progress",
                  kind: "medium",
                  title: "Summarize result",
                },
                {
                  id: "tool:call_1",
                  type: "tool_call",
                  status: "completed",
                  kind: "execute",
                  title: "git diff --stat",
                  detail: "README.md:12",
                },
                { type: "completed", status: "completed", title: "Final answer" },
              ],
            },
          ],
        } as any,
      },
      {
        setChatTarget,
        setAgentAdapterID,
        setNewChatAgent,
        setChatConfigOption: vi.fn(async () => true),
      },
    );
    const onOpenTrace = vi.fn();
    render(withRuntimeConsole(<ChatView onOpenTrace={onOpenTrace} />, { state, actions }));

    expect(screen.queryByDisplayValue("/tmp/hecate")).toBeNull();
    expect(screen.getByRole("button", { name: "Workspace: /tmp/hecate" })).toBeTruthy();
    expect(screen.getAllByText("Codex work").length).toBeGreaterThan(0);
    expect(screen.getByText("Powered by Codex · Completed · /tmp/hecate")).toBeTruthy();
    expect(screen.getByLabelText("Coding agent message controls")).toBeTruthy();
    const modelPicker = screen.getByRole("button", { name: "Model" });
    expect(modelPicker).toHaveTextContent("Fast");
    await userEvent.click(modelPicker);
    await userEvent.click(screen.getByRole("option", { name: /Smart/ }));
    expect(actions.setChatConfigOption).toHaveBeenCalledWith("a1", "model", "smart");
    const modeToggle = screen.getByRole("button", { name: /mode: off/i });
    await userEvent.click(modeToggle);
    expect(actions.setChatConfigOption).toHaveBeenCalledWith("a1", "auto_approve", true);
    expect(screen.getByText("Looks good.")).toBeTruthy();
    expect(screen.queryByText(/ACP native_codex/)).toBeNull();
    expect(screen.queryByText("Run turn_codex_c4")).toBeNull();
    await userEvent.click(screen.getByText("Message details"));
    expect(screen.getByText("Turn codex_c4")).toBeVisible();
    expect(screen.getByTitle(/Turn ID turn_codex_c4 · Native session native_codex_1/)).toBeTruthy();
    const traceButton = screen.getByRole("button", { name: /Open Trace req_code/i });
    expect(traceButton).toBeTruthy();
    expect(screen.queryByText("Starting coding agent")).toBeNull();
    expect(screen.getByText("completed · 1/2 plan · 1 tool")).toBeTruthy();
    expect(screen.getByText("Inspect changes")).toBeTruthy();
    expect(screen.getByText("Summarize result")).toBeTruthy();
    expect(screen.getByText("Ran command")).toBeTruthy();
    expect(screen.getByText("README.md:12")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Workspace changes" })).toBeTruthy();
    const changedFilesButton = screen.getByRole("button", { name: "Open 2 files" });
    expect(changedFilesButton).toHaveAttribute(
      "title",
      "Workspace changes · 2 files changed, 10 insertions(+), 4 deletions(-)",
    );
    expect(screen.queryByText("2 files changed, 10 insertions(+), 4 deletions(-)")).toBeNull();
    expect(screen.getByText("raw agent output · 1 line")).toBeTruthy();
    expect(screen.getAllByText("completed").length).toBeGreaterThan(0);
    const user = userEvent.setup();
    await user.click(changedFilesButton);
    expect(await screen.findByLabelText("Workspace changes panel")).toBeTruthy();
    await user.click(traceButton);
    expect(onOpenTrace).toHaveBeenCalledWith("req_codex_123456");
    expect(screen.getAllByText("Codex").length).toBeGreaterThan(0);
    const agentPicker = screen.getByRole("button", { name: "Choose agent for new conversation" });
    expect(screen.getByRole("button", { name: "New conversation" })).toBeTruthy();
    await user.click(agentPicker);
    const claudeOption = screen.getByRole("option", { name: /Claude Code/ });
    expect(claudeOption).not.toHaveAttribute("aria-disabled");
    await user.click(claudeOption);
    expect(setAgentAdapterID).not.toHaveBeenCalled();

    await user.click(agentPicker);
    const hecateOption = within(screen.getByRole("listbox")).getByRole("option", {
      name: /Hecate/,
    });
    expect(hecateOption).not.toHaveAttribute("aria-disabled", "true");
    await user.click(hecateOption);
    expect(setNewChatAgent).toHaveBeenCalledWith("hecate");
    expect(setChatTarget).not.toHaveBeenCalled();
  });

  it("does not open multiple workspace folder dialogs from repeated clicks", async () => {
    let resolveDialog: (value: boolean) => void = () => {};
    const chooseAgentWorkspace = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveDialog = resolve;
        }),
    );
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Codex work",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "idle",
          messages: [],
        } as any,
      },
      { chooseAgentWorkspace },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const workspaceButton = screen.getByRole("button", { name: "Workspace: /tmp/hecate" });
    fireEvent.click(workspaceButton);
    fireEvent.click(workspaceButton);

    expect(chooseAgentWorkspace).toHaveBeenCalledTimes(1);
    expect(workspaceButton).toBeDisabled();

    resolveDialog(true);
    await waitFor(() => expect(workspaceButton).not.toBeDisabled());
  });

  it("recovers the project roster when a draft stops blocking the missing agent fallback", async () => {
    const project = linkedProjectFixture();
    const onNavigate = vi.fn();
    const view = <ChatView onNavigate={onNavigate} />;
    const setNewChatAgent = vi.fn();
    vi.mocked(getProjectRoster).mockResolvedValue({ object: "project_roster", data: [] });
    vi.mocked(getTeammates).mockResolvedValue({ object: "teammates", data: [] });
    const { state, actions } = setup(
      {
        activeProjectID: project.id,
        activeChatSessionID: "",
        projects: [project],
        newChatAgentID: "removed_agent",
        agentAdapterID: "removed_agent",
        agentAdapters: [approvedGrokBuild],
        pendingChatAttachments: [{ id: "draft", file: new File(["data"], "draft.zip") }],
      },
      { setNewChatAgent },
    );
    const { rerender } = render(withRuntimeConsole(view, { state, actions }));
    expect(setNewChatAgent).not.toHaveBeenCalled();
    const cleared = { ...state, pendingChatAttachments: [] };
    rerender(withRuntimeConsole(view, { state: cleared, actions }));
    expect(setNewChatAgent).toHaveBeenCalledExactlyOnceWith("hecate");
    rerender(
      withRuntimeConsole(view, {
        state: { ...cleared, newChatAgentID: "hecate" },
        actions,
      }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "New project teammate conversation" }),
    );
    await userEvent.click(await screen.findByRole("button", { name: "Open project roster" }));
    expect(onNavigate).toHaveBeenCalledWith("projects", { projectID: project.id, roster: true });
  });

  it("allows choosing an agent before an agent chat is created", async () => {
    const setNewChatAgent = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        newChatAgentID: "codex",
        agentAdapterID: "codex",
        activeChatSessionID: "",
        activeChatSession: null,
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            cost_mode: "external",
          },
          {
            id: "claude_code",
            name: "Claude Code",
            kind: "acp",
            command: "claude-code-acp-adapter",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
      },
      { setNewChatAgent },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Choose agent for new conversation" }));
    await user.click(screen.getByText("Claude Code"));
    expect(setNewChatAgent).toHaveBeenCalledWith("claude_code");
  });

  it("does not start an available external agent when Teammates opens", async () => {
    const probeAgentAdapter = vi.fn(async () => null);
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        newChatAgentID: "codex",
        agentAdapterID: "codex",
        activeChatSessionID: "",
        activeChatSession: null,
        agentWorkspace: "/tmp/hecate",
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            path: "/Users/alice/.local/bin/codex",
            available: true,
            status: "available",
            cost_mode: "external",
            auth_status: "unknown",
          },
        ],
      },
      { probeAgentAdapter },
    );

    render(withRuntimeConsole(<ChatView />, { state, actions }));

    await screen.findByRole("button", { name: "Choose agent for new conversation" });
    const welcome = within(screen.getByRole("region", { name: "Coding agent setup" }));
    expect(welcome.getByText("Powered by Codex")).toBeVisible();
    expect(welcome.getByText("/tmp/hecate")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeVisible();
    expect(screen.queryByText(/Choose a folder for this agent/)).toBeNull();
    expect(screen.getByText("/Users/alice/.local/bin/codex")).not.toBeVisible();
    await userEvent.setup().click(screen.getByText(/May start Codex/));
    expect(screen.getByText("/Users/alice/.local/bin/codex")).toBeVisible();
    expect(probeAgentAdapter).not.toHaveBeenCalled();
  });

  it("describes an empty external-agent chat as an already prepared ACP session", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "codex",
      newChatAgentID: "codex",
      agentWorkspace: "/tmp/hecate",
      activeChatSessionID: "agent_chat_1",
      activeChatSession: {
        id: "agent_chat_1",
        title: "New Codex chat",
        agent_id: "codex",
        workspace: "/tmp/hecate",
        status: "idle",
        messages: [],
      } as any,
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          path: "/Users/alice/.local/bin/codex",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
    });

    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText("Codex session ready")).toBeTruthy();
    expect(
      screen.getByText("Send a message to start work in this folder. You may need to sign in."),
    ).toBeTruthy();
    expect(screen.getByText(/Send a message to start work in this folder/)).toBeTruthy();
  });

  it("keeps a discovered agent launchable when the last diagnostic reports auth required", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "claude_code",
      newChatAgentID: "claude_code",
      agentWorkspace: "/tmp/hecate",
      message: "inspect repo",
      agentAdapters: [
        {
          id: "claude_code",
          name: "Claude Code",
          kind: "acp",
          command: "claude-code-acp-adapter",
          available: true,
          status: "available",
          auth_status: "unauthenticated",
          auth_error: "Run `claude /login` in Terminal.",
          cost_mode: "external",
        },
      ],
      agentAdapterHealthByID: new Map([
        [
          "claude_code",
          {
            adapter_id: "claude_code",
            status: "auth_required",
            stage: "new_session",
            duration_ms: 120,
            hint: "Run `claude /login` in Terminal.",
          },
        ],
      ]),
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByText("Set up Claude Code")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
  });

  it("does not block a prepared session with stale local auth metadata", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "claude_code",
      newChatAgentID: "claude_code",
      agentWorkspace: "/tmp/hecate",
      activeChatSessionID: "chat_1",
      activeChatSession: {
        id: "chat_1",
        title: "Claude work",
        agent_id: "claude_code",
        agent_name: "Claude Code",
        workspace: "/tmp/hecate",
        messages: [],
        status: "idle",
        turns_used: 0,
        max_turns_per_session: 0,
      },
      agentAdapters: [
        {
          id: "claude_code",
          name: "Claude Code",
          kind: "acp",
          command: "claude-code-acp-adapter",
          available: true,
          status: "available",
          auth_status: "unauthenticated",
          auth_error: "Run `claude /login` in Terminal.",
          cost_mode: "external",
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByText("Set up Claude Code")).toBeNull();
    expect(screen.getByText("Claude Code session ready")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("treats a cached missing-app diagnostic as advisory before creating a session", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "claude_code",
      newChatAgentID: "claude_code",
      agentWorkspace: "/tmp/hecate",
      message: "inspect repo",
      agentAdapters: [
        {
          id: "claude_code",
          name: "Claude Code",
          kind: "acp",
          command: "claude-code-acp-adapter",
          available: true,
          status: "available",
          auth_status: "unknown",
          cost_mode: "external",
        },
      ],
      agentAdapterHealthByID: new Map([
        [
          "claude_code",
          {
            adapter_id: "claude_code",
            status: "not_installed",
            stage: "resolve",
            duration_ms: 120,
          },
        ],
      ]),
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByText("Set up Claude Code")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
  });

  it("does not show Claude Code setup after the ACP diagnostic completes", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "claude_code",
      agentWorkspace: "/tmp/hecate",
      agentAdapters: [
        {
          id: "claude_code",
          name: "Claude Code",
          kind: "acp",
          command: "claude-code-acp-adapter",
          available: true,
          status: "available",
          auth_status: "unknown",
          cost_mode: "external",
        },
      ],
      agentAdapterHealthByID: new Map([
        [
          "claude_code",
          { adapter_id: "claude_code", status: "ready", stage: "ready", duration_ms: 120 },
        ],
      ]),
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByText("Set up Claude Code")).toBeNull();
  });

  it("blocks a hosted launch while its required remote credential is missing", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "claude_code",
      newChatAgentID: "claude_code",
      agentWorkspace: "/tmp/hecate",
      agentAdapters: [
        {
          id: "claude_code",
          name: "Claude Code",
          kind: "acp",
          command: "claude-code-acp-adapter",
          available: false,
          status: "missing",
          cost_mode: "external",
          auth_status: "unauthenticated",
          auth_error: "Configure ANTHROPIC_API_KEY for this hosted runtime.",
          remote_credential_ok: false,
          remote_credential_hint: "Configure ANTHROPIC_API_KEY for this hosted runtime.",
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText("Set up Claude Code")).toBeTruthy();
    expect(screen.getByText("Configure ANTHROPIC_API_KEY for this hosted runtime.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
  });

  it("shows a waiting state for a running agent before transcript output arrives", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentWorkspace: "/tmp/hecate",
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
      activeChatSessionID: "a1",
      activeChatSession: {
        id: "a1",
        title: "Running work",
        agent_id: "codex",
        driver_kind: "acp",
        workspace: "/tmp/hecate",
        status: "running",
        messages: [
          { id: "m1", role: "user", content: "status", created_at: "2026-05-03T10:00:00Z" },
          {
            id: "m2",
            role: "assistant",
            content: "",
            agent_id: "codex",
            agent_name: "Codex",
            status: "running",
            created_at: "2026-05-03T10:00:01Z",
            activities: [
              {
                type: "running",
                status: "running",
                title: "Running",
                detail: "Waiting for ACP output",
              },
            ],
          },
        ],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText("Waiting for agent output...")).toBeTruthy();
    expect(screen.getAllByText("running").length).toBeGreaterThan(0);
  });

  it("shows transient agent narration as live assistant text while a turn is active", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentWorkspace: "/tmp/hecate",
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
      activeChatSessionID: "a1",
      activeChatSession: {
        id: "a1",
        title: "Inspect diff",
        agent_id: "codex",
        driver_kind: "acp",
        workspace: "/tmp/hecate",
        status: "running",
        messages: [
          { id: "m1", role: "user", content: "show diff", created_at: "2026-05-03T10:00:00Z" },
          {
            id: "m2",
            role: "assistant",
            content:
              "I’ll check the current worktree diff and summarize the changed files plus the important hunks.",
            agent_id: "codex",
            agent_name: "Codex",
            status: "running",
            created_at: "2026-05-03T10:00:01Z",
            activities: [
              {
                type: "running",
                status: "running",
                title: "Running",
                detail: "Waiting for ACP output",
              },
            ],
          },
        ],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(
      screen.getByText(
        "I’ll check the current worktree diff and summarize the changed files plus the important hunks.",
      ),
    ).toBeTruthy();
    expect(
      screen
        .getByText(
          "I’ll check the current worktree diff and summarize the changed files plus the important hunks.",
        )
        .parentElement?.querySelector("[aria-hidden='true']"),
    ).toBeTruthy();
    expect(screen.queryByText("Waiting for agent output...")).toBeNull();
  });

  it("renders agent-reported usage below completed agent messages and in chat settings", async () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentWorkspace: "/tmp/hecate",
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
      activeChatSessionID: "a1",
      activeChatSession: {
        id: "a1",
        title: "Usage check",
        agent_id: "codex",
        driver_kind: "acp",
        workspace: "/tmp/hecate",
        status: "completed",
        messages: [
          { id: "m1", role: "user", content: "status", created_at: "2026-05-03T10:00:00Z" },
          {
            id: "m2",
            role: "assistant",
            content: "Done.",
            agent_id: "codex",
            agent_name: "Codex",
            status: "completed",
            created_at: "2026-05-03T10:00:01Z",
            usage: {
              context_size: 200000,
              context_used: 42000,
              reported_cost_amount: "0.1234",
              reported_cost_currency: "USD",
            },
          },
        ],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText("0.1234 USD")).toBeTruthy();
    expect(screen.getByText("42000/200000 context")).toBeTruthy();
    expect(screen.getByText("reported usage · not enforced by Hecate")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Chat settings" }));
    expect(screen.getByText("Reported usage")).toBeTruthy();
    expect(screen.getByText("42,000 / 200,000")).toBeTruthy();
    expect(screen.getAllByText("0.1234 USD").length).toBeGreaterThan(1);
    expect(screen.getByText(/Hecate does not enforce coding agent billing/i)).toBeTruthy();
  });

  it("renders Hecate-measured usage in chat settings", async () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      agentWorkspace: "/tmp/hecate",
      activeChatSessionID: "h1",
      activeChatSession: {
        id: "h1",
        execution_mode: "hecate_task",
        title: "Hecate work",
        provider: "ollama",
        model: "qwen2.5-coder",
        workspace: "/tmp/hecate",
        status: "completed",
        messages: [
          { id: "m1", role: "user", content: "status", created_at: "2026-05-03T10:00:00Z" },
          {
            id: "m2",
            role: "assistant",
            content: "Done.",
            status: "completed",
            provider: "ollama",
            model: "qwen2.5-coder",
            created_at: "2026-05-03T10:00:01Z",
            usage: {
              context_size: 128000,
              context_used: 16000,
              reported_cost_amount: "0.002",
              reported_cost_currency: "USD",
            },
          },
        ],
      } as any,
      model: "qwen2.5-coder",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    await userEvent.click(screen.getByRole("button", { name: "Chat settings" }));

    expect(screen.getByText("Usage")).toBeTruthy();
    expect(screen.getByText("16,000 / 128,000")).toBeTruthy();
    expect(screen.getAllByText("0.002 USD").length).toBeGreaterThan(0);
    expect(screen.getByText(/Measured by Hecate/i)).toBeTruthy();
  });

  it("keeps the workspace link when a saved reply has a diff without a stat", () => {
    const fixture = setup({
      chatTarget: "external_agent",
      activeChatSession: {
        id: "a1",
        title: "Review files",
        agent_id: "codex",
        workspace: "/tmp/hecate",
        status: "completed",
        messages: [
          {
            id: "m1",
            role: "assistant",
            content: "Updated the docs.",
            diff: "diff --git a/README.md b/README.md\n@@ -0,0 +1 @@\n+captured line",
            created_at: "2026-05-03T10:00:01Z",
          },
        ],
      },
    });
    render(withRuntimeConsole(<ChatView />, fixture));

    expect(screen.getByRole("button", { name: "Open Files changed" })).toHaveAttribute(
      "title",
      "Workspace changes",
    );
    expect(screen.queryByText(/captured line/)).toBeNull();
  });

  it("shows the current workspace diff in the workspace changes panel", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    const readmeWorkspacePatch = [
      "diff --git a/README.md b/README.md",
      "index 1111111..2222222 100644",
      "--- a/README.md",
      "+++ b/README.md",
      "@@ -1 +1 @@",
      "-old readme",
      "+current workspace line",
    ].join("\n");
    const guideWorkspacePatch = [
      "diff --git a/docs/guide.md b/docs/guide.md",
      "index 3333333..4444444 100644",
      "--- a/docs/guide.md",
      "+++ b/docs/guide.md",
      "@@ -1 +1 @@",
      "-old guide",
      "+guide line",
    ].join("\n");
    const getChatWorkspaceDiff = vi.fn(async () => ({
      workspace: "/tmp/hecate",
      diff_stat: "README.md | 1 +\ndocs/guide.md | 1 +\n2 files changed, 2 insertions(+)",
      diff: `${readmeWorkspacePatch}\n${guideWorkspacePatch}`,
      has_changes: true,
      files: [
        { path: "README.md", additions: 1, deletions: 0, status: "modified" },
        { path: "docs/guide.md", additions: 1, deletions: 0, status: "modified" },
      ],
      review_complete: true,
      layers: [
        { kind: "staged", complete: true, files: [] },
        {
          kind: "working_tree",
          complete: true,
          files: [
            {
              id: "entry-readme-working",
              layer: "working_tree",
              path: "README.md",
              additions: 1,
              deletions: 0,
              status: "modified",
              preview: { kind: "text_diff", content: readmeWorkspacePatch },
            },
            {
              id: "entry-guide-working",
              layer: "working_tree",
              path: "docs/guide.md",
              additions: 1,
              deletions: 0,
              status: "modified",
              preview: { kind: "text_diff", content: guideWorkspacePatch },
            },
          ],
        },
        { kind: "untracked", complete: true, files: [] },
      ],
      discard: { available: true, revision: "revision:workspace-review" },
    }));
    const getChatWorkspaceFileDiff = vi.fn(async () => null);
    const revertChatWorkspaceFiles = vi.fn(async () => ({
      workspace: "/tmp/hecate",
      diff_stat: "",
      diff: "",
      has_changes: false,
      files: [],
      review_complete: true,
      layers: [
        { kind: "staged", complete: true, files: [] },
        { kind: "working_tree", complete: true, files: [] },
        { kind: "untracked", complete: true, files: [] },
      ],
      discard: { available: false, reason: "no_working_tree_changes" },
    }));
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Review files",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "completed",
          messages: [
            { id: "m1", role: "user", content: "change docs", created_at: "2026-05-03T10:00:00Z" },
            {
              id: "m2",
              role: "assistant",
              content: "Updated the docs.",
              agent_id: "codex",
              agent_name: "Codex",
              status: "completed",
              diff_stat: "old.txt | 1 +\n1 file changed, 1 insertion(+)",
              diff: [
                "diff --git a/old.txt b/old.txt",
                "index 5555555..6666666 100644",
                "--- a/old.txt",
                "+++ b/old.txt",
                "@@ -1 +1 @@",
                "-old line",
                "+captured line",
              ].join("\n"),
              created_at: "2026-05-03T10:00:01Z",
            },
          ],
        } as any,
      },
      { getChatWorkspaceDiff, getChatWorkspaceFileDiff, revertChatWorkspaceFiles },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    expect(screen.getByText("1 file")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Workspace changes" }));

    expect(getChatWorkspaceDiff).toHaveBeenCalledWith("a1");
    expect(await screen.findByRole("region", { name: "Workspace review" })).toBeTruthy();
    expect(await screen.findByRole("region", { name: "diff README.md" })).toBeTruthy();
    expect(screen.getByTitle("/tmp/hecate")).toBeTruthy();
    expect(await screen.findByText("2 review entries")).toBeTruthy();
    const workspacePanel = screen.getByLabelText("Workspace changes panel");
    expect(screen.getByRole("button", { name: /^Expand diff docs\/guide\.md;/ })).toBeTruthy();
    const diffCallsBeforeRefresh = getChatWorkspaceDiff.mock.calls.length;
    await user.click(within(workspacePanel).getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(getChatWorkspaceDiff.mock.calls.length).toBeGreaterThan(diffCallsBeforeRefresh),
    );
    expect(screen.getByRole("button", { name: /^Expand diff docs\/guide\.md;/ })).toBeTruthy();
    expect(getChatWorkspaceFileDiff).not.toHaveBeenCalled();
    const readmePreview = await screen.findByTestId("workspace-review-diff-preview");
    expect(readmePreview).toHaveStyle({ overflow: "hidden" });
    expect(readmePreview).not.toHaveStyle({ height: "min(42vh, 480px)" });
    expect(readmePreview).not.toHaveAttribute("data-preview-height");
    expect(readmePreview.style.contain).toBe("");
    expect(document.querySelectorAll("diffs-container.diff-viewer-file").length).toBeGreaterThan(0);
    await user.type(screen.getByLabelText("Search workspace changes"), "guide");
    const workingTreeLayer = within(workspacePanel).getByRole("region", {
      name: "Working tree changes",
    });
    expect(within(workingTreeLayer).queryByText("README.md")).toBeNull();
    expect(
      within(workingTreeLayer).getByRole("button", {
        name: /^Expand diff docs\/guide\.md;/,
      }),
    ).toBeTruthy();
    await user.clear(screen.getByLabelText("Search workspace changes"));
    await user.click(screen.getByRole("button", { name: "Copy diff README.md" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining("+current workspace line")),
    );
    await user.click(screen.getByRole("button", { name: /^Expand diff docs\/guide\.md;/ }));
    expect(getChatWorkspaceFileDiff).not.toHaveBeenCalledWith("a1", "docs/guide.md");
    expect((await screen.findAllByTestId("workspace-review-diff-preview")).length).toBeGreaterThan(
      0,
    );
    expect(screen.getByLabelText("diff docs/guide.md")).toBeTruthy();
    expect(document.querySelectorAll("diffs-container.diff-viewer-file").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Workspace changes panel").textContent).not.toContain(
      "captured line",
    );

    await user.click(screen.getByRole("button", { name: "Discard docs/guide.md" }));
    expect(revertChatWorkspaceFiles).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Confirm discard docs/guide.md" }));
    expect(revertChatWorkspaceFiles).toHaveBeenCalledWith(
      "a1",
      ["docs/guide.md"],
      "revision:workspace-review",
    );
    expect(await screen.findByText("The current workspace is clean.")).toBeTruthy();
  });

  it("keeps destructive workspace review visible and blocks conflicting chat work until discard settles", async () => {
    const patch = [
      "diff --git a/README.md b/README.md",
      "index 1111111..2222222 100644",
      "--- a/README.md",
      "+++ b/README.md",
      "@@ -1 +1 @@",
      "-old readme",
      "+current workspace line",
    ].join("\n");
    const changedWorkspace = {
      workspace: "/tmp/hecate",
      diff_stat: "README.md | 1 +\n1 file changed, 1 insertion(+)",
      diff: patch,
      has_changes: true,
      files: [{ path: "README.md", additions: 1, deletions: 0, status: "modified" }],
      review_complete: true,
      layers: [
        { kind: "staged", complete: true, files: [] },
        {
          kind: "working_tree",
          complete: true,
          files: [
            {
              id: "entry-readme-working",
              layer: "working_tree",
              path: "README.md",
              additions: 1,
              deletions: 0,
              status: "modified",
              preview: { kind: "text_diff", content: patch },
            },
          ],
        },
        { kind: "untracked", complete: true, files: [] },
      ],
      discard: { available: true, revision: "revision:pending-discard" },
    };
    const cleanWorkspace = {
      workspace: "/tmp/hecate",
      diff_stat: "",
      diff: "",
      has_changes: false,
      files: [],
      review_complete: true,
      layers: [
        { kind: "staged", complete: true, files: [] },
        { kind: "working_tree", complete: true, files: [] },
        { kind: "untracked", complete: true, files: [] },
      ],
      discard: { available: false, reason: "no_working_tree_changes" },
    };
    let resolveRevert!: (value: typeof cleanWorkspace) => void;
    const getChatWorkspaceDiff = vi.fn(async () => changedWorkspace);
    const revertChatWorkspaceFiles = vi.fn(
      () =>
        new Promise<typeof cleanWorkspace>((resolve) => {
          resolveRevert = resolve;
        }),
    );
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "/tmp/hecate",
        message: "Start another task",
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex",
            available: true,
            status: "available",
            cost_mode: "external",
            supports_authenticate: false,
            supports_logout: false,
          },
        ],
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Review files",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "completed",
          messages: [],
        } as any,
      },
      { getChatWorkspaceDiff, revertChatWorkspaceFiles },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    expect(screen.getByRole("button", { name: "Chat settings" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Workspace changes" }));
    await user.click(await screen.findByRole("button", { name: "Discard README.md" }));
    await user.click(screen.getByRole("button", { name: "Confirm discard README.md" }));

    await waitFor(() => expect(revertChatWorkspaceFiles).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Workspace changes" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Chat settings" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    expect(screen.getByRole("region", { name: "Workspace review" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Confirm discard README.md" })).toHaveTextContent(
      "Working...",
    );

    await act(async () => resolveRevert(cleanWorkspace));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Workspace changes" })).toBeEnabled(),
    );
    expect(screen.getByRole("button", { name: "Chat settings" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
    expect(await screen.findByText("The current workspace is clean.")).toBeVisible();
  });

  it("disables workspace discard while the selected external agent is active", async () => {
    const getChatWorkspaceDiff = vi.fn(async () => ({
      workspace: "/tmp/hecate",
      revision: "revision:active-agent",
      diff_stat: "README.md | 1 +\n1 file changed, 1 insertion(+)",
      diff: "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -0,0 +1 @@\n+new",
      has_changes: true,
      files: [{ path: "README.md", additions: 1, deletions: 0, status: "modified" }],
    }));
    const revertChatWorkspaceFiles = vi.fn(async () => null);
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Active agent",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "running",
          messages: [],
        } as any,
      },
      { getChatWorkspaceDiff, revertChatWorkspaceFiles },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    await userEvent.click(screen.getByRole("button", { name: "Workspace changes" }));

    const discard = await screen.findByRole("button", { name: "Discard README.md" });
    expect(discard).toBeDisabled();
    await userEvent.click(discard);
    expect(revertChatWorkspaceFiles).not.toHaveBeenCalled();
  });

  it("disables workspace discard for a reloaded active direct Hecate turn", async () => {
    const getChatWorkspaceDiff = vi.fn(async () => ({
      workspace: "/tmp/hecate",
      revision: "revision:reloaded-direct-turn",
      diff_stat: "README.md | 1 +\n1 file changed, 1 insertion(+)",
      diff: "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -0,0 +1 @@\n+new",
      has_changes: true,
      files: [{ path: "README.md", additions: 1, deletions: 0, status: "modified" }],
    }));
    const revertChatWorkspaceFiles = vi.fn(async () => null);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "h1",
        activeChatSession: {
          id: "h1",
          title: "Reloaded direct turn",
          agent_id: "hecate",
          execution_mode: "direct_model",
          tools_enabled: false,
          workspace: "/tmp/hecate",
          status: "running",
          segments: [],
          messages: [],
        } as any,
      },
      { getChatWorkspaceDiff, revertChatWorkspaceFiles },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    await userEvent.click(screen.getByRole("button", { name: "Workspace changes" }));

    const discard = await screen.findByRole("button", { name: "Discard README.md" });
    expect(discard).toBeDisabled();
    await userEvent.click(discard);
    expect(revertChatWorkspaceFiles).not.toHaveBeenCalled();
  });

  it("shows a loading empty state while the current workspace diff is still loading", async () => {
    let resolveDiff!: (value: {
      workspace: string;
      revision: string;
      diff_stat: string;
      diff: string;
      has_changes: boolean;
      files: any[];
    }) => void;
    const getChatWorkspaceDiff = vi.fn(
      () =>
        new Promise<{
          workspace: string;
          revision: string;
          diff_stat: string;
          diff: string;
          has_changes: boolean;
          files: any[];
        }>((resolve) => {
          resolveDiff = resolve;
        }),
    );
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Review loading",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "completed",
          messages: [],
        } as any,
      },
      { getChatWorkspaceDiff },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    await userEvent.click(screen.getByRole("button", { name: "Workspace changes" }));

    expect(await screen.findByText("Loading changed files...")).toBeTruthy();
    expect(screen.queryByText("No changed files found.")).toBeNull();

    resolveDiff({
      workspace: "/tmp/hecate",
      revision: "revision:workspace-clean",
      diff_stat: "",
      diff: "",
      has_changes: false,
      files: [],
    });
    expect(await screen.findByText("The current workspace is clean.")).toBeTruthy();
  });

  it("shows an explicit empty diff preview when a selected file has no text patch", async () => {
    const getChatWorkspaceDiff = vi.fn(async () => ({
      workspace: "/tmp/hecate",
      revision: "revision:binary",
      diff_stat: "docs/screenshots/chat.png | Bin 100 -> 120 bytes\n1 file changed",
      diff: "",
      has_changes: true,
      files: [
        {
          path: "docs/screenshots/chat.png",
          additions: 0,
          deletions: 0,
          status: "modified",
        },
      ],
    }));
    const getChatWorkspaceFileDiff = vi.fn(async () => ({
      path: "docs/screenshots/chat.png",
      additions: 0,
      deletions: 0,
      status: "modified",
      diff: "",
    }));
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Review binary file",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "completed",
          messages: [],
        } as any,
      },
      { getChatWorkspaceDiff, getChatWorkspaceFileDiff },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Workspace changes" }));

    await user.click(screen.getByRole("button", { name: "Expand diff docs/screenshots/chat.png" }));
    expect(
      await screen.findByRole("region", { name: "Diff docs/screenshots/chat.png" }),
    ).toBeTruthy();
    expect(getChatWorkspaceFileDiff).toHaveBeenCalledWith("a1", "docs/screenshots/chat.png");
    expect(await screen.findByText(/No text diff was captured for this file/)).toBeTruthy();
  });

  it("selects the first changed file that can show a text diff", async () => {
    const binaryFiles = Array.from({ length: 18 }, (_, index) => ({
      path: `docs/screenshots/chat-${index}.png`,
      additions: 0,
      deletions: 0,
      status: "modified",
    }));
    const readmeDiff = [
      "diff --git a/README.md b/README.md",
      "index 1111111..2222222 100644",
      "--- a/README.md",
      "+++ b/README.md",
      "@@ -1 +1 @@",
      "-old readme",
      "+readme text diff",
    ].join("\n");
    const getChatWorkspaceDiff = vi.fn(async () => ({
      workspace: "/tmp/hecate",
      revision: "revision:mixed",
      diff_stat:
        "docs/screenshots/chat.png | Bin 100 -> 120 bytes\nREADME.md | 1 +\n2 files changed, 1 insertion(+)",
      diff: readmeDiff,
      has_changes: true,
      files: [
        ...binaryFiles,
        {
          path: "README.md",
          additions: 0,
          deletions: 0,
          status: "modified",
        },
      ],
    }));
    const getChatWorkspaceFileDiff = vi.fn(async (_sessionID: string, path: string) => ({
      path,
      additions: 0,
      deletions: 0,
      status: "modified",
      diff: path === "README.md" ? readmeDiff : "",
    }));
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Review mixed files",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "completed",
          messages: [],
        } as any,
      },
      { getChatWorkspaceDiff, getChatWorkspaceFileDiff },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Workspace changes" }));

    expect(await screen.findByRole("region", { name: "Diff README.md" })).toBeTruthy();
    expect(getChatWorkspaceFileDiff).toHaveBeenCalledWith("a1", "README.md");
    expect(getChatWorkspaceFileDiff).not.toHaveBeenCalledWith("a1", "docs/screenshots/chat-0.png");
    expect(screen.getByTestId("workspace-file-diff-preview")).toBeTruthy();
    expect(document.querySelectorAll("diffs-container.diff-viewer-file").length).toBeGreaterThan(0);
  });

  it("does not probe file diffs when the workspace diff response only has file metadata", async () => {
    const files = Array.from({ length: 32 }, (_, index) => ({
      path: `src/file-${index}.ts`,
      additions: 1,
      deletions: 0,
      status: "modified",
    }));
    const getChatWorkspaceDiff = vi.fn(async () => ({
      workspace: "/tmp/hecate",
      revision: "revision:metadata",
      diff_stat: "32 files changed, 32 insertions(+)",
      diff: "",
      has_changes: true,
      files,
    }));
    const getChatWorkspaceFileDiff = vi.fn(async (_sessionID: string, path: string) => ({
      path,
      additions: 1,
      deletions: 0,
      status: "modified",
      diff: [
        `diff --git a/${path} b/${path}`,
        "index 1111111..2222222 100644",
        `--- a/${path}`,
        `+++ b/${path}`,
        "@@ -1 +1 @@",
        "-old line",
        "+new line",
      ].join("\n"),
    }));
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Review metadata only",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "completed",
          messages: [],
        } as any,
      },
      { getChatWorkspaceDiff, getChatWorkspaceFileDiff },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Workspace changes" }));

    expect(await screen.findByRole("button", { name: "Expand diff src/file-0.ts" })).toBeTruthy();
    expect(getChatWorkspaceFileDiff).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Expand diff src/file-0.ts" }));
    expect(await screen.findByRole("region", { name: "Diff src/file-0.ts" })).toBeTruthy();
    expect(getChatWorkspaceFileDiff).toHaveBeenCalledTimes(1);
    expect(getChatWorkspaceFileDiff).toHaveBeenCalledWith("a1", "src/file-0.ts");
  });

  it("shows the full workspace file tree separately from the review diff list", async () => {
    const getChatWorkspaceDiff = vi.fn(async () => ({
      workspace: "/tmp/hecate",
      revision: "revision:file-tree",
      diff_stat:
        "ui/src/features/chats/ChatView.tsx | 1 +\nui/src/features/chats/ChatView.test.tsx | 1 +\n2 files changed, 2 insertions(+)",
      diff: "",
      has_changes: true,
      files: [
        {
          path: "ui/src/features/chats/ChatView.tsx",
          additions: 1,
          deletions: 0,
          status: "modified",
        },
        {
          path: "ui/src/features/chats/ChatView.test.tsx",
          additions: 1,
          deletions: 0,
          status: "modified",
        },
      ],
    }));
    const getChatWorkspaceFileDiff = vi.fn(async (_sessionID: string, path: string) => ({
      path,
      additions: 1,
      deletions: 0,
      status: "modified",
      diff: [
        `diff --git a/${path} b/${path}`,
        "index 1111111..2222222 100644",
        `--- a/${path}`,
        `+++ b/${path}`,
        "@@ -1 +1 @@",
        "-old line",
        "+new line",
      ].join("\n"),
    }));
    const getChatWorkspaceFiles = vi.fn(async () => ({
      workspace: "/tmp/hecate",
      files: [
        { path: "ui", name: "ui", kind: "directory" },
        { path: "ui/src", name: "src", kind: "directory" },
        { path: "ui/src/features", name: "features", kind: "directory" },
        { path: "ui/src/features/chats", name: "chats", kind: "directory" },
        {
          path: "ui/src/features/chats/ChatView.tsx",
          name: "ChatView.tsx",
          kind: "file",
          status: "modified",
          size_bytes: 1234,
        },
        {
          path: "ui/src/features/chats/ChatView.test.tsx",
          name: "ChatView.test.tsx",
          kind: "file",
          status: "modified",
          size_bytes: 2345,
        },
        {
          path: "docs/development.md",
          name: "development.md",
          kind: "file",
          status: "untracked",
          size_bytes: 3456,
        },
      ],
    }));
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Review nested files",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "completed",
          messages: [],
        } as any,
      },
      { getChatWorkspaceDiff, getChatWorkspaceFileDiff, getChatWorkspaceFiles },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Workspace changes" }));

    const review = within(await screen.findByLabelText("Workspace review"));
    expect(
      review.getByRole("button", {
        name: "Expand diff ui/src/features/chats/ChatView.tsx",
      }),
    ).toBeTruthy();
    expect(
      review.queryByRole("button", { name: "Collapse folder ui/src/features/chats" }),
    ).toBeNull();
    expect(getChatWorkspaceFileDiff).not.toHaveBeenCalled();
    await user.click(
      review.getByRole("button", {
        name: "Expand diff ui/src/features/chats/ChatView.tsx",
      }),
    );
    expect(getChatWorkspaceFileDiff).toHaveBeenCalledWith(
      "a1",
      "ui/src/features/chats/ChatView.tsx",
    );

    await user.click(screen.getByRole("tab", { name: "Files" }));
    expect(getChatWorkspaceFiles).toHaveBeenCalledWith("a1");
    const fileTreeElement = await screen.findByLabelText("Workspace file tree");
    expect(fileTreeElement).toHaveStyle({ overflowY: "auto" });
    expect(screen.queryByRole("tree", { name: "Workspace file tree" })).toBeNull();
    expect(screen.queryAllByRole("treeitem")).toHaveLength(0);
    const fileTree = within(fileTreeElement);
    expect(
      fileTree.getByRole("button", { name: "Expand folder ui/src/features/chats" }),
    ).toBeTruthy();
    expect(fileTree.queryByRole("button", { name: "Collapse folder ui" })).toBeNull();
    expect(fileTree.queryByText("ChatView.tsx")).toBeNull();

    await user.click(fileTree.getByRole("button", { name: "Expand folder ui/src/features/chats" }));
    expect(
      fileTree.getByRole("button", { name: "Collapse folder ui/src/features/chats" }),
    ).toBeTruthy();
    expect(fileTree.getByText("ChatView.tsx")).toBeTruthy();
    expect(fileTree.getByText("ChatView.test.tsx")).toBeTruthy();

    await user.type(screen.getByLabelText("Search workspace files"), "development");
    expect(fileTree.queryByText("ChatView.tsx")).toBeNull();
    expect(fileTree.getByText("development.md")).toBeTruthy();
  });

  it("shows a clean current-diff state even when the transcript has no captured changes", async () => {
    const getChatWorkspaceDiff = vi.fn(async () => ({
      workspace: "/tmp/hecate",
      revision: "revision:clean-current",
      diff_stat: "",
      diff: "",
      has_changes: false,
      files: [],
    }));
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Review files",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "completed",
          messages: [],
        } as any,
      },
      { getChatWorkspaceDiff },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    const changes = screen.getByRole("button", { name: "Workspace changes" });
    expect(changes).not.toBeDisabled();
    expect(changes).toHaveAttribute("title", "Show current workspace diff");
    await user.click(changes);

    expect(await screen.findByText("The current workspace is clean.")).toBeTruthy();
  });

  it("uses a focus-safe master-detail chat index on phone layouts", async () => {
    stubPhoneViewport();
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentWorkspace: "/tmp/hecate",
      message: "Keep this phone draft",
      activeChatSessionID: "a1",
      activeChatSession: {
        id: "a1",
        title: "Phone chat",
        agent_id: "codex",
        workspace: "/tmp/hecate",
        status: "completed",
        messages: [],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    const composer = screen.getByRole("textbox", { name: "Message" });
    const openSidebar = screen.getByRole("button", { name: "Open teammates sidebar" });
    expect(screen.queryByRole("complementary", { name: "Teammates" })).toBeNull();

    await user.click(openSidebar);

    expect(document.querySelector(".chat-view")).toHaveClass("chat-view--sidebar-open");
    expect(screen.getByRole("complementary", { name: "Teammates" })).toBeInTheDocument();
    const closeSidebar = screen.getByRole("button", { name: "Close teammates sidebar" });
    expect(closeSidebar).toHaveFocus();
    const list = document.querySelector(".chat-sidebar .entity-index-list")!;
    list.scrollTop = 73;

    await user.click(closeSidebar);

    expect(screen.queryByRole("complementary", { name: "Teammates" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open teammates sidebar" })).toHaveFocus();
    expect(composer).toHaveValue("Keep this phone draft");
    await user.click(screen.getByRole("button", { name: "Open teammates sidebar" }));
    await waitFor(() =>
      expect(document.querySelector(".chat-sidebar .entity-index-list")?.scrollTop).toBe(73),
    );
  });

  it("returns to the chat list from a phone draft while creation is pending", async () => {
    stubPhoneViewport();
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      agentWorkspace: "",
      message: "Keep this pending draft",
      activeChatSessionID: "",
      activeChatSession: null,
      chatCreating: true,
      chatLoading: false,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.click(screen.getByRole("button", { name: "Back to teammates" }));
    await user.click(screen.getByRole("button", { name: "Close teammates sidebar" }));

    const backToChats = screen.getByRole("button", { name: "Back to teammates" });
    expect(backToChats).toHaveFocus();
    expect(composer).toHaveValue("Keep this pending draft");

    await user.click(backToChats);

    expect(screen.getByRole("complementary", { name: "Teammates" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close teammates sidebar" })).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Back to teammates" })).toBeNull();
    expect(composer).toHaveValue("Keep this pending draft");
  });

  it("chooses a known Mac folder from the phone before creating a Codex chat", async () => {
    stubPhoneViewport();
    Reflect.set(window, "__TAURI_INTERNALS__", {});
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      value: `${originalNavigatorUserAgent} HecateMobile`,
    });
    const chooseAgentWorkspace = vi.fn(async () => true);
    const setAgentWorkspace = vi.fn();
    const createChatSession = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        sessionInfo: {
          role: "operator",
          runtime_host: createRuntimeHostFixture({ label: "Mac.home" }),
        },
        chatTarget: "external_agent",
        agentAdapterID: "codex",
        newChatAgentID: "codex",
        agentWorkspace: "",
        activeChatSessionID: "",
        activeChatSession: null,
        chatSessions: [
          {
            id: "recent_in_place",
            title: "Hecate repo",
            agent_id: "codex",
            workspace: "/Users/alice/dev/hecate",
            workspace_mode: "in_place",
            status: "idle",
            message_count: 1,
          },
          {
            id: "managed_task",
            title: "Managed task",
            agent_id: "hecate",
            workspace: "/private/tmp/hecate-workspaces/task/run",
            workspace_mode: "persistent",
            status: "completed",
            message_count: 2,
          },
        ],
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
      },
      { chooseAgentWorkspace, createChatSession, setAgentWorkspace },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    const chooseFolder = screen.getByRole("button", { name: "Choose folder for Codex" });
    expect(chooseFolder).not.toBeDisabled();
    await user.click(chooseFolder);

    expect(chooseAgentWorkspace).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Choose a folder on Mac.home" })).toBeInTheDocument();
    expect(screen.getByText(/A Hecate project is optional/)).toBeInTheDocument();
    expect(screen.queryByText("/private/tmp/hecate-workspaces/task/run")).toBeNull();

    await user.click(
      screen.getByRole("button", {
        name: "Hecate repo: /Users/alice/dev/hecate",
      }),
    );

    expect(setAgentWorkspace).toHaveBeenCalledWith("/Users/alice/dev/hecate");
    expect(createChatSession).not.toHaveBeenCalled();
  });

  it("keeps settings and workspace changes in the same resizable right panel", async () => {
    const getChatWorkspaceDiff = vi.fn(async () => ({
      workspace: "/tmp/hecate",
      revision: "revision:clean-panel",
      diff_stat: "",
      diff: "",
      has_changes: false,
      files: [],
    }));
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "/tmp/hecate",
        message: "Keep this phone draft",
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Review files",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "completed",
          messages: [],
        } as any,
      },
      { getChatWorkspaceDiff },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.click(screen.getByRole("button", { name: "Chat settings" }));
    const settingsPanel = screen.getByLabelText("Chat settings panel");
    const mainBody = settingsPanel.closest(".chat-main-body");
    expect(mainBody).toHaveClass("chat-main-body--right-panel-open");
    expect(mainBody?.querySelector(".chat-main-content")).not.toBeNull();
    expect(settingsPanel).toHaveStyle({ width: "380px" });

    const handle = screen.getByRole("separator", { name: "Resize right panel" });
    fireEvent.pointerDown(handle, { clientX: 800, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 740, pointerId: 1 });
    expect(settingsPanel).toHaveStyle({ width: "440px" });
    expect(localStorage.getItem("hecate.chat.rightPanelWidth")).toBe("440");

    await user.click(screen.getByRole("button", { name: "Workspace changes" }));
    expect(await screen.findByLabelText("Workspace changes panel")).toHaveStyle({
      width: "440px",
    });
    expect(mainBody).toHaveClass("chat-main-body--right-panel-open");

    await user.click(screen.getByRole("button", { name: "Workspace changes" }));
    expect(mainBody).not.toHaveClass("chat-main-body--right-panel-open");
    expect(composer).toHaveValue("Keep this phone draft");
  });

  it("restores the saved right panel width", async () => {
    localStorage.setItem("hecate.chat.rightPanelWidth", "432");
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentWorkspace: "/tmp/hecate",
      activeChatSessionID: "a1",
      activeChatSession: {
        id: "a1",
        title: "Review files",
        agent_id: "codex",
        workspace: "/tmp/hecate",
        status: "completed",
        messages: [],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    await userEvent.click(screen.getByRole("button", { name: "Chat settings" }));

    expect(screen.getByLabelText("Chat settings panel")).toHaveStyle({ width: "432px" });
  });

  it("surfaces current workspace diff load failures", async () => {
    const getChatWorkspaceDiff = vi.fn(async () => null);
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Review all",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "completed",
          messages: [],
        } as any,
      },
      { getChatWorkspaceDiff },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Workspace changes" }));

    expect(await screen.findByText("Could not load the current workspace diff.")).toBeTruthy();
  });

  it("clears workspace diff loading state when the diff request rejects", async () => {
    const getChatWorkspaceDiff = vi.fn(async () => {
      throw new Error("diff failed");
    });
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Review all",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "completed",
          messages: [],
        } as any,
      },
      { getChatWorkspaceDiff },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Workspace changes" }));

    expect(await screen.findByText("Could not load the current workspace diff.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh" })).not.toBeDisabled();
    expect(screen.queryByText("Refreshing...")).toBeNull();
  });

  it("clears workspace file diff loading state when a file diff request rejects", async () => {
    const getChatWorkspaceDiff = vi.fn(async () => ({
      workspace: "/tmp/hecate",
      revision: "revision:file-diff-reject",
      diff_stat: "README.md | 1 +\n1 file changed, 1 insertion(+)",
      diff: "",
      has_changes: true,
      files: [{ path: "README.md", additions: 1, deletions: 0, status: "modified" }],
    }));
    const getChatWorkspaceFileDiff = vi.fn(async () => {
      throw new Error("file diff failed");
    });
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Review files",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "completed",
          messages: [],
        } as any,
      },
      { getChatWorkspaceDiff, getChatWorkspaceFileDiff },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Workspace changes" }));
    await user.click(screen.getByRole("button", { name: "Expand diff README.md" }));

    expect(await screen.findByText("Could not load that file diff.")).toBeTruthy();
    expect(screen.queryByText("Loading diff...")).toBeNull();
    expect(screen.getByRole("button", { name: "Collapse diff README.md" })).toBeTruthy();
  });

  it("clears workspace discard state when revert rejects", async () => {
    const getChatWorkspaceDiff = vi.fn(async () => ({
      workspace: "/tmp/hecate",
      revision: "revision:revert-reject",
      diff_stat: "README.md | 1 +\n1 file changed, 1 insertion(+)",
      diff: [
        "diff --git a/README.md b/README.md",
        "index 1111111..2222222 100644",
        "--- a/README.md",
        "+++ b/README.md",
        "@@ -1 +1 @@",
        "-old readme",
        "+current file line",
      ].join("\n"),
      has_changes: true,
      files: [{ path: "README.md", additions: 1, deletions: 0, status: "modified" }],
    }));
    const getChatWorkspaceFileDiff = vi.fn(async () => ({
      path: "README.md",
      additions: 1,
      deletions: 0,
      status: "modified",
      diff: [
        "diff --git a/README.md b/README.md",
        "index 1111111..2222222 100644",
        "--- a/README.md",
        "+++ b/README.md",
        "@@ -1 +1 @@",
        "-old readme",
        "+current file line",
      ].join("\n"),
    }));
    const revertChatWorkspaceFiles = vi.fn(async () => {
      throw new Error("revert failed");
    });
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "/tmp/hecate",
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Review files",
          agent_id: "codex",
          workspace: "/tmp/hecate",
          status: "completed",
          messages: [],
        } as any,
      },
      { getChatWorkspaceDiff, getChatWorkspaceFileDiff, revertChatWorkspaceFiles },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Workspace changes" }));
    await screen.findByRole("button", { name: "Discard README.md" });
    await user.click(screen.getByRole("button", { name: "Discard README.md" }));
    await user.click(screen.getByRole("button", { name: "Confirm discard README.md" }));

    expect(
      await screen.findByText(
        "Hecate could not confirm the discard result. Changes may have been applied. Refresh and inspect Git before continuing.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Could not load the current workspace diff.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Discard README.md" })).toBeNull();
    expect(screen.getByRole("button", { name: "Refresh" })).not.toBeDisabled();
    expect(screen.queryByText("Discarding...")).toBeNull();
  });

  it("disables stop and shows cancelling feedback after stop is requested", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      chatLoading: true,
      chatCancelling: true,
      agentWorkspace: "/tmp/hecate",
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
      activeChatSessionID: "a1",
      activeChatSession: {
        id: "a1",
        title: "Stopping work",
        agent_id: "codex",
        driver_kind: "acp",
        workspace: "/tmp/hecate",
        status: "running",
        messages: [],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const stop = screen.getByRole("button", {
      name: "Stopping coding agent...",
    }) as HTMLButtonElement;
    expect(stop.disabled).toBe(true);
    expect(stop.title).toBe("Stopping coding agent...");
    const stoppingStatus = screen.getByText("Stopping coding agent...");
    expect(stoppingStatus).toHaveAttribute("role", "status");
    expect(stoppingStatus).toHaveAttribute("aria-live", "polite");
    expect(stoppingStatus).toHaveAttribute("aria-atomic", "true");
  });

  it("disables matching external-session mutation controls while Stop settles", async () => {
    const getChatWorkspaceDiff = vi.fn(async () => ({
      workspace: "/tmp/hecate",
      revision: "revision:stop-settles",
      diff_stat: "README.md | 1 +\n1 file changed, 1 insertion(+)",
      diff: "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -0,0 +1 @@\n+new",
      has_changes: true,
      files: [{ path: "README.md", additions: 1, deletions: 0, status: "modified" }],
    }));
    const pendingApprovalsBySessionID = new Map([
      [
        "a1",
        [
          {
            approval_id: "approval_1",
            session_id: "a1",
            adapter_id: "codex",
            tool_kind: "fs",
            created_at: "2026-04-21T10:00:00Z",
            expires_at: "2026-04-21T10:05:00Z",
          },
        ],
      ],
    ]);
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        chatCancelling: true,
        chatCancellingSessionID: "a1",
        agentWorkspace: "/tmp/hecate",
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
        pendingApprovalsBySessionID,
        queuedChatMessages: [
          {
            id: "queued_1",
            session_id: "a1",
            content: "queued",
            delivery_state: "reconcile_required",
            created_at: "2026-04-21T10:00:00Z",
          },
        ] as any,
        chatSessions: [
          {
            id: "a1",
            title: "Stopping work",
            agent_id: "codex",
            status: "completed",
            message_count: 0,
          } as any,
        ],
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Stopping work",
          agent_id: "codex",
          driver_kind: "acp",
          workspace: "/tmp/hecate",
          status: "completed",
          config_options: [
            { id: "auto_approve", name: "Auto approve", type: "boolean", current_bool: false },
          ],
          messages: [],
        } as any,
      },
      { getChatWorkspaceDiff },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByTestId("agent-approval-banner-review")).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Check queued message 1 delivery status" }),
    ).toBeDisabled();
    const stoppingChatLink = screen.getByRole("link", { name: /^Chat Stopping work/ });
    expect(stoppingChatLink).toHaveAttribute("aria-disabled", "true");
    fireEvent.mouseEnter(stoppingChatLink);
    expect(screen.getByRole("button", { name: "Rename chat Stopping work" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete chat Stopping work" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Auto approve: off/i })).toBeDisabled();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Workspace changes" }));
    expect(await screen.findByRole("button", { name: "Discard README.md" })).toBeDisabled();
  });

  it("blocks a pending Delete confirmation when Stop acquires the same session", async () => {
    const deleteChatSession = vi.fn(async () => true);
    const session = {
      id: "a1",
      title: "Pending deletion",
      agent_id: "codex",
      driver_kind: "acp",
      workspace: "/tmp/hecate",
      status: "running",
      messages: [],
    } as any;
    const fixture = {
      chatTarget: "external_agent",
      agentWorkspace: "/tmp/hecate",
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
      chatSessions: [{ ...session, message_count: 0 }],
      activeChatSessionID: "a1",
      activeChatSession: session,
    };
    const { state, actions } = setup(fixture, { deleteChatSession });
    const view = render(withRuntimeConsole(<ChatView />, { state, actions }));
    const user = userEvent.setup();
    await user.hover(screen.getByRole("link", { name: /^Chat Pending deletion/ }));
    await user.click(screen.getByRole("button", { name: "Delete chat Pending deletion" }));
    expect(screen.getByRole("button", { name: "Delete chat" })).toBeEnabled();

    const { state: stoppingState } = setup(
      { ...fixture, chatCancelling: true, chatCancellingSessionID: "a1" },
      { deleteChatSession },
    );
    view.rerender(withRuntimeConsole(<ChatView />, { state: stoppingState, actions }));

    const confirm = await screen.findByRole("button", { name: "Delete chat" });
    await waitFor(() => expect(confirm).toBeDisabled());
    await user.click(confirm);
    expect(deleteChatSession).not.toHaveBeenCalled();
  });

  it("clears the addressed Chat after deleting the active session", async () => {
    const deleteChatSession = vi.fn(async () => true);
    const selectChatSession = vi.fn(async () => true);
    const onSelectChat = vi.fn();
    const session = {
      id: "chat_delete",
      title: "Delete me",
      agent_id: "hecate",
      status: "idle",
      messages: [],
    } as any;
    const { state, actions } = setup(
      {
        activeChatSessionID: session.id,
        activeChatSession: session,
        chatSessions: [{ ...session, message_count: 0 }],
      },
      { deleteChatSession, selectChatSession },
    );
    render(withRuntimeConsole(<ChatView onSelectChat={onSelectChat} />, { state, actions }));
    const user = userEvent.setup();

    await user.hover(screen.getByRole("link", { name: /^Chat Delete me/ }));
    await user.click(screen.getByRole("button", { name: "Delete chat Delete me" }));
    await user.click(screen.getByRole("button", { name: "Delete chat" }));

    await waitFor(() => expect(deleteChatSession).toHaveBeenCalledWith("chat_delete"));
    expect(selectChatSession).toHaveBeenCalledWith("");
    expect(onSelectChat).toHaveBeenCalledWith("", "replace");
  });

  it("labels direct-model cancellation as stopping the model response", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: true,
      chatLoading: true,
      chatTurnActive: true,
      chatTurnSessionID: "a1",
      chatTurnKind: "direct_model",
      chatTurnCancellationAvailable: true,
      activeChatSessionID: "a1",
      activeChatSession: {
        id: "a1",
        title: "Vision response",
        agent_id: "hecate",
        status: "completed",
        provider: "openai",
        model: "gpt-4o-mini",
        messages: [],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("button", { name: "Stop model response" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Stop active task" })).toBeNull();
  });

  it("keeps the focused direct-model Stop mounted while local cancellation settles", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: true,
      chatLoading: true,
      chatTurnActive: true,
      chatTurnSessionID: "a1",
      chatTurnKind: "direct_model",
      chatTurnCancellationAvailable: false,
      chatCancelling: true,
      chatCancellingSessionID: "a1",
      activeChatSessionID: "a1",
      activeChatSession: {
        id: "a1",
        title: "Vision response",
        agent_id: "hecate",
        status: "completed",
        provider: "openai",
        model: "gpt-4o-mini",
        messages: [],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("button", { name: "Stopping model response..." })).toBeDisabled();
    expect(screen.getByText("Stopping model response...")).toHaveAttribute("role", "status");
  });

  it("preserves the submitted turn kind after submit unwinds during server cancellation", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: true,
      chatLoading: false,
      chatTurnActive: false,
      chatTurnKind: "",
      chatCancelling: true,
      chatCancellingSessionID: "a1",
      chatCancellingTurnKind: "direct_model",
      message: "start another response",
      activeChatSessionID: "a1",
      activeChatSession: {
        id: "a1",
        title: "Queued vision response",
        agent_id: "hecate",
        status: "completed",
        provider: "openai",
        model: "gpt-4o-mini",
        messages: [],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("button", { name: "Stopping model response..." })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    expect(screen.getByText("Stopping model response...")).toHaveAttribute("role", "status");
    expect(screen.queryByText("Stopping active task...")).toBeNull();
  });

  it("withholds Stop while direct-model message admission is unconfirmed", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: true,
      chatLoading: true,
      chatTurnActive: true,
      chatTurnSessionID: "a1",
      chatTurnKind: "direct_model",
      chatTurnCancellationAvailable: false,
      activeChatSessionID: "a1",
      activeChatSession: {
        id: "a1",
        title: "Vision response",
        agent_id: "hecate",
        status: "completed",
        provider: "openai",
        model: "gpt-4o-mini",
        messages: [],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByRole("button", { name: "Stop model response" })).toBeNull();
    expect(screen.getByText("Hecate Chat is working. New messages will queue.")).toBeVisible();
  });

  it("disables Stop in another chat while the global cancellation slot is owned", async () => {
    const cancelAgentChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        chatLoading: true,
        chatCancelling: true,
        chatCancellingSessionID: "a1",
        agentWorkspace: "/tmp/hecate",
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
        activeChatSessionID: "b1",
        activeChatSession: {
          id: "b1",
          title: "Other running chat",
          agent_id: "codex",
          driver_kind: "acp",
          workspace: "/tmp/hecate",
          status: "running",
          messages: [],
        } as any,
      },
      { cancelAgentChat },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const stop = screen.getByRole("button", { name: "Stop coding agent" }) as HTMLButtonElement;
    expect(stop.disabled).toBe(true);
    expect(stop.title).toBe("Another chat is stopping. Wait for that request to finish.");
    expect(screen.queryByText("Stopping...")).toBeNull();
    expect(
      screen.getByText("Another chat is stopping. Wait for that request to finish."),
    ).toBeTruthy();

    const user = userEvent.setup();
    await user.click(stop);
    expect(cancelAgentChat).not.toHaveBeenCalled();
  });

  it("shows stop controls for a restored running external-agent session", async () => {
    const cancelAgentChat = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        chatLoading: false,
        agentWorkspace: "/tmp/hecate",
        agentAdapters: [
          {
            id: "grok_build",
            name: "Grok Build",
            kind: "acp",
            command: "grok",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
        activeChatSessionID: "a1",
        activeChatSession: {
          id: "a1",
          title: "Running work",
          agent_id: "grok_build",
          driver_kind: "acp",
          workspace: "/tmp/hecate",
          status: "idle",
          segments: [
            {
              id: "seg_1",
              turn_kind: "external_agent",
              execution_mode: "external_agent",
              workspace: "/tmp/hecate",
              status: "running",
              message_count: 2,
            },
          ],
          messages: [],
        } as any,
      },
      { cancelAgentChat },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    expect(screen.getByRole("button", { name: "Stop coding agent" })).toBeTruthy();
    expect(screen.getByText("Coding agent is working. New messages will queue.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Stop coding agent" }));
    expect(cancelAgentChat).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["app_changed", "Review Gemini CLI app"],
    ["app_unapproved", "Review Gemini CLI app"],
    ["auth_required", "Open Gemini CLI sign-in settings"],
    ["remote_credential_required", "Open Gemini CLI setup"],
    ["app_unavailable", "Open Gemini CLI setup"],
    ["native_session_missing", null],
    ["unexpected", null],
    [undefined, null],
  ] as const)("uses typed agent failure %s for setup navigation only", async (kind, label) => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentWorkspace: "/tmp/hecate",
      agentAdapters: [
        {
          id: "gemini_cli",
          name: "Gemini CLI",
          kind: "acp",
          command: "gemini",
          available: false,
          status: "missing",
        },
      ],
      activeChatSessionID: "gemini-recovery",
      activeChatSession: {
        id: "gemini-recovery",
        title: "Failed work",
        agent_id: "gemini_cli",
        driver_kind: "acp",
        workspace: "/tmp/hecate",
        status: "failed",
        messages: [
          {
            id: "m2",
            role: "assistant",
            turn_kind: "external_agent",
            status: "failed",
            agent_id: "gemini_cli",
            agent_failure_kind: kind,
            content: "",
            error: label ? "Check the app." : "Authentication required (claude_code_auth_required)",
          },
        ],
      },
    });
    render(withRuntimeConsole(<ChatView onNavigate={onNavigate} />, { state, actions }));
    expect(screen.getByText("agent turn failed")).toBeVisible();
    const action = screen.queryByRole("button", {
      name: /^(Review Gemini CLI app|Open Gemini CLI )/,
    });
    expect(action?.textContent ?? null).toBe(label);
    expect(onNavigate).not.toHaveBeenCalled();
    if (!action) return;
    await user.click(action);
    expect(onNavigate).toHaveBeenCalledWith("connections");
    expect(sessionStorage.getItem("hecate.connectionsFocus")).toBe(
      "external-agents-adapter-gemini_cli",
    );
  });

  it("renders failed agent turns as an error notice with raw diagnostics separate", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentWorkspace: "/tmp/hecate",
      agentAdapters: [
        {
          id: "claude_code",
          name: "Claude Code",
          kind: "acp",
          command: "claude-code-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
      activeChatSessionID: "a1",
      activeChatSession: {
        id: "a1",
        title: "Failed work",
        agent_id: "claude_code",
        driver_kind: "acp",
        workspace: "/tmp/hecate",
        status: "failed",
        messages: [
          { id: "m1", role: "user", content: "status", created_at: "2026-05-03T10:00:00Z" },
          {
            id: "m2",
            role: "assistant",
            content: "Claude Code usage limit: credit balance is too low",
            raw_output: `{"code":-32603,"message":"Internal error: Credit balance is too low"}`,
            error: "Claude Code usage limit: credit balance is too low",
            agent_id: "claude_code",
            agent_name: "Claude Code",
            status: "failed",
            created_at: "2026-05-03T10:00:01Z",
            activities: [
              {
                type: "failed",
                status: "failed",
                title: "Failed",
                detail: "Claude Code usage limit: credit balance is too low",
              },
            ],
          },
        ],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText("agent turn failed")).toBeTruthy();
    expect(
      screen.getAllByText("Claude Code usage limit: credit balance is too low").length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("raw agent output · 1 line")).toBeTruthy();
    expect(screen.getAllByText("failed").length).toBeGreaterThan(0);
  });

  it("requires a folder choice instead of inheriting another project's root on resume", async () => {
    const chooseAgentWorkspace = vi.fn(async () => true);
    const project = linkedProjectFixture();
    project.roots = [
      {
        id: "r1",
        path: "/unrelated",
        kind: "workspace",
        active: true,
        created_at: "",
        updated_at: "",
      },
    ];
    const { state, actions } = setup(
      {
        activeProjectID: project.id,
        projects: [project],
        chatTarget: "external_agent",
        agentWorkspace: "",
        message: "Continue",
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
      },
      { chooseAgentWorkspace },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    await user.click(screen.getByTitle("Choose workspace folder"));
    expect(chooseAgentWorkspace).toHaveBeenCalled();
  });

  it("allows pasting a workspace path when the folder dialog is unavailable", async () => {
    const chooseAgentWorkspace = vi.fn(async () => false);
    const setAgentWorkspace = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "",
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
      },
      { chooseAgentWorkspace, setAgentWorkspace },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByTitle("Choose workspace folder"));
    await user.type(screen.getByPlaceholderText("/Users/alice/dev/project"), "/workspaces/hecate");
    await user.click(screen.getByRole("button", { name: "Use folder" }));

    expect(setAgentWorkspace).toHaveBeenCalledWith("/workspaces/hecate");
  });

  it("uses typed workspace entry instead of the local picker in remote runtime", async () => {
    const chooseAgentWorkspace = vi.fn(async () => true);
    const setAgentWorkspace = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentWorkspace: "",
        sessionInfo: {
          role: "operator",
          runtime_host: createRuntimeHostFixture({
            runtime_mode: "remote_runtime",
            operator_access: "remote_supervision",
            local_only_actions_available: false,
          }),
          remote_identity: {
            actor_id: "actor_1",
            org_id: "org_1",
            project_id: "proj_1",
            runtime_id: "rt_1",
          },
        },
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            cost_mode: "external",
          },
        ],
      },
      { chooseAgentWorkspace, setAgentWorkspace },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByTitle("Set workspace path"));
    expect(chooseAgentWorkspace).not.toHaveBeenCalled();

    const input = screen.getByPlaceholderText("/path/on/runtime/project") as HTMLInputElement;
    expect(input.value).toBe("");
    await user.type(input, "/workspace/project");
    await user.click(screen.getByRole("button", { name: "Use folder" }));

    expect(setAgentWorkspace).toHaveBeenCalledWith("/workspace/project");
  });

  it("keeps the workspace changes button enabled for current git diff checks", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentWorkspace: "/tmp/hecate",
      activeChatSession: {
        id: "chat_1",
        agent_id: "codex",
        driver_kind: "acp",
        execution_mode: "external_agent",
        title: "Codex chat",
        workspace: "/tmp/hecate",
        status: "idle",
        messages: [],
      } as any,
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const changes = screen.getByRole("button", { name: "Workspace changes" });
    expect(changes).not.toBeDisabled();
    expect(changes).toHaveAttribute("title", "Show current workspace diff");
  });

  it("requires a workspace before sending to an external agent", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      providerFilter: "openai",
      model: "unavailable-model",
      settingsConfig: {
        backend: "memory",
        providers: [{ id: "openai", name: "OpenAI", kind: "cloud", credential_configured: true }],
        policy_rules: [],
        events: [],
      },
      message: "run codex",
      agentWorkspace: "",
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByLabelText("Start checklist")).toBeNull();
    expect(screen.getByRole("button", { name: "Choose workspace" })).toBeVisible();
    const send = document.querySelector("button[type='submit']") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
  });

  it("explains why Hecate Chat cannot send with tools before workspace selection", async () => {
    const chooseAgentWorkspace = vi.fn(async () => "/tmp/hecate");
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        message: "inspect repo",
        agentWorkspace: "",
        providerScopedModels: [
          {
            id: "gpt-4o-mini",
            owned_by: "openai",
            metadata: {
              provider: "openai",
              provider_kind: "cloud",
              capabilities: { tool_calling: "basic", streaming: true, source: "catalog" },
            },
          },
        ],
      },
      { chooseAgentWorkspace },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText(/Hecate uses the workspace as the working directory/)).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Choose workspace" }));
    expect(chooseAgentWorkspace).toHaveBeenCalled();
    const send = document.querySelector("button[type='submit']") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
  });
});

describe("ChatView model target", () => {
  it("announces markdown task-list checkbox state", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSessionID: "s1",
      activeChatSession: {
        id: "s1",
        title: "Tasks",
        messages: [{ id: "m1", sequence: 1, role: "assistant", content: "- [x] done\n- [ ] todo" }],
        provider_calls: [],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("img", { name: "Completed task" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Incomplete task" })).toBeTruthy();
  });

  it("keeps provider and model pickers editable for an active model chat", async () => {
    const setProviderFilter = vi.fn();
    const setModel = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        providerFilter: "openai",
        model: "gpt-4o-mini",
        activeChatSessionID: "s1",
        activeChatSession: {
          id: "s1",
          title: "Model switching",
          messages: [],
          provider_calls: [],
        } as any,
        settingsConfig: {
          providers: [
            { id: "anthropic", name: "Anthropic", kind: "cloud", credential_configured: true },
            { id: "openai", name: "OpenAI", kind: "cloud", credential_configured: true },
          ],
        } as any,
        providerPresets: [
          { id: "anthropic", name: "Anthropic", kind: "cloud" },
          { id: "openai", name: "OpenAI", kind: "cloud" },
        ] as any,
        providerScopedModels: [
          {
            id: "claude-sonnet-4-20250514",
            owned_by: "anthropic",
            metadata: { provider: "anthropic", provider_kind: "cloud" },
          },
          {
            id: "gpt-4o-mini",
            owned_by: "openai",
            metadata: { provider: "openai", provider_kind: "cloud" },
          },
          {
            id: "gpt-4.1-mini",
            owned_by: "openai",
            metadata: { provider: "openai", provider_kind: "cloud" },
          },
        ],
      },
      { setProviderFilter, setModel },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    const providerPicker = screen.getByRole("button", { name: /OpenAI/i }) as HTMLButtonElement;
    expect(providerPicker.disabled).toBe(false);
    await user.click(providerPicker);
    await user.click(screen.getByText("Anthropic"));
    expect(setProviderFilter).toHaveBeenCalledWith("anthropic");

    const modelPicker = screen.getByRole("button", { name: /gpt-4o-mini/i }) as HTMLButtonElement;
    expect(modelPicker.disabled).toBe(false);
    await user.click(modelPicker);
    await user.click(screen.getByText("gpt-4.1-mini"));
    expect(setModel).toHaveBeenCalledWith("gpt-4.1-mini");
  });

  it.each([
    ["s1", true],
    ["another-session", false],
  ] as const)(
    "scopes stopping route controls to the cancellation owner %s",
    (chatCancellingSessionID, disabled) => {
      const { state, actions } = setup({
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        providerFilter: "openai",
        model: "gpt-4o-mini",
        chatCancelling: true,
        chatCancellingSessionID,
        activeChatSessionID: "s1",
        activeChatSession: {
          id: "s1",
          title: "Model switching",
          agent_id: "hecate",
          status: "completed",
          messages: [],
        } as any,
        settingsConfig: {
          providers: [
            { id: "anthropic", name: "Anthropic", kind: "cloud", credential_configured: true },
            { id: "openai", name: "OpenAI", kind: "cloud", credential_configured: true },
          ],
        } as any,
        providerPresets: [
          { id: "anthropic", name: "Anthropic", kind: "cloud" },
          { id: "openai", name: "OpenAI", kind: "cloud" },
        ] as any,
        providerScopedModels: [
          {
            id: "gpt-4o-mini",
            owned_by: "openai",
            metadata: { provider: "openai", provider_kind: "cloud" },
          },
        ],
      });
      render(withRuntimeConsole(<ChatView />, { state, actions }));

      const controls = screen.getByLabelText("Hecate message controls");
      within(controls).getByRole("button", {
        name: "Provider picker: OpenAI",
      });
      within(controls).getByRole("button", {
        name: "Model picker: gpt-4o-mini",
      });
      expect((controls as HTMLFieldSetElement).disabled).toBe(disabled);
    },
  );
});

describe("ChatView error display", () => {
  it("renders chatError using InlineError styling", () => {
    const { state, actions } = setup({ chatError: "Provider returned 500" });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.getByText(/Provider returned 500/)).toBeTruthy();
  });

  it("hides model-required errors when the empty repair state already explains the fix", async () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
      providerScopedModels: [],
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
      chatError: "Choose a model before starting this chat.",
      chatErrorCode: "chat.model_required",
      chatErrorStatus: 400,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(await screen.findByText("No model provider configured")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Open Connections/i })).toBeTruthy();
    expect(screen.queryByText("Model required")).toBeNull();
    expect(screen.queryByText("400 · chat.model_required")).toBeNull();
    expect(screen.queryByText("Choose a model before starting this chat.")).toBeNull();
  });

  it("hides unavailable-model route errors when provider onboarding already explains the fix", async () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
      providerScopedModels: [],
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
      chatError: 'No routable provider reports model "ministral-3:latest".',
      chatErrorCode: "model_not_configured",
      chatErrorStatus: 422,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(await screen.findByText("No model provider configured")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Open Connections/i })).toBeTruthy();
    expect(screen.queryByText("Selected model is unavailable")).toBeNull();
    expect(screen.queryByText("422 · model_not_configured")).toBeNull();
    expect(screen.queryByText(/No routable provider reports model/)).toBeNull();
  });

  it("hides unavailable-model route errors when the empty state uses the broader setup copy", async () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
      providerScopedModels: [],
      agentAdapters: [],
      chatError: 'No routable provider reports model "ministral-3:latest".',
      chatErrorCode: "model_not_configured",
      chatErrorStatus: 422,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(await screen.findByText("Connect a model or agent")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Open Connections/i })).toBeTruthy();
    expect(screen.queryByText("Selected model is unavailable")).toBeNull();
    expect(screen.queryByText("422 · model_not_configured")).toBeNull();
    expect(screen.queryByText(/No routable provider reports model/)).toBeNull();
  });

  it("keeps model-required errors visible while pending tool calls hide the empty repair state", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
      providerScopedModels: [],
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          cost_mode: "external",
        },
      ],
      pendingToolCalls: [{ id: "call_1", name: "lookup", arguments: "{}", result: "" }],
      chatError: "Choose a model before starting this chat.",
      chatErrorCode: "chat.model_required",
      chatErrorStatus: 400,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText("Model required")).toBeTruthy();
    expect(screen.getByText("400 · chat.model_required")).toBeTruthy();
    expect(screen.getByText("Choose a model before starting this chat.")).toBeTruthy();
    expect(screen.queryByText("No model provider configured")).toBeNull();
  });

  it("keeps model-required errors visible after the chat already has transcript context", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
      providerScopedModels: [],
      activeChatSessionID: "chat_1",
      activeChatSession: {
        id: "chat_1",
        agent_id: "hecate",
        execution_mode: "hecate_task",
        title: "Repo work",
        provider: "ollama",
        model: "ministral-3:latest",
        workspace: "/tmp/hecate",
        status: "completed",
        messages: [
          {
            id: "m1",
            role: "user",
            content: "show status",
            created_at: "2026-05-03T10:00:00Z",
          },
        ],
      } as any,
      chatError: "Choose a model before starting this chat.",
      chatErrorCode: "chat.model_required",
      chatErrorStatus: 400,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText("Model required")).toBeTruthy();
    expect(screen.getByText("400 · chat.model_required")).toBeTruthy();
    expect(screen.getByText("Choose a model before starting this chat.")).toBeTruthy();
  });

  it("renders operator guidance for stable gateway error codes", () => {
    const openTrace = vi.fn();
    const { state, actions } = setup({
      chatError: "Incorrect API key provided",
      chatErrorAction: "Rotate the provider key in Connections, then test readiness again.",
      chatErrorCode: "provider_auth_failed",
      chatErrorRequestID: "req_1234567890abcdef",
      chatErrorStatus: 502,
      chatErrorTraceID: "trace_abcdef1234567890",
    });
    render(withRuntimeConsole(<ChatView onOpenTrace={openTrace} />, { state, actions }));
    expect(screen.getByText("Provider credentials failed")).toBeTruthy();
    expect(screen.getByText("502 · provider_auth_failed")).toBeTruthy();
    expect(screen.getByText(/Rotate the provider key in Connections/)).toBeTruthy();
    expect(screen.getByText("req_123456")).toBeTruthy();
    expect(screen.getByText("trace_abcd")).toBeTruthy();
    screen.getByRole("button", { name: "Open trace" }).click();
    expect(openTrace).toHaveBeenCalledWith("req_1234567890abcdef");
  });

  it("renders workspace-required as guidance instead of a red error", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      chatError: "Choose a workspace before using Hecate Chat tools or a coding agent.",
      chatErrorAction: "Choose a workspace, or turn tools off for direct model chat.",
      chatErrorCode: "chat.workspace_required",
      chatErrorStatus: 400,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const panel = screen.getByText("Choose a workspace").closest('[role="status"]');
    expect(panel).toBeTruthy();
    expectBefore(screen.getByLabelText("Message"), panel!);
    expect(panel).toHaveTextContent(
      "Choose a workspace before using Hecate Chat tools or a coding agent.",
    );
    expect(panel).toHaveTextContent("Choose a workspace, or turn tools off for direct model chat.");
    expect(panel).not.toHaveTextContent("400");
    expect(panel).not.toHaveTextContent("chat.workspace_required");
  });
});

describe("ChatView session title", () => {
  it("offers a Personal teammate composer when no chat is selected", () => {
    const { state, actions } = setup({
      providerScopedModels: [
        {
          id: "gpt-4o-mini",
          owned_by: "openai",
          metadata: {
            provider: "openai",
            provider_kind: "cloud",
            capabilities: { tool_calling: "basic", source: "catalog" },
          },
        },
      ],
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      chatSessions: [],
      activeChatSessionID: "",
      activeChatSession: null,
      message: "",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.getByRole("heading", { name: "What should we work on?" })).toBeVisible();
    expect(screen.queryByLabelText("Start checklist")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
  });

  it("offers a fresh Personal teammate composer when chat history exists but none is active", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      chatSessions: [
        {
          id: "s1",
          title: "Previous chat",
          message_count: 2,
          provider_call_count: 0,
          updated_at: "2026-05-18T00:00:00Z",
        } as any,
      ],
      activeChatSessionID: "",
      activeChatSession: null,
      message: "",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByText("No chat selected")).toBeNull();
    expect(screen.queryByText("New chat")).toBeNull();
    expect(screen.queryByRole("button", { name: "Chat settings" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
  });

  it("does not show the session header for an unselected draft chat", async () => {
    const createChatSession = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        activeChatSessionID: "",
        activeChatSession: null,
        message: "",
        agentWorkspace: "/tmp/hecate",
      },
      { createChatSession },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "New conversation" }));

    expect(createChatSession).toHaveBeenCalled();
    expect(screen.queryByText("New chat")).toBeNull();
    expect(screen.queryByRole("button", { name: "Chat settings" })).toBeNull();
    expect(screen.queryByTitle("Choose workspace folder")).toBeNull();
  });

  it("shows a detached launch draft while creation is pending and blocks sending", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSessionID: "",
      activeChatSession: null,
      chatCreating: true,
      chatLoading: false,
      message: "Scoped project launch",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByText("Existing conversation")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Scoped project launch");
    expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    expect(screen.getByRole("status", { name: "Starting chat" })).toHaveTextContent(
      "Starting chat…",
    );
    expect(screen.getByRole("status", { name: "Starting chat" })).not.toHaveAttribute("aria-busy");
    expect(screen.queryByRole("button", { name: "Queue message" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop active task" })).toBeNull();
    expect(screen.queryByText(/Hecate Chat is working/)).toBeNull();
  });

  it("does not project an unrelated pending creation as work in the selected chat", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSessionID: "chat_idle",
      activeChatSession: {
        id: "chat_idle",
        title: "Idle selected chat",
        agent_id: "hecate",
        status: "idle",
        messages: [],
        provider: "openai",
        model: "gpt-4o-mini",
      } as any,
      chatCreating: true,
      chatLoading: false,
      message: "",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("status", { name: "Starting chat" })).toHaveTextContent(
      "Starting chat…",
    );
    expect(screen.queryByRole("button", { name: "Stop active task" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Queue message" })).toBeNull();
    expect(screen.queryByText(/Hecate Chat is working/)).toBeNull();
  });

  it("keeps the selected live turn visible while another chat is being prepared", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSessionID: "chat_running",
      activeChatSession: {
        id: "chat_running",
        title: "Running selected chat",
        agent_id: "hecate",
        status: "idle",
        messages: [],
        provider: "openai",
        model: "gpt-4o-mini",
      } as any,
      chatCreating: true,
      chatLoading: true,
      chatTurnActive: true,
      chatTurnSessionID: "chat_running",
      chatTurnKind: "direct_model",
      chatTurnCancellationAvailable: true,
      message: "Queue during preparation",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("status", { name: "Starting chat" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Queue message" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Stop model response" })).toBeInTheDocument();
    expect(screen.getByText(/Hecate Chat is working/)).toBeInTheDocument();
  });

  it("queues for a selected idle chat while another session owns the live turn", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSessionID: "chat_next",
      activeChatSession: {
        id: "chat_next",
        title: "Next selected chat",
        agent_id: "hecate",
        status: "idle",
        messages: [],
        provider: "openai",
        model: "gpt-4o-mini",
      } as any,
      chatLoading: true,
      chatTurnActive: true,
      chatTurnSessionID: "chat_background",
      message: "Queue behind the other chat",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("button", { name: "Queue message" })).toBeEnabled();
    expect(screen.getByText("Another chat is working. Messages here will queue.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Stop active task" })).toBeNull();
    expect(screen.queryByText(/Hecate Chat is working/)).toBeNull();
  });

  it("keeps a detached draft blocked while another session owns the live turn", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSessionID: "",
      activeChatSession: null,
      chatLoading: true,
      chatTurnActive: true,
      chatTurnSessionID: "chat_background",
      message: "Keep this detached draft",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    expect(
      screen.getByText("Another chat is working. This draft will stay here."),
    ).toBeInTheDocument();
  });

  it("locks the composer only while an implicit submit is allocating its session", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSessionID: "",
      activeChatSession: null,
      chatCreating: true,
      chatTurnActive: true,
      chatTurnSessionID: "",
      chatTurnKind: "direct_model",
      chatTurnCancellationAvailable: true,
      chatLoading: true,
      message: "",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const composer = screen.getByRole("textbox", { name: "Message" });
    composer.focus();
    expect(composer).toHaveAttribute("readonly");
    expect(composer).toHaveAttribute("aria-disabled", "true");
    expect(composer).toHaveFocus();
    expect(screen.getByLabelText("Hecate message controls")).toBeDisabled();
    expect(screen.getByRole("status", { name: "Starting chat" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop model response" })).toBeEnabled();
    expect(screen.getByText(/Hecate Chat is working/)).toBeInTheDocument();
  });

  it("keeps an explicitly prepared draft editable while its route controls stay fixed", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSessionID: "",
      activeChatSession: null,
      chatCreating: true,
      chatTurnActive: false,
      chatTurnSessionID: "",
      chatLoading: false,
      message: "Editable prepared draft",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("textbox", { name: "Message" })).not.toHaveAttribute("readonly");
    expect(screen.getByLabelText("Hecate message controls")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
  });

  it("allows an existing chat to queue while another turn is still allocating a session", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSessionID: "chat_selected_during_allocation",
      activeChatSession: {
        id: "chat_selected_during_allocation",
        title: "Selected during allocation",
        agent_id: "hecate",
        status: "idle",
        messages: [],
        provider: "openai",
        model: "gpt-4o-mini",
      } as any,
      chatCreating: true,
      chatTurnActive: true,
      chatTurnSessionID: "",
      chatLoading: true,
      message: "Queue in selected chat",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("textbox", { name: "Message" })).not.toHaveAttribute("readonly");
    expect(screen.getByLabelText("Hecate message controls")).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Queue message" })).toBeEnabled();
    expect(screen.getByText("Another chat is working. Messages here will queue.")).toBeVisible();
  });

  it("freezes detached external-agent route controls during implicit allocation", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterID: "grok_build",
      newChatAgentID: "grok_build",
      agentWorkspace: "/tmp/hecate",
      activeChatSessionID: "",
      activeChatSession: null,
      chatCreating: true,
      chatTurnActive: true,
      chatTurnSessionID: "",
      chatTurnKind: "external_agent",
      chatTurnCancellationAvailable: true,
      chatLoading: true,
      agentAdapters: [
        {
          id: "grok_build",
          name: "Grok Build",
          kind: "acp",
          command: "grok",
          available: true,
          status: "available",
          cost_mode: "external",
          config_options: [
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              current_value: "grok-latest",
              options: [{ value: "grok-latest", name: "Grok Latest" }],
            },
          ],
        },
      ],
      message: "",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByLabelText("Coding agent message controls")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Model" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "Stop coding agent" })).toBeEnabled();
  });

  it("offers a saved unsent message without replacing the current draft", async () => {
    const user = userEvent.setup();
    const restoreSavedComposerDraft = vi.fn(() => true);
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSessionID: "chat_with_saved_message",
      activeChatSession: {
        id: "chat_with_saved_message",
        title: "Chat with saved message",
        agent_id: "hecate",
        status: "idle",
        messages: [],
        provider: "openai",
        model: "gpt-4o-mini",
      } as any,
      savedComposerDraftsBySessionID: new Map([["chat_with_saved_message", ["Failed prompt A"]]]),
      message: "Current draft B",
    });
    actions.restoreSavedComposerDraft = restoreSavedComposerDraft;
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(
      screen.getByText(
        "An unsent message is saved for this chat. Restoring it keeps your current draft saved.",
      ),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Restore saved message" }));
    expect(restoreSavedComposerDraft).toHaveBeenCalledWith("chat_with_saved_message");
    expect(
      screen.getByText("Saved message restored. Your previous draft is still saved."),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus());
  });

  it("keeps a detached launch draft editable without sending through a model missing verified tool support", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSessionID: "",
      activeChatSession: null,
      chatLoading: false,
      chatError: "Creation unavailable",
      message: "Edited scoped launch",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Edited scoped launch");
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
  });

  it("withholds the composer while the selected chat record is still loading", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      activeChatSessionID: "chat_target",
      activeChatSession: {
        id: "chat_previous",
        title: "Previous chat",
        agent_id: "hecate",
        status: "idle",
        messages: [
          {
            id: "previous-message",
            role: "user",
            content: "Previous chat transcript must stay hidden",
            created_at: "2026-04-20T00:00:00Z",
          },
        ],
      } as any,
      message: "Target launch context",
      pendingToolCalls: [
        {
          id: "previous-tool",
          name: "previous_session_tool",
          arguments: "{}",
          result: "",
        },
      ],
    });

    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const loading = screen.getByRole("status", { name: "Loading selected chat" });
    expect(loading).toHaveAttribute("aria-busy", "true");
    expect(loading).toHaveAttribute("aria-live", "polite");
    expect(within(loading).getByText("Loading chat…")).toBeTruthy();
    expect(screen.queryByText("Previous chat")).toBeNull();
    expect(screen.queryByText("Previous chat transcript must stay hidden")).toBeNull();
    expect(screen.queryByText("previous_session_tool")).toBeNull();
    expect(screen.queryByText("Ready when you are")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
  });

  it("shows the active session's title", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSession: {
        id: "s1",
        title: "Hello world",
        messages: [],
        provider_calls: [],
      } as any,
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.getByText("Hello world")).toBeTruthy();
  });

  it("keeps a resumed teammate in its own project without changing the saved selection", () => {
    const { state } = projectTeammateFixture();
    const other = { ...linkedProjectFixture(), id: "other", name: "Unrelated" };
    const selectProject = vi.fn();
    const setActiveProjectID = vi.fn();
    const selectChatSession = vi.fn();
    const setAgentWorkspace = vi.fn();
    const submitChat = vi.fn();
    const fixture = setup(
      { ...state, activeProjectID: other.id, projects: [...state.projects, other] },
      { selectProject, setActiveProjectID, selectChatSession, setAgentWorkspace, submitChat },
    );
    render(withRuntimeConsole(<ChatView />, fixture));
    expect(screen.getByRole("button", { name: "Project Hecate" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(state.message);
    expect(selectProject).not.toHaveBeenCalled();
    expect(setActiveProjectID).not.toHaveBeenCalled();
    expect(selectChatSession).not.toHaveBeenCalled();
    expect(setAgentWorkspace).not.toHaveBeenCalled();
    expect(submitChat).not.toHaveBeenCalled();
  });

  it("ignores the previous conversation while the selected conversation loads", () => {
    const { state } = projectTeammateFixture();
    const other = { ...linkedProjectFixture(), id: "other", name: "Selected" };
    const fixture = setup({
      ...state,
      activeChatSessionID: "loading",
      activeProjectID: other.id,
      projects: [...state.projects, other],
    });
    render(withRuntimeConsole(<ChatView />, fixture));
    expect(screen.getByRole("button", { name: "Project Selected" })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  });

  it("keeps a conversation's project visible when its catalog entry is unavailable", () => {
    const { state } = projectTeammateFixture();
    const fixture = setup({ ...state, activeProjectID: "", projects: [] });
    render(withRuntimeConsole(<ChatView />, fixture));
    expect(screen.getByRole("button", { name: "Project proj_1" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Project No project" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "New project teammate conversation" }),
    ).toBeDisabled();
  });

  it("opens the linked project from the chat header", async () => {
    const selectProject = vi.fn(async () => undefined);
    const onNavigate = vi.fn();
    const project: ProjectRecord = {
      id: "proj_1",
      name: "Hecate",
      roots: [],
      created_at: "2026-05-29T00:00:00Z",
      updated_at: "2026-05-29T00:00:00Z",
    };
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        projects: [project],
        activeChatSession: {
          id: "s1",
          agent_id: "hecate",
          title: "Project chat",
          project_id: "proj_1",
          messages: [],
          provider_calls: [],
        } as any,
      },
      { selectProject },
    );
    render(withRuntimeConsole(<ChatView onNavigate={onNavigate} />, { state, actions }));

    await userEvent.click(screen.getByRole("button", { name: "Open project: Hecate" }));

    expect(selectProject).toHaveBeenCalledWith("proj_1");
    expect(onNavigate).toHaveBeenCalledWith("projects");
  });

  it("blocks linked-project shortcuts while an image draft owns the chat", async () => {
    const selectProject = vi.fn(async () => undefined);
    const onNavigate = vi.fn();
    const file = new File(["image"], "map.png", { type: "image/png" });
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        message: "Plan next project work",
        projects: [linkedProjectFixture()],
        activeChatSessionID: "s1",
        activeChatSession: linkedHecateChatFixture(),
        pendingChatAttachments: [{ id: "draft-1", file }],
      },
      { selectProject },
    );
    render(withRuntimeConsole(<ChatView onNavigate={onNavigate} />, { state, actions }));

    expect(
      screen.queryByRole("button", { name: "Draft Project Assistant proposal from message" }),
    ).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Open project: Hecate" }));

    expect(selectProject).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("blocks the linked-project shortcut while a submitted image turn owns the chat", async () => {
    const selectProject = vi.fn(async () => undefined);
    const onNavigate = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        projects: [linkedProjectFixture()],
        activeChatSessionID: "s1",
        activeChatSession: linkedHecateChatFixture(),
      },
      { selectProject },
    );
    render(
      withRuntimeConsole(
        <>
          <ChatView onNavigate={onNavigate} />
          <ChatAttachmentOwnershipTestControls />
        </>,
        { state, actions },
      ),
    );
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Begin test image turn" }));
    await user.click(screen.getByRole("button", { name: "Open project: Hecate" }));

    expect(selectProject).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("drafts a Project Assistant proposal from a project-linked Hecate chat message", async () => {
    const selectProject = vi.fn(async () => undefined);
    const setMessage = vi.fn();
    const onNavigate = vi.fn();
    const project: ProjectRecord = {
      id: "proj_1",
      name: "Hecate",
      roots: [],
      created_at: "2026-05-29T00:00:00Z",
      updated_at: "2026-05-29T00:00:00Z",
    };
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        message: "Plan next project work",
        projects: [project],
        activeChatSessionID: "s1",
        activeChatSession: {
          id: "s1",
          agent_id: "hecate",
          title: "Project chat",
          project_id: "proj_1",
          provider: "openai",
          model: "gpt-4o-mini",
          status: "idle",
          workspace: "/tmp/hecate",
          messages: [],
          provider_calls: [],
        } as any,
      },
      { selectProject, setMessage },
    );
    render(withRuntimeConsole(<ChatView onNavigate={onNavigate} />, { state, actions }));

    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Draft Project Assistant proposal from message" }),
    );

    await waitFor(() => {
      expect(draftChatProjectAssistant).toHaveBeenCalledWith("s1", {
        request: "Plan next project work",
      });
    });
    expect(selectProject).toHaveBeenCalledWith("proj_1");
    expect(onNavigate).toHaveBeenCalledWith("projects");
    expect(setMessage).toHaveBeenCalledWith("");
    expect(readProjectAssistantChatHandoff()).toMatchObject({
      project_id: "proj_1",
      request: "Plan next project work",
      source_session_id: "s1",
      proposal: { id: "pa_chat" },
    });
  });

  it("preserves the prompt and image draft when ownership changes during proposal drafting", async () => {
    const defaultDraft = vi.mocked(draftChatProjectAssistant).getMockImplementation();
    expect(defaultDraft).toBeDefined();
    let releaseDraft: (() => void) | undefined;
    vi.mocked(draftChatProjectAssistant).mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => {
        releaseDraft = resolve;
      });
      return defaultDraft!(...args);
    });
    const selectProject = vi.fn(async () => undefined);
    const setMessage = vi.fn();
    const onNavigate = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        message: "Plan next project work",
        projects: [linkedProjectFixture()],
        activeChatSessionID: "s1",
        activeChatSession: linkedHecateChatFixture(),
      },
      { selectProject, setMessage },
    );
    render(
      withRuntimeConsole(
        <>
          <ChatView onNavigate={onNavigate} />
          <ChatAttachmentOwnershipTestControls />
        </>,
        { state, actions },
      ),
    );
    const user = userEvent.setup();

    await user.click(
      screen.getByRole("button", { name: "Draft Project Assistant proposal from message" }),
    );
    await waitFor(() => expect(releaseDraft).toBeDefined());
    await user.click(screen.getByRole("button", { name: "Add test image draft" }));
    await act(async () => releaseDraft?.());

    await waitFor(() =>
      expect(screen.getByTestId("runtime-notice")).toHaveTextContent(
        "Remove attached files before changing or deleting chat ownership.",
      ),
    );
    expect(selectProject).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
    expect(setMessage).not.toHaveBeenCalledWith("");
    expect(screen.getByTestId("pending-attachment-count")).toHaveTextContent("1");
    expect(readProjectAssistantChatHandoff()).toBeNull();
  });

  it("opens a Project Assistant proposal artifact from the chat transcript", async () => {
    const selectProject = vi.fn(async () => undefined);
    const onNavigate = vi.fn();
    const project: ProjectRecord = {
      id: "proj_1",
      name: "Hecate",
      roots: [],
      created_at: "2026-05-29T00:00:00Z",
      updated_at: "2026-05-29T00:00:00Z",
    };
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        projects: [project],
        activeChatSessionID: "s1",
        activeChatSession: {
          id: "s1",
          agent_id: "hecate",
          title: "Project chat",
          project_id: "proj_1",
          provider: "openai",
          model: "gpt-4o-mini",
          status: "idle",
          workspace: "/tmp/hecate",
          messages: [
            {
              id: "m_user",
              turn_id: "turn_proposal_1",
              turn_kind: "hecate_task",
              role: "user",
              content: "Plan next project work",
              created_at: "2026-05-29T10:00:00Z",
            },
            {
              id: "m_assistant",
              turn_id: "turn_proposal_1",
              turn_kind: "hecate_task",
              role: "assistant",
              content: "I drafted a proposal for review in Projects.",
              created_at: "2026-05-29T10:00:02Z",
              execution_mode: "hecate_task",
              task_id: "task_1",
              run_id: "run_1",
              activities: [
                {
                  id: "activity_proposal",
                  type: "project_assistant_proposal",
                  kind: "project_assistant_proposal",
                  status: "ready",
                  title: "Project Assistant proposal",
                  detail: "Plan next project work - 1 action - ready for review",
                  artifact_id: "artifact_project_proposal",
                },
              ],
            },
          ],
          provider_calls: [],
        } as any,
      },
      { selectProject },
    );
    render(withRuntimeConsole(<ChatView onNavigate={onNavigate} />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByText(/1 proposal ready/));
    await user.click(screen.getByText("Proposal"));
    await user.click(screen.getByRole("button", { name: "Review in Projects" }));

    await waitFor(() => {
      expect(getTaskRunArtifact).toHaveBeenCalledWith(
        "task_1",
        "run_1",
        "artifact_project_proposal",
      );
    });
    expect(selectProject).toHaveBeenCalledWith("proj_1");
    expect(onNavigate).toHaveBeenCalledWith("projects");
    expect(readProjectAssistantChatHandoff()).toMatchObject({
      project_id: "proj_1",
      request: "Plan next project work",
      source_session_id: "s1",
      proposal: { id: "pa_artifact" },
    });
  });

  it("does not fetch a Project Assistant artifact while an image draft owns the chat", async () => {
    const selectProject = vi.fn(async () => undefined);
    const onNavigate = vi.fn();
    const file = new File(["image"], "map.png", { type: "image/png" });
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        projects: [linkedProjectFixture()],
        activeChatSessionID: "s1",
        activeChatSession: linkedHecateChatFixture(projectProposalArtifactMessages()),
        pendingChatAttachments: [{ id: "draft-1", file }],
      },
      { selectProject },
    );
    render(
      withRuntimeConsole(
        <>
          <ChatView onNavigate={onNavigate} />
          <ChatAttachmentOwnershipTestControls />
        </>,
        { state, actions },
      ),
    );
    const user = userEvent.setup();

    await user.click(screen.getByText(/1 proposal ready/));
    await user.click(screen.getByText("Proposal"));
    await user.click(screen.getByRole("button", { name: "Review in Projects" }));

    expect(getTaskRunArtifact).not.toHaveBeenCalled();
    expect(selectProject).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
    expect(screen.getByTestId("runtime-notice")).toHaveTextContent(
      "Remove attached files before changing or deleting chat ownership.",
    );
  });

  it("does not hand off a Project Assistant artifact when image ownership changes mid-fetch", async () => {
    const defaultArtifact = vi.mocked(getTaskRunArtifact).getMockImplementation();
    expect(defaultArtifact).toBeDefined();
    let releaseArtifact: (() => void) | undefined;
    vi.mocked(getTaskRunArtifact).mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => {
        releaseArtifact = resolve;
      });
      return defaultArtifact!(...args);
    });
    const selectProject = vi.fn(async () => undefined);
    const onNavigate = vi.fn();
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        projects: [linkedProjectFixture()],
        activeChatSessionID: "s1",
        activeChatSession: linkedHecateChatFixture(projectProposalArtifactMessages()),
      },
      { selectProject },
    );
    render(
      withRuntimeConsole(
        <>
          <ChatView onNavigate={onNavigate} />
          <ChatAttachmentOwnershipTestControls />
        </>,
        { state, actions },
      ),
    );
    const user = userEvent.setup();

    await user.click(screen.getByText(/1 proposal ready/));
    await user.click(screen.getByText("Proposal"));
    await user.click(screen.getByRole("button", { name: "Review in Projects" }));
    await waitFor(() => expect(releaseArtifact).toBeDefined());
    await user.click(screen.getByRole("button", { name: "Add test image draft" }));
    await act(async () => releaseArtifact?.());

    await waitFor(() =>
      expect(screen.getByTestId("runtime-notice")).toHaveTextContent(
        "Remove attached files before changing or deleting chat ownership.",
      ),
    );
    expect(selectProject).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
    expect(screen.getByTestId("pending-attachment-count")).toHaveTextContent("1");
    expect(readProjectAssistantChatHandoff()).toBeNull();
  });

  it("does not show the project shortcut for unprojected chats", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      activeChatSession: {
        id: "s1",
        agent_id: "hecate",
        title: "Unprojected chat",
        messages: [],
        provider_calls: [],
      } as any,
    });
    render(withRuntimeConsole(<ChatView onNavigate={() => undefined} />, { state, actions }));

    expect(screen.queryByRole("button", { name: /Open project/i })).toBeNull();
  });

  it("shows the active chat runtime identity below the title", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      providerFilter: "ollama",
      model: "qwen2.5-coder",
      settingsConfig: {
        backend: "memory",
        providers: [
          {
            id: "ollama",
            name: "Ollama",
            preset_id: "ollama",
            kind: "local",
            protocol: "openai",
            base_url: "http://127.0.0.1:11434/v1",
            credential_configured: false,
          },
        ],
        policy_rules: [],
        events: [],
      },
      activeChatSessionID: "chat_1",
      activeChatSession: {
        id: "chat_1",
        execution_mode: "hecate_task",
        title: "Repo work",
        provider: "ollama",
        model: "qwen2.5-coder",
        workspace: "/Users/alice/dev/hecate",
        status: "completed",
        messages: [],
      } as any,
    });

    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.getByText("Repo work")).toBeTruthy();
    expect(screen.getByText("Tools on · /Users/alice/dev/hecate")).toBeTruthy();
  });
});

describe("ChatView New chat button", () => {
  it("focuses the message textarea after clicking New chat", async () => {
    // The button starts a fresh chat; the operator's next move
    // is almost always to type. Auto-focusing the textarea saves a
    // click and matches the muscle-memory pattern from chat clients.
    const createChatSession = vi.fn(async () => undefined);
    const { state, actions } = setup(
      { activeChatSessionID: "", activeChatSession: null },
      { createChatSession },
    );
    const onSelectChat = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(
      withRuntimeConsole(<ChatView onSelectChat={onSelectChat} />, { state, actions }),
    );
    await user.click(screen.getByRole("button", { name: "New conversation" }));
    expect(createChatSession).toHaveBeenCalled();
    const nextState = setup({
      ...state,
      activeChatSessionID: "chat_new",
      activeChatSession: {
        id: "chat_new",
        agent_id: "hecate",
        execution_mode: "hecate_task",
        tools_enabled: false,
        title: "New chat",
        provider: "openai",
        model: "gpt-4o-mini",
        capabilities: { tool_calling: "basic" },
        status: "idle",
        messages: [],
      } as any,
    }).state;
    rerender(
      withRuntimeConsole(<ChatView onSelectChat={onSelectChat} />, {
        state: nextState,
        actions,
      }),
    );
    const textarea = await screen.findByPlaceholderText(/^Message…/i);
    await waitFor(() => expect(document.activeElement).toBe(textarea));
    expect(onSelectChat).toHaveBeenCalledWith("chat_new", "replace");
  });

  it("does not create a new chat while image drafts belong to the active session", async () => {
    const selectChatSession = vi.fn(async () => true);
    const createChatSession = vi.fn();
    const file = new File(["image"], "map.png", { type: "image/png" });
    const { state, actions } = setup(
      {
        defaultChatToolsEnabled: false,
        pendingChatAttachments: [{ id: "draft-1", file }],
      },
      { createChatSession, selectChatSession },
    );
    const user = userEvent.setup();
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    await user.click(screen.getByRole("button", { name: "New conversation" }));

    expect(selectChatSession).not.toHaveBeenCalled();
    expect(createChatSession).not.toHaveBeenCalled();
  });

  it("blocks project-scope changes before mutating chat or project state with image drafts", async () => {
    const projectA: ProjectRecord = {
      id: "project_a",
      name: "Project A",
      roots: [],
      created_at: "2026-07-13T10:00:00Z",
      updated_at: "2026-07-13T10:00:00Z",
    };
    const projectB: ProjectRecord = {
      id: "project_b",
      name: "Project B",
      roots: [],
      created_at: "2026-07-13T10:00:00Z",
      updated_at: "2026-07-13T10:00:00Z",
    };
    const file = new File(["image"], "map.png", { type: "image/png" });
    const selectProject = vi.fn(async () => undefined);
    const selectChatSession = vi.fn(async () => true);
    const setAgentWorkspace = vi.fn();
    const { state, actions } = setup(
      {
        activeProjectID: projectA.id,
        projects: [projectA, projectB],
        activeChatSessionID: "chat_a",
        activeChatSession: {
          id: "chat_a",
          project_id: projectA.id,
          agent_id: "hecate",
          title: "A",
          status: "completed",
          provider: "openai",
          model: "gpt-4o-mini",
          messages: [],
        } as any,
        chatSessions: [
          {
            id: "chat_a",
            project_id: projectA.id,
            title: "A",
            message_count: 0,
          } as any,
          {
            id: "chat_b",
            project_id: projectB.id,
            title: "B",
            message_count: 0,
          } as any,
        ],
        pendingChatAttachments: [{ id: "draft-1", file }],
      },
      { selectProject, selectChatSession, setAgentWorkspace },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Expand projects" }));
    await user.click(screen.getByRole("button", { name: "Project Project B" }));

    expect(selectProject).not.toHaveBeenCalled();
    expect(selectChatSession).not.toHaveBeenCalled();
    expect(setAgentWorkspace).not.toHaveBeenCalled();
  });
});

describe("ChatView session focus", () => {
  it("reports a stale message focus after the routed chat has loaded", async () => {
    const onMessageFocusUnavailable = vi.fn();
    const { state, actions } = setup({
      activeChatSessionID: "s1",
      activeChatSession: linkedHecateChatFixture([
        { id: "message-present", role: "user", content: "Hello" },
      ]),
    });

    render(
      withRuntimeConsole(
        <ChatView
          focusMessageID="message-missing"
          onMessageFocusUnavailable={onMessageFocusUnavailable}
        />,
        { state, actions },
      ),
    );

    await waitFor(() =>
      expect(onMessageFocusUnavailable).toHaveBeenCalledWith("s1", "message-missing"),
    );
  });

  it("focuses the transcript once for an explicit Chat request without a message", async () => {
    const onFocusRequestHandled = vi.fn();
    const focusRequest = { chatID: "s1", messageID: "", nonce: 12 };
    const { state, actions } = setup({
      activeChatSessionID: "s1",
      activeChatSession: linkedHecateChatFixture(),
    });
    const view = render(
      withRuntimeConsole(
        <ChatView focusRequest={focusRequest} onFocusRequestHandled={onFocusRequestHandled} />,
        { state, actions },
      ),
    );

    const transcript = screen.getByLabelText("Chat transcript");
    await waitFor(() => expect(document.activeElement).toBe(transcript));
    expect(onFocusRequestHandled).toHaveBeenCalledTimes(1);
    expect(onFocusRequestHandled).toHaveBeenCalledWith(12);

    view.rerender(
      withRuntimeConsole(
        <ChatView
          focusRequest={{ ...focusRequest }}
          onFocusRequestHandled={onFocusRequestHandled}
        />,
        { state, actions },
      ),
    );
    expect(onFocusRequestHandled).toHaveBeenCalledTimes(1);
  });

  it("scrolls passive message addressing without moving focus", () => {
    const { state, actions } = setup({
      chatSessions: [
        { id: "s1", title: "Previous chat", message_count: 1, provider_call_count: 1 } as any,
      ],
      activeChatSessionID: "s1",
      activeChatSession: linkedHecateChatFixture([
        { id: "message-present", role: "user", content: "Hello" },
      ]),
    });
    const view = render(withRuntimeConsole(<ChatView />, { state, actions }));
    const searchInput = screen.getByRole("textbox", { name: "Search teammates and conversations" });
    searchInput.focus();

    view.rerender(
      withRuntimeConsole(<ChatView focusMessageID="message-present" />, { state, actions }),
    );

    expect(document.activeElement).toBe(searchInput);
  });

  it("focuses the message textarea when a sidebar chat row is clicked", async () => {
    // Focus is applied on EXPLICIT user actions only — the New-chat
    // button onClick and chat-row onClick. The activeChatSessionID
    // effect deliberately does NOT focus, because data-load (chats
    // arriving from the API) also drives that transition and stealing
    // focus on load would hijack normal page navigation.
    const selectChatSession = vi.fn(async () => true);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        chatSessions: [
          { id: "s2", title: "Pick me", message_count: 0, provider_call_count: 0 } as any,
        ],
      },
      { selectChatSession },
    );
    const user = userEvent.setup();
    const { rerender } = render(withRuntimeConsole(<ChatView />, { state, actions }));
    // Move focus elsewhere to detect the jump.
    const searchInput = screen.getByRole("textbox", { name: "Search teammates and conversations" });
    searchInput.focus();
    expect(document.activeElement).toBe(searchInput);
    // Click the chat row — the only user-driven chat switch.
    await user.click(screen.getByText("Pick me"));
    const nextState = setup({
      ...state,
      activeChatSessionID: "s2",
      activeChatSession: { id: "s2", title: "Pick me", messages: [], provider_calls: [] } as any,
    }).state;
    rerender(withRuntimeConsole(<ChatView />, { state: nextState, actions }));
    const textarea = screen.getByPlaceholderText(/^Message…/i);
    await waitFor(() => expect(document.activeElement).toBe(textarea));
    expect(selectChatSession).toHaveBeenCalledWith("s2");
  });

  it("does NOT focus the textarea when activeChatSessionID changes from data-load", async () => {
    // Initial-load and API-driven session arrivals must not steal
    // focus — page-level shortcuts depend on it. Asserts the negative.
    const { state, actions } = setup({
      chatSessions: [
        { id: "s1", title: "Previous chat", message_count: 1, provider_call_count: 1 } as any,
      ],
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      activeChatSessionID: "",
    });
    const { rerender } = render(withRuntimeConsole(<ChatView />, { state, actions }));
    const searchInput = screen.getByRole("textbox", { name: "Search teammates and conversations" });
    searchInput.focus();
    const next = { ...state, activeChatSessionID: "s1" };
    rerender(withRuntimeConsole(<ChatView />, { state: next, actions }));
    // Focus must STAY on the search input — the effect should not have
    // jumped to the textarea on a programmatic ID transition.
    expect(document.activeElement).toBe(searchInput);
  });
});

describe("ChatView history pagination", () => {
  it("does not show the legacy model-history pagination action for unified Hecate Chat", () => {
    const loadMoreChatSessions = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        chatSessionsHasMore: true,
        chatSessions: [
          { id: "s1", title: "First page", message_count: 1, provider_call_count: 1 } as any,
        ],
      },
      { loadMoreChatSessions },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    expect(screen.queryByRole("button", { name: "Load earlier chats" })).toBeNull();
    expect(loadMoreChatSessions).not.toHaveBeenCalled();
  });

  it("does not show the legacy search pagination action for unified Hecate Chat", async () => {
    const loadMoreChatSessions = vi.fn(async () => undefined);
    const { state, actions } = setup(
      {
        chatTarget: "agent",
        defaultChatToolsEnabled: false,
        chatSessionsHasMore: true,
        chatSessions: [
          { id: "s1", title: "First page", message_count: 1, provider_call_count: 1 } as any,
        ],
      },
      { loadMoreChatSessions },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    const user = userEvent.setup();
    await user.type(
      screen.getByRole("textbox", { name: "Search teammates and conversations" }),
      "older match",
    );
    expect(screen.queryByRole("button", { name: "Search earlier chats" })).toBeNull();
    expect(loadMoreChatSessions).not.toHaveBeenCalled();
  });
});

// External-agent approval surfaces in the Teammates workspace. These tests
// confirm the banner / modal wiring; the component-level behavior
// (overflow stack, broad-scope confirm) is covered in
// AgentApprovalBanner.test.tsx and AgentApprovalModal.test.tsx.
describe("ChatView agent approvals", () => {
  it("renders the auto-mode danger banner when the gateway runs in auto", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterApprovalMode: "auto",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.getByTestId("agent-approval-auto-banner")).toBeTruthy();
  });

  it("does not render the auto-mode banner when in prompt mode", () => {
    const { state, actions } = setup({
      chatTarget: "external_agent",
      agentAdapterApprovalMode: "prompt",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.queryByTestId("agent-approval-auto-banner")).toBeNull();
  });

  it("hides the auto-mode banner when in model chat target (it's an agent-only concern)", () => {
    const { state, actions } = setup({
      chatTarget: "agent",
      defaultChatToolsEnabled: false,
      agentAdapterApprovalMode: "auto",
    });
    render(withRuntimeConsole(<ChatView />, { state, actions }));
    expect(screen.queryByTestId("agent-approval-auto-banner")).toBeNull();
  });

  it("renders the pending banner with rows scoped to the active session and opens the modal on Review", async () => {
    const sessionID = "a1";
    const pending = new Map<string, any>([
      [
        sessionID,
        [
          {
            approval_id: "ap-1",
            session_id: sessionID,
            adapter_id: "codex",
            tool_kind: "fs",
            tool_name: "write_file",
            created_at: "2026-04-21T10:00:00Z",
            expires_at: "2026-04-21T10:05:00Z",
          },
        ],
      ],
      [
        "other-session",
        [
          {
            approval_id: "ap-2",
            session_id: "other-session",
            adapter_id: "codex",
            tool_kind: "exec",
            created_at: "2026-04-21T10:00:00Z",
            expires_at: "2026-04-21T10:05:00Z",
          },
        ],
      ],
    ]);
    const getChatApproval = vi.fn(async () => null); // modal opens, fetch returns null → renders error
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        activeChatSessionID: sessionID,
        activeChatSession: {
          id: sessionID,
          title: "S1",
          agent_id: "codex",
          workspace: "/tmp",
          status: "running",
        } as any,
        pendingApprovalsBySessionID: pending,
        chatSessions: [
          {
            id: sessionID,
            title: "S1",
            agent_id: "codex",
            status: "running",
            message_count: 0,
          } as any,
        ],
      },
      { getChatApproval },
    );
    render(withRuntimeConsole(<ChatView />, { state, actions }));

    // Only the active session's pending row is visible — banner must
    // not bleed approvals from other sessions.
    const reviews = screen.getAllByTestId("agent-approval-banner-review");
    expect(reviews).toHaveLength(1);

    const user = userEvent.setup();
    await user.click(reviews[0]!);
    // The modal mounts and asks for the full row.
    expect(getChatApproval).toHaveBeenCalledWith(sessionID, "ap-1");
  });

  it("keeps a later banner choice when a slow Inbox lookup returns", async () => {
    let finish!: (value: Awaited<ReturnType<typeof getPendingApprovals>>) => void;
    vi.mocked(getPendingApprovals).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = {
      session_id: "agent-chat",
      adapter_id: "claude_code",
      tool_kind: "file_write",
      created_at: "2026-04-21T10:00:00Z",
      expires_at: "2026-04-21T10:05:00Z",
    };
    const getChatApproval = vi.fn(async (_sessionID: string, id: string) => ({
      ...pending,
      id,
      tool_name: id,
      status: "pending",
      acp_options: [],
    }));
    const { state, actions } = setup(
      {
        chatTarget: "external_agent",
        agentAdapterID: pending.adapter_id,
        activeChatSessionID: pending.session_id,
        pendingApprovalsBySessionID: new Map([
          [
            pending.session_id,
            ["earlier", "later"].map((approval_id) => ({ ...pending, approval_id })),
          ],
        ]),
      },
      { getChatApproval },
    );
    const request = {
      chatID: pending.session_id,
      messageID: "",
      nonce: 23,
      approval: { id: "earlier", adapterID: pending.adapter_id },
    };
    const handled = vi.fn();
    render(
      withRuntimeConsole(<ChatView focusRequest={request} onFocusRequestHandled={handled} />, {
        state,
        actions,
      }),
    );
    const [signal] = vi.mocked(getPendingApprovals).mock.calls.at(-1)!;
    expect(signal.aborted).toBe(false);
    fireEvent.click(screen.getAllByTestId("agent-approval-banner-review")[1]!);
    expect(await within(screen.getByRole("dialog")).findByText(/later/)).toBeVisible();
    expect(handled).toHaveBeenCalledExactlyOnceWith(request.nonce);
    expect(signal.aborted).toBe(true);
    await act(async () =>
      finish({
        object: "pending_approvals",
        has_more: false,
        data: [{ ...pending, id: "earlier", kind: pending.tool_kind, source: "external_agent" }],
      }),
    );
    expect(screen.getByRole("dialog")).toHaveTextContent(/later/);
    expect(getChatApproval).toHaveBeenCalledExactlyOnceWith(pending.session_id, "later");
  });

  it("keeps an external approval modal bound to its originating chat", async () => {
    const sessionID = "external-approval-session";
    const pending = new Map<string, any>([
      [
        sessionID,
        [
          {
            approval_id: "ap-external",
            session_id: sessionID,
            adapter_id: "codex",
            tool_kind: "fs",
            tool_name: "write_file",
            created_at: "2026-04-21T10:00:00Z",
            expires_at: "2026-04-21T10:05:00Z",
          },
        ],
      ],
    ]);
    const getChatApproval = vi.fn(async () => null);
    const { state: externalState, actions } = setup(
      {
        chatTarget: "external_agent",
        activeChatSessionID: sessionID,
        activeChatSession: {
          id: sessionID,
          title: "Codex",
          agent_id: "codex",
          workspace: "/tmp",
          status: "running",
        } as any,
        pendingApprovalsBySessionID: pending,
        chatSessions: [
          {
            id: sessionID,
            title: "Codex",
            agent_id: "codex",
            status: "running",
            message_count: 0,
          } as any,
        ],
      },
      { getChatApproval },
    );
    const view = render(withRuntimeConsole(<ChatView />, { state: externalState, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByTestId("agent-approval-banner-review"));
    await waitFor(() => expect(getChatApproval).toHaveBeenCalledWith(sessionID, "ap-external"));

    const { state: hecateState } = setup(
      {
        chatTarget: "agent",
        activeChatSessionID: "hecate-session",
        activeChatSession: {
          id: "hecate-session",
          title: "Hecate",
          execution_mode: "hecate_task",
          workspace: "/tmp",
          status: "completed",
        } as any,
        pendingApprovalsBySessionID: pending,
      },
      { getChatApproval },
    );
    view.rerender(withRuntimeConsole(<ChatView />, { state: hecateState, actions }));

    expect(getChatApproval).toHaveBeenCalledTimes(1);

    const { state: otherExternalState } = setup(
      {
        chatTarget: "external_agent",
        activeChatSessionID: "other-external-session",
        activeChatSession: {
          id: "other-external-session",
          title: "Other agent",
          agent_id: "codex",
          workspace: "/tmp",
          status: "running",
        } as any,
        pendingApprovalsBySessionID: pending,
      },
      { getChatApproval },
    );
    view.rerender(withRuntimeConsole(<ChatView />, { state: otherExternalState, actions }));

    expect(getChatApproval).toHaveBeenCalledTimes(1);
  });

  it("closes a stopped session approval modal after the pending cache reconciles", async () => {
    const sessionID = "external-approval-session";
    const pendingRow = {
      approval_id: "ap-external",
      session_id: sessionID,
      adapter_id: "codex",
      tool_kind: "fs",
      tool_name: "write_file",
      created_at: "2026-04-21T10:00:00Z",
      expires_at: "2026-04-21T10:05:00Z",
    };
    const pending = new Map<string, any>([[sessionID, [pendingRow]]]);
    const getChatApproval = vi.fn(async () => ({
      id: "ap-external",
      session_id: sessionID,
      adapter_id: "codex",
      tool_kind: "fs",
      tool_name: "write_file",
      status: "pending",
      acp_options: [],
      scope_choices: ["once"],
      created_at: pendingRow.created_at,
      expires_at: pendingRow.expires_at,
    }));
    const fixture = {
      chatTarget: "external_agent",
      activeChatSessionID: sessionID,
      activeChatSession: {
        id: sessionID,
        title: "Coding agent",
        agent_id: "codex",
        driver_kind: "acp",
        workspace: "/tmp",
        status: "running",
        messages: [],
      } as any,
      pendingApprovalsBySessionID: pending,
      chatSessions: [
        {
          id: sessionID,
          title: "Coding agent",
          agent_id: "codex",
          status: "running",
          message_count: 0,
        } as any,
      ],
    };
    const { state, actions } = setup(fixture, { getChatApproval });
    const view = render(withRuntimeConsole(<ChatView />, { state, actions }));
    const user = userEvent.setup();
    await user.click(screen.getByTestId("agent-approval-banner-review"));
    expect(await screen.findByTestId("agent-approval-modal-submit")).toBeEnabled();

    const { state: stoppingState } = setup(
      { ...fixture, chatCancelling: true, chatCancellingSessionID: sessionID },
      { getChatApproval },
    );
    view.rerender(withRuntimeConsole(<ChatView />, { state: stoppingState, actions }));
    await waitFor(() => expect(screen.getByTestId("agent-approval-modal-submit")).toBeDisabled());

    const { state: reconciledState } = setup(
      {
        ...fixture,
        chatCancelling: false,
        chatCancellingSessionID: "",
        pendingApprovalsBySessionID: new Map([[sessionID, []]]),
      },
      { getChatApproval },
    );
    view.rerender(withRuntimeConsole(<ChatView />, { state: reconciledState, actions }));
    await waitFor(() => expect(screen.queryByTestId("agent-approval-modal-submit")).toBeNull());
  });
});
