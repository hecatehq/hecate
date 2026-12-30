import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useApprovals } from "./approvals";
import { useChat, type ChatCancellationOwner, type ChatStopFence } from "./chat";
import { RootEffects } from "./rootEffects";
import { CoordinatorOverridesProvider } from "./coordinators/overrides";
import {
  createRuntimeConsoleActions,
  createRuntimeConsoleFixture,
} from "../../test/runtime-console-fixture";
import { withRuntimeConsole } from "../../test/runtime-console-render";
import type { AgentAdapterRecord } from "../../types/agent-adapter";
import type { ChatSessionRecord } from "../../types/chat";
import type { ProjectCatalogLoadOptions, ProjectCatalogLoadResult } from "./projects";

const sseEncoder = new TextEncoder();

function externalSession(
  status: "idle" | "running" | "awaiting_approval" | "completed" | "cancelled",
  content: string,
): ChatSessionRecord {
  return {
    id: "chat_external",
    title: "External chat",
    agent_id: "claude_code",
    status,
    workspace: "/workspace",
    messages: [
      {
        id: "assistant_1",
        role: "assistant",
        content,
        status,
      },
    ],
  };
}

function chatSessionSSEFrame(session: ChatSessionRecord): Uint8Array {
  return chatSSEFrame("session_update", { object: "chat_session", data: session });
}

function chatSSEFrame(event: string, payload: unknown): Uint8Array {
  return sseEncoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function ExternalSessionObserverStatus() {
  const chat = useChat();
  const approvals = useApprovals();
  const session = chat.state.activeChatSession;
  const lastMessage = session?.messages?.at(-1);
  const pending = approvals.state.pendingBySessionID.get(session?.id ?? "") ?? [];
  return (
    <>
      <output aria-label="Observed session">
        {session ? `${session.status}:${lastMessage?.content ?? ""}` : "none"}
      </output>
      <output aria-label="Observed approvals">
        {pending.map((approval) => approval.approval_id).join(",") || "none"}
      </output>
      <output aria-label="Observed error">
        {chat.state.chatErrorStatus === null
          ? "none"
          : `${chat.state.chatErrorStatus}:${chat.state.chatError}`}
      </output>
      <output aria-label="Observed session list">
        {chat.state.chatSessions.map((candidate) => candidate.id).join(",") || "none"}
      </output>
      <output aria-label="Observed deletion">
        {chat.actions.isChatSessionDeleted("chat_external") ? "deleted" : "present"}
      </output>
    </>
  );
}

function ExternalStopObserverHarness() {
  const chat = useChat();
  return (
    <>
      <button
        type="button"
        onClick={() => {
          const fence = chat.actions.beginChatStopFence({
            token: 73,
            sessionID: "chat_external",
            turnGeneration: 41,
          });
          chat.actions.acceptChatStopFence(fence);
          chat.actions.setActiveChatSessionID("chat_external");
          chat.actions.setActiveChatSession(externalSession("running", "Stopping"));
        }}
      >
        Fence and select external chat
      </button>
      <ExternalSessionObserverStatus />
    </>
  );
}

function adapter(id: string, overrides: Partial<AgentAdapterRecord> = {}): AgentAdapterRecord {
  return {
    id,
    name: id,
    kind: "acp",
    command: `${id}-acp`,
    available: true,
    status: "available",
    cost_mode: "external",
    supports_authenticate: false,
    supports_logout: false,
    ...overrides,
  };
}

function ChatOwnershipStatus() {
  const chat = useChat();
  return (
    <output aria-label="Chat ownership status">
      {chat.actions.chatOwnershipMutationBlockReason() || "clear"}
    </output>
  );
}

function ChatCancellationHarness() {
  const chat = useChat();
  const ownerRef = useRef<ChatCancellationOwner | null>(null);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          ownerRef.current = chat.actions.beginChatCancellation("chat_a");
        }}
      >
        Acquire cancellation
      </button>
      <button type="button" onClick={() => chat.actions.setChatLoading(false)}>
        Clear loading
      </button>
      <button
        type="button"
        onClick={() => {
          if (ownerRef.current) chat.actions.finishChatCancellation(ownerRef.current);
        }}
      >
        Release cancellation
      </button>
      <output aria-label="Cancellation projection">
        {chat.state.chatCancelling ? "cancelling" : "idle"}
      </output>
    </>
  );
}

function ChatStopFenceHarness() {
  const chat = useChat();
  const fenceRef = useRef<ChatStopFence | null>(null);
  const session = (status: "running" | "cancelled") => ({
    id: "chat_a",
    title: "Chat A",
    agent_id: "codex",
    status,
    workspace: "/workspace",
    messages: [
      {
        id: "assistant_1",
        role: "assistant" as const,
        content: status === "running" ? "Working" : "Stopped",
        status,
      },
    ],
  });
  return (
    <>
      <button
        type="button"
        onClick={() => {
          const fence = chat.actions.beginChatStopFence({
            token: 31,
            sessionID: "chat_a",
            turnGeneration: 41,
          });
          chat.actions.acceptChatStopFence(fence);
          fenceRef.current = fence;
        }}
      >
        Fence chat A
      </button>
      <button
        type="button"
        onClick={() => {
          chat.actions.setActiveChatSessionID("chat_a");
          chat.actions.setActiveChatSession(session("running"));
        }}
      >
        Select chat A
      </button>
      <button
        type="button"
        onClick={() => {
          const fence = fenceRef.current;
          if (fence) {
            chat.actions.chatStopFenceAllowsSnapshot(session("cancelled"), {
              kind: "turn",
              turnGeneration: 41,
            });
            chat.actions.clearChatStopFence(fence);
            fenceRef.current = null;
          }
          chat.actions.setActiveChatSessionID("");
          chat.actions.setActiveChatSession(null);
        }}
      >
        Settle Stop and clear selection
      </button>
      <output aria-label="Selected chat">{chat.state.activeChatSessionID || "none"}</output>
    </>
  );
}

