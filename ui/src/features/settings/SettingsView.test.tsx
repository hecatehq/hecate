import { StrictMode, useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  createAgentPreset,
  deleteAgentPreset,
  getAgentPresets,
  getBrowserSettings,
  getDictationOptions,
  getPlugins,
  updateAgentPreset,
} from "../../lib/api";
import { ConnectionsPanel } from "../connections/ConnectionsPanel";
import { SettingsView } from "./SettingsView";
import {
  createRuntimeConsoleActions,
  createRuntimeConsoleFixture,
  createRuntimeHostFixture,
} from "../../test/runtime-console-fixture";
import { withRuntimeConsole } from "../../test/runtime-console-render";

const tauriInvokeMock = vi.hoisted(() => vi.fn());
const openURLMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: openURLMock }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => tauriInvokeMock(cmd, args),
}));

vi.mock("../../lib/api", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getDictationOptions: vi.fn(),
  getPlugins: vi.fn(),
  getAgentPresets: vi.fn(),
  getBrowserSettings: vi.fn(),
  createAgentPreset: vi.fn(),
  updateAgentPreset: vi.fn(),
  deleteAgentPreset: vi.fn(),
}));

function setup(stateOverrides = {}, actionOverrides = {}) {
  const state = createRuntimeConsoleFixture(stateOverrides);
  const actions = { ...createRuntimeConsoleActions(), ...actionOverrides };
  const user = userEvent.setup();
  return { state, actions, user };
}

function capability(id: string, name: string, status = "supported") {
  return {
    id,
    name,
    status,
    description: `${name} support`,
  };
}

beforeEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
  Reflect.deleteProperty(window, "__TAURI__");
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  tauriInvokeMock.mockReset();
  openURLMock.mockReset();
  vi.mocked(getDictationOptions).mockReset();
  vi.mocked(getDictationOptions).mockResolvedValue({ object: "dictation_options", data: [] });
  vi.mocked(getPlugins).mockReset();
  vi.mocked(getPlugins).mockResolvedValue({ object: "plugins", data: [] });
  vi.mocked(getAgentPresets).mockReset();
  vi.mocked(getAgentPresets).mockResolvedValue({ object: "agent_presets", data: [] });
  vi.mocked(getBrowserSettings).mockResolvedValue({
    object: "browser_settings",
    data: {
      readiness: { available: false, status: "not_configured", message: "No browser selected." },
      source: "none",
      candidates: [],
      backend: "memory",
    },
  });
  vi.mocked(createAgentPreset).mockReset();
  vi.mocked(updateAgentPreset).mockReset();
  vi.mocked(deleteAgentPreset).mockReset();
  vi.mocked(deleteAgentPreset).mockResolvedValue();
  sessionStorage.removeItem("hecate.settingsFocus");
  sessionStorage.removeItem("hecate.connectionsFocus");
});

