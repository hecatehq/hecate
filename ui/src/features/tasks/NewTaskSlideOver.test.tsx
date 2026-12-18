import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { getWorkspaceSkills } from "../../lib/api";

import type { AgentPresetRecord } from "../../types/agent-preset";
import { NewTaskSlideOver } from "./NewTaskSlideOver";

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  getWorkspaceSkills: vi.fn(),
}));

const agentLoopModelFixtures = [
  {
    id: "model-a",
    owned_by: "test",
    metadata: { provider: "test", provider_kind: "local", default: false },
  },
];

function workPolicy(overrides: Partial<AgentPresetRecord> = {}): AgentPresetRecord {
  return {
    id: "implementation",
    name: "Implementation",
    surface: "hecate_task",
    instructions: "Implement and verify the requested change.",
    provider_hint: "openai",
    model_hint: "gpt-5.4-mini",
    execution_profile: "implementation",
    tools_enabled: true,
    writes_allowed: true,
    network_allowed: false,
    browser_allowed: false,
    browser_interactions_allowed: false,
    browser_allowed_origins: [],
    approval_policy: "require",
    project_memory_policy: "include",
    context_source_policy: "include_enabled",
    skill_ids: ["backend"],
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function setup(propOverrides: Partial<React.ComponentProps<typeof NewTaskSlideOver>> = {}) {
  const props: React.ComponentProps<typeof NewTaskSlideOver> = {
    open: true,
    models: [],
    busyAction: "",
    onClose: vi.fn(),
    onCreate: vi.fn(),
    ...propOverrides,
  };
  const user = userEvent.setup();
  return { props, user, render: () => render(<NewTaskSlideOver {...props} />) };
}

describe("NewTaskSlideOver visibility", () => {
  it("renders nothing when open is false", () => {
    const { render } = setup({ open: false });
    const { container } = render();
    expect(container.firstChild).toBeNull();
  });

  it("renders the panel when open is true", () => {
    const { render } = setup();
    render();
    expect(screen.getByRole("dialog", { name: /new task/i })).toBeTruthy();
  });

  it("starts on the shell tab and shows the shell command field", () => {
    const { render } = setup();
    render();
    expect(screen.getByPlaceholderText(/ls -la/i)).toBeTruthy();
  });
});

describe("NewTaskSlideOver kind switching", () => {
  it("switching to git swaps in the git command field", async () => {
    const { render, user } = setup();
    render();
    await user.click(screen.getByRole("button", { name: "Git" }));
    expect(screen.getByPlaceholderText(/status \/ log/i)).toBeTruthy();
    expect(screen.queryByPlaceholderText(/ls -la/i)).toBeNull();
  });

  it("switching to file shows path and content inputs", async () => {
    const { render, user } = setup();
    render();
    await user.click(screen.getByRole("button", { name: "File" }));
    expect(screen.getByPlaceholderText(/\/path\/to\/file/i)).toBeTruthy();
    expect(screen.getByPlaceholderText(/file content/i)).toBeTruthy();
  });

  it("switching to agent loop shows the prompt textarea", async () => {
    const { render, user } = setup();
    render();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    expect(screen.getByPlaceholderText(/describe the task/i)).toBeTruthy();
    expect(screen.getByRole("combobox", { name: /workflow mode/i })).toBeTruthy();
  });

  it("hides the workspace input for file kind, shows it for shell/git/agent_loop", async () => {
    const { render, user } = setup();
    render();
    // Default kind shell — workspace is visible.
    expect(screen.getByPlaceholderText("/Users/alice/dev/project")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "File" }));
    // File tasks have their own file_path field, no separate workspace.
    expect(screen.queryByPlaceholderText("/Users/alice/dev/project")).toBeNull();
    // Agent_loop tasks DO show the workspace input — needed
    // for direct workspace mode (target the operator's real
    // repo). Switching to agent_loop should re-show it.
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    expect(screen.getByPlaceholderText("/Users/alice/dev/project")).toBeTruthy();
  });

  it("hides the description input on the agent_loop tab (the prompt IS the description)", async () => {
    const { render, user } = setup();
    render();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    expect(screen.queryByPlaceholderText(/human-readable description/i)).toBeNull();
  });
});