describe("RootEffects", () => {
  afterEach(() => vi.unstubAllGlobals());

  function renderTeammateQueue(content: string) {
    const session: ChatSessionRecord = {
      id: "chat_review",
      title: "Review",
      agent_id: "hecate",
      workspace: "",
      status: "idle",
      teammate: { id: "sam", name: "Sam" },
      task_id: "reviewed",
      messages: [
        {
          id: "a1",
          task_id: "reviewed",
          role: "assistant",
          content: "",
          context_packet: {
            items: [
              {
                kind: "teammate_lesson",
                title: "Lesson",
                origin: "teammate",
                trust_level: "private",
                included: true,
                metadata: { status: "withheld" },
              },
            ],
          },
        },
        { id: "a2", role: "assistant", content: "", task_id: "reviewed", status: "failed" },
      ],
    };
    const state = createRuntimeConsoleFixture({
      activeChatSessionID: session.id,
      activeChatSession: session,
      queuedChatMessages: [
        {
          id: "before-review",
          session_id: session.id,
          content,
          execution_mode: "hecate_task",
          tools_enabled: true,
          provider_filter: "openai",
          model: "small",
          workspace: "",
          system_prompt: "",
          agent_id: "hecate",
          created_at: "2026-07-14T10:00:00Z",
        },
      ],
    });
    const submitAgentChat = vi.fn();
    function ChangeTask() {
      const { actions } = useChat();
      return (
        <button
          type="button"
          onClick={() => actions.setActiveChatSession({ ...session, task_id: "fresh" })}
        >
          Start fresh
        </button>
      );
    }
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider
          value={{
            dashboard: { loadDashboard: async () => undefined },
            projectsSlice: { loadProjects: async () => ({ status: "applied" }) },
            chat: { submitAgentChat },
          }}
        >
          <RootEffects />
          <ChangeTask />
        </CoordinatorOverridesProvider>,
        { state, actions: createRuntimeConsoleActions() },
      ),
    );
    return submitAgentChat;
  }

  it("never drains a private memory request from a restored teammate queue", () => {
    const submitAgentChat = renderTeammateQueue("/remember private lesson");
    fireEvent.click(screen.getByRole("button", { name: "Start fresh" }));
    expect(submitAgentChat).not.toHaveBeenCalled();
  });

  it("pauses older queued work on a private lesson Task without granting consent to the queue", () => {
    const submitAgentChat = renderTeammateQueue("Run tests");
    expect(submitAgentChat).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Start fresh" }));
    expect(submitAgentChat).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: "before-review", delivery_state: "submitting" }),
    );
    const [queued] = submitAgentChat.mock.calls[0];
    expect(queued).not.toHaveProperty("expected_recall_task_id");
    expect(queued).not.toHaveProperty("start_fresh");
    expect(queued).not.toHaveProperty("teammate_recall_token");
  });

  it.each([
    { tools: "basic", message: "", expected: "current" },
    { tools: "basic", message: "", expected: "unselected", beforeSetup: true },
    { tools: "none", message: "", expected: "unselected" },
    { tools: "basic", message: "unsent draft", expected: "unselected" },
  ])(
    "fills only an empty Hecate route with a configured default ($tools, draft '$message', $expected)",
    ({ tools, message, expected, beforeSetup }) => {
      function Route() {
        const { state } = useChat();
        return <output aria-label="Model">{state.model || "unselected"}</output>;
      }
      const state = createRuntimeConsoleFixture({
        providerFilter: beforeSetup ? "auto" : "work",
        model: "",
        message,
        models: [
          {
            id: "current",
            owned_by: "work",
            metadata: { provider: "work", default: true, capabilities: { tool_calling: tools } },
          },
        ],
        settingsConfig: {
          backend: "memory",
          events: [],
          policy_rules: [],
          providers: beforeSetup
            ? []
            : [
                {
                  id: "work",
                  name: "Work",
                  kind: "cloud",
                  protocol: "openai",
                  base_url: "",
                  credential_configured: true,
                },
              ],
        },
      });
      const actions = {
        ...createRuntimeConsoleActions(),
        loadDashboard: vi.fn(async () => undefined),
        loadProjects: vi.fn(async () => ({ status: "applied" as const })),
      };
      render(
        withRuntimeConsole(
          <CoordinatorOverridesProvider
            value={{
              dashboard: { loadDashboard: actions.loadDashboard },
              projectsSlice: { loadProjects: actions.loadProjects },
            }}
          >
            <RootEffects />
            <Route />
          </CoordinatorOverridesProvider>,
          { state, actions },
        ),
      );
      expect(screen.getByLabelText("Model")).toHaveTextContent(expected);
    },
  );

  it("keeps a retired teammate model when reopening a chat canonicalizes a unique provider alias", async () => {
    function Route() {
      const {
        state: { providerFilter, model },
        actions,
      } = useChat();
      return (
        <>
          <button
            type="button"
            onClick={() => {
              actions.setActiveChatSessionID("saved");
              actions.setActiveChatSession({
                id: "saved",
                title: "Review",
                agent_id: "hecate",
                status: "idle",
                workspace: "",
                teammate: {
                  id: "sam",
                  name: "Sam",
                  agent_preset_id: "review",
                  execution_revision: "a",
                },
                provider: "openai",
                model: "retired",
              });
              actions.setProviderFilter("openai");
              actions.setModel("retired");
            }}
          >
            Reopen
          </button>
          <output aria-label="Chat route">
            {providerFilter}:{model}
          </output>
        </>
      );
    }
    const state = createRuntimeConsoleFixture({
      providerFilter: "openai-work",
      model: "current",
      settingsConfig: {
        backend: "memory",
        events: [],
        policy_rules: [],
        providers: [
          {
            id: "openai-work",
            name: "Work",
            preset_id: "openai",
            kind: "cloud",
            protocol: "openai",
            base_url: "",
            credential_configured: true,
            default_model: "current",
          },
        ],
      },
    });
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };
    render(
      withRuntimeConsole(
        <CoordinatorOverridesProvider
          value={{
            dashboard: { loadDashboard: actions.loadDashboard },
            projectsSlice: { loadProjects: actions.loadProjects },
          }}
        >
          <RootEffects />
          <Route />
        </CoordinatorOverridesProvider>,
        { state, actions },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Chat route")).toHaveTextContent("openai-work:"),
    );
    expect(screen.getByLabelText("Chat route")).toHaveTextContent("openai-work:retired");
  });

  it("does not infer cancellation ownership from the loading projection", async () => {
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };
    const state = createRuntimeConsoleFixture({ chatLoading: true });

    render(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ChatCancellationHarness />
        </>,
        { state, actions },
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Acquire cancellation" }));
    expect(screen.getByLabelText("Cancellation projection")).toHaveTextContent("cancelling");

    fireEvent.click(screen.getByRole("button", { name: "Clear loading" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Cancellation projection")).toHaveTextContent("cancelling"),
    );

    fireEvent.click(screen.getByRole("button", { name: "Release cancellation" }));
    expect(screen.getByLabelText("Cancellation projection")).toHaveTextContent("idle");
  });

  it("scrubs an ownerless cancellation projection restored by a fixture", async () => {
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };
    const state = createRuntimeConsoleFixture({
      chatCancelling: true,
      chatCancellingSessionID: "chat_a",
      chatCancellingTurnKind: "direct_model",
    });

    render(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ChatCancellationHarness />
        </>,
        { state, actions },
      ),
    );

    await waitFor(() =>
      expect(screen.getByLabelText("Cancellation projection")).toHaveTextContent("idle"),
    );
  });

  it.each(["pending approval", "workspace setup"])(
    "follows a reopened native task from %s without replaying the turn",
    async (phase) => {
      const pending: ChatSessionRecord = {
        id: "native",
        title: "Test a change",
        agent_id: "hecate",
        workspace: "/workspace",
        task_id: "task",
        latest_run_id: "run",
        status: "awaiting_approval",
        messages: [
          {
            id: "turn",
            role: "assistant",
            content: "Waiting",
            turn_kind: "hecate_task",
            status: "awaiting_approval",
            task_id: "task",
            run_id: "run",
          },
        ],
      };
      let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
      let signal: AbortSignal | undefined;
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith("/chat/sessions/native/stream")) {
          signal = init?.signal ?? undefined;
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                stream = controller;
                controller.enqueue(
                  chatSSEFrame("snapshot", { object: "chat_session", data: pending }),
                );
                signal?.addEventListener("abort", () => controller.close(), { once: true });
              },
            }),
            { headers: { "Content-Type": "text/event-stream" } },
          );
        }
        return Response.json({ object: "chat_approvals", data: [] });
      });
      vi.stubGlobal("fetch", fetchMock);
      render(
        withRuntimeConsole(
          <>
            <RootEffects />
            <ExternalSessionObserverStatus />
          </>,
          {
            state: createRuntimeConsoleFixture({
              activeChatSessionID: pending.id,
              activeChatSession:
                phase === "workspace setup"
                  ? {
                      ...pending,
                      status: "running",
                      task_id: undefined,
                      latest_run_id: undefined,
                      messages: [
                        {
                          id: "turn",
                          role: "assistant",
                          content: "",
                          turn_kind: "hecate_task",
                          tools_enabled: true,
                          status: "running",
                        },
                      ],
                    }
                  : pending,
              chatTarget: "agent",
            }),
            actions: {
              ...createRuntimeConsoleActions(),
              loadDashboard: vi.fn(async () => undefined),
              loadProjects: vi.fn(async () => ({ status: "applied" as const })),
            },
          },
        ),
      );
      await waitFor(() => expect(stream).toBeDefined());
      const update = (status: string, content: string): ChatSessionRecord => ({
        ...pending,
        status,
        messages: pending.messages?.map((row) => ({ ...row, status, content })),
      });
      act(() => {
        stream?.enqueue(chatSessionSSEFrame(update("running", "Continuing")));
      });
      await waitFor(() =>
        expect(screen.getByLabelText("Observed session")).toHaveTextContent("running:Continuing"),
      );
      act(() => {
        stream?.enqueue(
          chatSSEFrame("done", { object: "chat_session", data: update("completed", "Finished") }),
        );
      });
      await waitFor(() =>
        expect(screen.getByLabelText("Observed session")).toHaveTextContent("completed:Finished"),
      );
      await waitFor(() => expect(signal?.aborted).toBe(true));
      expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/stream"))).toHaveLength(
        1,
      );
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    },
  );

  it.each(["local submit", "direct model", "past task", "user message alone"])(
    "does not observe a %s as a reopened native task",
    async (kind) => {
      const submitting = kind === "local submit";
      const fetchMock = vi.fn(async () => Response.json({ object: "chat_approvals", data: [] }));
      vi.stubGlobal("fetch", fetchMock);
      const actions = {
        ...createRuntimeConsoleActions(),
        loadDashboard: vi.fn(async () => undefined),
        loadProjects: vi.fn(async () => ({ status: "applied" as const })),
      };
      render(
        withRuntimeConsole(<RootEffects />, {
          state: createRuntimeConsoleFixture({
            activeChatSessionID: "native",
            activeChatSession: {
              id: "native",
              title: "Example",
              workspace: "/workspace",
              agent_id: "hecate",
              status: kind === "past task" ? "completed" : "running",
              task_id: kind === "user message alone" ? undefined : "task",
              latest_run_id: kind === "user message alone" ? undefined : "run",
              messages: [
                {
                  id: "a",
                  role: kind === "user message alone" ? "user" : "assistant",
                  tools_enabled: true,
                  content: "",
                  turn_kind: kind === "direct model" ? "direct_model" : "hecate_task",
                  status: "running",
                },
              ],
            },
            chatTarget: "agent",
            chatTurnActive: submitting,
            chatTurnSessionID: submitting ? "native" : "",
            chatTurnKind: submitting ? "hecate_task" : "",
          }),
          actions,
        }),
      );
      await waitFor(() => expect(actions.loadDashboard).toHaveBeenCalled());
      expect(fetchMock).not.toHaveBeenCalledWith(
        expect.stringContaining("/stream"),
        expect.anything(),
      );
    },
  );

  it("follows a selected busy external session through snapshots and approval events", async () => {
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    let streamSignal: AbortSignal | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/hecate/v1/chat/sessions/chat_external/stream")) {
        streamSignal = init?.signal ?? null;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
              streamSignal?.addEventListener(
                "abort",
                () => controller.error(new DOMException("Aborted", "AbortError")),
                { once: true },
              );
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.includes("/hecate/v1/chat/sessions/chat_external/approvals")) {
        return new Response(JSON.stringify({ object: "chat_approvals", data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };

    render(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ExternalSessionObserverStatus />
        </>,
        {
          state: createRuntimeConsoleFixture({
            activeChatSessionID: "chat_external",
            activeChatSession: externalSession("running", "Hydrated"),
            chatTarget: "external_agent",
          }),
          actions,
        },
      ),
    );

    await waitFor(() => expect(streamController).not.toBeNull());
    act(() => {
      streamController?.enqueue(chatSessionSSEFrame(externalSession("running", "Streaming")));
      streamController?.enqueue(
        chatSSEFrame("approval.requested", {
          approval_id: "approval_1",
          session_id: "chat_external",
          adapter_id: "claude_code",
          tool_kind: "shell",
          tool_name: "run",
          created_at: "2026-07-23T10:00:00Z",
          expires_at: "2026-07-23T10:05:00Z",
        }),
      );
    });

    await waitFor(() =>
      expect(screen.getByLabelText("Observed session")).toHaveTextContent("running:Streaming"),
    );
    expect(screen.getByLabelText("Observed approvals")).toHaveTextContent("approval_1");

    act(() => {
      streamController?.enqueue(
        chatSSEFrame("approval.resolved", {
          approval_id: "approval_1",
          session_id: "chat_external",
          status: "resolved",
          path: "operator",
        }),
      );
      streamController?.enqueue(chatSessionSSEFrame(externalSession("completed", "Done")));
    });

    await waitFor(() =>
      expect(screen.getByLabelText("Observed session")).toHaveTextContent("completed:Done"),
    );
    expect(screen.getByLabelText("Observed approvals")).toHaveTextContent("none");
    await waitFor(() => expect(streamSignal?.aborted).toBe(true));
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/cancel"))).toBe(false);
  });

  it.each(["foreground", "background"])("clears %s approvals on settlement", async (owner) => {
    const initial = externalSession(owner === "foreground" ? "running" : "completed", "Hydrated");
    if (owner === "background") {
      initial.messages = [
        {
          id: "assistant_1",
          role: "assistant",
          content: "Hydrated",
          status: "completed",
          activities: [
            { id: "tool:t", type: "tool_call", title: "Check", status: "paused", live: true },
          ],
        },
      ];
    }
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    let streamSignal: AbortSignal | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/hecate/v1/chat/sessions/chat_external/stream")) {
        streamSignal = init?.signal ?? null;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
              streamSignal?.addEventListener(
                "abort",
                () => controller.error(new DOMException("Aborted", "AbortError")),
                { once: true },
              );
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.includes("/hecate/v1/chat/sessions/chat_external/approvals")) {
        return new Response(JSON.stringify({ object: "chat_approvals", data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };

    render(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ExternalSessionObserverStatus />
        </>,
        {
          state: createRuntimeConsoleFixture({
            activeChatSessionID: "chat_external",
            activeChatSession: initial,
            chatTarget: "external_agent",
          }),
          actions,
        },
      ),
    );

    await waitFor(() => expect(streamController).not.toBeNull());
    act(() => {
      streamController?.enqueue(
        chatSSEFrame("approval.requested", {
          approval_id: "approval_without_resolved",
          session_id: "chat_external",
          adapter_id: "claude_code",
          tool_kind: "shell",
          tool_name: "run",
          created_at: "2026-07-23T10:00:00Z",
          expires_at: "2026-07-23T10:05:00Z",
        }),
      );
    });
    await waitFor(() =>
      expect(screen.getByLabelText("Observed approvals")).toHaveTextContent(
        "approval_without_resolved",
      ),
    );

    act(() => {
      streamController?.enqueue(
        chatSessionSSEFrame({
          ...initial,
          messages: initial.messages?.map((m) => ({ ...m, content: "Still running" })),
        }),
      );
    });
    await waitFor(() =>
      expect(screen.getByLabelText("Observed session")).toHaveTextContent(
        `${initial.status}:Still running`,
      ),
    );
    await waitFor(() => expect(streamSignal?.aborted).toBe(false));
    expect(screen.getByLabelText("Observed approvals")).toHaveTextContent(
      "approval_without_resolved",
    );
    act(() => {
      streamController?.enqueue(chatSessionSSEFrame(externalSession("completed", "Done")));
    });

    await waitFor(() =>
      expect(screen.getByLabelText("Observed session")).toHaveTextContent("completed:Done"),
    );
    expect(screen.getByLabelText("Observed approvals")).toHaveTextContent("none");
    await waitFor(() => expect(streamSignal?.aborted).toBe(true));
  });

  it("does not open a second external-session stream while the local submit owns it", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/approvals")) {
        return new Response(JSON.stringify({ object: "chat_approvals", data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };

    render(
      withRuntimeConsole(<RootEffects />, {
        state: createRuntimeConsoleFixture({
          activeChatSessionID: "chat_external",
          activeChatSession: externalSession("running", "Submitting"),
          chatTarget: "external_agent",
          chatTurnActive: true,
          chatTurnSessionID: "chat_external",
          chatTurnKind: "external_agent",
        }),
        actions,
      }),
    );

    await waitFor(() => expect(actions.loadDashboard).toHaveBeenCalled());
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/chat_external/stream")),
    ).toHaveLength(0);
  });

  it("follows an External Agent admission gap after the durable user row appears", async () => {
    let streamRequests = 0;
    const pendingSession: ChatSessionRecord = {
      id: "chat_external",
      title: "External chat",
      agent_id: "claude_code",
      status: "idle",
      workspace: "/workspace",
      messages: [
        {
          id: "user_1",
          role: "user",
          content: "Continue after reload",
          status: "completed",
        },
      ],
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/hecate/v1/chat/sessions/chat_external/stream")) {
        streamRequests += 1;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              if (streamRequests === 1) {
                controller.enqueue(chatSessionSSEFrame(pendingSession));
                controller.enqueue(
                  chatSSEFrame("approval.requested", {
                    approval_id: "approval_during_admission",
                    session_id: "chat_external",
                    adapter_id: "claude_code",
                    tool_kind: "shell",
                    tool_name: "run",
                    created_at: "2026-07-23T10:00:00Z",
                    expires_at: "2026-07-23T10:05:00Z",
                  }),
                );
              } else {
                controller.enqueue(chatSessionSSEFrame(externalSession("completed", "Recovered")));
              }
              controller.close();
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.includes("/hecate/v1/chat/sessions/chat_external/approvals")) {
        return new Response(JSON.stringify({ object: "chat_approvals", data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };

    render(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ExternalSessionObserverStatus />
        </>,
        {
          state: createRuntimeConsoleFixture({
            activeChatSessionID: "chat_external",
            activeChatSession: pendingSession,
            chatSessions: [{ ...pendingSession, message_count: 1 }],
            chatTarget: "external_agent",
          }),
          actions,
        },
      ),
    );

    await waitFor(() =>
      expect(screen.getByLabelText("Observed session")).toHaveTextContent("completed:Recovered"),
    );
    expect(screen.getByLabelText("Observed approvals")).toHaveTextContent("none");
    expect(streamRequests).toBe(2);
  });

  it("stops observing an orphaned External Agent admission gap", async () => {
    let streamRequests = 0;
    const pendingSession: ChatSessionRecord = {
      id: "chat_external",
      title: "External chat",
      agent_id: "claude_code",
      status: "idle",
      workspace: "/workspace",
      messages: [
        {
          id: "user_orphaned",
          role: "user",
          content: "Persisted without a live turn",
          status: "completed",
        },
      ],
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/hecate/v1/chat/sessions/chat_external/stream")) {
        streamRequests += 1;
        return new Response(
          JSON.stringify({
            error: {
              type: "chat.session_not_running",
              message: "external agent turn is no longer active",
              user_message: "This external-agent turn did not finish starting.",
            },
          }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/hecate/v1/chat/sessions/chat_external/approvals")) {
        return new Response(JSON.stringify({ object: "chat_approvals", data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };

    render(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ExternalSessionObserverStatus />
        </>,
        {
          state: createRuntimeConsoleFixture({
            activeChatSessionID: "chat_external",
            activeChatSession: pendingSession,
            chatSessions: [{ ...pendingSession, message_count: 1 }],
            chatTarget: "external_agent",
          }),
          actions,
        },
      ),
    );

    await waitFor(() =>
      expect(screen.getByLabelText("Observed error")).toHaveTextContent(
        "409:This external-agent turn did not finish starting.",
      ),
    );
    await new Promise((resolve) => window.setTimeout(resolve, 350));
    expect(streamRequests).toBe(1);
  });

  it("reattaches a background goal after hydration and follows it across completed tasks without relaunching", async () => {
    const owner = {
      id: "member",
      name: "Athena",
      project_id: "project",
      membership_revision: "rev",
    };
    function session(steps: number): ChatSessionRecord {
      return {
        id: "chat_goal",
        title: "Goal",
        workspace: "/workspace",
        agent_id: "hecate",
        teammate: owner,
        project_id: owner.project_id,
        status: steps ? "completed" : "running",
        goal: {
          id: "goal",
          turn_id: "goal",
          objective: "Verify",
          teammate: owner,
          status: steps === 2 ? "review" : "running",
          steps,
        },
        messages: [
          { id: "response", role: "assistant", content: "Step " + steps, status: "completed" },
        ],
      };
    }
    let streams = 0;
    const sends: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === "POST") sends.push(url);
        if (url.endsWith("/hecate/v1/chat/sessions/chat_goal/stream")) {
          streams++;
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(chatSessionSSEFrame(session(streams)));
                controller.close();
              },
            }),
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          );
        }
        if (url.includes("/chat_goal/approvals"))
          return Response.json({ object: "chat_approvals", data: [] });
        return new Response(null, { status: 404 });
      }),
    );
    render(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ExternalSessionObserverStatus />
        </>,
        {
          state: createRuntimeConsoleFixture({
            activeChatSessionID: "chat_goal",
            activeChatSession: session(0),
            chatTarget: "agent",
          }),
          actions: {
            ...createRuntimeConsoleActions(),
            loadDashboard: vi.fn(async () => undefined),
            loadProjects: vi.fn(async () => ({ status: "applied" as const })),
          },
        },
      ),
    );
    await waitFor(
      () => expect(screen.getByLabelText("Observed session")).toHaveTextContent("completed:Step 2"),
      { timeout: 1800 },
    );
    expect(streams).toBe(2);
    expect(sends).toHaveLength(0);
  });

  it("reconnects with bounded backoff when a busy external-session stream closes", async () => {
    let streamRequests = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/hecate/v1/chat/sessions/chat_external/stream")) {
        streamRequests += 1;
        const session =
          streamRequests === 1
            ? externalSession("running", "Still working")
            : externalSession("completed", "Recovered");
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(chatSessionSSEFrame(session));
              controller.close();
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.includes("/hecate/v1/chat/sessions/chat_external/approvals")) {
        return new Response(JSON.stringify({ object: "chat_approvals", data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };

    render(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ExternalSessionObserverStatus />
        </>,
        {
          state: createRuntimeConsoleFixture({
            activeChatSessionID: "chat_external",
            activeChatSession: externalSession("running", "Hydrated"),
            chatTarget: "external_agent",
          }),
          actions,
        },
      ),
    );

    await waitFor(
      () =>
        expect(screen.getByLabelText("Observed session")).toHaveTextContent("completed:Recovered"),
      { timeout: 1_500 },
    );
    expect(streamRequests).toBe(2);
  });

  it("retries a transient External Agent stream server failure", async () => {
    let streamRequests = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/hecate/v1/chat/sessions/chat_external/stream")) {
        streamRequests += 1;
        if (streamRequests === 1) {
          return new Response(
            JSON.stringify({
              error: { type: "gateway_error", message: "temporary stream failure" },
            }),
            { status: 503, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(chatSessionSSEFrame(externalSession("completed", "Recovered")));
              controller.close();
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.includes("/hecate/v1/chat/sessions/chat_external/approvals")) {
        return new Response(JSON.stringify({ object: "chat_approvals", data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };

    render(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ExternalSessionObserverStatus />
        </>,
        {
          state: createRuntimeConsoleFixture({
            activeChatSessionID: "chat_external",
            activeChatSession: externalSession("running", "Hydrated"),
            chatTarget: "external_agent",
          }),
          actions,
        },
      ),
    );

    await waitFor(
      () =>
        expect(screen.getByLabelText("Observed session")).toHaveTextContent("completed:Recovered"),
      { timeout: 1_500 },
    );
    expect(streamRequests).toBe(2);
    expect(screen.getByLabelText("Observed error")).toHaveTextContent("none");
  });

  it.each([
    { status: 401, code: "unauthorized" },
    { status: 403, code: "forbidden" },
    { status: 410, code: "chat.adapter_not_found" },
  ])("handles terminal stream status $status without retrying", async ({ status, code }) => {
    let streamRequests = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/hecate/v1/chat/sessions/chat_external/stream")) {
        streamRequests += 1;
        return new Response(
          JSON.stringify({
            error: {
              type: code,
              message: `stream rejected with ${status}`,
              operator_action: "Reconnect to the runtime.",
            },
          }),
          { status, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/hecate/v1/chat/sessions/chat_external/approvals")) {
        return new Response(JSON.stringify({ object: "chat_approvals", data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };

    render(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ExternalSessionObserverStatus />
        </>,
        {
          state: createRuntimeConsoleFixture({
            activeChatSessionID: "chat_external",
            activeChatSession: externalSession("running", "Hydrated"),
            chatTarget: "external_agent",
          }),
          actions,
        },
      ),
    );

    // Refresh only when the runtime stopped listing an existing owner.
    const expectedLoads = status === 410 ? 2 : 1;
    const expectedError = status === 410 ? "none" : `${status}:stream rejected with ${status}`;
    await waitFor(() => expect(actions.loadDashboard).toHaveBeenCalledTimes(expectedLoads));
    await waitFor(() =>
      expect(screen.getByLabelText("Observed error")).toHaveTextContent(expectedError),
    );
    await new Promise((resolve) => window.setTimeout(resolve, 350));
    expect(streamRequests).toBe(1);
  });

  it("keeps a reopened native task and its queue when a proxy returns a stream 404", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).endsWith("/stream")
          ? new Response("No proxy route", { status: 404 })
          : Response.json({ object: "chat_approvals", data: [] }),
      ),
    );
    const session = {
      ...externalSession("running", "Hydrated"),
      agent_id: "hecate",
      task_id: "task",
      latest_run_id: "run",
    };
    render(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ExternalSessionObserverStatus />
        </>,
        {
          state: createRuntimeConsoleFixture({
            activeChatSessionID: session.id,
            activeChatSession: session,
            chatSessions: [{ ...session, message_count: 1 }],
            chatTarget: "agent",
          }),
          actions: {
            ...createRuntimeConsoleActions(),
            loadDashboard: vi.fn(async () => undefined),
            loadProjects: vi.fn(async () => ({ status: "applied" as const })),
          },
        },
      ),
    );
    await waitFor(() => expect(screen.getByLabelText("Observed error")).toHaveTextContent("404"));
    expect(screen.getByLabelText("Observed session")).toHaveTextContent("running:Hydrated");
    expect(screen.getByLabelText("Observed session list")).toHaveTextContent(session.id);
    expect(screen.getByLabelText("Observed deletion")).toHaveTextContent("present");
  });

  it("fences a selected External Agent chat when its observer receives 404", async () => {
    let streamRequests = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/hecate/v1/chat/sessions/chat_external/stream")) {
        streamRequests += 1;
        return new Response(
          JSON.stringify({
            error: {
              type: "not_found",
              message: "chat session not found",
            },
          }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/hecate/v1/chat/sessions/chat_external/approvals")) {
        return new Response(JSON.stringify({ object: "chat_approvals", data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };
    const session = externalSession("running", "Hydrated");

    render(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ExternalSessionObserverStatus />
        </>,
        {
          state: createRuntimeConsoleFixture({
            activeChatSessionID: "chat_external",
            activeChatSession: session,
            chatSessions: [{ ...session, message_count: 1 }],
            chatTarget: "external_agent",
          }),
          actions,
        },
      ),
    );

    await waitFor(() =>
      expect(screen.getByLabelText("Observed session")).toHaveTextContent("none"),
    );
    expect(screen.getByLabelText("Observed session list")).toHaveTextContent("none");
    expect(screen.getByLabelText("Observed deletion")).toHaveTextContent("deleted");
    expect(screen.getByLabelText("Observed error")).toHaveTextContent("none");
    await new Promise((resolve) => window.setTimeout(resolve, 350));
    expect(streamRequests).toBe(1);
  });

  it.each(["switch", "unmount"] as const)(
    "aborts the external-session observer on %s without cancelling server work",
    async (exitKind) => {
      let streamSignal: AbortSignal | null = null;
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/hecate/v1/chat/sessions/chat_external/stream")) {
          streamSignal = init?.signal ?? null;
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(chatSessionSSEFrame(externalSession("running", "Working")));
                streamSignal?.addEventListener(
                  "abort",
                  () => controller.error(new DOMException("Aborted", "AbortError")),
                  { once: true },
                );
              },
            }),
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          );
        }
        if (url.includes("/approvals")) {
          return new Response(JSON.stringify({ object: "chat_approvals", data: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(null, { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);
      const actions = {
        ...createRuntimeConsoleActions(),
        loadDashboard: vi.fn(async () => undefined),
        loadProjects: vi.fn(async () => ({ status: "applied" as const })),
      };
      const activeState = createRuntimeConsoleFixture({
        activeChatSessionID: "chat_external",
        activeChatSession: externalSession("running", "Hydrated"),
        chatTarget: "external_agent",
      });
      const rendered = render(withRuntimeConsole(<RootEffects />, { state: activeState, actions }));

      await waitFor(() => expect(streamSignal).not.toBeNull());
      if (exitKind === "switch") {
        rendered.rerender(
          withRuntimeConsole(<RootEffects />, {
            state: createRuntimeConsoleFixture(),
            actions,
          }),
        );
      } else {
        rendered.unmount();
      }

      await waitFor(() => expect(streamSignal?.aborted).toBe(true));
      expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith("/cancel"))).toBe(false);
    },
  );

  it("keeps an accepted Stop fence authoritative while the passive stream settles", async () => {
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/hecate/v1/chat/sessions/chat_external/stream")) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
              init?.signal?.addEventListener(
                "abort",
                () => controller.error(new DOMException("Aborted", "AbortError")),
                { once: true },
              );
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.includes("/hecate/v1/chat/sessions/chat_external/approvals")) {
        return new Response(JSON.stringify({ object: "chat_approvals", data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };

    render(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ExternalStopObserverHarness />
        </>,
        { state: createRuntimeConsoleFixture(), actions },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Fence and select external chat" }));
    await waitFor(() => expect(streamController).not.toBeNull());

    act(() => {
      streamController?.enqueue(chatSessionSSEFrame(externalSession("running", "Stale")));
      streamController?.enqueue(
        chatSSEFrame("approval.requested", {
          approval_id: "approval_stale",
          session_id: "chat_external",
          adapter_id: "claude_code",
          tool_kind: "shell",
          created_at: "2026-07-23T10:00:00Z",
          expires_at: "2026-07-23T10:05:00Z",
        }),
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByLabelText("Observed session")).toHaveTextContent("running:Stopping");
    expect(screen.getByLabelText("Observed approvals")).toHaveTextContent("none");

    act(() => {
      streamController?.enqueue(chatSessionSSEFrame(externalSession("cancelled", "Stopped")));
    });
    await waitFor(() =>
      expect(screen.getByLabelText("Observed session")).toHaveTextContent("cancelled:Stopped"),
    );
  });

  it("does not restore pending approvals while a shared accepted Stop fence owns the session", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/hecate/v1/chat/sessions/chat_a/approvals")) {
        return new Response(JSON.stringify({ object: "chat_approvals", data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };

    render(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ChatStopFenceHarness />
        </>,
        { state: createRuntimeConsoleFixture(), actions },
      ),
    );

    await waitFor(() => expect(actions.loadDashboard).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Fence chat A" }));
    fireEvent.click(screen.getByRole("button", { name: "Select chat A" }));
    await waitFor(() => expect(screen.getByLabelText("Selected chat")).toHaveTextContent("chat_a"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).includes("/hecate/v1/chat/sessions/chat_a/approvals"),
      ),
    ).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Settle Stop and clear selection" }));
    await waitFor(() => expect(screen.getByLabelText("Selected chat")).toHaveTextContent("none"));
    fireEvent.click(screen.getByRole("button", { name: "Select chat A" }));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([input]) =>
          String(input).includes("/hecate/v1/chat/sessions/chat_a/approvals"),
        ),
      ).toHaveLength(1),
    );
  });

  it("does not actively probe agent adapters during quiet startup", async () => {
    const probeAgentAdapter = vi.fn(async () => null);
    const state = createRuntimeConsoleFixture({
      agentAdapters: [
        adapter("codex"),
        adapter("claude_code"),
        adapter("grok_build"),
        adapter("gemini_cli"),
      ],
    });
    const actions = {
      ...createRuntimeConsoleActions(),
      probeAgentAdapter,
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };

    render(withRuntimeConsole(<RootEffects />, { state, actions }));

    await waitFor(() => expect(actions.loadDashboard).toHaveBeenCalled());
    expect(probeAgentAdapter).not.toHaveBeenCalled();
  });

  it("keeps passive adapter arrivals from starting ACP sessions", async () => {
    const probeAgentAdapter = vi.fn(async () => null);
    const actions = {
      ...createRuntimeConsoleActions(),
      probeAgentAdapter,
      loadDashboard: vi.fn(async () => undefined),
      loadProjects: vi.fn(async () => ({ status: "applied" as const })),
    };
    const initial = createRuntimeConsoleFixture({ agentAdapters: [] });
    const { rerender } = render(withRuntimeConsole(<RootEffects />, { state: initial, actions }));

    const next = createRuntimeConsoleFixture({
      agentAdapters: [adapter("gemini_cli"), adapter("grok_build")],
    });
    rerender(withRuntimeConsole(<RootEffects />, { state: next, actions }));

    await waitFor(() => expect(actions.loadDashboard).toHaveBeenCalled());
    expect(probeAgentAdapter).not.toHaveBeenCalled();
  });

  it("retries mount catalog hydration after image ownership clears", async () => {
    let firstOptions: ProjectCatalogLoadOptions | undefined;
    let resolveFirstLoad!: (result: ProjectCatalogLoadResult) => void;
    const firstLoad = new Promise<ProjectCatalogLoadResult>((resolve) => {
      resolveFirstLoad = resolve;
    });
    let attempt = 0;
    const loadProjects = vi.fn((options?: ProjectCatalogLoadOptions) => {
      attempt += 1;
      if (attempt === 1) {
        firstOptions = options;
        return firstLoad;
      }
      return Promise.resolve<ProjectCatalogLoadResult>({ status: "applied" });
    });
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects,
    };
    const initialState = createRuntimeConsoleFixture();
    const rendered = render(withRuntimeConsole(<RootEffects />, { state: initialState, actions }));

    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(1));
    const blockedState = {
      ...initialState,
      pendingChatAttachments: [
        {
          id: "mount-catalog-image",
          file: new File(["image"], "mount.png", { type: "image/png" }),
        },
      ],
    };
    rendered.rerender(withRuntimeConsole(<RootEffects />, { state: blockedState, actions }));
    await waitFor(() => expect(firstOptions?.shouldApply?.()).toBe(false));

    await act(async () => {
      resolveFirstLoad({ status: "superseded" });
      await firstLoad;
    });
    expect(loadProjects).toHaveBeenCalledTimes(1);

    rendered.rerender(
      withRuntimeConsole(<RootEffects />, {
        state: { ...blockedState, pendingChatAttachments: [] },
        actions,
      }),
    );
    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(2));
    const retryOptions = loadProjects.mock.calls[1]?.[0];
    expect(retryOptions?.shouldApply?.()).toBe(true);
  });

  it("retries when image ownership clears after apply denial but before continuation", async () => {
    let firstOptions: ProjectCatalogLoadOptions | undefined;
    let resolveFirstLoad!: (result: ProjectCatalogLoadResult) => void;
    const firstLoad = new Promise<ProjectCatalogLoadResult>((resolve) => {
      resolveFirstLoad = resolve;
    });
    let attempt = 0;
    const loadProjects = vi.fn((options?: ProjectCatalogLoadOptions) => {
      attempt += 1;
      if (attempt <= 2) {
        firstOptions = options;
        return firstLoad;
      }
      return Promise.resolve<ProjectCatalogLoadResult>({ status: "applied" });
    });
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects,
    };
    const blockedState = createRuntimeConsoleFixture({
      pendingChatAttachments: [
        {
          id: "mount-catalog-image",
          file: new File(["image"], "mount.png", { type: "image/png" }),
        },
      ],
    });
    const rendered = render(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ChatOwnershipStatus />
        </>,
        { state: blockedState, actions },
      ),
    );

    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(1));
    expect(firstOptions?.shouldApply?.()).toBe(false);
    rendered.rerender(
      withRuntimeConsole(
        <>
          <RootEffects />
          <ChatOwnershipStatus />
        </>,
        { state: { ...blockedState, pendingChatAttachments: [] }, actions },
      ),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Chat ownership status")).toHaveTextContent("clear"),
    );
    expect(loadProjects).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveFirstLoad({ status: "superseded" });
      await firstLoad;
    });
    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(3));
  });

  it("coalesces an ownership-clear wakeup received during recovery into one fresh read", async () => {
    let resolveRecovery!: (result: ProjectCatalogLoadResult) => void;
    const pendingRecovery = new Promise<ProjectCatalogLoadResult>((resolve) => {
      resolveRecovery = resolve;
    });
    let attempt = 0;
    const loadProjects = vi.fn(() => {
      attempt += 1;
      if (attempt === 2) return pendingRecovery;
      return Promise.resolve<ProjectCatalogLoadResult>({ status: "applied" });
    });
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects,
    };
    const clearState = createRuntimeConsoleFixture();
    const blockedState = createRuntimeConsoleFixture({
      pendingChatAttachments: [
        {
          id: "recovery-wakeup-image",
          file: new File(["image"], "recovery.png", { type: "image/png" }),
        },
      ],
    });
    const rendered = render(withRuntimeConsole(<RootEffects />, { state: clearState, actions }));

    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(1));
    rendered.rerender(withRuntimeConsole(<RootEffects />, { state: blockedState, actions }));
    rendered.rerender(withRuntimeConsole(<RootEffects />, { state: clearState, actions }));
    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(2));

    rendered.rerender(withRuntimeConsole(<RootEffects />, { state: blockedState, actions }));
    rendered.rerender(withRuntimeConsole(<RootEffects />, { state: clearState, actions }));
    expect(loadProjects).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveRecovery({ status: "applied" });
      await pendingRecovery;
    });
    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(3));
  });

  it("bounds ownership recovery when apply authority remains superseded", async () => {
    let attempt = 0;
    const loadProjects = vi.fn(async (): Promise<ProjectCatalogLoadResult> => {
      attempt += 1;
      return attempt === 1 ? { status: "applied" } : { status: "superseded" };
    });
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects,
    };
    const clearState = createRuntimeConsoleFixture();
    const blockedState = createRuntimeConsoleFixture({
      pendingChatAttachments: [
        {
          id: "bounded-recovery-image",
          file: new File(["image"], "bounded.png", { type: "image/png" }),
        },
      ],
    });
    const rendered = render(withRuntimeConsole(<RootEffects />, { state: clearState, actions }));

    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(1));
    rendered.rerender(withRuntimeConsole(<RootEffects />, { state: blockedState, actions }));
    rendered.rerender(withRuntimeConsole(<RootEffects />, { state: clearState, actions }));

    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(3));
    await act(async () => {
      await Promise.resolve();
    });
    expect(loadProjects).toHaveBeenCalledTimes(3);
  });

  it("drains a newer ownership-clear wakeup after the bounded retry is superseded", async () => {
    let resolveFirstRecovery!: (result: ProjectCatalogLoadResult) => void;
    let resolveBoundedRetry!: (result: ProjectCatalogLoadResult) => void;
    const firstRecovery = new Promise<ProjectCatalogLoadResult>((resolve) => {
      resolveFirstRecovery = resolve;
    });
    const boundedRetry = new Promise<ProjectCatalogLoadResult>((resolve) => {
      resolveBoundedRetry = resolve;
    });
    let attempt = 0;
    const loadProjects = vi.fn(() => {
      attempt += 1;
      if (attempt === 2) return firstRecovery;
      if (attempt === 3) return boundedRetry;
      return Promise.resolve<ProjectCatalogLoadResult>({ status: "applied" });
    });
    const actions = {
      ...createRuntimeConsoleActions(),
      loadDashboard: vi.fn(async () => undefined),
      loadProjects,
    };
    const clearState = createRuntimeConsoleFixture();
    const blockedState = createRuntimeConsoleFixture({
      pendingChatAttachments: [
        {
          id: "bounded-wakeup-image",
          file: new File(["image"], "bounded-wakeup.png", { type: "image/png" }),
        },
      ],
    });
    const rendered = render(withRuntimeConsole(<RootEffects />, { state: clearState, actions }));

    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(1));
    rendered.rerender(withRuntimeConsole(<RootEffects />, { state: blockedState, actions }));
    rendered.rerender(withRuntimeConsole(<RootEffects />, { state: clearState, actions }));
    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveFirstRecovery({ status: "superseded" });
      await firstRecovery;
    });
    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(3));

    rendered.rerender(withRuntimeConsole(<RootEffects />, { state: blockedState, actions }));
    rendered.rerender(withRuntimeConsole(<RootEffects />, { state: clearState, actions }));
    expect(loadProjects).toHaveBeenCalledTimes(3);

    await act(async () => {
      resolveBoundedRetry({ status: "superseded" });
      await boundedRetry;
    });
    await waitFor(() => expect(loadProjects).toHaveBeenCalledTimes(4));
  });
});