// Connections is now a top-level workspace; Settings keeps
// configuration that does not belong to a runtime connection surface.
// Policy and MCP Cache were removed (single-user mode dropped tenant/role
// gating and the MCP cache was pure informational stats). Usage lives
// in the Usage workspace.
describe("SettingsView", () => {
  it("exposes global work policy management without requiring a Project", async () => {
    vi.mocked(getAgentPresets).mockResolvedValue({
      object: "agent_presets",
      data: [
        {
          id: "implementation",
          name: "Implementation",
          surface: "hecate_task",
          tools_enabled: true,
          writes_allowed: true,
          network_allowed: false,
          browser_interactions_allowed: false,
          approval_policy: "require",
          project_memory_policy: "inherit",
          context_source_policy: "inherit",
        },
      ],
    });
    const { state, actions, user } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    expect(await screen.findByText("1 saved")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Manage policies/i }));
    expect(screen.getByRole("dialog", { name: "Work policies" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Implementation" })).toBeTruthy();
    expect(screen.getByText(/Standalone Tasks do not activate them/i)).toBeTruthy();
  });

  it("renders maintenance cleanup without legacy tabs", () => {
    const { state, actions } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));
    expect(screen.getByText("Maintenance")).toBeTruthy();
    expect(screen.getByText(/Clean up old local runtime data/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retention" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pricing" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Connections" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Model capabilities" })).toBeNull();
    expect(screen.queryByTestId("desktop-cloud-connection")).toBeNull();
  });

  it("starts on the cleanup controls", () => {
    const { state, actions } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));
    expect(screen.getByText(/Run cleanup/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Clean up now/i })).toBeTruthy();
  });

  it("triggers a retention-runs fetch on mount", () => {
    // Retention runs are no longer in the boot-time dashboard
    // snapshot — the view is responsible for asking once it's on
    // screen. Without this effect the list stays empty forever.
    const loadRetentionRuns = vi.fn().mockResolvedValue(undefined);
    const { state, actions } = setup({}, { loadRetentionRuns });
    render(withRuntimeConsole(<SettingsView />, { state, actions }));
    expect(loadRetentionRuns).toHaveBeenCalledTimes(1);
  });

  it("renders plugin registry records for operator inspection", async () => {
    vi.mocked(getPlugins).mockResolvedValue({
      object: "plugins",
      data: [
        {
          id: "github",
          name: "GitHub",
          description: "Read and link GitHub work.",
          version: "0.1.0",
          source_kind: "local_path",
          source_ref: "/plugins/github/plugin.json",
          manifest_schema_version: "hecate.plugin.v0",
          manifest_digest: "sha256:abc",
          requested_permissions: [{ value: "network:github.com", classification: "advisory" }],
          registry_state: "valid",
          enabled: false,
          warnings: [],
          capabilities: [
            {
              id: "issues",
              kind: "connector",
              display_name: "Issues",
              requested_permissions: [{ value: "secret:github_token", classification: "advisory" }],
              enabled: true,
            },
            {
              id: "github",
              kind: "mcp_server",
              display_name: "GitHub MCP",
              enabled: true,
              mcp_server: {
                name: "github",
                transport: "stdio",
                command: "npx",
                args: ["-y", "@modelcontextprotocol/server-github"],
                env: { GITHUB_TOKEN: "$GITHUB_TOKEN" },
                approval_policy: "require_approval",
              },
            },
          ],
          auth: [
            {
              capability_id: "issues",
              requested_name: "github_token",
              kind: "token",
              status: "unknown",
            },
          ],
          installed_at: "2026-06-18T10:00:00Z",
          updated_at: "2026-06-18T10:00:00Z",
        },
      ],
    });
    const { state, actions } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    expect(await screen.findByText("GitHub")).toBeTruthy();
    expect(screen.getByText("github@0.1.0")).toBeTruthy();
    expect(screen.getByText(/2 capabilities/i)).toBeTruthy();
    expect(
      screen.getByText(/MCP github · stdio: npx -y @modelcontextprotocol\/server-github/i),
    ).toBeTruthy();
    expect(screen.getByText(/Unresolved auth: github_token/i)).toBeTruthy();
  });

  it("shows controlled-instance context instead of host-local settings in remote runtime mode", async () => {
    const { state, actions } = setup({
      sessionInfo: {
        role: "operator",
        runtime_host: createRuntimeHostFixture({
          label: "Dogfood Runtime",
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
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    const context = screen.getByTestId("remote-runtime-settings");
    expect(within(context).getByText("Controlled instance")).toBeTruthy();
    expect(within(context).getByText(/This window supervises Dogfood Runtime/i)).toBeTruthy();
    expect(within(context).getByText(/Host-local controls/i)).toBeTruthy();
    await waitFor(() => expect(getPlugins).not.toHaveBeenCalled());
    expect(screen.queryByTestId("desktop-cloud-connection")).toBeNull();
    expect(screen.queryByText("Plugins")).toBeNull();
    expect(screen.getByText(/Clean up old runtime data on Dogfood Runtime/i)).toBeTruthy();
    expect(screen.getByText("Reset remote runtime data unavailable")).toBeTruthy();
  });

  it("treats a forbidden plugin registry probe as local-only", async () => {
    vi.mocked(getPlugins).mockRejectedValueOnce(
      new ApiError("The request was blocked.", 403, "forbidden"),
    );
    const { state, actions } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    expect(
      await screen.findByText(
        /Plugin registry inspection is available only from a local Hecate runtime/i,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/The request was blocked/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
  });

  it("starts native Hecate Cloud sign-in without requiring hec", async () => {
    Reflect.set(window, "__TAURI_INTERNALS__", {});
    tauriInvokeMock
      .mockResolvedValueOnce({
        available: true,
        restoring: false,
        phase: "disconnected",
        running: false,
        authorizing: false,
        signed_in: false,
        gateway_ready: true,
        auto_start_enabled: false,
        account_email: null,
        cloud_url: "https://console.hecatehq.com",
        base_url: "http://127.0.0.1:54321",
        message: "Sign in to use this Hecate from another device.",
        last_error: null,
      })
      .mockResolvedValueOnce({
        available: true,
        restoring: false,
        phase: "authorizing",
        running: false,
        authorizing: true,
        signed_in: false,
        gateway_ready: true,
        auto_start_enabled: false,
        account_email: null,
        cloud_url: "https://console.hecatehq.com",
        base_url: "http://127.0.0.1:54321",
        message: "Check your browser to approve this sign-in. Hecate will update automatically.",
        last_error: null,
      });
    const { state, actions, user } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    const section = await screen.findByTestId("desktop-cloud-connection");
    expect(within(section).getByText("Hecate Cloud account")).toBeTruthy();
    expect(
      within(section).getByText(
        "Sign in to open Cloud runtimes and other computers. Remote access controls whether this computer can be opened elsewhere.",
      ),
    ).toBeTruthy();
    expect(within(section).getByText(/Remote access to this computer stays off/i)).toBeTruthy();
    expect(within(section).queryByText(/hec CLI/i)).toBeNull();

    await user.click(within(section).getByRole("button", { name: "Sign in to Hecate Cloud" }));

    expect(tauriInvokeMock).toHaveBeenNthCalledWith(1, "cloud_connection_status", undefined);
    expect(tauriInvokeMock).toHaveBeenNthCalledWith(2, "cloud_account_sign_in", undefined);
    expect(await within(section).findByText("Finish signing in")).toBeTruthy();
    expect(
      within(section).getByText(
        "Check your browser to approve this sign-in. Hecate will update automatically.",
      ),
    ).toBeTruthy();
    expect(within(section).queryByText("ABCD-EFGH")).toBeNull();
    expect(within(section).getByRole("button", { name: "Open browser again" })).toBeTruthy();
    expect(within(section).getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(
      within(section).queryByRole("status", {
        name: "Verification code",
      }),
    ).toBeNull();
  });

  it("keeps account actions hidden while secure credentials restore", async () => {
    vi.useFakeTimers();
    Reflect.set(window, "__TAURI_INTERNALS__", {});
    let statusReads = 0;
    tauriInvokeMock.mockImplementation((command: string) => {
      if (command === "cloud_connection_status") {
        statusReads += 1;
        return Promise.resolve({
          available: true,
          restoring: statusReads === 1,
          phase: "disconnected",
          running: false,
          authorizing: false,
          signed_in: statusReads > 1,
          gateway_ready: true,
          auto_start_enabled: false,
          account_email: statusReads > 1 ? "alice@example.com" : null,
          cloud_url: "https://console.hecatehq.com",
          base_url: "http://127.0.0.1:54321",
          message: statusReads === 1 ? "Checking Hecate Cloud account..." : "Remote access is off.",
          last_error: null,
        });
      }
      if (command === "cloud_runtime_connections") return Promise.resolve([]);
      throw new Error(`Unexpected command: ${command}`);
    });
    const { state, actions } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));
    await act(async () => {
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
    });

    const section = screen.getByTestId("desktop-cloud-connection");
    expect(within(section).getByText("Checking Hecate Cloud account…")).toBeTruthy();
    expect(within(section).queryByRole("button", { name: "Sign in to Hecate Cloud" })).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(1000);
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
    });
    expect(statusReads).toBe(3);
    expect(within(section).getByText("alice@example.com")).toBeTruthy();
    expect(within(section).getByRole("button", { name: "Sign out" })).toBeTruthy();
  });

  it("lets the user retry a failed initial Hecate Cloud status read", async () => {
    Reflect.set(window, "__TAURI_INTERNALS__", {});
    tauriInvokeMock
      .mockRejectedValueOnce(new Error("Hecate Cloud status could not be read."))
      .mockResolvedValueOnce({
        available: true,
        restoring: false,
        phase: "disconnected",
        running: false,
        authorizing: false,
        signed_in: false,
        gateway_ready: true,
        auto_start_enabled: false,
        account_email: null,
        cloud_url: "https://console.hecatehq.com",
        base_url: "http://127.0.0.1:54321",
        message: "Sign in to Hecate Cloud.",
        last_error: null,
      });
    const { state, actions, user } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    const section = await screen.findByTestId("desktop-cloud-connection");
    expect(await within(section).findByText("Hecate Cloud unavailable")).toBeTruthy();
    expect(within(section).getByText("Hecate Cloud status could not be read.")).toBeTruthy();

    await user.click(within(section).getByRole("button", { name: "Retry" }));

    expect(
      await within(section).findByRole("button", { name: "Sign in to Hecate Cloud" }),
    ).toBeTruthy();
    expect(tauriInvokeMock).toHaveBeenCalledTimes(2);
  });

  it("explains an unavailable native Hecate Cloud status and offers retry", async () => {
    Reflect.set(window, "__TAURI_INTERNALS__", {});
    tauriInvokeMock.mockResolvedValue({
      available: false,
      restoring: false,
      phase: "error",
      running: false,
      authorizing: false,
      signed_in: false,
      gateway_ready: true,
      auto_start_enabled: false,
      account_email: null,
      cloud_url: "https://invalid.hecate.invalid",
      base_url: "http://127.0.0.1:54321",
      message: "Remote access state is unavailable.",
      last_error: null,
    });
    const { state, actions } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    const section = await screen.findByTestId("desktop-cloud-connection");
    expect(await within(section).findByText("Hecate Cloud unavailable")).toBeTruthy();
    expect(within(section).getByText("Remote access state is unavailable.")).toBeTruthy();
    expect(within(section).getByRole("button", { name: "Retry" })).toBeEnabled();
    expect(within(section).queryByRole("button", { name: "Sign in to Hecate Cloud" })).toBeNull();
  });

  it("shows native retry guidance when saved credential verification is paused", async () => {
    Reflect.set(window, "__TAURI_INTERNALS__", {});
    const outageMessage =
      "Hecate Cloud is temporarily unavailable. Automatic checks will resume after the waiting period.";
    tauriInvokeMock.mockResolvedValue({
      available: true,
      restoring: false,
      phase: "error",
      running: false,
      authorizing: false,
      signed_in: false,
      gateway_ready: true,
      auto_start_enabled: false,
      account_email: null,
      cloud_url: "https://console.hecatehq.com",
      base_url: "http://127.0.0.1:54321",
      message: outageMessage,
      last_error: "Hecate Cloud is temporarily unavailable.",
      retry_after_seconds: 30,
    });
    const { state, actions } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    const section = await screen.findByTestId("desktop-cloud-connection");
    expect(await within(section).findByText(outageMessage)).toBeTruthy();
    expect(within(section).queryByText(/Remote access to this computer stays off/i)).toBeNull();
    expect(within(section).queryByRole("alert")).toBeNull();
  });

  it("keeps the account signed in and pauses the first instance read during a Cloud outage", async () => {
    vi.useFakeTimers();
    Reflect.set(window, "__TAURI_INTERNALS__", {});
    const outageMessage =
      "Hecate Cloud is temporarily unavailable. Automatic checks will resume after the waiting period.";
    tauriInvokeMock.mockResolvedValue({
      available: true,
      restoring: false,
      phase: "connected",
      running: true,
      authorizing: false,
      signed_in: true,
      gateway_ready: true,
      auto_start_enabled: true,
      account_email: "alice@example.com",
      cloud_url: "https://console.hecatehq.com",
      base_url: "http://127.0.0.1:54321",
      message: outageMessage,
      last_error: "Hecate Cloud is temporarily unavailable.",
      retry_after_seconds: 30,
    });
    const { state, actions } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    await act(async () => {
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
    });
    const accountSection = screen.getByTestId("desktop-cloud-connection");
    const runtimeSection = screen.getByTestId("desktop-cloud-runtimes");
    expect(within(accountSection).getByText("alice@example.com")).toBeTruthy();
    expect(within(accountSection).getByText(outageMessage)).toBeTruthy();
    expect(within(accountSection).getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(within(accountSection).queryByRole("alert")).toBeNull();
    expect(
      within(runtimeSection).getByText(
        "Connection refresh is paused. Hecate will try again automatically.",
      ),
    ).toBeTruthy();
    expect(within(runtimeSection).getByRole("button", { name: "Refresh" })).toBeDisabled();
    expect(tauriInvokeMock).toHaveBeenCalledTimes(1);
    expect(tauriInvokeMock).toHaveBeenCalledWith("cloud_connection_status", undefined);
  });

  it("does not let a stale account poll undo sign-out", async () => {
    vi.useFakeTimers();
    Reflect.set(window, "__TAURI_INTERNALS__", {});
    const signedInStatus = {
      available: true,
      restoring: false,
      phase: "reconnecting",
      running: false,
      authorizing: false,
      signed_in: true,
      gateway_ready: true,
      auto_start_enabled: true,
      account_email: "alice@example.com",
      cloud_url: "https://console.hecatehq.com",
      base_url: "http://127.0.0.1:54321",
      message: "Reconnecting to Hecate Cloud.",
      last_error: null,
    };
    const signedOutStatus = {
      ...signedInStatus,
      phase: "disconnected",
      signed_in: false,
      auto_start_enabled: false,
      account_email: null,
      message: "Signed out of Hecate Cloud.",
    };
    let statusReads = 0;
    let resolveStaleStatus: ((value: typeof signedInStatus) => void) | undefined;
    tauriInvokeMock.mockImplementation((command: string) => {
      if (command === "cloud_connection_status") {
        statusReads += 1;
        if (statusReads === 1) return Promise.resolve(signedInStatus);
        return new Promise<typeof signedInStatus>((resolve) => {
          resolveStaleStatus = resolve;
        });
      }
      if (command === "cloud_runtime_connections") return Promise.resolve([]);
      if (command === "cloud_connection_sign_out") return Promise.resolve(signedOutStatus);
      throw new Error(`Unexpected command: ${command}`);
    });
    const { state, actions } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));
    await act(async () => {
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
    });

    const section = screen.getByTestId("desktop-cloud-connection");
    expect(within(section).getByRole("button", { name: "Sign out" })).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(statusReads).toBe(2);

    fireEvent.click(within(section).getByRole("button", { name: "Sign out" }));
    await act(async () => {
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
    });
    expect(within(section).getByRole("button", { name: "Sign in to Hecate Cloud" })).toBeTruthy();

    await act(async () => {
      resolveStaleStatus?.(signedInStatus);
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
    });
    expect(within(section).getByRole("button", { name: "Sign in to Hecate Cloud" })).toBeTruthy();
    expect(screen.queryByTestId("desktop-cloud-runtimes")).toBeNull();
  });

  it("does not let a child account refresh undo sign-out", async () => {
    Reflect.set(window, "__TAURI_INTERNALS__", {});
    const signedInStatus = {
      available: true,
      restoring: false,
      phase: "disconnected",
      running: false,
      authorizing: false,
      signed_in: true,
      gateway_ready: true,
      auto_start_enabled: false,
      account_email: "alice@example.com",
      cloud_url: "https://console.hecatehq.com",
      base_url: "http://127.0.0.1:54321",
      message: "Remote access is off.",
      last_error: null,
    };
    const signedOutStatus = {
      ...signedInStatus,
      signed_in: false,
      account_email: null,
      message: "Signed out of Hecate Cloud.",
    };
    let statusReads = 0;
    let resolveChildRefresh: ((value: typeof signedInStatus) => void) | undefined;
    tauriInvokeMock.mockImplementation((command: string) => {
      if (command === "cloud_connection_status") {
        statusReads += 1;
        if (statusReads === 1) return Promise.resolve(signedInStatus);
        return new Promise<typeof signedInStatus>((resolve) => {
          resolveChildRefresh = resolve;
        });
      }
      if (command === "cloud_runtime_connections") {
        return Promise.reject(new Error("Your Hecate Cloud session expired."));
      }
      if (command === "cloud_connection_sign_out") return Promise.resolve(signedOutStatus);
      throw new Error(`Unexpected command: ${command}`);
    });
    const { state, actions, user } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    const section = await screen.findByTestId("desktop-cloud-connection");
    await waitFor(() => expect(statusReads).toBe(2));
    await user.click(within(section).getByRole("button", { name: "Sign out" }));
    expect(
      await within(section).findByRole("button", { name: "Sign in to Hecate Cloud" }),
    ).toBeTruthy();

    await act(async () => {
      resolveChildRefresh?.(signedInStatus);
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
    });
    expect(within(section).getByRole("button", { name: "Sign in to Hecate Cloud" })).toBeTruthy();
    expect(screen.queryByTestId("desktop-cloud-runtimes")).toBeNull();
  });

  it("lets a signed-in user enable remote access and sign out", async () => {
    Reflect.set(window, "__TAURI_INTERNALS__", {});
    tauriInvokeMock.mockImplementation((command: string) => {
      if (command === "cloud_connection_status") {
        return Promise.resolve({
          available: true,
          restoring: false,
          phase: "disconnected",
          running: false,
          authorizing: false,
          signed_in: true,
          gateway_ready: true,
          auto_start_enabled: false,
          account_email: "alice@example.com",
          cloud_url: "https://console.hecatehq.com",
          base_url: "http://127.0.0.1:54321",
          message: "Remote access is off.",
          last_error: null,
        });
      }
      if (command === "cloud_runtime_connections") return Promise.resolve([]);
      if (command === "cloud_connection_start") {
        return Promise.resolve({
          available: true,
          restoring: false,
          phase: "connected",
          running: true,
          authorizing: false,
          signed_in: true,
          gateway_ready: true,
          auto_start_enabled: true,
          account_email: "alice@example.com",
          cloud_url: "https://console.hecatehq.com",
          base_url: "http://127.0.0.1:54321",
          message: "Remote access is on.",
          last_error: null,
        });
      }
      if (command === "cloud_connection_sign_out") {
        return Promise.resolve({
          available: true,
          restoring: false,
          phase: "disconnected",
          running: false,
          authorizing: false,
          signed_in: false,
          gateway_ready: true,
          auto_start_enabled: false,
          account_email: null,
          cloud_url: "https://console.hecatehq.com",
          base_url: "http://127.0.0.1:54321",
          message: "Signed out of Hecate Cloud.",
          last_error: null,
        });
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const { state, actions, user } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    const section = await screen.findByTestId("desktop-cloud-connection");
    expect(await within(section).findByText("alice@example.com")).toBeTruthy();
    await user.click(
      within(section).getByRole("switch", { name: "Remote access for this computer" }),
    );
    expect(tauriInvokeMock).toHaveBeenCalledWith("cloud_connection_start", undefined);
    expect(await within(section).findByText("Connected")).toBeTruthy();

    await user.click(within(section).getByRole("button", { name: "Sign out" }));
    expect(tauriInvokeMock).toHaveBeenCalledWith("cloud_connection_sign_out", undefined);
    expect(
      await within(section).findByRole("button", { name: "Sign in to Hecate Cloud" }),
    ).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId("desktop-cloud-runtimes")).toBeNull());
  });

  it("picks a controllable Hecate instance and omits stale computers", async () => {
    Reflect.set(window, "__TAURI_INTERNALS__", {});
    tauriInvokeMock.mockImplementation((command: string) => {
      if (command === "cloud_connection_status") {
        return Promise.resolve({
          available: true,
          restoring: false,
          phase: "disconnected",
          running: false,
          authorizing: false,
          signed_in: true,
          gateway_ready: true,
          auto_start_enabled: false,
          account_email: "alice@example.com",
          cloud_url: "https://console.hecatehq.com",
          base_url: "http://127.0.0.1:54321",
          message: "Remote access is off.",
          last_error: null,
        });
      }
      if (command === "cloud_runtime_connections") {
        return Promise.resolve([
          {
            id: "runtime_online",
            kind: "hosted_runtime",
            org_id: "org_1",
            project_id: "project_1",
            name: "Production",
            status: "online",
            reachable: true,
            can_start: false,
            remote_enabled: false,
            version: "0.5.0-alpha.5",
            capabilities: ["browser_proxy"],
            last_seen_at: "2026-07-31T12:00:00Z",
          },
          {
            id: "runtime_offline",
            kind: "hosted_runtime",
            org_id: "org_1",
            project_id: null,
            name: "Staging",
            status: "offline",
            reachable: false,
            can_start: true,
            remote_enabled: false,
            version: null,
            capabilities: [],
            last_seen_at: null,
          },
          {
            id: "runtime_starting",
            kind: "hosted_runtime",
            org_id: "org_1",
            project_id: null,
            name: "Canary",
            status: "starting",
            reachable: false,
            can_start: true,
            remote_enabled: false,
            version: null,
            capabilities: [],
            last_seen_at: null,
          },
          {
            id: "host_online",
            kind: "desktop_host",
            org_id: "org_1",
            project_id: null,
            name: "Studio Mac",
            status: "online",
            reachable: true,
            can_start: false,
            remote_enabled: true,
            version: "0.5.0-alpha.5",
            capabilities: ["browser_proxy"],
            last_seen_at: "2026-07-31T12:00:00Z",
          },
          {
            id: "host_remote_off",
            kind: "desktop_host",
            org_id: "org_1",
            project_id: null,
            name: "Travel Mac",
            status: "online",
            reachable: false,
            can_start: false,
            remote_enabled: false,
            version: "0.5.0-alpha.5",
            capabilities: [],
            last_seen_at: null,
          },
        ]);
      }
      if (command === "cloud_runtime_start") {
        return Promise.resolve({
          connection_id: "runtime_offline",
          name: "Staging",
          status: "starting",
          reachable: false,
          message: "Hecate Cloud is starting this runtime.",
        });
      }
      if (command === "cloud_runtime_open") {
        return Promise.resolve({
          connection_id: "runtime_online",
          name: "Production",
          message: "Opened Production in a new Hecate window.",
        });
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const { state, actions, user } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    const section = await screen.findByTestId("desktop-cloud-runtimes");
    expect(within(section).getByText("Open another Hecate")).toBeTruthy();
    expect(await within(section).findByText("Production")).toBeTruthy();
    const picker = within(section).getByRole("button", { name: "Controlled instance" });
    await waitFor(() => expect(picker).toHaveTextContent("Production"));
    expect(within(section).getByRole("button", { name: "Open Production" })).toBeTruthy();

    await user.click(picker);
    expect(screen.getByRole("option", { name: /Production/i })).toBeTruthy();
    expect(screen.getByRole("option", { name: /Staging/i })).toBeTruthy();
    expect(screen.getByRole("option", { name: /Canary/i })).toBeTruthy();
    expect(screen.getByRole("option", { name: /Studio Mac/i })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Travel Mac/i })).toBeNull();

    await user.click(screen.getByRole("option", { name: /Canary/i }));
    const starting = within(section).getByRole("button", { name: "Starting…" });
    expect(starting).toBeDisabled();
    await user.click(starting);
    expect(tauriInvokeMock).not.toHaveBeenCalledWith("cloud_runtime_start", {
      connectionId: "runtime_starting",
    });

    await user.click(picker);
    await user.click(screen.getByRole("option", { name: /Staging/i }));
    expect(within(section).getByRole("button", { name: "Start Staging" })).toBeTruthy();

    await user.click(within(section).getByRole("button", { name: "Start Staging" }));
    expect(tauriInvokeMock).toHaveBeenCalledWith("cloud_runtime_start", {
      connectionId: "runtime_offline",
    });
    expect(await within(section).findByRole("button", { name: "Starting…" })).toBeTruthy();
    expect(within(section).getByRole("status")).toHaveTextContent(
      "Hecate Cloud is starting this runtime.",
    );

    await user.click(picker);
    await user.click(screen.getByRole("option", { name: /Production/i }));
    await user.click(within(section).getByRole("button", { name: "Open Production" }));
    expect(tauriInvokeMock).toHaveBeenCalledWith("cloud_runtime_open", {
      connectionId: "runtime_online",
    });
    expect(within(section).getByRole("status")).toHaveTextContent(
      "Opened Production in a new Hecate window.",
    );
  });

  it("does not let a stale background list overwrite a runtime start", async () => {
    Reflect.set(window, "__TAURI_INTERNALS__", {});
    const offlineConnection = {
      id: "runtime_offline",
      kind: "hosted_runtime",
      org_id: "org_1",
      project_id: null,
      name: "Staging",
      status: "offline",
      reachable: false,
      can_start: true,
      remote_enabled: false,
      version: null,
      capabilities: [],
      last_seen_at: null,
    };
    let connectionReads = 0;
    let resolveStaleRefresh: ((value: unknown[]) => void) | undefined;
    tauriInvokeMock.mockImplementation((command: string) => {
      if (command === "cloud_connection_status") {
        return Promise.resolve({
          available: true,
          restoring: false,
          phase: "disconnected",
          running: false,
          authorizing: false,
          signed_in: true,
          gateway_ready: true,
          auto_start_enabled: false,
          account_email: "alice@example.com",
          cloud_url: "https://console.hecatehq.com",
          base_url: "http://127.0.0.1:54321",
          message: "Remote access is off.",
          last_error: null,
        });
      }
      if (command === "cloud_runtime_connections") {
        connectionReads += 1;
        if (connectionReads === 1) return Promise.resolve([offlineConnection]);
        return new Promise<unknown[]>((resolve) => {
          resolveStaleRefresh = resolve;
        });
      }
      if (command === "cloud_runtime_start") {
        return Promise.resolve({
          connection_id: "runtime_offline",
          name: "Staging",
          status: "starting",
          reachable: false,
          message: "Hecate Cloud is starting this runtime.",
        });
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const { state, actions, user } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    const section = await screen.findByTestId("desktop-cloud-runtimes");
    const start = await within(section).findByRole("button", { name: "Start Staging" });
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(connectionReads).toBe(2));

    await user.click(start);
    expect(await within(section).findByRole("button", { name: "Starting…" })).toBeTruthy();
    await act(async () => {
      resolveStaleRefresh?.([offlineConnection]);
      await Promise.resolve();
    });

    expect(within(section).getByRole("button", { name: "Starting…" })).toBeTruthy();
    expect(within(section).queryByRole("button", { name: "Start Staging" })).toBeNull();
  });

  it("re-reads account status after an in-flight snapshot races a 401 instance request", async () => {
    Reflect.set(window, "__TAURI_INTERNALS__", {});
    let statusReads = 0;
    let pollStatus: (() => void) | undefined;
    let resolveInFlightStatus: ((value: unknown) => void) | undefined;
    let rejectConnections: ((reason?: unknown) => void) | undefined;
    const signedInStatus = {
      available: true,
      restoring: false,
      phase: "connecting",
      running: false,
      authorizing: false,
      signed_in: true,
      gateway_ready: true,
      auto_start_enabled: false,
      account_email: "alice@example.com",
      cloud_url: "https://console.hecatehq.com",
      base_url: "http://127.0.0.1:54321",
      message: "Connecting remote access.",
      last_error: null,
    };
    const signedOutStatus = {
      ...signedInStatus,
      phase: "disconnected",
      signed_in: false,
      account_email: null,
      message: "Sign in to Hecate Cloud.",
    };
    const setInterval = vi.spyOn(window, "setInterval").mockImplementation((handler, timeout) => {
      if (timeout === 1000) pollStatus = handler as () => void;
      return 1;
    });
    tauriInvokeMock.mockImplementation((command: string) => {
      if (command === "cloud_connection_status") {
        statusReads += 1;
        if (statusReads === 1) return Promise.resolve(signedInStatus);
        if (statusReads === 2) {
          return new Promise((resolve) => {
            resolveInFlightStatus = resolve;
          });
        }
        if (statusReads === 3) return Promise.resolve(signedOutStatus);
        throw new Error("Account status refreshed more than once after expiry.");
      }
      if (command === "cloud_runtime_connections") {
        return new Promise((_, reject) => {
          rejectConnections = reject;
        });
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const { state, actions } = setup();

    try {
      render(withRuntimeConsole(<SettingsView />, { state, actions }));

      expect(await screen.findByTestId("desktop-cloud-runtimes")).toBeTruthy();
      await waitFor(() => {
        expect(pollStatus).toBeTypeOf("function");
        expect(rejectConnections).toBeTypeOf("function");
      });

      await act(async () => {
        pollStatus?.();
        await Promise.resolve();
        pollStatus?.();
      });
      await waitFor(() => expect(statusReads).toBe(2));

      await act(async () => {
        rejectConnections?.(new Error("Hecate Cloud rejected the saved session (401)."));
        await Promise.resolve();
      });
      expect(statusReads).toBe(2);

      await act(async () => {
        resolveInFlightStatus?.({ ...signedInStatus, phase: "disconnected" });
        await Promise.resolve();
      });

      await waitFor(() => expect(statusReads).toBe(3));
      expect(await screen.findByRole("button", { name: "Sign in to Hecate Cloud" })).toBeTruthy();
      expect(screen.queryByTestId("desktop-cloud-runtimes")).toBeNull();
      expect(statusReads).toBe(3);
    } finally {
      setInterval.mockRestore();
    }
  });

  it("polls instances only while visible and coalesces an in-flight refresh", async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    Reflect.set(window, "__TAURI_INTERNALS__", {});
    let resolveRefresh: ((value: unknown[]) => void) | undefined;
    let connectionReads = 0;
    tauriInvokeMock.mockImplementation((command: string) => {
      if (command === "cloud_connection_status") {
        return Promise.resolve({
          available: true,
          restoring: false,
          phase: "disconnected",
          running: false,
          authorizing: false,
          signed_in: true,
          gateway_ready: true,
          auto_start_enabled: false,
          account_email: "alice@example.com",
          cloud_url: "https://console.hecatehq.com",
          base_url: "http://127.0.0.1:54321",
          message: "Remote access is off.",
          last_error: null,
        });
      }
      if (command === "cloud_runtime_connections") {
        connectionReads += 1;
        if (connectionReads === 1) return Promise.resolve([]);
        return new Promise<unknown[]>((resolve) => {
          resolveRefresh = resolve;
        });
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const { state, actions } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));
    await act(async () => {
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
    });
    expect(connectionReads).toBe(1);

    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(connectionReads).toBe(1);

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(connectionReads).toBe(2);

    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(connectionReads).toBe(2);

    await act(async () => {
      resolveRefresh?.([]);
      await Promise.resolve();
    });
  });

  it("preserves cached instances and pauses Cloud reads until the native cooldown expires", async () => {
    vi.useFakeTimers();
    Reflect.set(window, "__TAURI_INTERNALS__", {});
    const availableStatus = {
      available: true,
      restoring: false,
      phase: "connected",
      running: true,
      authorizing: false,
      signed_in: true,
      gateway_ready: true,
      auto_start_enabled: true,
      account_email: "alice@example.com",
      cloud_url: "https://console.hecatehq.com",
      base_url: "http://127.0.0.1:54321",
      message: "Remote access is on.",
      last_error: null,
      retry_after_seconds: null,
    };
    const outageStatus = {
      ...availableStatus,
      message: "Hecate Cloud is temporarily unavailable. Hecate will try again shortly.",
      retry_after_seconds: 2,
    };
    const productionRuntime = {
      id: "runtime_online",
      kind: "hosted_runtime",
      org_id: "org_1",
      project_id: "project_1",
      name: "Production",
      status: "online",
      reachable: true,
      can_start: false,
      remote_enabled: false,
      version: "0.8.0",
      capabilities: [],
      last_seen_at: "2026-09-29T12:00:00Z",
    };
    let statusReads = 0;
    let connectionReads = 0;
    tauriInvokeMock.mockImplementation((command: string) => {
      if (command === "cloud_connection_status") {
        statusReads += 1;
        if (statusReads <= 2) return Promise.resolve(availableStatus);
        if (statusReads === 3) return Promise.resolve(outageStatus);
        if (statusReads === 4) {
          return Promise.resolve({ ...outageStatus, retry_after_seconds: 1 });
        }
        return Promise.resolve(availableStatus);
      }
      if (command === "cloud_runtime_connections") {
        connectionReads += 1;
        return Promise.resolve([productionRuntime]);
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const { state, actions } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    await act(async () => {
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
    });
    const accountSection = screen.getByTestId("desktop-cloud-connection");
    const runtimeSection = screen.getByTestId("desktop-cloud-runtimes");
    expect(within(runtimeSection).getByText("Production")).toBeTruthy();
    expect(statusReads).toBe(2);
    expect(connectionReads).toBe(1);

    await act(async () => {
      vi.advanceTimersByTime(15_000);
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
    });
    expect(statusReads).toBe(3);
    expect(connectionReads).toBe(2);
    expect(
      within(accountSection).getByText(
        "Hecate Cloud is temporarily unavailable. Hecate will try again shortly.",
      ),
    ).toBeTruthy();
    expect(within(accountSection).getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(within(runtimeSection).getByText("Production")).toBeTruthy();
    expect(within(runtimeSection).queryByRole("alert")).toBeNull();
    const refresh = within(runtimeSection).getByRole("button", { name: "Refresh" });
    expect(refresh).toBeDisabled();

    document.dispatchEvent(new Event("visibilitychange"));
    fireEvent.click(refresh);
    await act(async () => {
      vi.advanceTimersByTime(1000);
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
    });
    expect(statusReads).toBe(4);
    expect(connectionReads).toBe(2);
    expect(within(runtimeSection).getByText("Production")).toBeTruthy();

    await act(async () => {
      vi.advanceTimersByTime(1000);
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
    });
    expect(statusReads).toBe(6);
    expect(connectionReads).toBe(3);
    expect(
      within(accountSection).queryByText(
        "Hecate Cloud is temporarily unavailable. Hecate will try again shortly.",
      ),
    ).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(14_999);
      await Promise.resolve();
    });
    expect(connectionReads).toBe(3);
    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(connectionReads).toBe(4);
  });
});

describe("SettingsView maintenance cleanup", () => {
  it("shows known subsystems as toggle chips", async () => {
    const { state, actions } = setup();
    render(withRuntimeConsole(<SettingsView />, { state, actions }));
    for (const sub of ["Trace snapshots", "Usage events", "Audit events"]) {
      expect(await screen.findByText(sub)).toBeTruthy();
    }
  });

  it("clicking a chip calls setRetentionSubsystems", async () => {
    const setRetentionSubsystems = vi.fn();
    const { state, actions, user } = setup({}, { setRetentionSubsystems });
    render(withRuntimeConsole(<SettingsView />, { state, actions }));
    await user.click(await screen.findByText("Audit events"));
    expect(setRetentionSubsystems).toHaveBeenCalledWith("audit_events");
  });

  it("'Clean up now' button triggers runRetention action", async () => {
    const runRetention = vi.fn(async () => undefined);
    const { state, actions, user } = setup({}, { runRetention });
    render(withRuntimeConsole(<SettingsView />, { state, actions }));
    await user.click(await screen.findByRole("button", { name: /Clean up now/i }));
    expect(runRetention).toHaveBeenCalled();
  });

  it("handles partial retention run payloads without results", async () => {
    const { state, actions } = setup({
      retentionLastRun: {
        finished_at: new Date().toISOString(),
        trigger: "manual",
      },
    });
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    expect(await screen.findByText(/Last run/i)).toBeTruthy();
    expect(screen.getByText("0 removed")).toBeTruthy();
  });

  it("disables in-process reset on the memory backend", () => {
    const { state, actions } = setup({
      settingsConfig: { backend: "memory", providers: [], policy_rules: [], events: [] },
    });
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    expect(screen.getByText("Reset runtime state unavailable")).toBeTruthy();
    expect(
      screen.getByText(/Restart the runtime to clear Hecate-owned in-memory state/i),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unavailable" })).toBeDisabled();
  });

  it("disables in-process reset on the sqlite backend", () => {
    const { state, actions } = setup({
      settingsConfig: { backend: "sqlite", providers: [], policy_rules: [], events: [] },
    });
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    expect(screen.getByText("Reset local data unavailable")).toBeTruthy();
    expect(
      screen.getByText(/Stop the runtime before removing its configured data directory/i),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unavailable" })).toBeDisabled();
  });

  it("does not describe postgres state as in-memory", () => {
    const { state, actions } = setup({
      settingsConfig: { backend: "postgres", providers: [], policy_rules: [], events: [] },
    });
    render(withRuntimeConsole(<SettingsView />, { state, actions }));

    expect(screen.getByText("Reset persisted data unavailable")).toBeTruthy();
    expect(
      screen.getByText(/clearing its configured Postgres state and any local Cairnline/i),
    ).toBeTruthy();
    expect(
      screen.queryByText(/Restart the runtime to clear Hecate-owned in-memory state/i),
    ).toBeNull();
  });
});

// Usage rendering lives in the Usage workspace; Settings intentionally stays
// focused on retention.

describe("Connections external-agent panel", () => {
  it("summarizes model provider connections and links to Connections when requested", async () => {
    const onNavigate = vi.fn();
    const { state, actions, user } = setup({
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
          {
            id: "anthropic",
            name: "Anthropic",
            preset_id: "anthropic",
            kind: "cloud",
            protocol: "anthropic",
            base_url: "https://api.anthropic.com",
            credential_configured: true,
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
          routing_ready: true,
          model_count: 3,
        },
        {
          name: "anthropic",
          kind: "cloud",
          healthy: false,
          status: "unhealthy",
          routing_ready: false,
          readiness: { status: "blocked", reason: "missing_credential" },
        },
      ],
      models: [
        { id: "llama3", owned_by: "ollama" },
        { id: "claude-sonnet", owned_by: "anthropic" },
      ],
    });
    render(withRuntimeConsole(<ConnectionsPanel onNavigate={onNavigate} />, { state, actions }));

    const card = await screen.findByTestId("connections-model-providers");
    expect(within(card).getByText("Model providers")).toBeTruthy();
    expect(within(card).getByText("2 configured")).toBeTruthy();
    expect(within(card).getByText("Ready")).toBeTruthy();
    expect(within(card).getByText("Needs attention")).toBeTruthy();
    expect(within(card).getByTestId("connections-provider-repair")).toHaveTextContent(
      "Next repair",
    );
    expect(within(card).getByTestId("connections-provider-repair")).toHaveTextContent(
      "Provider blocked",
    );

    await user.click(within(card).getByRole("button", { name: "Open Connections" }));
    expect(onNavigate).toHaveBeenCalledWith("connections");
  });

  it("fires listChatGrants when the tab opens", async () => {
    const listChatGrants = vi.fn(async () => undefined);
    const { state, actions } = setup({}, { listChatGrants });
    render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
    expect(listChatGrants).toHaveBeenCalled();
  });

  it("renders the empty-state copy when there are no grants", async () => {
    const { state, actions } = setup();
    render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
    expect(await screen.findByTestId("external-agents-empty")).toBeTruthy();
  });

  it("keeps an explicit external-agent check failure visible on its row", async () => {
    const probeAgentAdapter = vi.fn(async () => ({ ok: false, error: "adapter launch failed" }));
    const { state, actions, user } = setup(
      {
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            auth_status: "unknown",
            supports_authenticate: true,
            supports_logout: true,
          },
        ],
      },
      { probeAgentAdapter },
    );
    render(<StrictMode>{withRuntimeConsole(<ConnectionsPanel />, { state, actions })}</StrictMode>);

    const row = await screen.findByTestId("external-agents-adapter-codex");
    expect(probeAgentAdapter).not.toHaveBeenCalled();
    await user.click(within(row).getByTestId("external-agents-check-codex"));
    await waitFor(() => expect(probeAgentAdapter).toHaveBeenCalledWith("codex"));
    expect(probeAgentAdapter).toHaveBeenCalledTimes(1);
    expect(within(row).getByText("check unavailable")).toBeTruthy();
    expect(within(row).getByTestId("external-agents-adapter-codex-check-error")).toHaveTextContent(
      "Check could not complete. Try again after fixing the setup.",
    );
  });

  it("renders one row per grant with adapter / tool / decision metadata", async () => {
    const { state, actions } = setup({
      chatGrants: [
        {
          id: "g-1",
          scope: "session",
          adapter_id: "codex",
          tool_kind: "fs",
          decision: "approve",
          granted_by: "operator",
          granted_at: "2026-04-21T10:00:00Z",
        },
        {
          id: "g-2",
          scope: "adapter_tool",
          adapter_id: "claude-code",
          tool_kind: "exec",
          decision: "deny",
          granted_by: "operator",
          granted_at: "2026-04-21T10:01:00Z",
          expires_at: "2026-05-01T10:00:00Z",
        },
      ],
    });
    render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
    expect(await screen.findByTestId("external-agents-list")).toBeTruthy();
    // Scope decision-tone assertions to row content so they don't
    // accidentally match the section description above.
    const approveRow = screen.getByTestId("external-agents-row-g-1");
    expect(within(approveRow).getByText(/always approve/i)).toBeTruthy();
    const denyRow = screen.getByTestId("external-agents-row-g-2");
    expect(within(denyRow).getByText(/always deny/i)).toBeTruthy();
  });

  it("shows logout from catalog capabilities without requiring diagnostics", async () => {
    const logoutAgentAdapter = vi.fn(async () => true);
    const { state, actions } = setup(
      {
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            auth_status: "ok",
            supports_authenticate: true,
            supports_logout: true,
          },
          {
            id: "cursor_agent",
            name: "Cursor Agent",
            kind: "acp",
            command: "cursor-agent",
            available: true,
            status: "available",
            auth_status: "ok",
            supports_authenticate: false,
            supports_logout: false,
          },
        ],
      },
      { logoutAgentAdapter },
    );
    render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

    const row = await screen.findByTestId("external-agents-adapter-codex");
    expect(
      within(row).getByRole("button", {
        name: "Sign out Codex; opens a temporary ACP session",
      }),
    ).toBeVisible();
    expect(logoutAgentAdapter).not.toHaveBeenCalled();
  });

  it("shows logout after a ready probe and discloses its process launch", async () => {
    const logoutAgentAdapter = vi.fn(async () => true);
    const { state, actions, user } = setup(
      {
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            path: "/Users/alice/.local/bin/codex",
            available: true,
            status: "available",
            auth_status: "ok",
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
              path: "/Users/alice/.local/bin/codex",
              capabilities_known: true,
              supports_authenticate: true,
              supports_logout: true,
              duration_ms: 25,
            },
          ],
        ]),
      },
      { logoutAgentAdapter },
    );
    render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

    const row = await screen.findByTestId("external-agents-adapter-codex");
    const signOut = within(row).getByRole("button", {
      name: "Sign out Codex; opens a temporary ACP session",
    });
    expect(row).toHaveTextContent("path /Users/alice/.local/bin/codex");
    expect(signOut).toHaveAttribute(
      "title",
      "Opens a temporary ACP session and invokes Codex sign-out",
    );
    await user.click(signOut);

    expect(logoutAgentAdapter).toHaveBeenCalledWith("codex");
    await waitFor(() => expect(signOut).toHaveFocus());
  });

  it("shows authenticate for local adapters that need sign-in", async () => {
    const authenticateAgentAdapter = vi.fn(async () => true);
    const { state, actions, user } = setup(
      {
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            path: "/Users/alice/.local/bin/codex",
            available: true,
            status: "available",
            auth_status: "unauthenticated",
            supports_authenticate: true,
            supports_logout: true,
          },
          {
            id: "cursor_agent",
            name: "Cursor Agent",
            kind: "acp",
            command: "cursor-agent",
            available: true,
            status: "available",
            auth_status: "unauthenticated",
            supports_authenticate: false,
            supports_logout: false,
          },
        ],
      },
      { authenticateAgentAdapter },
    );
    render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

    const row = await screen.findByTestId("external-agents-adapter-codex");
    const signIn = within(row).getByRole("button", {
      name: "Sign in Codex; opens a temporary ACP session",
    });
    expect(row).toHaveTextContent("path /Users/alice/.local/bin/codex");
    expect(signIn).toHaveAttribute(
      "title",
      "Opens a temporary ACP session and invokes Codex sign-in",
    );
    await user.click(signIn);

    expect(authenticateAgentAdapter).toHaveBeenCalledWith("codex");
    await waitFor(() => expect(signIn).toHaveFocus());
    expect(screen.queryByRole("button", { name: /Sign in Cursor Agent/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Sign out Codex/ })).toBeNull();
  });

  it("uses live probe capabilities for authenticate visibility", async () => {
    const authenticateAgentAdapter = vi.fn(async () => true);
    const { state, actions, user } = setup(
      {
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex-acp-adapter",
            available: true,
            status: "available",
            auth_status: "unauthenticated",
            supports_authenticate: true,
            supports_logout: true,
          },
          {
            id: "cursor_agent",
            name: "Cursor Agent",
            kind: "acp",
            command: "cursor-agent",
            available: true,
            status: "available",
            auth_status: "unauthenticated",
            supports_authenticate: false,
            supports_logout: false,
          },
        ],
        agentAdapterHealthByID: new Map([
          [
            "codex",
            {
              adapter_id: "codex",
              status: "auth_required",
              stage: "initialize",
              capabilities_known: true,
              supports_authenticate: false,
              supports_logout: false,
              supports_load_session: true,
              duration_ms: 42,
            },
          ],
          [
            "cursor_agent",
            {
              adapter_id: "cursor_agent",
              status: "auth_required",
              stage: "initialize",
              capabilities_known: true,
              supports_authenticate: true,
              supports_logout: true,
              supports_load_session: true,
              duration_ms: 41,
            },
          ],
        ]),
      },
      { authenticateAgentAdapter },
    );
    render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

    expect(screen.queryByRole("button", { name: /Sign in Codex/ })).toBeNull();
    await user.click(await screen.findByRole("button", { name: /Sign in Cursor Agent/ }));
    expect(authenticateAgentAdapter).toHaveBeenCalledWith("cursor_agent");
  });

  it("keeps live diagnostics and the ACP capability matrix in technical details", async () => {
    const { state, actions, user } = setup({
      agentAdapters: [
        {
          id: "codex",
          name: "Codex",
          kind: "acp",
          command: "codex-acp-adapter",
          available: true,
          status: "available",
          auth_status: "ok",
          supports_authenticate: true,
          supports_logout: true,
          capabilities: [
            capability("prompt_session", "sessions"),
            capability("cancel", "cancel"),
            capability("permissions", "permissions"),
            capability("config_options", "config", "adapter_dependent"),
            capability("terminal_rpc", "terminal RPC", "operator_opt_in"),
            capability("authenticate", "login"),
            capability("logout", "logout"),
          ],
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
            supports_authenticate: false,
            supports_logout: false,
            supports_load_session: true,
            duration_ms: 42,
          },
        ],
      ]),
    });
    render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

    const row = await screen.findByTestId("external-agents-adapter-codex");
    const capabilities = within(row).getByTestId("external-agents-adapter-codex-capabilities");
    const duration = within(row).getByText("42 ms");
    expect(capabilities).not.toBeVisible();
    expect(duration).not.toBeVisible();
    expect(within(row).getByText("checked")).toBeVisible();
    await user.click(within(row).getByLabelText("Technical details for Codex"));
    expect(duration).toBeVisible();
    expect(within(capabilities).getByText("sessions")).toBeVisible();
    expect(within(capabilities).getByText("permissions")).toBeTruthy();
    expect(within(capabilities).getByText(/config/)).toHaveTextContent("if advertised");
    expect(within(capabilities).getByText(/terminal RPC/)).toHaveTextContent("opt-in");
    expect(
      within(row).getByTestId("external-agents-adapter-codex-terminal-policy"),
    ).toHaveTextContent("HECATE_AGENT_ADAPTER_TERMINALS=1");
    expect(
      within(row).getByTestId("external-agents-adapter-codex-terminal-policy"),
    ).not.toHaveTextContent("HECATE_REMOTE_ALLOW_ACP_TERMINALS");
    expect(within(capabilities).queryByText("login")).toBeNull();
    expect(within(capabilities).queryByText("logout")).toBeNull();
  });

  it("revoke asks for inline confirmation before deleting the grant", async () => {
    const deleteChatGrant = vi.fn(async () => true);
    const { state, actions, user } = setup(
      {
        chatGrants: [
          {
            id: "g-7",
            scope: "session",
            adapter_id: "codex",
            tool_kind: "fs",
            decision: "approve",
            granted_at: "2026-04-21T10:00:00Z",
          },
        ],
      },
      { deleteChatGrant },
    );
    render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
    await user.click(await screen.findByTestId("external-agents-revoke-g-7"));
    expect(deleteChatGrant).not.toHaveBeenCalled();
    await user.click(await screen.findByTestId("external-agents-confirm-revoke-g-7"));
    expect(deleteChatGrant).toHaveBeenCalledWith("g-7");
  });

  it("revoke confirmation can be cancelled inline", async () => {
    const deleteChatGrant = vi.fn(async () => true);
    const { state, actions, user } = setup(
      {
        chatGrants: [
          {
            id: "g-8",
            scope: "session",
            adapter_id: "codex",
            tool_kind: "fs",
            decision: "approve",
            granted_at: "2026-04-21T10:00:00Z",
          },
        ],
      },
      { deleteChatGrant },
    );
    render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
    await user.click(await screen.findByTestId("external-agents-revoke-g-8"));
    expect(await screen.findByTestId("external-agents-confirm-revoke-g-8")).toBeTruthy();
    await user.click(await screen.findByTestId("external-agents-cancel-revoke-g-8"));
    expect(deleteChatGrant).not.toHaveBeenCalled();
    expect(screen.queryByTestId("external-agents-confirm-revoke-g-8")).toBeNull();
  });

  it("surfaces the listing error inline when the load fails", async () => {
    const { state, actions } = setup({
      chatGrantsError: "list failed: 500",
    });
    render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
    expect(await screen.findByText(/list failed: 500/)).toBeTruthy();
  });

  it("keeps the Anthropic provider key card visible through transient settings refreshes", async () => {
    const { state, actions } = setup({
      settingsConfig: {
        backend: "memory",
        providers: [
          {
            id: "anthropic",
            name: "Anthropic",
            preset_id: "anthropic",
            kind: "cloud",
            protocol: "anthropic",
            base_url: "https://api.anthropic.com",
            credential_configured: true,
          },
        ],
        policy_rules: [],
        events: [],
      },
    });
    const { rerender } = render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

    expect(await screen.findByTestId("anthropic-provider-key-card")).toBeTruthy();

    rerender(
      withRuntimeConsole(<ConnectionsPanel />, {
        state: { ...state, settingsConfig: { ...state.settingsConfig!, providers: [] } },
        actions,
      }),
    );

    expect(screen.getByTestId("anthropic-provider-key-card")).toBeTruthy();
  });

  it("refreshes speech-to-text route readiness after a credential refresh", async () => {
    vi.mocked(getDictationOptions)
      .mockResolvedValueOnce({
        object: "dictation_options",
        data: [
          {
            provider: "openai",
            provider_kind: "cloud",
            default_model: "gpt-4o-mini-transcribe",
            available: false,
            unavailable_reason: "transcription probe failed",
          },
        ],
      })
      .mockResolvedValueOnce({
        object: "dictation_options",
        data: [
          {
            provider: "openai",
            provider_kind: "cloud",
            default_model: "gpt-4o-mini-transcribe",
            available: true,
          },
        ],
      });
    const { state, actions } = setup({
      settingsConfig: {
        backend: "memory",
        providers: [
          {
            id: "openai",
            name: "OpenAI",
            preset_id: "openai",
            kind: "cloud",
            protocol: "openai",
            base_url: "https://api.openai.com/v1",
            credential_configured: true,
          },
        ],
        policy_rules: [],
        events: [],
      },
    });
    const { rerender } = render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

    expect(await screen.findByTestId("connections-dictation-unavailable")).toHaveTextContent(
      "No configured speech-to-text route is ready.",
    );

    rerender(
      withRuntimeConsole(<ConnectionsPanel />, {
        state: {
          ...state,
          settingsConfig: {
            ...state.settingsConfig!,
            providers: [...state.settingsConfig!.providers],
          },
        },
        actions,
      }),
    );

    await waitFor(() => expect(getDictationOptions).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId("connections-dictation-ready")).toHaveTextContent(
      "1 speech-to-text route is ready for every chat target.",
    );
  });

  it("focuses speech-to-text route readiness after a chat setup handoff", async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    sessionStorage.setItem("hecate.connectionsFocus", "connections-dictation");
    const { state, actions } = setup();

    try {
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      const card = await screen.findByTestId("connections-dictation");
      await waitFor(() => expect(card).toHaveFocus());
      expect(card).toHaveAttribute("tabindex", "-1");
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });
      expect(sessionStorage.getItem("hecate.connectionsFocus")).toBeNull();
    } finally {
      scrollIntoView.mockRestore();
    }
  });

  it("avoids animated route handoff for reduced-motion users", async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    vi.stubGlobal(
      "matchMedia",
      vi.fn(
        () =>
          ({
            matches: true,
            media: "(prefers-reduced-motion: reduce)",
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          }) as unknown as MediaQueryList,
      ),
    );
    sessionStorage.setItem("hecate.connectionsFocus", "connections-dictation");
    const { state, actions } = setup();

    try {
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      const card = await screen.findByTestId("connections-dictation");
      await waitFor(() => expect(card).toHaveFocus());
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "auto", block: "center" });
      expect(card).not.toHaveClass("settings-focus-flash");
    } finally {
      scrollIntoView.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("saves and clears the Anthropic provider key from Connections settings", async () => {
    const setProviderAPIKey = vi.fn(async () => undefined);
    const { state, actions, user } = setup(
      {
        settingsConfig: {
          backend: "memory",
          providers: [
            {
              id: "anthropic",
              name: "Anthropic",
              preset_id: "anthropic",
              kind: "cloud",
              protocol: "anthropic",
              base_url: "https://api.anthropic.com",
              credential_configured: true,
            },
          ],
          policy_rules: [],
          events: [],
        },
      },
      { setProviderAPIKey },
    );
    render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

    await user.type(await screen.findByLabelText("Anthropic API key"), "sk-ant-new");
    await user.click(screen.getByRole("button", { name: "Update key" }));
    expect(screen.getByText(/restores the matching environment key/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear saved key" }));

    expect(setProviderAPIKey).toHaveBeenNthCalledWith(1, "anthropic", "sk-ant-new");
    expect(setProviderAPIKey).toHaveBeenNthCalledWith(2, "anthropic", "");
  });

  // External agent status panel — surfaces passive identity discovery and
  // operator-requested readiness checks. Opening Connections never runs apps.
  // The section is hidden when no agents are registered (no point
  // showing an empty card); otherwise each row renders inline
  // session-check copy when a result exists.
  describe("adapter status panel", () => {
    const currentExecutableIdentity = {
      schema_version: "hecate.external-agent-executable.v1",
      identity_token: "codex-identity-current",
      invocation_path: "/usr/local/bin/codex",
      canonical_path: "/opt/codex/bin/codex",
      sha256: "0123456789abcdef".repeat(4),
      coverage: "binary",
      launcher_chain: ["/usr/local/bin/codex", "/opt/codex/bin/codex"],
      file_id: "dev:1:ino:42",
      mode: 0o755,
      size_bytes: 2048,
      publisher: { status: "unavailable", platform: "darwin" },
    };

    function withAdapter(overrides: Record<string, unknown> = {}) {
      return {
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
        ...overrides,
      };
    }

    it("hides the panel when no adapters are registered", async () => {
      const { state, actions } = setup({ agentAdapters: [] });
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
      expect(screen.queryByTestId("external-agents-adapters")).toBeNull();
    });

    const grok = {
      id: "grok_build",
      name: "Grok Build",
      command: "grok",
      kind: "acp",
      available: true,
      status: "available",
      docs_url: "https://docs.grok.com/build/overview",
    };
    const legacy = {
      id: "cursor_agent",
      name: "Cursor Agent (legacy)",
      command: "cursor-agent",
      kind: "acp",
      available: true,
      status: "available",
    };

    it("offers Grok Build setup instead of the missing local legacy agent", async () => {
      const { state, actions } = setup({
        agentAdapters: [grok, legacy].map((item) => ({
          ...item,
          available: false,
          status: "missing",
        })),
      });
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
      const row = await screen.findByTestId("external-agents-adapter-grok_build");
      expect(row).toHaveTextContent("grok login");
      expect(within(row).getByRole("link", { name: "Grok Build setup docs" })).toHaveAttribute(
        "href",
        grok.docs_url,
      );
      expect(screen.queryByTestId("external-agents-adapter-cursor_agent")).toBeNull();
      expect(screen.queryByText("Legacy agents")).toBeNull();
    });

    it("keeps local setup visible when nothing is detected and after a repair link", async () => {
      const missing = {
        ...grok,
        available: false,
        status: "missing",
        error: "command not found",
        executable_trust: {
          schema_version: "hecate.external-agent-executable.v1",
          state: "unavailable",
          reason: "executable_not_found",
        },
      };
      const { state, actions } = setup({ agentAdapters: [missing] });
      const { rerender } = render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
      const row = await screen.findByRole("group", { name: grok.name });
      expect(row).toHaveTextContent("grok login");
      expect(screen.queryByText(/Other supported agents/)).toBeNull();

      sessionStorage.setItem("hecate.connectionsFocus", "external-agents-adapter-grok_build");
      const { state: updated } = setup({
        agentAdapters: [missing, legacy],
      });
      rerender(withRuntimeConsole(<ConnectionsPanel />, { state: updated, actions }));
      await waitFor(() => expect(screen.getByRole("group", { name: grok.name })).toHaveFocus());
      expect(sessionStorage.getItem("hecate.connectionsFocus")).toBeNull();
    });

    it("keeps previous approvals and remote credential repairs visible alongside a detected app", async () => {
      const { state, actions } = setup({
        agentAdapters: [
          grok,
          { ...legacy, available: false, status: "missing", remote_credential_ok: false },
          {
            ...grok,
            id: "claude_code",
            name: "Claude Code",
            available: false,
            status: "missing",
            executable_trust: {
              schema_version: "hecate.external-agent-executable.v1",
              state: "unavailable",
              approved: currentExecutableIdentity,
            },
          },
        ],
      });
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
      expect(await screen.findByRole("group", { name: legacy.name })).toBeVisible();
      expect(
        screen.getByRole("button", { name: "Revoke previous approval for Claude Code" }),
      ).toBeVisible();
    });

    it("only opens HTTPS setup docs on an explicit desktop click", async () => {
      Reflect.set(window, "__TAURI_INTERNALS__", {});
      const { state, actions, user } = setup({
        agentAdapters: [
          { ...grok, available: false, status: "missing" },
          {
            ...legacy,
            docs_url: "file:///tmp/unsafe",
            available: false,
            status: "missing",
            remote_credential_ok: false,
          },
        ],
      });
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
      const legacyRow = await screen.findByTestId("external-agents-adapter-cursor_agent");
      expect(within(legacyRow).queryByRole("link")).toBeNull();
      expect(openURLMock).not.toHaveBeenCalled();
      await user.click(screen.getByRole("link", { name: "Grok Build setup docs" }));
      await waitFor(() => expect(openURLMock).toHaveBeenCalledExactlyOnceWith(grok.docs_url));
    });

    it("keeps an alias out of primary setup but allows revoking its own approval", async () => {
      const revokeAgentAdapterExecutable = vi.fn(async () => true);
      const { state, actions, user } = setup(
        {
          agentAdapters: [
            grok,
            {
              ...legacy,
              alias_of: "grok_build",
              executable_trust: {
                schema_version: "hecate.external-agent-executable.v1",
                state: "approved",
                current: currentExecutableIdentity,
                approved: currentExecutableIdentity,
              },
            },
          ],
        },
        { revokeAgentAdapterExecutable },
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
      expect(await screen.findByTestId("external-agents-adapter-grok_build")).toBeVisible();
      const row = screen.getByTestId("external-agents-adapter-cursor_agent");
      expect(row).not.toBeVisible();
      await user.click(screen.getByText("Legacy agents"));
      expect(row).toBeVisible();
      expect(within(row).getByText(/cursor-agent command points to Grok Build/)).toBeVisible();
      expect(within(row).queryByText(/In Teammates, choose/)).toBeNull();
      await user.click(
        within(row).getByRole("button", { name: "Revoke approval for Cursor Agent (legacy)" }),
      );
      expect(revokeAgentAdapterExecutable).toHaveBeenCalledExactlyOnceWith("cursor_agent");
    });

    it("reveals the exact missing legacy row requested by an old chat", async () => {
      const probeAgentAdapter = vi.fn(async () => null);
      const { state, actions } = setup(
        {
          agentAdapters: [grok, { ...legacy, available: false, status: "missing" }],
        },
        { probeAgentAdapter },
      );
      sessionStorage.setItem("hecate.connectionsFocus", "external-agents-adapter-cursor_agent");
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
      const row = await screen.findByTestId("external-agents-adapter-cursor_agent");
      await waitFor(() => expect(row).toHaveFocus());
      expect(row).toBeVisible();
      expect(sessionStorage.getItem("hecate.connectionsFocus")).toBeNull();
      expect(probeAgentAdapter).not.toHaveBeenCalled();
    });

    it("renders one row per adapter with a retryable session check", async () => {
      const { state, actions } = setup(withAdapter());
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
      expect(await screen.findByTestId("external-agents-adapters")).toBeTruthy();
      expect(screen.getByTestId("external-agents-adapter-codex")).toBeTruthy();
      expect(screen.getByTestId("external-agents-check-codex")).toHaveTextContent("Check");
    });

    it("does not execute an available adapter when Connections opens", async () => {
      const probeAgentAdapter = vi.fn(async () => null);
      const { state, actions } = setup(withAdapter(), { probeAgentAdapter });

      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      await screen.findByTestId("external-agents-adapter-codex");
      expect(probeAgentAdapter).not.toHaveBeenCalled();
    });

    it("shows the exact unapproved identity and approves only its reviewed token", async () => {
      const approveAgentAdapterExecutable = vi.fn(async () => true);
      const probeAgentAdapter = vi.fn(async () => null);
      const { state, actions, user } = setup(
        withAdapter({
          agentAdapters: [
            {
              id: "codex",
              name: "Codex",
              kind: "acp",
              command: "codex",
              available: true,
              status: "available",
              cost_mode: "external",
              auth_status: "unauthenticated",
              supports_authenticate: true,
              supports_logout: true,
              executable_trust: {
                schema_version: "hecate.external-agent-executable.v1",
                state: "unapproved",
                reason: "approval_required",
                current: currentExecutableIdentity,
              },
            },
          ],
        }),
        { approveAgentAdapterExecutable, probeAgentAdapter },
      );
      sessionStorage.setItem("hecate.connectionsFocus", "external-agents-adapter-codex");
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      const row = await screen.findByTestId("external-agents-adapter-codex");
      await waitFor(() => expect(row).toHaveFocus());
      expect(row).toHaveAccessibleName("Codex");
      const trust = within(row).getByTestId("external-agents-trust-codex");
      expect(trust).toHaveTextContent("approval required");
      expect(trust).toHaveTextContent("canonical path /opt/codex/bin/codex");
      expect(trust).toHaveTextContent("invoked via /usr/local/bin/codex");
      expect(trust).toHaveTextContent("0123456789…abcdef");
      expect(
        within(trust).getByRole("button", { name: `Copy ${currentExecutableIdentity.sha256}` }),
      ).toBeVisible();
      expect(trust).toHaveTextContent("binary measured");
      expect(trust).toHaveTextContent("file dev:1:ino:42");
      expect(trust).toHaveTextContent("size 2.0 KiB");
      expect(trust).toHaveTextContent("permissions 0755");
      expect(trust).toHaveTextContent("publisher unavailable");
      expect(trust).toHaveTextContent("does not certify that the app is safe");
      expect(within(row).getByTestId("external-agents-check-codex")).toBeDisabled();
      expect(within(row).getByRole("button", { name: /Sign in Codex/ })).toBeDisabled();
      expect(probeAgentAdapter).not.toHaveBeenCalled();

      await user.click(within(row).getByRole("button", { name: "Approve app for Codex" }));
      expect(approveAgentAdapterExecutable).toHaveBeenCalledWith("codex", "codex-identity-current");
    });

    it("explains that launcher-only approval does not cover dispatched programs", async () => {
      const { state, actions } = setup(
        withAdapter({
          agentAdapters: [
            {
              id: "codex",
              name: "Codex",
              kind: "acp",
              command: "codex",
              available: true,
              status: "available",
              cost_mode: "external",
              executable_trust: {
                schema_version: "hecate.external-agent-executable.v1",
                state: "unapproved",
                reason: "approval_required",
                current: {
                  ...currentExecutableIdentity,
                  coverage: "launcher_only",
                },
              },
            },
          ],
        }),
      );

      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      const trust = await screen.findByTestId("external-agents-trust-codex");
      expect(trust).toBeVisible();
      expect(trust).toHaveTextContent("launcher only");
      expect(within(trust).getByText(/Only this launcher was measured/)).toBeVisible();
      expect(within(trust).getByText(/Only this launcher was measured/)).toHaveTextContent(
        "Only this launcher was measured. Interpreters and programs it dispatches are not covered by this approval.",
      );
    });

    it("keeps approval focus during refresh, then moves it to the named row", async () => {
      const user = userEvent.setup();
      let finishApproval: () => void = () => {};
      const approvalFinished = new Promise<void>((resolve) => {
        finishApproval = resolve;
      });

      function ApprovalFocusHarness() {
        const [approved, setApproved] = useState(false);
        const trust = approved
          ? {
              schema_version: "hecate.external-agent-executable.v1",
              state: "approved" as const,
              reason: "operator_approved",
              current: currentExecutableIdentity,
              approved: currentExecutableIdentity,
            }
          : {
              schema_version: "hecate.external-agent-executable.v1",
              state: "unapproved" as const,
              reason: "approval_required",
              current: currentExecutableIdentity,
            };
        const state = createRuntimeConsoleFixture({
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
              executable_trust: trust,
            },
          ],
        });
        const actions = createRuntimeConsoleActions();
        actions.approveAgentAdapterExecutable = async () => {
          setApproved(true);
          await approvalFinished;
          return true;
        };
        return withRuntimeConsole(<ConnectionsPanel />, { state, actions });
      }

      render(<ApprovalFocusHarness />);
      const row = await screen.findByRole("group", { name: "Codex" });
      await user.click(within(row).getByRole("button", { name: "Approve app for Codex" }));

      await waitFor(() => {
        const approving = within(row).getByRole("button", { name: "Approving… for Codex" });
        expect(approving).toBeDisabled();
        expect(approving).toHaveFocus();
      });
      await act(async () => {
        finishApproval();
        await approvalFinished;
      });
      await waitFor(() => {
        expect(within(row).queryByRole("button", { name: /Approving|Approve app/ })).toBeNull();
        expect(row).toHaveFocus();
      });
    });

    it("moves focus to the named row when a failed approval removes its control", async () => {
      const user = userEvent.setup();

      function UnavailableApprovalHarness() {
        const [unavailable, setUnavailable] = useState(false);
        const state = createRuntimeConsoleFixture({
          agentAdapters: [
            {
              id: "codex",
              name: "Codex",
              kind: "acp",
              command: "codex",
              available: !unavailable,
              status: unavailable ? "missing" : "available",
              cost_mode: "external",
              supports_authenticate: false,
              supports_logout: false,
              executable_trust: unavailable
                ? {
                    schema_version: "hecate.external-agent-executable.v1",
                    state: "unavailable" as const,
                    reason: "executable_not_found",
                  }
                : {
                    schema_version: "hecate.external-agent-executable.v1",
                    state: "unapproved" as const,
                    reason: "approval_required",
                    current: currentExecutableIdentity,
                  },
            },
          ],
        });
        const actions = createRuntimeConsoleActions();
        actions.approveAgentAdapterExecutable = async () => {
          setUnavailable(true);
          return false;
        };
        return withRuntimeConsole(<ConnectionsPanel />, { state, actions });
      }

      render(<UnavailableApprovalHarness />);
      const row = await screen.findByRole("group", { name: "Codex" });
      await user.click(within(row).getByRole("button", { name: "Approve app for Codex" }));

      await waitFor(() => {
        expect(within(row).queryByRole("button", { name: /Approve/ })).toBeNull();
        expect(row).toHaveFocus();
      });
    });

    it("does not steal focus moved elsewhere while approval is pending", async () => {
      const user = userEvent.setup();
      let finishApproval: () => void = () => {};
      const approvalFinished = new Promise<void>((resolve) => {
        finishApproval = resolve;
      });

      function DeliberateFocusHarness() {
        const [approved, setApproved] = useState(false);
        const state = createRuntimeConsoleFixture({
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
              executable_trust: approved
                ? {
                    schema_version: "hecate.external-agent-executable.v1",
                    state: "approved" as const,
                    reason: "operator_approved",
                    current: currentExecutableIdentity,
                    approved: currentExecutableIdentity,
                  }
                : {
                    schema_version: "hecate.external-agent-executable.v1",
                    state: "unapproved" as const,
                    reason: "approval_required",
                    current: currentExecutableIdentity,
                  },
            },
          ],
        });
        const actions = createRuntimeConsoleActions();
        actions.approveAgentAdapterExecutable = async () => {
          await approvalFinished;
          setApproved(true);
          return true;
        };
        return withRuntimeConsole(
          <>
            <button type="button">Elsewhere</button>
            <ConnectionsPanel />
          </>,
          { state, actions },
        );
      }

      render(<DeliberateFocusHarness />);
      const row = await screen.findByRole("group", { name: "Codex" });
      await user.click(within(row).getByRole("button", { name: "Approve app for Codex" }));
      const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
      await user.click(elsewhere);
      await act(async () => {
        finishApproval();
        await approvalFinished;
      });

      await waitFor(() => {
        expect(within(row).queryByRole("button", { name: /Approving|Approve app/ })).toBeNull();
        expect(elsewhere).toHaveFocus();
      });
    });

    it("shows a changed identity for review before approving the update", async () => {
      const approveAgentAdapterExecutable = vi.fn(async () => true);
      const priorIdentity = {
        ...currentExecutableIdentity,
        identity_token: "codex-identity-prior",
        canonical_path: "/opt/codex/bin/codex-v1",
        sha256: "f".repeat(64),
        file_id: "dev:1:ino:41",
        mode: 0o644,
      };
      const { state, actions, user } = setup(
        withAdapter({
          agentAdapters: [
            {
              id: "codex",
              name: "Codex",
              kind: "acp",
              command: "codex",
              available: true,
              status: "available",
              cost_mode: "external",
              auth_status: "ok",
              supports_authenticate: true,
              supports_logout: true,
              executable_trust: {
                schema_version: "hecate.external-agent-executable.v1",
                state: "changed",
                reason: "identity_changed",
                current: currentExecutableIdentity,
                approved: priorIdentity,
              },
            },
          ],
        }),
        { approveAgentAdapterExecutable },
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      const row = await screen.findByTestId("external-agents-adapter-codex");
      expect(within(row).getByTestId("external-agents-trust-codex")).toHaveTextContent(
        "Previously approved fingerprint ffffffffff…ffffff",
      );
      expect(
        within(row).getByRole("button", { name: `Copy ${priorIdentity.sha256}` }),
      ).toBeVisible();
      expect(within(row).getByTestId("external-agents-trust-changes-codex")).toHaveTextContent(
        "Changed evidence: contents; path /opt/codex/bin/codex-v1 → /opt/codex/bin/codex; file identity dev:1:ino:41 → dev:1:ino:42; permissions 0644 → 0755.",
      );
      expect(
        within(row).getByRole("button", { name: "Revoke previous approval for Codex" }),
      ).toHaveTextContent("Revoke previous approval");
      expect(within(row).getByRole("button", { name: /Sign out Codex/ })).toBeDisabled();
      const approveUpdate = within(row).getByRole("button", { name: "Approve update for Codex" });
      await user.click(approveUpdate);
      expect(approveAgentAdapterExecutable).toHaveBeenCalledWith("codex", "codex-identity-current");
      await waitFor(() => expect(approveUpdate).toHaveFocus());
    });

    it("revokes an approved identity and does not expose development override paths", async () => {
      const revokeAgentAdapterExecutable = vi.fn(async () => true);
      const { state, actions, user } = setup(
        withAdapter({
          agentAdapters: [
            {
              id: "codex",
              name: "Codex",
              kind: "acp",
              command: "codex",
              available: true,
              status: "available",
              cost_mode: "external",
              executable_trust: {
                schema_version: "hecate.external-agent-executable.v1",
                state: "approved",
                reason: "operator_approved",
                current: currentExecutableIdentity,
                approved: currentExecutableIdentity,
                approved_by: "operator",
                approved_at: "2026-09-24T10:00:00Z",
              },
            },
          ],
        }),
        { revokeAgentAdapterExecutable },
      );
      const { rerender } = render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      const row = await screen.findByTestId("external-agents-adapter-codex");
      const revoke = within(row).getByRole("button", { name: "Revoke approval for Codex" });
      await user.click(revoke);
      expect(revokeAgentAdapterExecutable).toHaveBeenCalledWith("codex");
      await waitFor(() => expect(revoke).toHaveFocus());

      const overrideState = createRuntimeConsoleFixture({
        ...withAdapter(),
        agentAdapters: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex",
            path: "dev-override://codex",
            available: true,
            status: "available",
            cost_mode: "external",
            supports_authenticate: false,
            supports_logout: false,
            executable_trust: {
              schema_version: "hecate.external-agent-executable.v1",
              state: "approved",
              reason: "development_override",
            },
          },
        ],
      });
      rerender(withRuntimeConsole(<ConnectionsPanel />, { state: overrideState, actions }));
      const overrideRow = await screen.findByTestId("external-agents-adapter-codex");
      expect(overrideRow).toHaveTextContent("Development override enabled");
      expect(overrideRow).not.toHaveTextContent("dev-override://codex");
      expect(
        within(overrideRow).queryByRole("button", { name: "Revoke approval for Codex" }),
      ).toBeNull();
    });

    it("shows bridge and underlying agent versions separately", async () => {
      const { state, actions } = setup(
        withAdapter({
          agentAdapters: [
            {
              id: "codex",
              name: "Codex",
              kind: "acp",
              command: "codex",
              embedded: true,
              available: true,
              status: "available",
              cost_mode: "external",
              adapter_version: "1.2.3",
              agent_version: "0.48.0",
            },
          ],
        }),
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      const row = await screen.findByTestId("external-agents-adapter-codex");
      expect(row).toHaveTextContent("adapter 1.2.3");
      expect(row).toHaveTextContent("agent 0.48.0");
      expect(within(row).getByTestId("external-agents-adapter-codex-embedded")).toHaveTextContent(
        "adapter built in",
      );
    });

    it("shows the passively discovered path before an adapter is checked", async () => {
      const { state, actions } = setup(
        withAdapter({
          agentAdapters: [
            {
              id: "codex",
              name: "Codex",
              kind: "acp",
              command: "codex",
              available: true,
              status: "available",
              path: "/Users/alice/.local/bin/codex",
              cost_mode: "external",
            },
          ],
        }),
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      const row = await screen.findByTestId("external-agents-adapter-codex");
      expect(row).toHaveTextContent("path /Users/alice/.local/bin/codex");
      expect(
        within(row).getByRole("button", {
          name: "Check for Codex; opens a temporary ACP session and may execute the agent app",
        }),
      ).toHaveAttribute("title", "Runs a short-lived Codex session check without sending a prompt");
    });

    it("refreshes passive discovery without starting a session check", async () => {
      const refreshAgentAdapters = vi.fn(async () => true);
      const probeAgentAdapter = vi.fn(async () => null);
      const { state, actions, user } = setup(withAdapter(), {
        refreshAgentAdapters,
        probeAgentAdapter,
      });
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      expect(await screen.findByText("Coding agents")).toBeVisible();
      expect(screen.getByText("Coding agent grants")).toBeVisible();
      const refresh = await screen.findByRole("button", {
        name: "Refresh coding agent discovery",
      });
      expect(refresh).toHaveAttribute("title", "Find installed coding agents without running them");
      expect(probeAgentAdapter).not.toHaveBeenCalled();
      expect(refreshAgentAdapters).not.toHaveBeenCalled();
      await user.click(refresh);

      expect(refreshAgentAdapters).toHaveBeenCalledTimes(1);
      expect(probeAgentAdapter).not.toHaveBeenCalled();
    });

    it("distinguishes current launch discovery from a stale diagnostic path", async () => {
      const { state, actions } = setup(
        withAdapter({
          agentAdapters: [
            {
              id: "codex",
              name: "Codex",
              kind: "acp",
              command: "codex",
              available: true,
              status: "available",
              path: "/Applications/Codex.app/Contents/Resources/codex",
              cost_mode: "external",
            },
          ],
          agentAdapterHealthByID: new Map([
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
          ]),
        }),
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      const row = await screen.findByTestId("external-agents-adapter-codex");
      expect(row).toHaveTextContent("path /Applications/Codex.app/Contents/Resources/codex");
      expect(row).toHaveTextContent("last check path /usr/local/bin/codex-old");
    });

    it("discloses the remote credential retry process and keeps its selected path visible", async () => {
      const probeAgentAdapter = vi.fn(async () => null);
      const { state, actions, user } = setup(
        withAdapter({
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
              project_id: "project_1",
              runtime_id: "runtime_1",
            },
          },
          agentAdapters: [
            {
              id: "codex",
              name: "Codex",
              kind: "acp",
              command: "codex",
              path: "/opt/hecate/agents/codex",
              available: true,
              status: "available",
              cost_mode: "external",
              remote_credential_hint: "Configure the hosted agent credential.",
              credential_modes: [
                {
                  id: "api_key",
                  remote_allowed: true,
                  env_keys: ["AGENT_API_KEY"],
                },
              ],
            },
          ],
        }),
        { probeAgentAdapter },
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      const row = await screen.findByTestId("external-agents-adapter-codex");
      expect(within(row).getByText("/opt/hecate/agents/codex")).toBeVisible();
      expect(within(row).queryByText(/In Teammates, choose/)).toBeNull();
      const checkAgain = within(row).getByRole("button", {
        name: "Check for Codex; opens a temporary ACP session and may execute the agent app",
      });
      expect(checkAgain).toHaveAttribute(
        "title",
        "Runs a short-lived Codex session check without sending a prompt",
      );

      expect(probeAgentAdapter).not.toHaveBeenCalled();
      await user.click(checkAgain);
      expect(probeAgentAdapter).toHaveBeenLastCalledWith("codex");
      expect(probeAgentAdapter).toHaveBeenCalledTimes(1);
    });

    it("shows hosted credential repair for the backend missing-credential response", async () => {
      const { state, actions } = setup(
        withAdapter({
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
              project_id: "project_1",
              runtime_id: "runtime_1",
            },
          },
          agentAdapters: [
            {
              id: "claude_code",
              name: "Claude Code",
              kind: "acp",
              command: "claude",
              available: false,
              status: "missing",
              cost_mode: "external",
              auth_status: "unauthenticated",
              auth_error: "Configure ANTHROPIC_API_KEY for this hosted runtime.",
              remote_credential_ok: false,
              remote_credential_hint: "Configure ANTHROPIC_API_KEY for this hosted runtime.",
              credential_modes: [
                {
                  id: "api_key",
                  remote_allowed: true,
                  env_keys: ["ANTHROPIC_API_KEY"],
                },
              ],
            },
          ],
        }),
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      const row = await screen.findByTestId("external-agents-adapter-claude_code");
      expect(within(row).getByText("credential")).toBeTruthy();
      expect(within(row).getByText("Hosted credential")).toBeTruthy();
      expect(row).toHaveTextContent("Configure ANTHROPIC_API_KEY for this hosted runtime.");
      expect(row).not.toHaveTextContent("not configured");
    });

    it("renders compact local sign-in when the cached probe says auth is missing", async () => {
      const { state, actions } = setup(
        withAdapter({
          agentAdapterHealthByID: new Map([
            [
              "codex",
              {
                adapter_id: "codex",
                status: "auth_required",
                stage: "initialize",
                path: "/usr/local/bin/codex-acp-adapter",
                error: "Authentication required",
                hint: "Run codex login",
                duration_ms: 412,
              },
            ],
          ]),
        }),
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
      const row = await screen.findByTestId("external-agents-adapter-codex");
      expect(within(row).getByText("sign in")).toBeTruthy();
      expect(within(row).getByText("Local sign-in")).toBeTruthy();
      expect(within(row).getByText("codex login")).toBeTruthy();
      expect(screen.queryByTestId("external-agents-adapter-codex-detail")).toBeNull();
      expect(screen.queryByTestId("external-agents-adapter-codex-auth-warning")).toBeNull();
      expect(row).toHaveTextContent("path /usr/local/bin/codex-acp-adapter");
      expect(
        within(row).getByRole("button", {
          name: "Check again for Codex; opens a temporary ACP session and may execute the agent app",
        }),
      ).toHaveAttribute("title", "Runs a short-lived Codex session check without sending a prompt");
      expect(row).not.toHaveTextContent("412 ms");
      expect(row).not.toHaveTextContent("auth unknown");
    });

    it("shows live load-session capability from a ready probe", async () => {
      const { state, actions } = setup(
        withAdapter({
          agentAdapterHealthByID: new Map([
            [
              "codex",
              {
                adapter_id: "codex",
                status: "ready",
                stage: "ready",
                path: "/usr/local/bin/codex-acp-adapter",
                capabilities_known: true,
                supports_authenticate: true,
                supports_logout: true,
                supports_load_session: true,
                duration_ms: 73,
              },
            ],
          ]),
        }),
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
      const row = await screen.findByTestId("external-agents-adapter-codex");
      await userEvent.setup().click(within(row).getByLabelText("Technical details for Codex"));
      const loadSession = within(row).getByText("load session");
      expect(loadSession).toBeVisible();
      expect(loadSession).toHaveTextContent("load session yes");
    });

    it("explains local ACP auth actions are disabled in remote runtime", async () => {
      const { state, actions } = setup(
        withAdapter({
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
              project_id: "project_1",
              runtime_id: "runtime_1",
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
              supports_authenticate: true,
              supports_logout: true,
              capabilities: [capability("terminal_rpc", "terminal RPC", "operator_opt_in")],
            },
          ],
        }),
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      const row = await screen.findByTestId("external-agents-adapter-codex");
      expect(
        within(row).getByTestId("external-agents-adapter-codex-auth-policy"),
      ).toHaveTextContent("Local ACP login/logout actions are disabled in remote runtime");
      expect(within(row).getByTestId("external-agents-adapter-codex-auth-policy")).toBeVisible();
      await userEvent.setup().click(within(row).getByLabelText("Technical details for Codex"));
      const terminalPolicy = within(row).getByTestId(
        "external-agents-adapter-codex-terminal-policy",
      );
      expect(terminalPolicy).toBeVisible();
      expect(terminalPolicy).toHaveTextContent("HECATE_REMOTE_ALLOW_ACP_TERMINALS=1");
      expect(within(row).queryByRole("button", { name: /Sign in Codex/i })).toBeNull();
      expect(within(row).queryByRole("button", { name: /Sign out Codex/i })).toBeNull();
    });

    it("shows missing adapters as setup notifications", async () => {
      const { state, actions } = setup(
        withAdapter({
          agentAdapters: [
            {
              id: "codex",
              name: "Codex",
              kind: "acp",
              command: "codex-acp-adapter",
              available: true,
              status: "available",
              cost_mode: "external",
              auth_status: "unknown",
            },
            {
              id: "cursor_agent",
              name: "Cursor Agent",
              kind: "acp",
              command: "cursor-agent",
              available: true,
              status: "available",
              cost_mode: "external",
              auth_status: "unknown",
            },
          ],
          agentAdapterHealthByID: new Map([
            [
              "codex",
              {
                adapter_id: "codex",
                status: "not_installed",
                stage: "lookup",
                error: "codex-acp-adapter command was not found",
                hint: "Install Codex and ensure codex-acp-adapter is on PATH.",
                duration_ms: 0,
              },
            ],
            [
              "cursor_agent",
              {
                adapter_id: "cursor_agent",
                status: "error",
                stage: "ready",
                path: "dev-override://cursor_agent",
                error: "forced app CLI missing by HECATE_AGENT_ADAPTER_DEV_OVERRIDES",
                hint: "Install Cursor with Agent support, then sign in with Cursor Agent.",
                duration_ms: 0,
              },
            ],
          ]),
        }),
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      const codex = await screen.findByTestId("external-agents-adapter-codex");
      expect(within(codex).getByText("check failed")).toBeTruthy();
      expect(codex).toHaveTextContent("Last check: Install Codex");
      expect(codex).not.toHaveTextContent("not installed");
      expect(codex).not.toHaveTextContent("auth unknown");
      expect(codex).not.toHaveTextContent("0 ms");

      const cursor = await screen.findByTestId("external-agents-adapter-cursor_agent");
      expect(within(cursor).getByText("check failed")).toBeTruthy();
      expect(cursor).toHaveTextContent("Last check: Install Cursor with Agent support");
      expect(cursor).toHaveTextContent("New chat still prepares a fresh ACP session");
      expect(cursor).toHaveTextContent(
        "first message retries any deferred prompt-serving vendor process",
      );
      expect(cursor).not.toHaveTextContent("error");
      expect(cursor).not.toHaveTextContent("auth unknown");
      expect(cursor).not.toHaveTextContent("dev-override://cursor_agent");
    });

    it("renders local sign-in from discovery auth before a full probe has run", async () => {
      const { state, actions } = setup(
        withAdapter({
          agentAdapters: [
            {
              id: "cursor_agent",
              name: "Cursor Agent",
              kind: "acp",
              command: "cursor-agent",
              available: true,
              status: "available",
              cost_mode: "external",
              auth_status: "unauthenticated",
              auth_error: "Run cursor-agent login",
            },
          ],
        }),
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
      const row = await screen.findByTestId("external-agents-adapter-cursor_agent");
      expect(within(row).getByText("sign in")).toBeTruthy();
      expect(within(row).getByText("Local sign-in")).toBeTruthy();
      expect(within(row).getByText("cursor-agent login")).toBeTruthy();
      expect(screen.queryByTestId("external-agents-adapter-cursor_agent-auth-warning")).toBeNull();
      expect(screen.queryByTestId("external-agents-adapter-cursor_agent-auth-detail")).toBeNull();
    });

    it("shows an inline diagnostics status while a probe is in flight", async () => {
      const { state, actions } = setup(
        withAdapter({
          agentAdapterHealthLoadingByID: new Map([["codex", true]]),
        }),
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));
      const status = await screen.findByTestId("external-agents-checking-codex");
      expect(status).toHaveTextContent(/checking/i);
      expect(status).toHaveAttribute("role", "status");
      expect(status).toHaveAttribute("aria-live", "polite");
    });

    it("does not flash Claude Code local auth guidance before readiness is verified", async () => {
      const { state, actions } = setup(
        withAdapter({
          agentAdapters: [
            {
              id: "claude_code",
              name: "Claude Code",
              kind: "acp",
              command: "claude-code-acp-adapter",
              available: true,
              status: "available",
              cost_mode: "external",
              auth_status: "unknown",
            },
          ],
        }),
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      expect(await screen.findByTestId("external-agents-adapter-claude_code")).toBeTruthy();
      expect(screen.queryByText("Local sign-in")).toBeNull();
      expect(screen.queryByText(/does not store credentials/)).toBeNull();
      expect(screen.queryByLabelText("Claude Code credential")).toBeNull();
    });

    it("shows Claude Code local auth guidance when discovery reports missing auth", async () => {
      const { state, actions } = setup(
        withAdapter({
          agentAdapters: [
            {
              id: "claude_code",
              name: "Claude Code",
              kind: "acp",
              command: "claude-code-acp-adapter",
              available: true,
              status: "available",
              cost_mode: "external",
              auth_status: "unauthenticated",
              auth_error: "Run `claude /login` in Terminal.",
            },
          ],
        }),
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      expect(await screen.findByText("Local sign-in")).toBeTruthy();
      expect(screen.getByText("claude /login")).toBeTruthy();
      expect(screen.getByText(/does not store credentials/)).toBeTruthy();
      expect(screen.queryByLabelText("Claude Code credential")).toBeNull();
    });

    it("does not show Claude Code local auth guidance after a session check succeeds", async () => {
      const { state, actions } = setup(
        withAdapter({
          agentAdapters: [
            {
              id: "claude_code",
              name: "Claude Code",
              kind: "acp",
              command: "claude-code-acp-adapter",
              available: true,
              status: "available",
              cost_mode: "external",
              auth_status: "ok",
            },
          ],
          agentAdapterHealthByID: new Map([
            [
              "claude_code",
              { adapter_id: "claude_code", status: "ready", stage: "ready", duration_ms: 629 },
            ],
          ]),
        }),
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      expect(await screen.findByText("checked")).toBeTruthy();
      expect(screen.queryByText("Local sign-in")).toBeNull();
      expect(screen.queryByTestId("external-agents-adapter-claude_code-auth-warning")).toBeNull();
      expect(screen.queryByLabelText("Claude Code credential")).toBeNull();
    });

    it("copies the Claude Code sign-in command", async () => {
      const copyCommand = vi.fn(async () => undefined);
      const { state, actions, user } = setup(
        withAdapter({
          agentAdapters: [
            {
              id: "claude_code",
              name: "Claude Code",
              kind: "acp",
              command: "claude-code-acp-adapter",
              available: true,
              status: "available",
              cost_mode: "external",
              auth_status: "unauthenticated",
            },
          ],
        }),
        { copyCommand },
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      await user.click(await screen.findByRole("button", { name: "Copy command" }));
      expect(copyCommand).toHaveBeenCalledWith("claude /login");
    });

    it("can check again after local sign-in", async () => {
      const probeAgentAdapter = vi.fn(async () => null);
      const { state, actions, user } = setup(
        withAdapter({
          agentAdapters: [
            {
              id: "claude_code",
              name: "Claude Code",
              kind: "acp",
              command: "claude-code-acp-adapter",
              path: "/Users/alice/.local/bin/claude",
              available: true,
              status: "available",
              cost_mode: "external",
              auth_status: "unauthenticated",
            },
          ],
        }),
        { probeAgentAdapter },
      );
      render(withRuntimeConsole(<ConnectionsPanel />, { state, actions }));

      const row = await screen.findByTestId("external-agents-adapter-claude_code");
      expect(row).toHaveTextContent("path /Users/alice/.local/bin/claude");
      const checkAgain = within(row).getByRole("button", {
        name: "Check for Claude Code; opens a temporary ACP session and may execute the agent app",
      });
      expect(checkAgain).toHaveAttribute(
        "title",
        "Runs a short-lived Claude Code session check without sending a prompt",
      );
      expect(probeAgentAdapter).not.toHaveBeenCalled();
      await user.click(checkAgain);
      expect(probeAgentAdapter).toHaveBeenLastCalledWith("claude_code");
      expect(probeAgentAdapter).toHaveBeenCalledTimes(1);
    });
  });
});
