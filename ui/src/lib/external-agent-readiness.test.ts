import { describe, expect, it } from "vitest";

import { resolveExternalAgentReadiness } from "./external-agent-readiness";
import type { AgentAdapterRecord } from "../types/agent-adapter";

function adapter(overrides: Partial<AgentAdapterRecord> = {}): AgentAdapterRecord {
  return {
    id: "grok_build",
    name: "Grok Build",
    kind: "acp",
    command: "grok",
    available: true,
    status: "available",
    cost_mode: "external",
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

describe("resolveExternalAgentReadiness", () => {
  it("keeps Harness separate from the DeepSeek model provider and permits an approved local launch", () => {
    const harness = adapter({ id: "deepseek_harness", name: "DeepSeek Harness", command: "dsh" });
    expect(resolveExternalAgentReadiness(harness, null)).toMatchObject({
      kind: "unverified",
      launchBlocked: false,
      loginCommand: "",
      setupHint: expect.stringContaining("@deepseek-ai/dsh"),
      signInHint: expect.stringContaining("DEEPSEEK_API_KEY"),
    });
    const check = resolveExternalAgentReadiness(harness, {
      adapter_id: harness.id,
      status: "ready",
      stage: "ready",
      duration_ms: 10,
      supports_resume_session: true,
      supports_load_session: false,
    });
    expect(check.label).toBe("ACP checked");
    expect(check.authStatus).not.toBe("ok");
    expect(check.signInHint).not.toContain("PROVIDER_DEEPSEEK_API_KEY");
    expect(
      resolveExternalAgentReadiness(
        {
          ...harness,
          executable_trust: {
            schema_version: "hecate.external-agent-executable.v1",
            state: "unapproved",
          },
        },
        null,
      ),
    ).toMatchObject({
      kind: "approval",
      launchBlocked: true,
      detail: expect.stringContaining("Other programs"),
    });
  });

  it("keeps Mistral Vibe available without probing and offers its own sign-in", () => {
    const vibe = adapter({ id: "mistral_vibe", name: "Mistral Vibe", command: "vibe-acp" });
    expect(resolveExternalAgentReadiness(vibe, null)).toMatchObject({
      kind: "unverified",
      launchBlocked: false,
      loginCommand: "vibe --setup",
      setupHint: expect.stringContaining("vibe-acp"),
    });
    const repair = resolveExternalAgentReadiness(vibe, {
      adapter_id: vibe.id,
      status: "auth_required",
      stage: "new_session",
      duration_ms: 100,
    });
    expect(repair.kind).toBe("sign_in");
    expect(repair.signInHint).toContain("MISTRAL_API_KEY");
    expect(repair.signInHint).not.toContain("PROVIDER_MISTRAL_API_KEY");
  });

  it("uses the CLI identity and its own sign-in without requiring a probe", () => {
    const gemini = adapter({ id: "gemini_cli", name: "Gemini CLI", command: "gemini" });
    expect(resolveExternalAgentReadiness(gemini, null)).toMatchObject({
      kind: "unverified",
      launchBlocked: false,
      loginCommand: "gemini",
      setupHint: expect.stringContaining("--acp"),
    });
    const repair = resolveExternalAgentReadiness(gemini, {
      adapter_id: gemini.id,
      status: "auth_required",
      stage: "new_session",
      duration_ms: 100,
    });
    expect(repair.kind).toBe("sign_in");
    expect(repair.signInHint).toContain("GEMINI_API_KEY");
    expect(repair.signInHint).not.toContain("PROVIDER_GEMINI_API_KEY");
  });

  it("keeps explicit auth state authoritative over a ready ACP diagnostic", () => {
    const readiness = resolveExternalAgentReadiness(
      adapter({ auth_status: "unauthenticated", auth_error: "old auth error" }),
      {
        adapter_id: "grok_build",
        status: "ready",
        stage: "session",
        duration_ms: 200,
      },
    );

    expect(readiness).toMatchObject({
      kind: "sign_in",
      label: "sign in",
      needsRepair: true,
      launchBlocked: false,
      authStatus: "unauthenticated",
      authError: "old auth error",
      checkedByProbe: true,
    });
  });

  it("labels a ready ACP diagnostic as checked without claiming verified auth", () => {
    const readiness = resolveExternalAgentReadiness(adapter({ auth_status: "unknown" }), {
      adapter_id: "grok_build",
      status: "ready",
      stage: "session",
      duration_ms: 200,
    });

    expect(readiness).toMatchObject({
      kind: "ready",
      label: "checked",
      needsRepair: false,
      launchBlocked: false,
      authStatus: "unknown",
      checkedByProbe: true,
    });
  });

  it("shows cached auth diagnostics without blocking a currently discovered agent", () => {
    const readiness = resolveExternalAgentReadiness(adapter(), {
      adapter_id: "grok_build",
      status: "auth_required",
      stage: "initialize",
      hint: "Run grok login.",
      duration_ms: 200,
    });

    expect(readiness).toMatchObject({
      kind: "sign_in",
      loginCommand: "grok login",
      detail: "Run grok login.",
      needsRepair: true,
      launchBlocked: false,
      checkedByProbe: false,
    });
  });

  it.each([
    {
      status: "error",
      stage: "initialize",
      hint: "The last diagnostic failed.",
      expectedKind: "issue",
      expectedLabel: "needs attention",
      expectedTone: "amber",
    },
    {
      status: "not_installed",
      stage: "resolve",
      hint: "The executable was missing during the last diagnostic.",
      expectedKind: "setup",
      expectedLabel: "check failed",
      expectedTone: "amber",
    },
  ])(
    "keeps a currently discovered agent launchable after a cached $status diagnostic",
    ({ status, stage, hint, expectedKind, expectedLabel, expectedTone }) => {
      const readiness = resolveExternalAgentReadiness(adapter(), {
        adapter_id: "grok_build",
        status,
        stage,
        hint,
        duration_ms: 200,
      });

      expect(readiness).toMatchObject({
        kind: expectedKind,
        label: expectedLabel,
        tone: expectedTone,
        needsRepair: true,
        launchBlocked: false,
        checkedByProbe: false,
      });
    },
  );

  it("uses sign-in guidance instead of install copy for installed unauthenticated agents", () => {
    const readiness = resolveExternalAgentReadiness(
      adapter({ auth_status: "unauthenticated", auth_error: "" }),
      null,
    );

    expect(readiness).toMatchObject({
      kind: "sign_in",
      detail:
        "Run grok login, or set XAI_API_KEY for the adapter environment, then retry the chat.",
      needsRepair: true,
      launchBlocked: false,
    });
    expect(readiness.detail).not.toContain("Install");
  });

  it("includes Claude Code token alternatives in sign-in guidance", () => {
    const readiness = resolveExternalAgentReadiness(
      adapter({
        id: "claude_code",
        name: "Claude Code",
        command: "claude",
        auth_status: "unauthenticated",
        auth_error: "",
      }),
      null,
    );

    expect(readiness).toMatchObject({
      kind: "sign_in",
      detail:
        "Run claude /login in Terminal, or set ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN for the adapter environment, then use Check again or retry the chat.",
      needsRepair: true,
      launchBlocked: false,
    });
  });

  it("explains that the Claude ACP adapter is built in", () => {
    const readiness = resolveExternalAgentReadiness(
      adapter({
        id: "claude_code",
        name: "Claude Code",
        command: "claude",
        available: false,
        status: "missing",
      }),
      null,
    );

    expect(readiness).toMatchObject({
      kind: "setup",
      needsRepair: true,
      launchBlocked: true,
      checkedByProbe: false,
    });
    expect(readiness.setupHint).toContain("separately");
    expect(readiness.setupHint).toContain("standard install locations and PATH");
    expect(readiness.setupHint).toContain("ACP adapter is built in");
    expect(readiness.setupHint).toContain("claude /login");
  });

  it("labels an unprobed discovered agent available and explains launch-time verification", () => {
    const readiness = resolveExternalAgentReadiness(adapter({ auth_status: "unknown" }), null);

    expect(readiness).toMatchObject({
      kind: "unverified",
      label: "available",
      tone: "muted",
      needsRepair: false,
      launchBlocked: false,
      checkedByProbe: false,
    });
    expect(readiness.detail).toContain("Use Check in Connections");
    expect(readiness.detail).toContain("New chat still re-resolves the approved executable");
  });

  it("does not let a stale ready diagnostic override current passive discovery", () => {
    const readiness = resolveExternalAgentReadiness(
      adapter({ available: false, status: "missing" }),
      {
        adapter_id: "grok_build",
        status: "ready",
        stage: "session",
        duration_ms: 200,
      },
    );

    expect(readiness).toMatchObject({
      kind: "setup",
      launchBlocked: true,
      checkedByProbe: false,
    });
  });

  it("keeps a failed current remote credential gate authoritative over a stale ready diagnostic", () => {
    const readiness = resolveExternalAgentReadiness(
      adapter({
        available: false,
        status: "missing",
        auth_status: "unauthenticated",
        auth_error: "Set the credential in the runtime environment.",
        remote_credential_mode: "api_key",
        remote_credential_ok: false,
        remote_credential_hint: "Set the credential in the runtime environment.",
      }),
      {
        adapter_id: "grok_build",
        status: "ready",
        stage: "session",
        duration_ms: 200,
      },
    );

    expect(readiness).toMatchObject({
      kind: "sign_in",
      label: "credential",
      launchBlocked: true,
      detail: "Set the credential in the runtime environment.",
      checkedByProbe: false,
    });
    expect(readiness.kind).not.toBe("ready");
  });

  it("uses adapter-specific setup guidance for Grok Build", () => {
    const readiness = resolveExternalAgentReadiness(
      adapter({
        id: "grok_build",
        name: "Grok Build",
        command: "grok",
        available: false,
        status: "missing",
      }),
      null,
    );

    expect(readiness).toMatchObject({
      kind: "setup",
      loginCommand: "grok login",
      needsRepair: true,
      launchBlocked: true,
    });
    expect(readiness.setupHint).toContain("Grok Build CLI");
    expect(readiness.setupHint).not.toContain("model");
  });

  it("blocks an unapproved executable even when a stale check says ready", () => {
    const readiness = resolveExternalAgentReadiness(
      adapter({
        executable_trust: {
          schema_version: "hecate.external-agent-executable.v1",
          state: "unapproved",
          reason: "approval_required",
        },
      }),
      {
        adapter_id: "grok_build",
        status: "ready",
        stage: "session",
        duration_ms: 25,
      },
    );

    expect(readiness).toMatchObject({
      kind: "approval",
      label: "approve app",
      launchBlocked: true,
      checkedByProbe: false,
    });
  });

  it("requires review when the discovered executable identity changed", () => {
    const readiness = resolveExternalAgentReadiness(
      adapter({
        executable_trust: {
          schema_version: "hecate.external-agent-executable.v1",
          state: "changed",
          reason: "identity_changed",
        },
      }),
      null,
    );

    expect(readiness).toMatchObject({
      kind: "changed",
      label: "app changed",
      launchBlocked: true,
      checkedByProbe: false,
    });
  });

  it("preserves a catalog-approved development override without an identity payload", () => {
    const readiness = resolveExternalAgentReadiness(
      adapter({
        path: "dev-override://grok",
        executable_trust: {
          schema_version: "hecate.external-agent-executable.v1",
          state: "approved",
          reason: "development_override",
        },
      }),
      null,
    );

    expect(readiness).toMatchObject({
      kind: "unverified",
      launchBlocked: false,
    });
  });

  it("does not let a development override path authorize itself", () => {
    const readiness = resolveExternalAgentReadiness(
      adapter({
        path: "dev-override://grok",
        executable_trust: {
          schema_version: "hecate.external-agent-executable.v1",
          state: "unapproved",
          reason: "approval_required",
        },
      }),
      null,
    );

    expect(readiness).toMatchObject({
      kind: "approval",
      launchBlocked: true,
    });
  });
});
