import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProvidersView } from "./ProvidersView";
import { AddProviderModal } from "./AddProviderModal";
import { modelToolSupportKey } from "../../app/state/providersAndModels";
import { discoverLocalProviders, getDictationOptions } from "../../lib/api";
import {
  createRuntimeConsoleActions,
  createRuntimeConsoleFixture,
  createRuntimeHostFixture,
} from "../../test/runtime-console-fixture";
import { withRuntimeConsole } from "../../test/runtime-console-render";
import type {
  ConfiguredProviderRecord,
  ProviderPresetRecord,
  ProviderRecord,
} from "../../types/provider";

vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api")>();
  return {
    ...actual,
    getDictationOptions: vi.fn(async () => ({ object: "dictation_options", data: [] })),
    discoverLocalProviders: vi.fn(async () => ({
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
          model_count: 2,
          models: ["llama3.1:8b", "qwen2.5:7b"],
        },
        {
          preset_id: "llamacpp",
          name: "llama.cpp",
          base_url: "http://127.0.0.1:8080/v1",
          probe_url: "http://127.0.0.1:8080/v1/models",
          status: "not_detected",
          command: "llama-server",
          command_available: false,
          http_available: false,
          model_count: 0,
          models: [],
        },
      ],
    })),
  };
});

const presets: ProviderPresetRecord[] = [
  {
    id: "anthropic",
    name: "Anthropic",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.anthropic.com/v1",
    description: "",
  },
  {
    id: "fireworks",
    name: "Fireworks AI",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.fireworks.ai/inference/v1",
    description: "",
  },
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
  {
    id: "ollama",
    name: "Ollama",
    kind: "local",
    protocol: "openai",
    base_url: "http://127.0.0.1:11434/v1",
    description: "",
  },
];

function makeConfigured(
  id: string,
  overrides: Partial<ConfiguredProviderRecord> = {},
): ConfiguredProviderRecord {
  const preset = presets.find((p) => p.id === id);
  return {
    id,
    name: id,
    kind: preset?.kind ?? "cloud",
    protocol: preset?.protocol ?? "openai",
    base_url: preset?.base_url ?? "",
    credential_configured: false,
    ...overrides,
  };
}

function makeStatus(name: string, overrides: Partial<ProviderRecord> = {}): ProviderRecord {
  return {
    name,
    kind: "local",
    healthy: true,
    status: "healthy",
    models: [],
    ...overrides,
  };
}

const localSession = { label: "Local" };

const originalRequestAnimationFrame = window.requestAnimationFrame;

afterEach(() => {
  window.requestAnimationFrame = originalRequestAnimationFrame;
  vi.mocked(getDictationOptions).mockReset();
  vi.mocked(getDictationOptions).mockResolvedValue({ object: "dictation_options", data: [] });
});

function emptySettingsConfig() {
  return {
    backend: "memory",
    providers: [] as ConfiguredProviderRecord[],
    policy_rules: [],
    events: [],
  };
}

describe("ProvidersView empty state", () => {
  it("shows empty state with Add provider button when no providers are configured", () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: emptySettingsConfig(),
      providers: [],
    });

    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    expect(screen.getByText("No model providers configured")).toBeTruthy();
    expect(
      screen.getByText(
        /Hecate’s built-in assistant and teammates need a model that supports tools/,
      ),
    ).toBeVisible();
    expect(screen.getByText(/Coding agents use their own credentials/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Add provider" })).toBeVisible();
  });
});

describe("ProvidersView delete", () => {
  it("explains how to disable environment credentials in both key controls and the removal dialog", async () => {
    const provider = makeConfigured("anthropic", {
      credential_configured: true,
      credential_source: "env",
    });
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: { ...emptySettingsConfig(), providers: [provider] },
    });
    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );
    const user = userEvent.setup();
    const guidance =
      /PROVIDER_ANTHROPIC_PRECONFIGURED and PROVIDER_ANTHROPIC_API_KEY, then restart Hecate/;
    const shortcut = within(screen.getByTestId("anthropic-provider-key-card"));
    expect(shortcut.getByText(guidance)).toBeTruthy();
    expect(shortcut.queryByRole("button", { name: "Clear saved key" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Provider Anthropic" }));
    const details = within(screen.getByRole("dialog"));
    expect(details.getByText(guidance)).toBeTruthy();
    expect(details.getByRole("button", { name: "Save override" })).toBeDisabled();
    expect(details.queryByRole("button", { name: "Clear saved key" })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(screen.getByTitle("Remove Anthropic"));
    expect(within(screen.getByRole("dialog")).getByText(guidance)).toBeTruthy();
  });

  it("targets a named custom connection's saved key without inheriting sibling status", async () => {
    const setProviderAPIKey = vi.fn(async () => undefined);
    const providers = ["dev", "prod"].map((id) =>
      makeConfigured("proxy-" + id, {
        name: "Proxy",
        custom_name: id,
        credential_configured: true,
        credential_source: "vault",
      }),
    );
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: { ...emptySettingsConfig(), providers },
      providers: [
        makeStatus("proxy-dev", { model_count: 7 }),
        makeStatus("proxy-prod", { model_count: 2 }),
      ],
    });
    render(
      withRuntimeConsole(<ProvidersView />, {
        state,
        actions: { ...createRuntimeConsoleActions(), setProviderAPIKey },
      }),
    );
    const user = userEvent.setup();
    const prod = screen.getByRole("button", { name: "Provider Proxy (prod)" });
    expect(within(prod.closest("tr")!).getByText("2")).toBeTruthy();
    await user.click(prod);
    const clear = screen.getByRole("button", { name: "Clear saved key" });
    expect(clear).toHaveAccessibleDescription(/restores the matching environment key/);
    await user.click(clear);
    expect(setProviderAPIKey).toHaveBeenCalledWith("proxy-prod", "");
  });

  it("calls deleteProvider with the correct id when the trash button is clicked", async () => {
    const deleteProvider = vi.fn(async () => undefined);
    const actions = { ...createRuntimeConsoleActions(), deleteProvider };

    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("ollama")],
      },
      providers: [makeStatus("ollama")],
    });

    render(withRuntimeConsole(<ProvidersView />, { state, actions }));

    const user = userEvent.setup();
    const trashBtn = screen.getByTitle("Remove Ollama");
    await user.click(trashBtn);

    expect(screen.getByRole("dialog", { name: "Remove provider?" })).toBeTruthy();
    expect(screen.getByText(/Existing chats stay in history/)).toBeTruthy();
    expect(screen.getByText(/matching connection is configured in the environment/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Remove provider" }));

    await waitFor(() => {
      expect(deleteProvider).toHaveBeenCalledWith("ollama");
    });
  });
});