describe("NewTaskSlideOver work policies", () => {
  it("submits explicit skill fingerprints only for the selected workspace", async () => {
    const skill = {
      path: ".agents/skills/review/SKILL.md",
      name: "review",
      sha256: "a".repeat(64),
      bytes: 42,
    };
    vi.mocked(getWorkspaceSkills).mockResolvedValue({ object: "workspace_skills", data: [skill] });
    const { render, user, props } = setup({
      models: agentLoopModelFixtures.map((model) => ({
        ...model,
        metadata: { ...model.metadata, default: true },
      })),
    });
    render();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    await user.type(screen.getByPlaceholderText("/Users/alice/dev/project"), "/workspace");
    await user.click(screen.getByRole("button", { name: "Choose skills" }));
    await user.click(await screen.findByRole("checkbox", { name: /review/ }));
    await user.type(screen.getByPlaceholderText(/describe the task/i), "Review this workspace");
    await user.click(screen.getByRole("button", { name: /^create task/i }));
    expect(props.onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace_skills: [{ path: skill.path, sha256: skill.sha256 }],
      }),
    );
  });

  it("clears selected skills when leaving a workspace and returning to it", async () => {
    vi.mocked(getWorkspaceSkills)
      .mockReset()
      .mockResolvedValue({
        object: "workspace_skills",
        data: [
          {
            path: ".agents/skills/review/SKILL.md",
            name: "review",
            sha256: "a".repeat(64),
            bytes: 42,
          },
        ],
      });
    const { render, user, props } = setup({
      models: agentLoopModelFixtures.map((model) => ({
        ...model,
        metadata: { ...model.metadata, default: true },
      })),
    });
    render();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    const workspace = screen.getByPlaceholderText("/Users/alice/dev/project");
    await user.type(workspace, "/workspace");
    await user.click(screen.getByRole("button", { name: "Choose skills" }));
    await user.click(await screen.findByRole("checkbox", { name: /review/ }));
    expect(screen.getByText(/1 skills selected/)).toBeVisible();
    await user.clear(workspace);
    await user.type(workspace, "/other");
    await user.clear(workspace);
    await user.type(workspace, "/workspace");
    expect(screen.queryByText(/skills selected/)).toBeNull();
    await user.type(screen.getByPlaceholderText(/describe the task/i), "Review this workspace");
    await user.click(screen.getByRole("button", { name: /^create task/i }));
    expect(props.onCreate).toHaveBeenCalledOnce();
    expect(vi.mocked(props.onCreate).mock.calls[0][0]).not.toHaveProperty("workspace_skills");
    expect(getWorkspaceSkills).toHaveBeenCalledOnce();
  });

  it("offers compatible policies only for standard native agent-loop Tasks", async () => {
    const { render, user } = setup({
      agentPresets: [
        workPolicy(),
        workPolicy({ id: "chat", name: "Chat only", surface: "hecate_chat" }),
        workPolicy({ id: "external", name: "External only", surface: "external_agent" }),
      ],
    });
    render();

    expect(screen.queryByRole("combobox", { name: /work policy/i })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    const policySelect = screen.getByRole("combobox", { name: /work policy/i });
    expect(within(policySelect).getByRole("option", { name: "Implementation" })).toBeTruthy();
    expect(within(policySelect).queryByRole("option", { name: "Chat only" })).toBeNull();
    expect(within(policySelect).queryByRole("option", { name: "External only" })).toBeNull();

    await user.selectOptions(screen.getByRole("combobox", { name: /workflow mode/i }), "qa");
    expect(screen.queryByRole("combobox", { name: /work policy/i })).toBeNull();
  });

  it("sends only the policy id and lets its route hints beat UI defaults", async () => {
    const onCreate = vi.fn();
    const { render, user } = setup({
      onCreate,
      agentPresets: [workPolicy()],
      models: [
        {
          id: "runtime-default",
          owned_by: "ollama",
          metadata: { provider: "ollama", provider_kind: "local", default: true },
        },
        {
          id: "gpt-5.4-mini",
          owned_by: "openai",
          metadata: { provider: "openai", provider_kind: "cloud", default: false },
        },
      ],
    });
    render();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: /work policy/i }),
      "implementation",
    );
    await user.type(screen.getByPlaceholderText(/describe the task/i), "implement the change");
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));

    const payload = onCreate.mock.calls[0][0];
    expect(payload.agent_preset_id).toBe("implementation");
    expect(payload.requested_provider).toBeUndefined();
    expect(payload.requested_model).toBeUndefined();
    expect(payload.agent_preset_tools_enabled).toBeUndefined();
    expect(payload.agent_preset_approval_policy).toBeUndefined();
  });

  it("clears an incompatible explicit model when a policy changes the provider scope", async () => {
    const onCreate = vi.fn();
    const { render, user } = setup({
      onCreate,
      agentPresets: [workPolicy()],
      models: [
        {
          id: "gpt-5.4-mini",
          owned_by: "openai",
          metadata: { provider: "openai", provider_kind: "cloud", default: true },
        },
        {
          id: "qwen2.5-coder:7b",
          owned_by: "ollama",
          metadata: { provider: "ollama", provider_kind: "local", default: false },
        },
      ],
    });
    render();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    await user.click(screen.getByRole("button", { name: /Model picker:/i }));
    await user.click(screen.getByRole("option", { name: /qwen2.5-coder:7b/i }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: /work policy/i }),
      "implementation",
    );
    await user.type(screen.getByPlaceholderText(/describe the task/i), "implement the change");
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));

    const payload = onCreate.mock.calls[0][0];
    expect(payload.agent_preset_id).toBe("implementation");
    expect(payload.requested_provider).toBeUndefined();
    expect(payload.requested_model).toBeUndefined();
  });

  it("keeps the displayed UI default when a policy has no model hint", async () => {
    const onCreate = vi.fn();
    const { render, user } = setup({
      onCreate,
      agentPresets: [workPolicy({ provider_hint: "", model_hint: "" })],
      models: [
        {
          id: "runtime-default",
          owned_by: "ollama",
          metadata: { provider: "ollama", provider_kind: "local", default: true },
        },
      ],
    });
    render();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: /work policy/i }),
      "implementation",
    );
    await user.type(screen.getByPlaceholderText(/describe the task/i), "implement the change");
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));

    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        agent_preset_id: "implementation",
        requested_model: "runtime-default",
      }),
    );
  });

  it("keeps explicit provider and model selections authoritative", async () => {
    const onCreate = vi.fn();
    const { render, user } = setup({
      onCreate,
      agentPresets: [workPolicy()],
      models: [
        {
          id: "gpt-5.4-mini",
          owned_by: "openai",
          metadata: { provider: "openai", provider_kind: "cloud", default: true },
        },
        {
          id: "ministral-3:latest",
          owned_by: "ollama",
          metadata: { provider: "ollama", provider_kind: "local", default: true },
        },
        {
          id: "qwen2.5-coder:7b",
          owned_by: "ollama",
          metadata: { provider: "ollama", provider_kind: "local", default: false },
        },
      ],
      providers: [
        { name: "openai", kind: "cloud", healthy: true, status: "ready" },
        { name: "ollama", kind: "local", healthy: true, status: "ready" },
      ],
      providerPresets: [
        {
          id: "openai",
          name: "OpenAI",
          kind: "cloud",
          protocol: "openai",
          base_url: "https://api.openai.com/v1",
        },
        {
          id: "ollama",
          name: "Ollama",
          kind: "local",
          protocol: "openai",
          base_url: "http://127.0.0.1:11434/v1",
        },
      ],
    });
    render();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: /work policy/i }),
      "implementation",
    );
    await user.type(screen.getByPlaceholderText(/describe the task/i), "implement the change");
    await user.click(screen.getByRole("button", { name: /Policy.*OpenAI/i }));
    await user.click(screen.getByRole("option", { name: /Ollama/i }));
    await user.click(screen.getByRole("button", { name: /Model picker:/i }));
    await user.click(screen.getByRole("option", { name: /qwen2.5-coder:7b/i }));
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));

    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        agent_preset_id: "implementation",
        requested_provider: "ollama",
        requested_model: "qwen2.5-coder:7b",
      }),
    );
  });

  it("clears an incompatible explicit model when returning to policy-routed Auto", async () => {
    const onCreate = vi.fn();
    const { render, user } = setup({
      onCreate,
      agentPresets: [workPolicy()],
      models: [
        {
          id: "gpt-5.4-mini",
          owned_by: "openai",
          metadata: { provider: "openai", provider_kind: "cloud", default: true },
        },
        {
          id: "qwen2.5-coder:7b",
          owned_by: "ollama",
          metadata: { provider: "ollama", provider_kind: "local", default: true },
        },
      ],
      providers: [
        { name: "openai", kind: "cloud", healthy: true, status: "ready" },
        { name: "ollama", kind: "local", healthy: true, status: "ready" },
      ],
      providerPresets: [
        {
          id: "openai",
          name: "OpenAI",
          kind: "cloud",
          protocol: "openai",
          base_url: "https://api.openai.com/v1",
        },
        {
          id: "ollama",
          name: "Ollama",
          kind: "local",
          protocol: "openai",
          base_url: "http://127.0.0.1:11434/v1",
        },
      ],
    });
    render();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: /work policy/i }),
      "implementation",
    );
    await user.click(screen.getByRole("button", { name: /Policy.*OpenAI/i }));
    await user.click(screen.getByRole("option", { name: /Ollama/i }));
    await user.click(screen.getByRole("button", { name: /Model picker:/i }));
    await user.click(screen.getByRole("option", { name: /qwen2.5-coder:7b/i }));
    await user.click(screen.getByRole("button", { name: /Ollama/i }));
    await user.click(screen.getByRole("option", { name: /Policy.*OpenAI/i }));
    await user.type(screen.getByPlaceholderText(/describe the task/i), "implement the change");
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));

    const payload = onCreate.mock.calls[0][0];
    expect(payload.agent_preset_id).toBe("implementation");
    expect(payload.requested_provider).toBeUndefined();
    expect(payload.requested_model).toBeUndefined();
  });

  it("previews the effective posture and suppresses MCP for a tools-off policy", async () => {
    const { render, user } = setup({
      agentPresets: [
        workPolicy({
          id: "restricted",
          name: "Restricted",
          tools_enabled: false,
          writes_allowed: false,
        }),
        workPolicy({
          id: "browser",
          name: "Browser review",
          browser_allowed: true,
          browser_allowed_origins: ["https://app.example.com"],
          approval_policy: "block",
        }),
      ],
      browserEvidenceReadiness: {
        available: false,
        status: "not_configured",
        message: "No compatible browser was found.",
        operator_action: "Install a supported browser.",
      },
      models: [
        {
          id: "gpt-5.4-mini",
          owned_by: "openai",
          metadata: { provider: "openai", provider_kind: "cloud", default: true },
        },
      ],
    });
    render();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    await user.selectOptions(screen.getByRole("combobox", { name: /work policy/i }), "restricted");

    let preview = screen.getByRole("region", { name: /effective work policy/i });
    expect(within(preview).getAllByText("Off")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /add mcp server/i })).toBeNull();
    expect(screen.getByText(/external MCP servers cannot be attached/i)).toBeTruthy();

    await user.selectOptions(screen.getByRole("combobox", { name: /work policy/i }), "browser");
    preview = screen.getByRole("region", { name: /effective work policy/i });
    expect(within(preview).getByText("https://app.example.com")).toBeTruthy();
    expect(within(preview).getByText(/Browser runtime unavailable/i)).toBeTruthy();
    expect(within(preview).getByText(/cannot run/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /add mcp server/i })).toBeTruthy();
  });
});

