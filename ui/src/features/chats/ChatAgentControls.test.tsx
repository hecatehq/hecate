import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { AgentAdapterRecord } from "../../types/agent-adapter";

import {
  ExternalAgentConfigControls,
  NewChatAgentButton,
  chatAgentOption,
  chatAgentOptionStatus,
} from "./ChatAgentControls";

function makeAdapter(overrides: Partial<AgentAdapterRecord> = {}): AgentAdapterRecord {
  return {
    id: "codex",
    name: "Codex",
    kind: "codex",
    command: "codex-acp-adapter",
    available: true,
    status: "available",
    auth_status: "ok",
    supports_authenticate: false,
    supports_logout: false,
    executable_trust: {
      schema_version: "hecate.external-agent-executable.v1",
      state: "approved",
      reason: "operator_approved",
    },
    ...overrides,
  };
}

describe("NewChatAgentButton", () => {
  it.each([
    ["approved", "operator_approved", "available", null, [["codex"]]],
    ["unapproved", "approval_required", "approve", "true", []],
  ] as const)(
    "respects %s app identity when selecting an agent from the keyboard",
    async (state, reason, status, disabled, changes) => {
      const onChange = vi.fn();
      const onCreate = vi.fn();
      const adapter = makeAdapter({
        auth_status: "unknown",
        executable_trust: {
          schema_version: "hecate.external-agent-executable.v1",
          state,
          reason,
        },
      });
      render(
        <NewChatAgentButton
          value="hecate"
          adapters={[adapter]}
          healthByID={new Map()}
          disableUnavailable
          onChange={onChange}
          onCreate={onCreate}
        />,
      );

      const user = userEvent.setup();
      screen.getByRole("button", { name: /^Choose agent for new / }).focus();
      await user.keyboard("{Enter}");
      await waitFor(() => expect(screen.getByRole("option", { selected: true })).toHaveFocus());
      await user.keyboard("{ArrowDown}");
      const option = screen.getByRole("option", { name: /^Codex/ });
      expect(option).toHaveFocus();
      expect(option).toHaveTextContent(status);
      expect(option.getAttribute("aria-disabled")).toBe(disabled);
      await user.keyboard("{Enter}");
      expect(onChange.mock.calls).toEqual(changes);
      expect(onCreate).not.toHaveBeenCalled();
    },
  );

  it("keeps unverified auth selectable without labeling it as auth required", () => {
    const status = chatAgentOptionStatus(
      "claude_code",
      makeAdapter({
        id: "claude_code",
        name: "Claude Code",
        auth_status: "unknown",
        auth_error: "Claude Code config is present on disk.",
      }),
      undefined,
    );

    expect(status.label).toBe("available");
    expect(status.ready).toBe(true);
    expect(status.title).toContain("config is present");
    expect(status.title).toContain("New chat re-resolves the executable");
    expect(status.title).toContain(
      "first message verifies any deferred prompt-serving vendor invocation",
    );
  });

  it("labels a missing remote credential as auth instead of local setup", () => {
    const status = chatAgentOptionStatus(
      "codex",
      makeAdapter({
        available: false,
        status: "missing",
        auth_status: "unauthenticated",
        auth_error: "Codex requires one remote-safe credential.",
        remote_credential_hint:
          "Codex requires one remote-safe credential environment variable: OPENAI_API_KEY, CODEX_API_KEY",
        remote_credential_ok: false,
      }),
      undefined,
    );

    expect(status.label).toBe("auth");
    expect(status.ready).toBe(false);
    expect(status.title).toContain("required remote credential for Codex");
    expect(status.title).toContain("OPENAI_API_KEY");
    expect(status.title).not.toContain("Install Codex");
  });

  it("keeps a personal remote local-login catalog row selectable until it is tested", () => {
    const status = chatAgentOptionStatus(
      "codex",
      makeAdapter({
        auth_status: "unknown",
        remote_credential_mode: "local_login",
        remote_credential_ok: true,
      }),
      undefined,
    );

    expect(status.label).toBe("available");
    expect(status.ready).toBe(true);
    expect(status.title).toContain("New chat re-resolves the executable");
    expect(status.title).toContain(
      "first message verifies any deferred prompt-serving vendor invocation",
    );
  });

  it("labels passive discovery available and explains launch-time ACP verification", () => {
    const discovered = chatAgentOptionStatus(
      "cursor_agent",
      makeAdapter({
        id: "cursor_agent",
        name: "Cursor Agent",
        command: "cursor-agent",
        path: "/Users/test/.local/bin/cursor-agent",
      }),
      undefined,
    );
    expect(discovered.label).toBe("available");
    expect(discovered.title).toContain("Cursor Agent is available");
    expect(discovered.title).toContain("New chat re-resolves the executable");
    expect(discovered.title).toContain(
      "first message verifies any deferred prompt-serving vendor invocation",
    );
    expect(discovered.title).toContain("/Users/test/.local/bin/cursor-agent");

    const probed = chatAgentOptionStatus(
      "cursor_agent",
      makeAdapter({ id: "cursor_agent", name: "Cursor Agent" }),
      {
        adapter_id: "cursor_agent",
        status: "ready",
        stage: "ready",
        path: "/Users/test/.local/bin/cursor-agent",
        duration_ms: 80,
      },
    );
    expect(probed.label).toBe("checked");
    expect(probed.title).toContain("last Cursor Agent check completed ACP startup");
    expect(probed.title).toContain("without sending a prompt");
    expect(probed.title).toContain("/Users/test/.local/bin/cursor-agent");
    expect(probed.title).toContain(
      "first message checks any deferred prompt-serving vendor invocation",
    );
  });

  it("does not let a ready ACP check hide an explicit sign-in state", () => {
    const result = chatAgentOptionStatus(
      "claude_code",
      makeAdapter({
        id: "claude_code",
        name: "Claude Code",
        auth_status: "unauthenticated",
        auth_error: "Run claude /login in Terminal.",
      }),
      {
        adapter_id: "claude_code",
        status: "ready",
        stage: "session",
        duration_ms: 80,
      },
    );

    expect(result).toMatchObject({
      label: "auth",
      ready: true,
    });
    expect(result.title).toContain("Run claude /login");
    expect(result.title).not.toContain("check completed ACP startup");
  });

  it.each([
    {
      status: "auth_required",
      stage: "initialize",
      hint: "Run cursor-agent login.",
      expectedLabel: "auth",
    },
    {
      status: "error",
      stage: "initialize",
      hint: "The last check failed.",
      expectedLabel: "issue",
    },
    {
      status: "not_installed",
      stage: "resolve",
      hint: "The executable was missing during the last check.",
      expectedLabel: "check",
    },
  ])(
    "keeps a discovered agent selectable after a cached $status check",
    ({ status, stage, hint, expectedLabel }) => {
      const result = chatAgentOptionStatus(
        "cursor_agent",
        makeAdapter({
          id: "cursor_agent",
          name: "Cursor Agent",
          command: "cursor-agent",
          available: true,
        }),
        {
          adapter_id: "cursor_agent",
          status,
          stage,
          hint,
          duration_ms: 80,
        },
      );

      expect(result).toMatchObject({
        label: expectedLabel,
        ready: true,
      });
    },
  );

  it("keeps current passive discovery authoritative over a stale ready check", () => {
    const result = chatAgentOptionStatus(
      "cursor_agent",
      makeAdapter({
        id: "cursor_agent",
        name: "Cursor Agent",
        command: "cursor-agent",
        available: false,
        status: "missing",
      }),
      {
        adapter_id: "cursor_agent",
        status: "ready",
        stage: "session",
        duration_ms: 80,
      },
    );

    expect(result).toMatchObject({
      label: "setup",
      ready: false,
    });
  });

  it("blocks launch when the current remote credential gate fails", () => {
    const result = chatAgentOptionStatus(
      "cursor_agent",
      makeAdapter({
        id: "cursor_agent",
        name: "Cursor Agent",
        command: "cursor-agent",
        available: false,
        status: "missing",
        auth_status: "unauthenticated",
        auth_error: "Set CURSOR_API_KEY for the runtime.",
        remote_credential_mode: "api_key",
        remote_credential_ok: false,
        remote_credential_hint: "Set CURSOR_API_KEY for the runtime.",
      }),
      {
        adapter_id: "cursor_agent",
        status: "ready",
        stage: "session",
        duration_ms: 80,
      },
    );

    expect(result).toMatchObject({
      label: "auth",
      ready: false,
    });
    expect(result.title).toContain("Set CURSOR_API_KEY");
    expect(result.title).toContain("required remote credential");
    expect(result.title).not.toContain("cursor-agent login");
  });

  it("blocks selection until the exact external app identity is approved", () => {
    const result = chatAgentOptionStatus(
      "codex",
      makeAdapter({
        executable_trust: {
          schema_version: "hecate.external-agent-executable.v1",
          state: "unapproved",
          reason: "approval_required",
        },
      }),
      {
        adapter_id: "codex",
        status: "ready",
        stage: "session",
        duration_ms: 30,
      },
    );

    expect(result).toMatchObject({ label: "approve", ready: false });
    expect(result.title).toContain("Review and approve");
  });

  it("labels a changed external app before launch", () => {
    const result = chatAgentOptionStatus(
      "codex",
      makeAdapter({
        executable_trust: {
          schema_version: "hecate.external-agent-executable.v1",
          state: "changed",
          reason: "identity_changed",
        },
      }),
      undefined,
    );

    expect(result).toMatchObject({ label: "changed", ready: false });
    expect(result.title).toContain("no longer matches");
  });

  it("preserves an external-agent selection while the agent catalog loads", () => {
    const option = chatAgentOption("grok_build", []);

    expect(option.id).toBe("grok_build");
    expect(option.label).toBe("Grok Build");
    expect(option.title).toContain("agent catalog");
  });

  it("names the Personal teammate on the compact primary action", async () => {
    const onCreate = vi.fn();
    render(
      <NewChatAgentButton
        value="hecate"
        adapters={[]}
        healthByID={new Map()}
        onChange={() => {}}
        onCreate={onCreate}
      />,
    );

    const create = screen.getByRole("button", { name: "New personal conversation" });
    expect(create).toHaveStyle({ minHeight: "30px" });
    expect(create).toHaveAttribute("title", "Start a conversation with your Personal teammate");
    expect(chatAgentOptionStatus("hecate")).toMatchObject({
      label: "built-in",
      title: chatAgentOption("hecate", []).title,
    });

    await userEvent.setup().click(create);
    expect(onCreate).toHaveBeenCalledWith("hecate");
  });

  it("discloses the selected executable and ACP launch before creating an external chat", async () => {
    const onCreate = vi.fn();
    render(
      <NewChatAgentButton
        value="codex"
        adapters={[
          makeAdapter({
            path: "/Applications/Codex.app/Contents/Resources/codex",
          }),
        ]}
        healthByID={new Map()}
        onChange={() => {}}
        onCreate={onCreate}
      />,
    );

    const create = screen.getByRole("button", { name: "New Codex chat" });
    expect(create).toHaveAccessibleDescription(
      "Prepares Codex for an ACP chat. Last discovered at /Applications/Codex.app/Contents/Resources/codex; Hecate resolves the executable again during session setup. Any prompt-serving vendor invocation and authentication deferred by an embedded bridge happen when the first message is sent.",
    );
    expect(create).toHaveAttribute(
      "title",
      "Prepares Codex for an ACP chat. Last discovered at /Applications/Codex.app/Contents/Resources/codex; Hecate resolves the executable again during session setup. Any prompt-serving vendor invocation and authentication deferred by an embedded bridge happen when the first message is sent",
    );
    expect(screen.getByText("/Applications/Codex.app/Contents/Resources/codex")).toBeVisible();

    await userEvent.setup().click(create);
    expect(onCreate).toHaveBeenCalledWith("codex");
  });

  it("discloses current discovery instead of a stale checked executable", () => {
    render(
      <NewChatAgentButton
        value="codex"
        adapters={[
          makeAdapter({
            path: "/Applications/Codex.app/Contents/Resources/codex",
          }),
        ]}
        healthByID={
          new Map([
            [
              "codex",
              {
                adapter_id: "codex",
                status: "ready",
                stage: "ready",
                path: "/usr/local/bin/codex-old",
                duration_ms: 80,
              },
            ],
          ])
        }
        onChange={() => {}}
        onCreate={() => {}}
      />,
    );

    const create = screen.getByRole("button", { name: "New Codex chat" });
    expect(create).toHaveAccessibleDescription(
      "Prepares Codex for an ACP chat. Last discovered at /Applications/Codex.app/Contents/Resources/codex; Hecate resolves the executable again during session setup. Any prompt-serving vendor invocation and authentication deferred by an embedded bridge happen when the first message is sent.",
    );
    expect(create).not.toHaveAccessibleDescription(/codex-old/);
  });

  it("keeps the agent menu trigger at the same compact height", () => {
    render(
      <NewChatAgentButton
        value="hecate"
        adapters={[makeAdapter()]}
        healthByID={new Map()}
        onChange={() => {}}
        onCreate={() => {}}
      />,
    );

    expect(screen.getByRole("button", { name: "Choose agent for new conversation" })).toHaveStyle({
      minHeight: "30px",
    });
  });

  it("does not replace a remembered agent because its cached check failed", async () => {
    const onChange = vi.fn();
    const onCreate = vi.fn();
    render(
      <NewChatAgentButton
        value="cursor_agent"
        adapters={[
          makeAdapter({
            id: "cursor_agent",
            name: "Cursor Agent",
            command: "cursor-agent",
            available: true,
          }),
        ]}
        healthByID={
          new Map([
            [
              "cursor_agent",
              {
                adapter_id: "cursor_agent",
                status: "error",
                stage: "ready",
                error: "forced app CLI missing by HECATE_AGENT_ADAPTER_DEV_OVERRIDES",
                hint: "Install Cursor with Agent support, then sign in with Cursor Agent.",
                duration_ms: 0,
              },
            ],
          ])
        }
        disableUnavailable
        onChange={onChange}
        onCreate={onCreate}
      />,
    );

    const create = screen.getByRole("button", { name: "New Cursor Agent chat" });
    expect(create).not.toBeDisabled();
    expect(create).toHaveStyle({ color: "var(--accent-fg)" });
    expect(onChange).not.toHaveBeenCalled();

    await userEvent.setup().click(create);
    expect(onCreate).toHaveBeenCalledWith("cursor_agent");
  });

  it("opens focused setup from disabled agent options", async () => {
    const onSetupAgent = vi.fn();
    render(
      <NewChatAgentButton
        value="hecate"
        adapters={[
          makeAdapter({
            id: "grok_build",
            name: "Grok Build",
            command: "grok",
            available: false,
            status: "missing",
          }),
        ]}
        healthByID={
          new Map([
            [
              "grok_build",
              {
                adapter_id: "grok_build",
                status: "error",
                stage: "ready",
                error: "forced app CLI missing by HECATE_AGENT_ADAPTER_DEV_OVERRIDES",
                hint: "Install the Grok Build CLI.",
                duration_ms: 0,
              },
            ],
          ])
        }
        disableUnavailable
        onChange={() => {}}
        onCreate={() => {}}
        onSetupAgent={onSetupAgent}
      />,
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Choose agent for new conversation" }));
    const grok = screen.getByRole("option", { name: /Grok Build/ });
    expect(grok).not.toHaveAttribute("aria-disabled");
    expect(grok).toHaveAttribute(
      "title",
      expect.stringContaining("Open Connections to set up Grok Build"),
    );
    expect(grok.getAttribute("title")).not.toContain("HECATE_AGENT_ADAPTER_DEV_OVERRIDES");
    expect(grok.getAttribute("title")).not.toContain("forced");

    await user.click(grok);
    expect(onSetupAgent).toHaveBeenCalledWith("grok_build");
  });

  it("falls back to Hecate and opens setup for an unapproved discovered app", async () => {
    const onChange = vi.fn();
    const onCreate = vi.fn();
    const onSetupAgent = vi.fn();
    render(
      <NewChatAgentButton
        value="codex"
        adapters={[
          makeAdapter({
            executable_trust: {
              schema_version: "hecate.external-agent-executable.v1",
              state: "unapproved",
              reason: "approval_required",
            },
          }),
        ]}
        healthByID={new Map()}
        disableUnavailable
        onChange={onChange}
        onCreate={onCreate}
        onSetupAgent={onSetupAgent}
      />,
    );

    await waitFor(() => expect(onChange).toHaveBeenCalledWith("hecate"));
    expect(screen.getByRole("button", { name: "New personal conversation" })).toBeTruthy();
    onChange.mockClear();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Choose agent for new conversation" }));
    const codex = screen.getByRole("option", { name: /Codex/ });
    expect(codex).toHaveAttribute("title", expect.stringContaining("Review and approve"));
    await user.click(codex);

    expect(onSetupAgent).toHaveBeenCalledWith("codex");
    expect(onChange).not.toHaveBeenCalled();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("switches the selected agent from the dropdown before creating a chat", async () => {
    const onChange = vi.fn();
    render(
      <NewChatAgentButton
        value="hecate"
        adapters={[makeAdapter()]}
        healthByID={new Map()}
        onChange={onChange}
        onCreate={() => {}}
      />,
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Choose agent for new conversation" }));
    await user.click(screen.getByRole("option", { name: /codex/i }));

    expect(onChange).toHaveBeenCalledWith("codex");
  });

  it("drops a remembered alias without silently selecting the new agent", async () => {
    const onChange = vi.fn();
    const onCreate = vi.fn();
    render(
      <NewChatAgentButton
        value="cursor_agent"
        adapters={[
          makeAdapter({ id: "grok_build", name: "Grok Build", command: "grok" }),
          makeAdapter({
            id: "cursor_agent",
            name: "Cursor Agent (legacy)",
            command: "cursor-agent",
            alias_of: "grok_build",
          }),
        ]}
        healthByID={new Map()}
        disableUnavailable
        onChange={onChange}
        onCreate={onCreate}
      />,
    );
    expect(onChange).toHaveBeenCalledExactlyOnceWith("hecate");
    expect(screen.getByRole("button", { name: "New personal conversation" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Choose agent for new conversation" }));
    expect(screen.queryByRole("option", { name: /Cursor Agent/ })).toBeNull();
    await user.click(screen.getByRole("option", { name: /Grok Build/ }));
    expect(onChange).toHaveBeenLastCalledWith("grok_build");
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("does not keep requesting a blocked fallback when the sidebar rerenders", () => {
    const change = vi.fn();
    const button = (alias?: string) => (
      <NewChatAgentButton
        value="cursor_agent"
        adapters={[makeAdapter({ id: "cursor_agent", alias_of: alias })]}
        healthByID={new Map()}
        onChange={(id) => change(id)}
        onCreate={vi.fn()}
      />
    );
    const { rerender } = render(button());
    rerender(button("grok_build"));
    rerender(button("grok_build"));
    expect(change).toHaveBeenCalledExactlyOnceWith("hecate");
    rerender(button());
    rerender(button("grok_build"));
    expect(change).toHaveBeenCalledTimes(2);
  });

  it("builds external-agent options from the agent catalog", async () => {
    const onChange = vi.fn();
    render(
      <NewChatAgentButton
        value="hecate"
        adapters={[
          makeAdapter(),
          makeAdapter({
            id: "grok_build",
            name: "Grok Build",
            command: "grok",
          }),
          makeAdapter({
            id: "cursor_agent",
            name: "Cursor Agent (legacy)",
            command: "cursor-agent",
          }),
        ]}
        healthByID={new Map()}
        onChange={onChange}
        onCreate={() => {}}
      />,
    );

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Choose agent for new conversation" }));
    expect(screen.getByRole("option", { name: /Grok Build/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /Cursor Agent \(legacy\)/ })).toBeTruthy();

    await user.click(screen.getByRole("option", { name: /Grok Build/ }));
    expect(onChange).toHaveBeenCalledWith("grok_build");
  });
});

describe("ExternalAgentConfigControls", () => {
  it("renders a composer model picker for Grok Build launch models", async () => {
    const onChange = vi.fn(async () => true);
    render(
      <ExternalAgentConfigControls
        placement="composer"
        session={{
          id: "a1",
          agent_id: "grok_build",
          config_options: [
            {
              id: "model",
              name: "Model",
              category: "model",
              type: "select",
              current_value: "__hecate_no_model_selected__",
              options: [
                { value: "__hecate_no_model_selected__", name: "Pick a model" },
                { value: "model-a", name: "Model A" },
              ],
            },
          ],
        }}
        onChange={onChange}
      />,
    );

    const user = userEvent.setup();
    const model = screen.getByRole("button", { name: "Model" });
    expect(model).toHaveTextContent("Pick a model");

    await user.click(model);
    await user.click(screen.getByRole("option", { name: /Model A/ }));

    expect(onChange).toHaveBeenCalledWith("a1", "model", "model-a");
  });

  it("keeps ACP model and thinking controls prominent for every external agent", () => {
    const agentIDs = ["codex", "claude_code", "cursor_agent", "grok_build"];

    for (const agentID of agentIDs) {
      const view = render(
        <ExternalAgentConfigControls
          placement="composer"
          session={{
            id: `${agentID}_chat`,
            agent_id: agentID,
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
                current_value: "agent-model-fast",
                options: [
                  { value: "agent-model-fast", name: "Agent Model Fast" },
                  { value: "agent-model-pro", name: "Agent Model Pro" },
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
          }}
          onChange={async () => true}
        />,
      );

      expect(screen.getByRole("button", { name: "Model" })).toHaveTextContent("Agent Model Fast");
      expect(screen.getByRole("button", { name: "Level of thinking" })).toHaveTextContent("Medium");
      expect(screen.getByRole("button", { name: "Web search" })).toHaveTextContent("Auto");
      expect(screen.queryByRole("button", { name: "Verbosity" })).toBeNull();
      view.unmount();
    }
  });
});