describe("ProvidersView add provider modal", () => {
  function openAddModal() {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: emptySettingsConfig(),
      providers: [],
    });
    const actions = {
      ...createRuntimeConsoleActions(),
      createProvider: vi.fn(async () => undefined),
    };
    render(withRuntimeConsole(<ProvidersView />, { state, actions }));
    return { actions };
  }

  it("clicking 'Add provider' opens the modal on the Local tab", async () => {
    openAddModal();
    const user = userEvent.setup();
    // Two buttons: header + empty-state. Click the first.
    await user.click(screen.getAllByText("Add provider")[0]);
    // Ollama is local — its presence proves the Local tab is active by default.
    expect(screen.getByText("Ollama")).toBeTruthy();
    const dialog = screen.getByRole("dialog", { name: "Add provider" });
    expect(dialog.querySelector(".add-provider-picker-grid")).toHaveStyle({ display: "grid" });
    expect(dialog.querySelectorAll(".add-provider-picker-card").length).toBeGreaterThan(0);
  });

  it("associates visible labels with provider form fields", async () => {
    openAddModal();
    const user = userEvent.setup();
    await user.click(screen.getAllByText("Add provider")[0]);
    await user.click(screen.getByRole("button", { name: "Cloud" }));
    await user.click(within(screen.getByRole("dialog")).getByText("Anthropic", { exact: true }));

    expect(screen.getByLabelText("Name")).toHaveValue("Anthropic");
    expect(screen.getByLabelText(/Custom name/i)).toBeEnabled();
    expect(screen.getByLabelText(/^API Key/i)).toHaveAttribute("type", "password");
  });

  it("opens the modal on Cloud and skips local discovery in remote runtime mode", async () => {
    const state = createRuntimeConsoleFixture({
      session: { label: "Hosted" },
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
      providerPresets: presets,
      settingsConfig: emptySettingsConfig(),
      providers: [],
    });
    const actions = createRuntimeConsoleActions();
    const initialDiscoveryCalls = vi.mocked(discoverLocalProviders).mock.calls.length;

    render(withRuntimeConsole(<ProvidersView />, { state, actions }));
    const user = userEvent.setup();
    await user.click(screen.getAllByText("Add provider")[0]);

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Anthropic")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Local" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /Check local/i })).toBeNull();
    expect(within(dialog).queryByText(/request was blocked/i)).toBeNull();
    await waitFor(() => {
      expect(discoverLocalProviders).toHaveBeenCalledTimes(initialDiscoveryCalls);
    });
  });

  it("switching to the Cloud tab swaps the preset list", async () => {
    openAddModal();
    const user = userEvent.setup();
    await user.click(screen.getAllByText("Add provider")[0]);
    await user.click(screen.getByText("Cloud"));
    // Anthropic is cloud-only — appears only when the Cloud tab is active.
    expect(screen.getByText("Anthropic")).toBeTruthy();
  });

  it("highlights discovered local providers in the preset picker", async () => {
    openAddModal();
    const user = userEvent.setup();
    await user.click(screen.getAllByText("Add provider")[0]);

    await waitFor(() => {
      expect(screen.getByText("Running")).toBeTruthy();
    });
    expect(screen.getByText("Not detected")).toBeTruthy();
    expect(screen.getByText(/llama.cpp and LocalAI share port 8080/)).toBeTruthy();
  });

  it("picking a cloud preset prefills Name from the preset and locks the field", async () => {
    // Preset names are the catalog join key (brand color, default base
    // URL, docs link) and stay fixed. The Custom name field below is
    // what the operator uses to disambiguate two instances of the same
    // preset.
    openAddModal();
    const user = userEvent.setup();
    await user.click(screen.getAllByText("Add provider")[0]);
    await user.click(screen.getByText("Cloud"));
    await user.click(screen.getByText("Anthropic"));
    const nameInput = screen.getByPlaceholderText("My Provider") as HTMLInputElement;
    expect(nameInput.value).toBe("Anthropic");
    expect(nameInput.readOnly).toBe(true);
    // Custom name field is present and editable for the disambiguation flow.
    const customInput = screen.getByPlaceholderText(/Prod, Dev, Staging/i) as HTMLInputElement;
    expect(customInput.readOnly).toBe(false);
  });

  it("submitting the form calls createProvider with preset params", async () => {
    const createProvider = vi.fn(async () => undefined);
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: emptySettingsConfig(),
      providers: [],
    });
    const actions = { ...createRuntimeConsoleActions(), createProvider };
    render(withRuntimeConsole(<ProvidersView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getAllByText("Add provider")[0]);
    await user.click(screen.getByText("Cloud"));
    await user.click(screen.getByText("Anthropic"));

    const apiKeyInput = screen.getByLabelText(/^API Key/i) as HTMLInputElement;
    const add = within(screen.getByRole("dialog")).getByRole("button", { name: "Add provider" });
    expect(apiKeyInput).toBeRequired();
    expect(add).toBeDisabled();
    await user.type(apiKeyInput, "   ");
    expect(apiKeyInput).toHaveAccessibleDescription(/contains only spaces/);
    expect(add).toBeDisabled();
    await user.click(add);
    expect(createProvider).not.toHaveBeenCalled();
    await user.type(apiKeyInput, "sk-test ");
    expect(apiKeyInput).toBeValid();
    expect(add).toBeEnabled();

    await user.click(add);

    await waitFor(() => {
      expect(createProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Anthropic",
          preset_id: "anthropic",
          kind: "cloud",
          protocol: "openai",
          api_key: "sk-test",
        }),
      );
    });
  });

  it("marks provider API keys as non-login fields for browser autofill", async () => {
    openAddModal();
    const user = userEvent.setup();
    await user.click(screen.getAllByText("Add provider")[0]);
    await user.click(screen.getByText("Cloud"));
    await user.click(screen.getByText("Anthropic"));

    const apiKeyInput = screen.getByLabelText(/^API Key/i) as HTMLInputElement;

    expect(apiKeyInput).toHaveFocus();
    expect(apiKeyInput.name).toBe("hecate-provider-api-key");
    expect(apiKeyInput.autocomplete).toBe("new-password");
    expect(apiKeyInput).toHaveAttribute("data-1p-ignore", "true");
    expect(apiKeyInput).toHaveAttribute("data-lpignore", "true");
  });

  it("reopens the picker without focusing the previous provider form", async () => {
    openAddModal();
    const user = userEvent.setup();
    const add = screen.getAllByText("Add provider")[0];
    await user.click(add);
    await user.click(screen.getByText("Cloud"));
    await user.click(screen.getByText("Anthropic"));
    await user.type(screen.getByLabelText(/^API Key/i), "sample");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();

    const focusedInputs: string[] = [];
    function recordFocus(event: FocusEvent) {
      if (event.target instanceof HTMLInputElement) focusedInputs.push(event.target.type);
    }
    document.addEventListener("focusin", recordFocus);
    try {
      await user.click(add);
      expect(screen.getByText("Custom")).toBeVisible();
      expect(focusedInputs).toEqual([]);
    } finally {
      document.removeEventListener("focusin", recordFocus);
    }
  });

  it("keeps a custom endpoint in its own field when typing before the next frame", async () => {
    openAddModal();
    const user = userEvent.setup();
    await user.click(screen.getAllByText("Add provider")[0]);
    const frames: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (callback) => frames.push(callback);
    await user.click(screen.getByText("Custom"));
    const name = screen.getByLabelText("Name");
    const url = screen.getByLabelText("Endpoint URL");
    await user.clear(name);
    await user.type(name, "My Local");
    await user.click(url);
    for (const frame of frames.splice(0)) frame(0);
    await user.keyboard("http://127.0.0.1:9000/v1");

    expect(name).toHaveValue("My Local");
    expect(url).toHaveValue("http://127.0.0.1:9000/v1");
    expect(url).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "All providers" }));
    expect(screen.getByText("Custom").closest("button")).toHaveFocus();
  });

  it("requires a key for a custom cloud endpoint and resets it when switching to local", async () => {
    const { actions } = openAddModal();
    const user = userEvent.setup();
    await user.click(screen.getAllByText("Add provider")[0]);
    const dialog = within(screen.getByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: "Cloud" }));
    await user.click(dialog.getByText("Custom"));
    expect(dialog.getByLabelText("Name")).toHaveFocus();
    fireEvent.change(dialog.getByLabelText("Endpoint URL"), {
      target: { value: "https://api.example/v1" },
    });
    const add = dialog.getByRole("button", { name: "Add provider" });
    expect(add).toBeDisabled();
    const key = dialog.getByLabelText(/^API Key/i);
    expect(key).toBeRequired();
    fireEvent.change(key, { target: { value: "test-key" } });
    expect(add).toBeEnabled();

    await user.click(dialog.getByRole("button", { name: "All providers" }));
    await user.click(dialog.getByRole("button", { name: "Local" }));
    await user.click(dialog.getByText("Ollama"));
    expect(dialog.queryByLabelText(/^API Key/i)).toBeNull();
    await user.click(dialog.getByRole("button", { name: "Add provider" }));
    expect(actions.createProvider).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "local", api_key: undefined }),
    );
  });

  it("selects the default custom provider name once so typing replaces it", async () => {
    openAddModal();
    const user = userEvent.setup();
    await user.click(screen.getAllByText("Add provider")[0]);
    await user.click(screen.getByText("Custom"));
    const name = screen.getByLabelText<HTMLInputElement>("Name");
    expect(name).toHaveValue("Custom");
    expect(name).toHaveFocus();
    await user.keyboard("Demo");
    expect(name).toHaveValue("Demo");
    await user.click(screen.getByLabelText("Endpoint URL"));
    name.focus();
    expect(name.selectionStart).toBe(name.selectionEnd);
    await user.keyboard(" Local");
    expect(name).toHaveValue("Demo Local");
  });

  it("server error renders inline inside the modal", async () => {
    const createProvider = vi.fn(async () => {
      throw new Error('provider with id "anthropic" already exists');
    });
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: emptySettingsConfig(),
      providers: [],
    });
    const actions = { ...createRuntimeConsoleActions(), createProvider };
    render(withRuntimeConsole(<ProvidersView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getAllByText("Add provider")[0]);
    await user.click(screen.getByText("Cloud"));
    await user.click(screen.getByText("Anthropic"));
    await user.type(screen.getByLabelText(/^API Key/i), "sk-test");
    const addButtons = screen.getAllByText("Add provider");
    await user.click(addButtons[addButtons.length - 1]);

    await waitFor(() => {
      expect(screen.getByText(/already exists/)).toBeTruthy();
    });
  });
});