describe("NewTaskSlideOver submit", () => {
  it("disables 'Create task & start run' until the required field is filled", async () => {
    const { render, user } = setup();
    render();
    const queueBtn = screen.getByRole("button", {
      name: /create task & start run/i,
    }) as HTMLButtonElement;
    expect(queueBtn.disabled).toBe(true);
    await user.type(screen.getByPlaceholderText(/ls -la/i), "echo hi");
    expect(queueBtn.disabled).toBe(false);
  });

  it("submits a shell payload with the trimmed command", async () => {
    const onCreate = vi.fn();
    const { render, user } = setup({ onCreate });
    render();
    await user.type(screen.getByPlaceholderText(/ls -la/i), "echo hi");
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        execution_kind: "shell",
        shell_command: "echo hi",
        prompt: "echo hi",
      }),
    );
  });

  it("retains the form when durable Task creation fails asynchronously", async () => {
    const creation = deferred<boolean>();
    const onCreate = vi.fn(() => creation.promise);
    const { render, user } = setup({ onCreate });
    render();
    const command = screen.getByLabelText("Shell command");
    await user.type(command, "echo retry me");
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));

    expect(command).toHaveValue("echo retry me");
    await act(async () => creation.resolve(false));
    expect(command).toHaveValue("echo retry me");
  });

  it("resets the form only after durable Task creation resolves successfully", async () => {
    const creation = deferred<boolean>();
    const onCreate = vi.fn(() => creation.promise);
    const { render, user } = setup({ onCreate });
    render();
    const command = screen.getByLabelText("Shell command");
    await user.type(command, "echo completed");
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));

    expect(command).toHaveValue("echo completed");
    await act(async () => creation.resolve(true));
    await waitFor(() => expect(command).toHaveValue(""));
  });

  it("offers an explicit create-only choice for Tasks that will be scheduled later", async () => {
    const onCreate = vi.fn();
    const { render, user } = setup({ onCreate });
    render();
    expect(screen.getByRole("radio", { name: /Start a Run now/i })).toBeChecked();
    await user.type(screen.getByPlaceholderText(/ls -la/i), "echo later");
    await user.click(screen.getByRole("radio", { name: /Create without starting/i }));
    await user.click(screen.getByRole("button", { name: /^Create task$/i }));

    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        execution_kind: "shell",
        shell_command: "echo later",
        start_immediately: false,
      }),
    );
  });

  it("submits a git payload with `git ${command}` as the fallback prompt", async () => {
    const onCreate = vi.fn();
    const { render, user } = setup({ onCreate });
    render();
    await user.click(screen.getByRole("button", { name: "Git" }));
    await user.type(screen.getByPlaceholderText(/status/i), "log --oneline");
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        execution_kind: "git",
        git_command: "log --oneline",
        prompt: "git log --oneline",
      }),
    );
  });

  it("submits a file payload with the chosen operation and content", async () => {
    const onCreate = vi.fn();
    const { render, user } = setup({ onCreate });
    render();
    await user.click(screen.getByRole("button", { name: "File" }));
    await user.type(screen.getByPlaceholderText(/\/path\/to\/file/i), "/tmp/note.txt");
    await user.type(screen.getByPlaceholderText(/file content/i), "hello");
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        execution_kind: "file",
        file_path: "/tmp/note.txt",
        file_content: "hello",
        file_operation: "write",
      }),
    );
  });

  it("includes working_directory only when filled", async () => {
    const onCreate = vi.fn();
    const { render, user } = setup({ onCreate });
    render();
    await user.type(screen.getByPlaceholderText(/ls -la/i), "echo hi");
    await user.type(screen.getByPlaceholderText("/Users/alice/dev/project"), "/tmp");
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        working_directory: "/tmp",
      }),
    );
  });

  it("omits working_directory when blank — the gateway treats absence as 'workspace root'", async () => {
    // Sending an empty string lands as a literal "" working_directory at
    // the gateway, which is not the same as omission. The optional-spread
    // pattern in submit() guards against this; the test asserts it.
    const onCreate = vi.fn();
    const { render, user } = setup({ onCreate });
    render();
    await user.type(screen.getByPlaceholderText(/ls -la/i), "echo hi");
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));
    const payload = onCreate.mock.calls[0][0];
    expect(payload.working_directory).toBeUndefined();
  });

  it("offers a shared model once without pinning a connection in Any provider mode", async () => {
    const onCreate = vi.fn();
    const routes = ["ollama-dev", "ollama-prod"];
    const { render, user } = setup({
      onCreate,
      models: routes.map((provider) => ({
        id: "shared",
        owned_by: provider,
        metadata: { provider, provider_kind: "local", default: true },
      })),
      providers: routes.map((name) => ({ name, kind: "local", healthy: true, status: "ready" })),
    });
    render();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    await user.type(screen.getByPlaceholderText(/describe the task/i), "show git diff");
    await user.click(screen.getByRole("button", { name: /Model picker:/i }));
    const option = screen.getByRole("option", { name: /shared/i });
    expect(option).toHaveTextContent("Automatic");
    expect(option).not.toHaveTextContent(/ollama-/);
    expect(option).toHaveAttribute("aria-selected", "true");
    await user.click(option);
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));
    expect(onCreate.mock.calls[0][0].requested_model).toBe("shared");
    expect(onCreate.mock.calls[0][0].requested_provider).toBeUndefined();
  });

  it("submits the visible provider-scoped model when the operator pins a provider", async () => {
    const onCreate = vi.fn();
    const { render, user } = setup({
      onCreate,
      models: [
        {
          id: "gpt-5.4-mini",
          owned_by: "openai",
          metadata: { provider: "openai", provider_kind: "cloud", default: true },
        },
        {
          id: "ministral-3:latest",
          owned_by: "ollama",
          metadata: { provider: "ollama", provider_kind: "local", default: true },
        },
      ],
      providers: [
        { name: "openai", kind: "cloud", healthy: true, status: "ready" },
        { name: "ollama", kind: "local", healthy: true, status: "ready" },
      ],
      providerPresets: [
        {
          id: "openai",
          name: "OpenAI",
          kind: "cloud",
          protocol: "openai",
          base_url: "https://api.openai.com/v1",
        },
        {
          id: "ollama",
          name: "Ollama",
          kind: "local",
          protocol: "openai",
          base_url: "http://127.0.0.1:11434/v1",
        },
      ],
    });
    render();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    await user.type(screen.getByPlaceholderText(/describe the task/i), "show git diff");
    await user.click(screen.getByRole("button", { name: /Any provider/i }));
    await user.click(screen.getByRole("option", { name: /Ollama/i }));
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));

    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        execution_kind: "agent_loop",
        requested_provider: "ollama",
        requested_model: "ministral-3:latest",
      }),
    );
  });

  it("submits the explicitly selected model from the model picker", async () => {
    const onCreate = vi.fn();
    const { render, user } = setup({
      onCreate,
      models: [
        {
          id: "gpt-5.4-mini",
          owned_by: "openai",
          metadata: { provider: "openai", provider_kind: "cloud", default: true },
        },
        {
          id: "ministral-3:latest",
          owned_by: "ollama",
          metadata: { provider: "ollama", provider_kind: "local", default: false },
        },
      ],
      providerPresets: [
        {
          id: "openai",
          name: "OpenAI",
          kind: "cloud",
          protocol: "openai",
          base_url: "https://api.openai.com/v1",
        },
        {
          id: "ollama",
          name: "Ollama",
          kind: "local",
          protocol: "openai",
          base_url: "http://127.0.0.1:11434/v1",
        },
      ],
    });
    render();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    await user.type(screen.getByPlaceholderText(/describe the task/i), "show git diff");
    await user.click(screen.getByRole("button", { name: /Model picker:/i }));
    await user.click(screen.getByRole("option", { name: /ministral-3:latest/i }));
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));

    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        execution_kind: "agent_loop",
        requested_model: "ministral-3:latest",
      }),
    );
  });

  it("submits report-only QA as a bounded agent-loop workflow", async () => {
    const onCreate = vi.fn();
    const { render, user } = setup({
      onCreate,
      models: [
        {
          ...agentLoopModelFixtures[0],
          metadata: { ...agentLoopModelFixtures[0].metadata, default: true },
        },
      ],
    });
    render();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    await user.selectOptions(screen.getByRole("combobox", { name: /workflow mode/i }), "qa");
    await user.type(screen.getByPlaceholderText(/describe the task/i), "inspect for regressions");

    expect(screen.getByText(/does not run shell tests/i)).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: /system prompt/i })).toBeNull();
    expect(screen.queryByText("MCP SERVERS")).toBeNull();
    expect(screen.queryByLabelText(/run directly in this workspace/i)).toBeNull();

    await user.click(screen.getByRole("button", { name: /create task & start run/i }));
    const payload = onCreate.mock.calls[0][0];
    expect(payload).toMatchObject({
      execution_kind: "agent_loop",
      workflow_mode: "qa",
      prompt: "inspect for regressions",
    });
    expect(payload.mcp_servers).toBeUndefined();
    expect(payload.workspace_mode).toBeUndefined();
    expect(payload.system_prompt).toBeUndefined();
  });

  it("prefills workspace from the shared agent workspace default", async () => {
    const onCreate = vi.fn();
    const { render, user } = setup({ onCreate, defaultWorkspace: "/Users/me/dev/hecate" });
    render();
    expect(screen.getByPlaceholderText("/Users/alice/dev/project")).toHaveValue(
      "/Users/me/dev/hecate",
    );
    await user.type(screen.getByPlaceholderText(/ls -la/i), "echo hi");
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        working_directory: "/Users/me/dev/hecate",
      }),
    );
  });

  it("Enter key in shell command field submits when valid", async () => {
    const onCreate = vi.fn();
    const { render, user } = setup({ onCreate });
    render();
    const input = screen.getByPlaceholderText(/ls -la/i);
    await user.type(input, "echo hi{Enter}");
    expect(onCreate).toHaveBeenCalled();
  });

  it("exposes labelled controls for keyboard and screen-reader users", async () => {
    const { render, user } = setup();
    render();
    expect(screen.getByRole("textbox", { name: /shell command/i })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: /workspace path/i })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "File" }));
    expect(screen.getByRole("radio", { name: /file operation: write/i })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: /file path/i })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: /file content/i })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    expect(screen.getByRole("combobox", { name: /workflow mode/i })).toBeTruthy();
  });
});