describe("ProvidersView edit modal", () => {
  it("clicking a row opens the edit modal with the provider name", async () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("anthropic", { kind: "cloud", credential_configured: true })],
      },
      providers: [makeStatus("anthropic", { kind: "cloud", healthy: true, status: "healthy" })],
    });
    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    const user = userEvent.setup();
    await user.click(screen.getByText("Anthropic"));
    // Modal title combines the provider name and kind so the operator
    // can tell whether they're editing a cloud or local provider.
    expect(screen.getByText("Anthropic · cloud")).toBeTruthy();
  });

  it("cloud row exposes an API key input that calls setProviderAPIKey", async () => {
    const setProviderAPIKey = vi.fn(async () => undefined);
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("anthropic", { kind: "cloud", credential_configured: true })],
      },
      providers: [makeStatus("anthropic", { kind: "cloud", healthy: true, status: "healthy" })],
    });
    const actions = { ...createRuntimeConsoleActions(), setProviderAPIKey };
    render(withRuntimeConsole(<ProvidersView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByText("Anthropic"));
    const keyInput = screen.getByPlaceholderText("••••••••") as HTMLInputElement;
    expect(keyInput.autocomplete).toBe("new-password");
    expect(keyInput).toHaveAttribute("data-form-type", "other");
    await user.type(keyInput, "sk-rotated");
    await user.click(screen.getByText("Update API key"));

    await waitFor(() => {
      expect(setProviderAPIKey).toHaveBeenCalledWith("anthropic", "sk-rotated");
    });
  });

  it("local row exposes an Endpoint URL input that calls setProviderBaseURL", async () => {
    const setProviderBaseURL = vi.fn(async () => undefined);
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [
          makeConfigured("ollama", { kind: "local", base_url: "http://127.0.0.1:11434/v1" }),
        ],
      },
      providers: [makeStatus("ollama", { kind: "local", healthy: true, status: "healthy" })],
    });
    const actions = { ...createRuntimeConsoleActions(), setProviderBaseURL };
    render(withRuntimeConsole(<ProvidersView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByText("Ollama"));
    const urlInput = screen.getByDisplayValue("http://127.0.0.1:11434/v1") as HTMLInputElement;
    await user.clear(urlInput);
    await user.type(urlInput, "http://192.168.1.10:11434/v1");
    await user.click(screen.getByText("Save URL"));

    await waitFor(() => {
      expect(setProviderBaseURL).toHaveBeenCalledWith("ollama", "http://192.168.1.10:11434/v1");
    });
  });

  it("Save URL is disabled when the URL matches the current base_url", async () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [
          makeConfigured("ollama", { kind: "local", base_url: "http://127.0.0.1:11434/v1" }),
        ],
      },
      providers: [makeStatus("ollama", { kind: "local", healthy: true, status: "healthy" })],
    });
    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    const user = userEvent.setup();
    await user.click(screen.getByText("Ollama"));
    const saveBtn = screen.getByText("Save URL").closest("button") as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
  });

  it("models list renders the default model with a 'default' badge", async () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("ollama", { kind: "local", default_model: "m1" })],
      },
      providers: [
        makeStatus("ollama", {
          kind: "local",
          healthy: true,
          status: "healthy",
          models: ["m1", "m2"],
          model_count: 2,
        }),
      ],
    });
    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    const user = userEvent.setup();
    await user.click(screen.getByText("Ollama"));
    expect(screen.getByText("m1")).toBeTruthy();
    expect(screen.getByText("m2")).toBeTruthy();
    // Only the default model row carries the badge.
    expect(screen.getByText("default")).toBeTruthy();
  });

  it("offers an explicit tool-support verification only for a ready unknown model", async () => {
    const verifyModelToolSupport = vi.fn(async () => ({
      ok: true,
      probe: {
        object: "model_tool_capability_probe",
        data: {
          provider: "ollama",
          model: "m2",
          capabilities: { tool_calling: "basic" },
          verification: { status: "supported" },
          performed: true,
        },
      },
    }));
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("ollama", { kind: "local", default_model: "m1" })],
      },
      providers: [
        makeStatus("ollama", {
          kind: "local",
          healthy: true,
          status: "healthy",
          routing_ready: true,
          models: ["m1", "m2", "m3", "m4", "m5"],
          model_count: 5,
        }),
      ],
      models: [
        {
          id: "m1",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            capabilities: { tool_calling: "basic" },
            readiness: { ready: true, routing_ready: true },
          },
        },
        {
          id: "m2",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            capabilities: { tool_calling: "unknown" },
            readiness: { ready: true, routing_ready: true },
          },
        },
        {
          id: "m3",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            capabilities: { tool_calling: "unknown" },
            readiness: { ready: false, routing_ready: false },
          },
        },
        {
          id: "m4",
          owned_by: "ollama",
          metadata: { provider: "ollama", capabilities: { tool_calling: "parallel" } },
        },
        {
          id: "m5",
          owned_by: "ollama-dev",
          metadata: {
            provider: "ollama-dev",
            capabilities: { tool_calling: "unknown" },
            readiness: { ready: true, routing_ready: true },
          },
        },
        {
          id: "m5",
          owned_by: "ollama",
          metadata: { provider: "ollama", capabilities: { tool_calling: "none" } },
        },
      ],
    });
    const actions = { ...createRuntimeConsoleActions(), verifyModelToolSupport };

    render(withRuntimeConsole(<ProvidersView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByText("Ollama"));
    const verify = screen.getByRole("button", { name: "Verify tool support" });
    expect(verify).toHaveAttribute(
      "title",
      expect.stringContaining("Hecate never executes the returned tool"),
    );
    expect(screen.getAllByText("Tool support available")).toHaveLength(2);
    expect(screen.getByText("Tool support unavailable")).toBeVisible();
    expect(screen.getAllByText("Tool support unknown")).toHaveLength(2);
    expect(verify).toHaveAccessibleDescription(/one provider request that may incur a charge/i);
    expect(verifyModelToolSupport).not.toHaveBeenCalled();

    await user.click(verify);
    expect(verifyModelToolSupport).toHaveBeenCalledWith("ollama", "m2");
  });

  it("shows model-specific progress while tool-support verification is in flight", async () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("ollama", { kind: "local" })],
      },
      providers: [
        makeStatus("ollama", {
          kind: "local",
          healthy: true,
          status: "healthy",
          routing_ready: true,
          models: ["m2"],
          model_count: 1,
        }),
      ],
      models: [
        {
          id: "m2",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            capabilities: {
              tool_calling: "unknown",
              tool_verification: { status: "testing" },
            },
            readiness: { ready: true, routing_ready: true },
          },
        },
      ],
      modelToolSupportLoadingByKey: new Map([[modelToolSupportKey("ollama", "m2"), true]]),
    });

    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    const user = userEvent.setup();
    await user.click(screen.getByText("Ollama"));
    expect(screen.getByText("Verifying tool support")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Verifying…" })).toBeDisabled();
  });

  it("shows accessible verification details and lets current no-tool metadata override an old success", async () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("ollama", { kind: "local" })],
      },
      providers: [
        makeStatus("ollama", {
          kind: "local",
          healthy: true,
          status: "healthy",
          routing_ready: true,
          models: ["m2"],
          model_count: 1,
        }),
      ],
      models: [
        {
          id: "m2",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            capabilities: {
              tool_calling: "none",
              tool_verification: {
                status: "supported",
                checked_at: "2026-07-21T10:00:00Z",
                expires_at: "2026-08-20T10:00:00Z",
                reason: "The fixed diagnostic tool call succeeded.",
              },
            },
            readiness: { ready: true, routing_ready: true },
          },
        },
      ],
    });

    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    const user = userEvent.setup();
    await user.click(screen.getByText("Ollama"));

    expect(screen.getByText("Tool support unavailable")).toBeTruthy();
    expect(screen.queryByText("Tool support verified")).toBeNull();
    const details = screen.getByRole("group", {
      name: "Tool support verification details for m2",
    });
    expect(within(details).getByText("Checked:")).toBeTruthy();
    expect(within(details).getByText("Expires:")).toBeTruthy();
    expect(within(details).getByText("Reason:")).toBeTruthy();
    expect(within(details).getByText("The fixed diagnostic tool call succeeded.")).toBeTruthy();
    expect(details.querySelectorAll("time")).toHaveLength(2);
  });

  it("lets current tool-capable metadata override an old negative verification", async () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("ollama", { kind: "local" })],
      },
      providers: [
        makeStatus("ollama", {
          kind: "local",
          healthy: true,
          status: "healthy",
          routing_ready: true,
          models: ["m2"],
          model_count: 1,
        }),
      ],
      models: [
        {
          id: "m2",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            capabilities: {
              tool_calling: "basic",
              tool_verification: { status: "unsupported" },
            },
            readiness: { ready: true, routing_ready: true },
          },
        },
      ],
    });

    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    const user = userEvent.setup();
    await user.click(screen.getByText("Ollama"));

    expect(screen.getByText("Tool support available")).toBeTruthy();
    expect(screen.queryByText("No tool support")).toBeNull();
  });

  it("keeps a failed tool-support verification inline with its model", async () => {
    const verifyModelToolSupport = vi.fn(async () => ({
      ok: false,
      error: "The selected provider/model is not available for verification.",
    }));
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("ollama", { kind: "local" })],
      },
      providers: [
        makeStatus("ollama", {
          kind: "local",
          healthy: true,
          status: "healthy",
          routing_ready: true,
          models: ["m2"],
          model_count: 1,
        }),
      ],
      models: [
        {
          id: "m2",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            capabilities: { tool_calling: "unknown" },
            readiness: { ready: true, routing_ready: true },
          },
        },
      ],
    });
    const actions = { ...createRuntimeConsoleActions(), verifyModelToolSupport };

    render(withRuntimeConsole(<ProvidersView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByText("Ollama"));
    await user.click(screen.getByRole("button", { name: "Verify tool support" }));
    const error = await screen.findByText(
      "The selected provider/model is not available for verification.",
    );
    expect(error).toHaveAttribute("role", "status");
  });

  it("does not offer tool-support verification for known or unready models", async () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("ollama", { kind: "local" })],
      },
      providers: [
        makeStatus("ollama", {
          kind: "local",
          healthy: true,
          status: "healthy",
          routing_ready: true,
          models: ["known", "not-ready"],
          model_count: 2,
        }),
      ],
      models: [
        {
          id: "known",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            capabilities: { tool_calling: "basic" },
            readiness: { ready: true, routing_ready: true },
          },
        },
        {
          id: "not-ready",
          owned_by: "ollama",
          metadata: {
            provider: "ollama",
            capabilities: { tool_calling: "unknown" },
            readiness: { ready: false, routing_ready: false },
          },
        },
      ],
    });

    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    const user = userEvent.setup();
    await user.click(screen.getByText("Ollama"));
    expect(screen.queryByRole("button", { name: "Verify tool support" })).toBeNull();
  });
});