describe("NewTaskSlideOver close behavior", () => {
  it("clicking the X button calls onClose", async () => {
    const onClose = vi.fn();
    const { render, user } = setup({ onClose });
    render();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("clicking 'Cancel' calls onClose", async () => {
    const onClose = vi.fn();
    const { render, user } = setup({ onClose });
    render();
    await user.click(screen.getByRole("button", { name: /^cancel$/i }));
    expect(onClose).toHaveBeenCalled();
  });

  it("clicking the backdrop calls onClose", async () => {
    const onClose = vi.fn();
    const { render, user } = setup({ onClose });
    const { container } = render();
    // The outermost div is the backdrop. Click it directly.
    await user.click(container.firstChild as Element);
    expect(onClose).toHaveBeenCalled();
  });
});

describe("NewTaskSlideOver feedback", () => {
  it("renders the errorMessage prop when provided", () => {
    const { render } = setup({ errorMessage: "rate limited" });
    render();
    expect(screen.getByText(/rate limited/i)).toBeTruthy();
  });

  it("shows the busy label on the queue button while creating", () => {
    const { render } = setup({ busyAction: "create" });
    render();
    expect(screen.getByRole("button", { name: /creating/i })).toBeTruthy();
  });
});

describe("NewTaskSlideOver workspace preview", () => {
  it("shows the isolated-clone preview by default for shell tasks", () => {
    const { render } = setup();
    render();
    // Default kind is shell — workspace is visible, so the
    // preview line should render with the temp-dir clone pattern.
    expect(screen.getByText(/isolated clone at/i)).toBeTruthy();
    expect(screen.getByText(/hecate-workspaces/)).toBeTruthy();
  });

  it("switches to direct-workspace messaging when enabled", async () => {
    const { render, user } = setup();
    render();
    // Need an absolute path for the in-place preview to validate.
    const wdInput = screen.getByPlaceholderText("/Users/alice/dev/project");
    await user.type(wdInput, "/Users/me/project");
    const inPlace = screen.getByLabelText(/Run directly in this workspace/i);
    await user.click(inPlace);
    expect(screen.getByText(/writes land here directly/i)).toBeTruthy();
    // The isolated-clone path text must NOT appear once in-place is on.
    expect(screen.queryByText(/isolated clone at/i)).toBeNull();
  });

  it("flags missing path when direct workspace mode is on but workspace is empty", async () => {
    const { render, user } = setup();
    render();
    await user.click(screen.getByLabelText(/Run directly in this workspace/i));
    expect(screen.getByText(/needs an absolute workspace path/i)).toBeTruthy();
  });

  it("flags relative path when in-place is on but path isn't absolute", async () => {
    const { render, user } = setup();
    render();
    const wdInput = screen.getByPlaceholderText("/Users/alice/dev/project");
    await user.type(wdInput, "./relative/path");
    await user.click(screen.getByLabelText(/Run directly in this workspace/i));
    expect(screen.getByText(/needs an absolute path/i)).toBeTruthy();
  });
});

describe("NewTaskSlideOver model warnings (agent_loop)", () => {
  // Models known to lack tool-calling. The picker flags them with
  // a non-blocking ⚠ — operators can still pick if they know what
  // they're doing, but the visual cue saves a wasted run.
  const mixedModels = [
    {
      id: "gpt-4o-mini",
      owned_by: "openai",
      metadata: { provider: "openai", provider_kind: "cloud", default: true },
    },
    {
      id: "smollm2:135m",
      owned_by: "ollama",
      metadata: { provider: "ollama", provider_kind: "local", default: false },
    },
    {
      id: "qwen2.5-coder:7b",
      owned_by: "ollama",
      metadata: { provider: "ollama", provider_kind: "local", default: false },
    },
    {
      id: "nomic-embed-text",
      owned_by: "ollama",
      metadata: { provider: "ollama", provider_kind: "local", default: false },
    },
  ];

  it("flags non-tool-capable models on the agent_loop tab", async () => {
    const { render, user } = setup({ models: mixedModels });
    render();
    await user.click(screen.getByRole("button", { name: "Agent loop" }));
    // Open the model picker so rows render.
    const modelTrigger = screen
      .getAllByRole("button")
      .find((b) => b.textContent?.includes("model") || b.textContent?.includes("gpt-4o-mini"));
    if (modelTrigger) await user.click(modelTrigger);
    // smollm2 + nomic-embed should each have an aria-labeled
    // warning icon; gpt-4o-mini and qwen2.5-coder must not.
    const warnings = screen.getAllByLabelText(/Likely doesn't support tool-calling/i);
    expect(warnings.length).toBeGreaterThanOrEqual(2);
  });

  it("does NOT flag any models on the shell tab (warnings only matter for agent_loop)", async () => {
    const { render, user } = setup({ models: mixedModels });
    render();
    // Default kind is shell. Open the model picker.
    const modelTrigger = screen
      .getAllByRole("button")
      .find((b) => b.textContent?.includes("model") || b.textContent?.includes("gpt-4o-mini"));
    if (modelTrigger) await user.click(modelTrigger);
    // No warning icons should render for non-agent_loop tasks.
    expect(screen.queryAllByLabelText(/Likely doesn't support tool-calling/i)).toHaveLength(0);
  });
});

// gotoAgentLoopAndAddMCPRow flips the form to the agent_loop tab,
// fills the prompt (so submit isn't blocked), and clicks the
// "Add MCP server" button. Returns the test handles for further
// assertions / interactions on the row that just got added.
async function gotoAgentLoopAndAddMCPRow(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Agent loop" }));
  await user.type(screen.getByPlaceholderText(/describe the task/i), "do the thing");
  const modelTrigger = screen.queryByRole("button", {
    name: /Model picker:/i,
  }) as HTMLButtonElement | null;
  if (
    modelTrigger &&
    !modelTrigger.disabled &&
    /pick a model/i.test(modelTrigger.textContent ?? "")
  ) {
    await user.click(modelTrigger);
    await user.click(screen.getByRole("option", { name: /model-a/i }));
  }
  await user.click(screen.getByRole("button", { name: /add mcp server/i }));
}

describe("NewTaskSlideOver MCP servers — transport toggle", () => {
  // Default transport is stdio: command/args/env fields are visible,
  // url/headers fields are NOT in the DOM. Switching the per-row
  // transport pill to HTTP swaps the field set in place.
  it("starts a new row in stdio mode with command/args/env visible", async () => {
    const { render, user } = setup();
    render();
    await gotoAgentLoopAndAddMCPRow(user);
    expect(screen.getByPlaceholderText(/^command \(e\.g\. npx\)/i)).toBeTruthy();
    expect(screen.getByPlaceholderText(/^args \(space-separated/i)).toBeTruthy();
    expect(screen.getByPlaceholderText(/^env \(KEY=VALUE per line/i)).toBeTruthy();
    // HTTP-only fields must not render in the DOM yet.
    expect(screen.queryByPlaceholderText(/^url \(e\.g\. https/i)).toBeNull();
    expect(screen.queryByPlaceholderText(/^headers \(KEY=VALUE/i)).toBeNull();
  });

  it("clicking the HTTP pill swaps to url + headers fields", async () => {
    const { render, user } = setup();
    render();
    await gotoAgentLoopAndAddMCPRow(user);
    // The transport pill has aria-label "Server 1 transport" via PillToggle.
    const transportGroup = screen.getByRole("group", { name: /server 1 transport/i });
    const httpBtn = within(transportGroup).getByRole("button", { name: /^HTTP$/i });
    await user.click(httpBtn);
    // After the swap the HTTP fields must be in the DOM and the
    // stdio fields must NOT.
    expect(screen.getByPlaceholderText(/^url \(e\.g\. https/i)).toBeTruthy();
    expect(screen.getByPlaceholderText(/^headers \(KEY=VALUE/i)).toBeTruthy();
    expect(screen.queryByPlaceholderText(/^command \(e\.g\. npx\)/i)).toBeNull();
    expect(screen.queryByPlaceholderText(/^args \(space-separated/i)).toBeNull();
    expect(screen.queryByPlaceholderText(/^env \(KEY=VALUE per line/i)).toBeNull();
  });

  it("toggling transport back to stdio retains the previously-typed command", async () => {
    // The form keeps both sides' state so a flip-flop doesn't lose
    // the operator's typing — pinning that here so we don't
    // accidentally regress to a "clear on switch" pattern.
    const { render, user } = setup();
    render();
    await gotoAgentLoopAndAddMCPRow(user);
    const cmdInput = screen.getByPlaceholderText(/^command \(e\.g\. npx\)/i);
    await user.type(cmdInput, "npx -y @scope/server");
    const transportGroup = screen.getByRole("group", { name: /server 1 transport/i });
    await user.click(within(transportGroup).getByRole("button", { name: /^HTTP$/i }));
    await user.click(within(transportGroup).getByRole("button", { name: /^stdio$/i }));
    // Same field by placeholder, but now the value should still be
    // there because the form preserved stdio state across the flip.
    const cmdAgain = screen.getByPlaceholderText(/^command \(e\.g\. npx\)/i) as HTMLInputElement;
    expect(cmdAgain.value).toBe("npx -y @scope/server");
  });
});

describe("NewTaskSlideOver MCP servers — submit payload", () => {
  it("submits a stdio entry with parsed args + env", async () => {
    // Pins backwards-compat with the pre-HTTP MCP shape: a stdio
    // server with command/args/env still sends only those fields,
    // does NOT send url/headers, and omits approval_policy when
    // it's left at the default (auto).
    const onCreate = vi.fn();
    const { render, user } = setup({ onCreate, models: agentLoopModelFixtures });
    render();
    await gotoAgentLoopAndAddMCPRow(user);
    await user.type(screen.getByPlaceholderText(/^name \(e\.g\. filesystem\)/i), "fs");
    await user.type(screen.getByPlaceholderText(/^command \(e\.g\. npx\)/i), "npx");
    await user.type(
      screen.getByPlaceholderText(/^args \(space-separated/i),
      "-y @mcp/server-fs /workspace",
    );
    await user.type(
      screen.getByPlaceholderText(/^env \(KEY=VALUE per line/i),
      "TOKEN=abc{enter}DEBUG=1",
    );
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));
    expect(onCreate).toHaveBeenCalled();
    const payload = onCreate.mock.calls[0][0];
    expect(payload.mcp_servers).toEqual([
      {
        name: "fs",
        command: "npx",
        args: ["-y", "@mcp/server-fs", "/workspace"],
        env: { TOKEN: "abc", DEBUG: "1" },
      },
    ]);
  });

  it("submits an HTTP entry with url + headers and no command/args/env", async () => {
    // Pins the new HTTP transport shape: url + headers are present;
    // command/args/env are absent (NOT empty strings — the gateway's
    // mutual-exclusion check would reject "" as a present-but-empty
    // command).
    const onCreate = vi.fn();
    const { render, user } = setup({ onCreate, models: agentLoopModelFixtures });
    render();
    await gotoAgentLoopAndAddMCPRow(user);
    await user.type(screen.getByPlaceholderText(/^name \(e\.g\. filesystem\)/i), "remote");
    const transportGroup = screen.getByRole("group", { name: /server 1 transport/i });
    await user.click(within(transportGroup).getByRole("button", { name: /^HTTP$/i }));
    await user.type(
      screen.getByPlaceholderText(/^url \(e\.g\. https/i),
      "https://api.example.com/mcp",
    );
    await user.type(
      screen.getByPlaceholderText(/^headers \(KEY=VALUE/i),
      "Authorization=Bearer xyz{enter}X-Trace=on",
    );
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));
    const payload = onCreate.mock.calls[0][0];
    expect(payload.mcp_servers).toEqual([
      {
        name: "remote",
        url: "https://api.example.com/mcp",
        headers: { Authorization: "Bearer xyz", "X-Trace": "on" },
      },
    ]);
    expect(payload.mcp_servers[0].command).toBeUndefined();
    expect(payload.mcp_servers[0].args).toBeUndefined();
    expect(payload.mcp_servers[0].env).toBeUndefined();
  });

  it("omits approval_policy when the operator leaves it at the auto default", async () => {
    // The gateway treats absence of approval_policy as auto, so the
    // form's "send only when non-default" rule keeps API responses
    // free of redundant fields. Default = auto = omitted.
    const onCreate = vi.fn();
    const { render, user } = setup({ onCreate, models: agentLoopModelFixtures });
    render();
    await gotoAgentLoopAndAddMCPRow(user);
    await user.type(screen.getByPlaceholderText(/^name \(e\.g\. filesystem\)/i), "github");
    await user.type(screen.getByPlaceholderText(/^command \(e\.g\. npx\)/i), "npx");
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));
    expect(onCreate.mock.calls[0][0].mcp_servers[0].approval_policy).toBeUndefined();
  });

  it("emits approval_policy = require_approval when the operator picks it", async () => {
    // The flip from auto to require_approval is the headline gating
    // workflow — the operator wants the run to pause before any tool
    // call to this server. Pin that the wire shape carries the
    // string verbatim so the gateway's per-server policy lookup
    // matches.
    const onCreate = vi.fn();
    const { render, user } = setup({ onCreate, models: agentLoopModelFixtures });
    render();
    await gotoAgentLoopAndAddMCPRow(user);
    await user.type(screen.getByPlaceholderText(/^name \(e\.g\. filesystem\)/i), "github");
    await user.type(screen.getByPlaceholderText(/^command \(e\.g\. npx\)/i), "npx");
    const policyGroup = screen.getByRole("group", { name: /server 1 approval policy/i });
    await user.click(within(policyGroup).getByRole("button", { name: /^require approval$/i }));
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));
    expect(onCreate.mock.calls[0][0].mcp_servers[0].approval_policy).toBe("require_approval");
  });

  it("emits approval_policy = block when the operator picks block", async () => {
    // Block is the third state — easy to forget if we only test
    // auto + require_approval, so we pin it explicitly.
    const onCreate = vi.fn();
    const { render, user } = setup({ onCreate, models: agentLoopModelFixtures });
    render();
    await gotoAgentLoopAndAddMCPRow(user);
    await user.type(screen.getByPlaceholderText(/^name \(e\.g\. filesystem\)/i), "github");
    await user.type(screen.getByPlaceholderText(/^command \(e\.g\. npx\)/i), "npx");
    const policyGroup = screen.getByRole("group", { name: /server 1 approval policy/i });
    await user.click(within(policyGroup).getByRole("button", { name: /^block$/i }));
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));
    expect(onCreate.mock.calls[0][0].mcp_servers[0].approval_policy).toBe("block");
  });

  it("drops a row that has neither name, command, nor url before submit", async () => {
    // The submit-time filter matches {name OR command OR url} — a
    // row the operator clicked Add on but never filled must NOT
    // travel as a phantom entry, otherwise the gateway returns a
    // 400 the operator can't easily map back to a UI mistake.
    const onCreate = vi.fn();
    const { render, user } = setup({ onCreate, models: agentLoopModelFixtures });
    render();
    // Add a row, leave it empty.
    await gotoAgentLoopAndAddMCPRow(user);
    await user.click(screen.getByRole("button", { name: /create task & start run/i }));
    const payload = onCreate.mock.calls[0][0];
    // mcp_servers should either be undefined OR an empty array; both
    // are acceptable since the form's optional-spread treats an
    // empty array specially.
    expect(payload.mcp_servers ?? []).toHaveLength(0);
  });
});