describe("ProvidersView table renders", () => {
  it("keeps readiness in compact rows and moves diagnostics to the provider dialog", async () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [
          makeConfigured("anthropic", { kind: "cloud", credential_configured: true }),
          makeConfigured("ollama", { kind: "local" }),
        ],
      },
      providers: [
        makeStatus("ollama", {
          kind: "local",
          healthy: true,
          status: "healthy",
          routing_ready: true,
          credential_state: "not_required",
          models: ["llama3"],
          model_count: 1,
        }),
        makeStatus("anthropic", {
          kind: "cloud",
          healthy: true,
          status: "healthy",
          routing_ready: true,
          credential_state: "configured",
          models: ["claude-sonnet"],
          model_count: 1,
        }),
      ],
    });

    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    expect(screen.getByText("Anthropic")).toBeTruthy();
    expect(screen.getByText("Ollama")).toBeTruthy();
    const summary = screen.getByTestId("connections-readiness-summary");
    expect(within(summary).getByText("Model provider readiness")).toBeTruthy();
    expect(within(summary).getAllByText("2").length).toBeGreaterThanOrEqual(1);
    expect(
      within(summary).getByText("No configured provider setup issue needs repair."),
    ).toBeTruthy();
    expect(within(summary).getByTestId("connections-provider-readiness-meaning")).toHaveTextContent(
      "2 providers ready with 2 discovered models.",
    );

    const cloudTable = screen.getByTestId("connections-provider-table-cloud-providers");
    expect(
      within(cloudTable)
        .getAllByRole("columnheader")
        .map((th) => th.textContent),
    ).toEqual(["Name", "Readiness", "Models", "Actions"]);
    const open = within(cloudTable).getByRole("button", { name: "Provider Anthropic" });
    const anthropicRow = open.closest("tr")!;
    expect(anthropicRow).toHaveClass("connections-provider-row");
    expect(within(anthropicRow).getByText("Ready")).toBeTruthy();
    expect(within(anthropicRow).queryByText("Configured")).toBeNull();
    expect(anthropicRow.querySelector('[data-label="Models"]')).toBeTruthy();
    const removeButton = within(anthropicRow).getByRole("button", {
      name: "Remove provider Anthropic",
    });
    expect(removeButton).toHaveClass("provider-remove-button");
    expect(removeButton).toHaveTextContent("Remove");

    const keyCard = screen.getByTestId("anthropic-provider-key-card");
    const keyInput = within(keyCard).getByLabelText("Anthropic API key");
    expect(keyInput.parentElement).toHaveClass("anthropic-provider-key-controls");

    expect(screen.queryByRole("switch")).toBeNull();
    const user = userEvent.setup();
    open.focus();
    await user.keyboard("{Enter}");
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Configured")).toBeTruthy();
    expect(dialog.getByText(/Protocol: openai/)).toBeTruthy();
    expect(dialog.getByText("https://api.anthropic.com/v1")).toBeTruthy();
    expect(dialog.getByText("Checked")).toBeTruthy();
  });

  it("does not show default connection diagnostics on an unchecked named instance", async () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [
          makeConfigured("ollama-dev", {
            name: "ollama",
            preset_id: "ollama",
            custom_name: "Dev",
            kind: "local",
            base_url: "http://127.0.0.1:11435/v1",
          }),
          makeConfigured("ollama", { preset_id: "ollama" }),
        ],
      },
      providers: [makeStatus("ollama", { model_count: 7 })],
    });
    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );
    const dev = screen.getByRole("button", { name: "Provider Ollama (Dev)" });
    expect(within(dev.closest("tr")!).queryByText("7")).toBeNull();
    expect(
      within(screen.getByRole("button", { name: "Provider Ollama" }).closest("tr")!).getByText("7"),
    ).toBeTruthy();
    await userEvent.setup().click(dev);
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/ID: ollama-dev/)).toBeTruthy();
    expect(dialog.getByText("Not checked")).toBeTruthy();
    expect(dialog.getByText("Not required")).toBeTruthy();
  });

  it("uses preset names and runtime model counts for configured provider aliases", () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [
          makeConfigured("fireworks-ai", {
            name: "fireworks",
            preset_id: "fireworks",
            kind: "cloud",
            credential_configured: true,
            base_url: "",
          }),
        ],
      },
      providers: [
        makeStatus("fireworks", {
          kind: "cloud",
          healthy: true,
          status: "healthy",
          routing_ready: true,
          credential_state: "configured",
          models: ["accounts/fireworks/models/llama-v3p1-405b"],
          model_count: 1,
        }),
      ],
    });

    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    const row = screen.getByText("Fireworks AI").closest("tr");
    expect(row).toBeTruthy();
    expect(within(row!).queryByText("fireworks")).toBeNull();
    expect(within(row!).getByText("Ready")).toBeTruthy();
    expect(within(row!).getByText("1")).toBeTruthy();
  });

  it("uses canonical names and runtime model counts for stored provider aliases", () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [
          makeConfigured("fireworks-ai", {
            name: "fireworks",
            kind: "cloud",
            credential_configured: true,
            base_url: "https://api.fireworks.ai/inference/v1",
          }),
          makeConfigured("local-lmstudio", {
            name: "lmstudio",
            kind: "local",
            base_url: "http://127.0.0.1:1234/v1",
          }),
        ],
      },
      providers: [
        makeStatus("fireworks", {
          kind: "cloud",
          healthy: true,
          status: "healthy",
          routing_ready: true,
          credential_state: "configured",
          models: ["accounts/fireworks/models/deepseek-v3"],
          model_count: 50,
        }),
        makeStatus("lmstudio", {
          kind: "local",
          healthy: true,
          status: "healthy",
          routing_ready: true,
          credential_state: "not_required",
          models: ["qwen2.5-coder"],
          model_count: 1,
        }),
      ],
    });

    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    const fireworksRow = screen.getByText("Fireworks AI").closest("tr");
    const lmStudioRow = screen.getByText("LM Studio").closest("tr");
    expect(fireworksRow).toBeTruthy();
    expect(lmStudioRow).toBeTruthy();
    expect(within(fireworksRow!).queryByText("fireworks")).toBeNull();
    expect(within(fireworksRow!).getByText("50")).toBeTruthy();
    expect(within(lmStudioRow!).queryByText("lmstudio")).toBeNull();
    expect(within(lmStudioRow!).getByText("1")).toBeTruthy();
  });

  it("edits Fireworks account IDs and displays short model names", async () => {
    const setProviderAccountID = vi.fn(async () => undefined);
    const actions = { ...createRuntimeConsoleActions(), setProviderAccountID };
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [
          makeConfigured("fireworks-ai", {
            name: "fireworks",
            kind: "cloud",
            credential_configured: true,
            account_id: "team-alpha",
            base_url: "",
          }),
        ],
      },
      providers: [
        makeStatus("fireworks", {
          kind: "cloud",
          healthy: true,
          status: "healthy",
          routing_ready: true,
          credential_state: "configured",
          models: ["accounts/team-alpha/models/deepseek-v3"],
          model_count: 1,
        }),
      ],
    });
    const user = userEvent.setup();

    render(withRuntimeConsole(<ProvidersView />, { state, actions }));

    await user.click(screen.getByText("Fireworks AI"));

    expect(screen.getByRole("dialog", { name: "Fireworks AI · cloud" })).toBeTruthy();
    const accountInput = screen.getByLabelText("Fireworks account ID");
    expect(accountInput).toHaveValue("team-alpha");
    expect(screen.getByText("deepseek-v3")).toBeTruthy();
    expect(screen.queryByText("accounts/team-alpha/models/deepseek-v3")).toBeNull();

    await user.clear(accountInput);
    await user.type(accountInput, "team-beta");
    await user.click(screen.getByRole("button", { name: "Save account ID" }));

    await waitFor(() => {
      expect(setProviderAccountID).toHaveBeenCalledWith("fireworks-ai", "team-beta");
    });
  });

  it("surfaces readiness repair buttons from the summary card", async () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("anthropic", { kind: "cloud", credential_configured: false })],
      },
      providers: [
        makeStatus("anthropic", {
          kind: "cloud",
          healthy: true,
          status: "healthy",
          routing_ready: false,
          routing_blocked_reason: "credential_missing",
          readiness: {
            status: "blocked",
            reason: "credential_missing",
            message: "Anthropic needs an API key.",
            operator_action: "Add or rotate the provider API key in Connections.",
          },
          readiness_checks: [
            {
              name: "credentials",
              status: "blocked",
              reason: "credential_missing",
              message: "Missing key.",
            },
          ],
        }),
      ],
    });
    const user = userEvent.setup();

    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    expect(screen.getByText(/1 provider needs attention/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Open provider" }));
    expect(screen.getByText(/Anthropic · cloud/)).toBeTruthy();
  });

  it("lets the readiness summary refresh model discovery", async () => {
    const refreshProviders = vi.fn(async () => undefined);
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("ollama", { kind: "local" })],
      },
      providers: [
        makeStatus("ollama", {
          kind: "local",
          healthy: true,
          status: "healthy",
          routing_ready: false,
          routing_blocked_reason: "no_models",
          models: [],
          model_count: 0,
          readiness_checks: [
            {
              name: "models",
              status: "blocked",
              reason: "no_models",
              message: "No models were discovered.",
            },
          ],
        }),
      ],
    });
    const actions = { ...createRuntimeConsoleActions(), refreshProviders };
    const user = userEvent.setup();

    render(withRuntimeConsole(<ProvidersView />, { state, actions }));
    await waitFor(() => expect(refreshProviders).toHaveBeenCalledTimes(1));
    refreshProviders.mockClear();
    await user.click(screen.getByRole("button", { name: "Refresh providers" }));

    expect(refreshProviders).toHaveBeenCalledTimes(1);
  });

  it("refreshes provider readiness when configured providers are shown", async () => {
    const refreshProviders = vi.fn(async () => undefined);
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("ollama", { kind: "local" })],
      },
      providers: [],
    });
    const actions = { ...createRuntimeConsoleActions(), refreshProviders };

    render(withRuntimeConsole(<ProvidersView />, { state, actions }));
    expect(screen.getByRole("heading", { level: 1, name: "Connections" })).toBeVisible();

    await waitFor(() => expect(refreshProviders).toHaveBeenCalledTimes(1));
  });

  it("renders external-agent readiness and grants in the Connections workspace", async () => {
    const listChatGrants = vi.fn(async () => undefined);
    const actions = {
      ...createRuntimeConsoleActions(),
      listChatGrants,
    };
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("ollama", { kind: "local" })],
      },
      providers: [
        makeStatus("ollama", {
          kind: "local",
          healthy: true,
          status: "healthy",
          routing_ready: true,
          models: ["llama3"],
          model_count: 1,
        }),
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
          supports_authenticate: true,
          supports_logout: true,
        },
      ],
      agentAdapterHealthByID: new Map([
        [
          "codex",
          {
            adapter_id: "codex",
            status: "ready",
            stage: "ready",
            capabilities_known: true,
            supports_authenticate: true,
            supports_logout: true,
            supports_load_session: true,
            agent_info: {
              name: "codex-acp-adapter",
              title: "Codex ACP Adapter",
              version: "0.1.0-alpha.28",
              protocol_version: 2,
            },
            duration_ms: 42,
          },
        ],
      ]),
      chatGrants: [
        {
          id: "grant-1",
          scope: "session",
          adapter_id: "codex",
          tool_kind: "file_write",
          decision: "approve",
          workspace:
            "/Users/example/a-very-long-workspace-identifier-that-must-wrap-on-a-phone/project",
          granted_at: "2026-04-21T10:00:00Z",
        },
      ],
    });

    render(withRuntimeConsole(<ProvidersView />, { state, actions }));

    expect(await screen.findByTestId("external-agents-adapters")).toBeTruthy();
    const adapterRow = screen.getByTestId("external-agents-adapter-codex");
    expect(adapterRow.querySelector(".external-agent-metadata")).toBeTruthy();
    const grantRow = screen.getByTestId("external-agents-row-grant-1");
    expect(grantRow.querySelector(".external-agent-grant-metadata")).toHaveTextContent(
      "/Users/example/a-very-long-workspace-identifier-that-must-wrap-on-a-phone/project",
    );
    expect(screen.getByText("file write")).toBeTruthy();
    expect(screen.getByText("Codex ACP Adapter 0.1.0-alpha.28")).toBeTruthy();
    expect(within(adapterRow).getByText("last check")).toHaveTextContent("last check ACP v2");
    expect(listChatGrants).toHaveBeenCalled();
  });

  it("shows hosted credential setup for external agents in remote runtime mode", async () => {
    const copyCommand = vi.fn(async () => undefined);
    const probeAgentAdapter = vi.fn(async () => null);
    const state = createRuntimeConsoleFixture({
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
      session: { label: "Hosted" },
      providerPresets: presets,
      settingsConfig: emptySettingsConfig(),
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: false,
          status: "missing",
          cost_mode: "external",
          supports_authenticate: true,
          supports_logout: true,
          remote_credential_hint: "Set OPENAI_API_KEY or CODEX_API_KEY for hosted Codex.",
          credential_modes: [
            {
              id: "api_key",
              name: "API key",
              remote_allowed: true,
              env_keys: ["OPENAI_API_KEY", "CODEX_API_KEY"],
            },
          ],
        },
      ],
    });
    const actions = {
      ...createRuntimeConsoleActions(),
      copyCommand,
      probeAgentAdapter,
    };

    render(withRuntimeConsole(<ProvidersView />, { state, actions }));

    expect(await screen.findByText("Hosted credential")).toBeTruthy();
    expect(screen.getByText("Set OPENAI_API_KEY or CODEX_API_KEY for hosted Codex.")).toBeTruthy();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "OPENAI_API_KEY" }));
    expect(copyCommand).toHaveBeenCalledWith("OPENAI_API_KEY");

    const check = screen.getByRole("button", {
      name: "Check for Codex; opens a temporary ACP session and may execute the agent app",
    });
    expect(check).toHaveAttribute(
      "title",
      "Runs a short-lived Codex session check without sending a prompt",
    );
    await user.click(check);
    expect(probeAgentAdapter).toHaveBeenLastCalledWith("codex");
  });

  it("blocks submit when the typed Endpoint URL is already taken", async () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("ollama", { base_url: "http://127.0.0.1:11434/v1" })],
      },
      providers: [makeStatus("ollama")],
    });

    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    const user = userEvent.setup();
    // Open the Add modal, then pick "Custom" so the Endpoint URL field is editable.
    const addBtn = screen.getAllByText("Add provider").pop()!; // header button
    await user.click(addBtn);
    // Switch to the Local tab so the Custom flow lands on a kind whose
    // Endpoint URL field is shown by default.
    await user.click(screen.getByText("Custom"));

    // FormStep is redefined on every parent render, so per-keystroke
    // remounts make user.type drop characters. Paste-style fireEvent
    // sets the value in one shot, which is the realistic interaction
    // anyway (operators paste their endpoint URL).
    const urlInput = () =>
      screen.getByPlaceholderText("http://localhost:11434/v1") as HTMLInputElement;
    fireEvent.change(urlInput(), { target: { value: "http://127.0.0.1:11434/v1" } });

    await waitFor(() => {
      expect(screen.getByText(/Endpoint already used by/)).toBeTruthy();
    });
    expect(screen.getByText(/Choose another URL to continue\./)).toBeTruthy();
    expect(screen.getAllByText("Add provider").pop()).toBeDisabled();

    fireEvent.change(urlInput(), { target: { value: "http://127.0.0.1:9999/v1" } });
    expect(screen.queryByText(/Endpoint already used by/)).toBeNull();
    expect(screen.getAllByText("Add provider").pop()).not.toBeDisabled();
  });

  it("asks for a custom name when the selected preset id already exists", async () => {
    const createProvider = vi.fn(async () => undefined);
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [
          makeConfigured("llama-cpp", { name: "llama.cpp", base_url: "http://127.0.0.1:9090/v1" }),
        ],
      },
      providers: [makeStatus("llama-cpp")],
    });
    const actions = { ...createRuntimeConsoleActions(), createProvider };

    render(withRuntimeConsole(<ProvidersView />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getAllByText("Add provider")[0]);
    await user.click(screen.getAllByText("llama.cpp").pop()!);

    expect(screen.getByText(/llama\.cpp is already configured/)).toBeTruthy();
    expect(screen.getByText(/Add a custom name/)).toBeTruthy();
    expect(screen.getAllByText("Add provider").pop()).toBeDisabled();

    expect(screen.getByLabelText("Endpoint URL")).toHaveFocus();
    await user.type(screen.getByPlaceholderText(/Prod, Dev, Staging/i), "Dev");

    expect(screen.queryByText(/llama\.cpp is already configured/)).toBeNull();
    expect(screen.getAllByText("Add provider").pop()).not.toBeDisabled();
  });

  it("blocks submit when the custom name still collides with an existing provider id", async () => {
    const createProvider = vi.fn(async () => undefined);
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [
          makeConfigured("anthropic-dev", {
            name: "Anthropic",
            custom_name: "Dev",
            kind: "cloud",
            base_url: "https://api.anthropic-dev.example/v1",
          }),
        ],
      },
      providers: [makeStatus("anthropic-dev", { kind: "cloud" })],
    });
    const actions = { ...createRuntimeConsoleActions(), createProvider };

    render(withRuntimeConsole(<AddProviderModal open onClose={() => {}} />, { state, actions }));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Cloud" }));
    await user.click(within(screen.getByRole("dialog")).getByText("Anthropic", { exact: true }));

    fireEvent.change(screen.getByLabelText(/^API Key/i), { target: { value: "sk-test" } });
    const customNameInput = screen.getByPlaceholderText(/Prod, Dev, Staging/i);
    fireEvent.change(customNameInput, { target: { value: "Dev" } });

    expect(screen.getByText(/Custom name is already used by Anthropic \(Dev\)/)).toBeTruthy();
    expect(screen.getAllByText("Add provider").pop()).toBeDisabled();

    await user.clear(customNameInput);
    fireEvent.change(customNameInput, { target: { value: "Work" } });

    expect(screen.queryByText(/Custom name is already used/)).toBeNull();
    expect(screen.getAllByText("Add provider").pop()).not.toBeDisabled();
  });

  it("clears stale local discovery state every time the add-provider modal opens", async () => {
    vi.mocked(discoverLocalProviders)
      .mockRejectedValueOnce(new Error("local probe failed"))
      .mockResolvedValueOnce({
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
        ],
      });
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: emptySettingsConfig(),
    });
    const actions = createRuntimeConsoleActions();

    const { rerender } = render(
      withRuntimeConsole(<AddProviderModal open onClose={() => {}} />, { state, actions }),
    );
    expect(await screen.findByText("local probe failed")).toBeTruthy();

    rerender(
      withRuntimeConsole(<AddProviderModal open={false} onClose={() => {}} />, { state, actions }),
    );
    rerender(withRuntimeConsole(<AddProviderModal open onClose={() => {}} />, { state, actions }));

    await waitFor(() => expect(screen.queryByText("local probe failed")).toBeNull());
    expect(await screen.findByText("Running")).toBeTruthy();
  });

  it("ignores stale local discovery responses from a previous modal open", async () => {
    let resolveSlow: (value: Awaited<ReturnType<typeof discoverLocalProviders>>) => void = () => {};
    const slow = new Promise<Awaited<ReturnType<typeof discoverLocalProviders>>>((resolve) => {
      resolveSlow = resolve;
    });
    let resolveFast: (value: Awaited<ReturnType<typeof discoverLocalProviders>>) => void = () => {};
    const fast = new Promise<Awaited<ReturnType<typeof discoverLocalProviders>>>((resolve) => {
      resolveFast = resolve;
    });
    vi.mocked(discoverLocalProviders).mockReturnValueOnce(slow).mockReturnValueOnce(fast);
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: emptySettingsConfig(),
    });
    const actions = createRuntimeConsoleActions();
    const initialDiscoveryCalls = vi.mocked(discoverLocalProviders).mock.calls.length;

    const { rerender } = render(
      withRuntimeConsole(<AddProviderModal open onClose={() => {}} />, { state, actions }),
    );
    await waitFor(() =>
      expect(discoverLocalProviders).toHaveBeenCalledTimes(initialDiscoveryCalls + 1),
    );
    rerender(
      withRuntimeConsole(<AddProviderModal open={false} onClose={() => {}} />, { state, actions }),
    );
    rerender(withRuntimeConsole(<AddProviderModal open onClose={() => {}} />, { state, actions }));
    await waitFor(() =>
      expect(discoverLocalProviders).toHaveBeenCalledTimes(initialDiscoveryCalls + 2),
    );

    resolveFast({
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
      ],
    });
    expect(await screen.findByText("Running")).toBeTruthy();

    resolveSlow({
      object: "local_provider_discovery",
      data: [
        {
          preset_id: "lmstudio",
          name: "LM Studio",
          base_url: "http://127.0.0.1:1234/v1",
          probe_url: "http://127.0.0.1:1234/v1/models",
          status: "installed",
          command: "lms",
          command_available: true,
          command_path: "/Users/alice/.lmstudio/bin/lms",
          http_available: false,
          model_count: 0,
          models: [],
        },
      ],
    });
    await waitFor(() => expect(screen.queryByText("LM Studio")).toBeNull());
    expect(screen.getByText("Running")).toBeTruthy();
  });

  it("does not steal focus back to Endpoint URL after typing in Custom name", async () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: emptySettingsConfig(),
      providers: [],
    });

    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    const user = userEvent.setup();
    await user.click(screen.getAllByText("Add provider")[0]);
    await user.click(screen.getByText("Ollama"));
    const customNameInput = screen.getByPlaceholderText(/Prod, Dev, Staging/i) as HTMLInputElement;
    await user.click(customNameInput);
    await user.type(customNameInput, "Dev");

    expect(document.activeElement).toBe(customNameInput);
    expect((screen.getByDisplayValue("http://127.0.0.1:11434/v1") as HTMLInputElement).value).toBe(
      "http://127.0.0.1:11434/v1",
    );
  });

  it("shows a compact discovery-pending badge for configured providers without runtime model status", () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [
          makeConfigured("lmstudio", { kind: "local", base_url: "http://127.0.0.1:1234/v1" }),
        ],
      },
      providers: [],
    });

    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    expect(screen.getAllByText(/lmstudio/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Not checked").length).toBeGreaterThan(0);
    expect(screen.queryByText(/has not received a current readiness check/i)).toBeNull();
  });

  it("shows provider health diagnostics and last errors", async () => {
    const state = createRuntimeConsoleFixture({
      session: localSession,
      providerPresets: presets,
      settingsConfig: {
        ...emptySettingsConfig(),
        providers: [makeConfigured("ollama")],
      },
      providers: [
        makeStatus("ollama", {
          healthy: false,
          status: "open",
          last_error: "connect: connection refused",
          last_error_class: "rate_limit",
          model_count: 1,
          credential_state: "not_required",
          routing_ready: false,
          routing_blocked_reason: "provider_rate_limited",
          readiness: {
            status: "blocked",
            reason: "provider_rate_limited",
            message: "Ollama is temporarily unavailable because it is rate limited.",
            operator_action: "Wait for cooldown or route to another local provider.",
          },
          readiness_checks: [
            {
              name: "credentials",
              status: "ok",
              reason: "not_required",
              message: "No credentials are required for this provider.",
            },
            {
              name: "models",
              status: "ok",
              reason: "models_discovered",
              message: "1 model discovered.",
            },
            {
              name: "health",
              status: "blocked",
              reason: "provider_rate_limited",
              message: "Provider is cooling down after an upstream rate limit.",
              operator_action: "Use the backend-provided repair action.",
            },
            {
              name: "routing",
              status: "blocked",
              reason: "provider_rate_limited",
              message: "Routing is blocked while the provider cools down after a rate limit.",
            },
          ],
          discovery_source: "live",
          last_checked_at: "2026-04-29T10:00:00Z",
          open_until: "2026-04-29T10:01:00Z",
          last_latency_ms: 980,
          consecutive_failures: 1,
          total_failures: 4,
          rate_limits: 2,
        }),
      ],
    });

    render(
      withRuntimeConsole(<ProvidersView />, { state, actions: createRuntimeConsoleActions() }),
    );

    // Health column shows "Down" for circuit-open providers.
    expect(screen.getByText("Down")).toBeTruthy();

    const user = userEvent.setup();
    await user.click(screen.getByText("Ollama"));

    expect(screen.getByText(/Circuit open/)).toBeTruthy();
    expect(within(screen.getByRole("dialog")).getByText("Readiness")).toBeTruthy();
    expect(screen.getByText("Readiness summary")).toBeTruthy();
    expect(
      screen.getByText("Ollama is temporarily unavailable because it is rate limited."),
    ).toBeTruthy();
    expect(
      screen.getByText("Next: Wait for cooldown or route to another local provider."),
    ).toBeTruthy();
    expect(screen.getAllByText("Credentials").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Models").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Health").length).toBeGreaterThan(0);
    expect(screen.getByText("Routing")).toBeTruthy();
    expect(
      screen.getByText("Routing is blocked while the provider cools down after a rate limit."),
    ).toBeTruthy();
    expect(screen.getByText("Next: Use the backend-provided repair action.")).toBeTruthy();
    expect(
      screen.getAllByText(/Next: Wait for cooldown or temporarily route to another provider/)
        .length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("Diagnostics")).toBeTruthy();
    expect(screen.getByText("connect: connection refused")).toBeTruthy();
    expect(screen.getAllByText("Not required").length).toBeGreaterThan(0);
    expect(screen.getByText(/discovery:/)).toBeTruthy();
    expect(screen.getByText(/error class:/)).toBeTruthy();
    expect(screen.getByText(/last latency:/)).toBeTruthy();
    expect(screen.getByText(/totals:/)).toBeTruthy();
    expect(screen.getByText("Checked")).toBeTruthy();
  });
});
