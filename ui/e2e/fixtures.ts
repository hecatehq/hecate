import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

import { test as base, type Page, type Request } from "@playwright/test";
import type {
  ChatAttachmentRecord,
  ChatAgentPresetSnapshotRecord,
  ChatSessionRecord,
  ChatTeammateRecord,
} from "../src/types/chat";
import type { ModelRecord } from "../src/types/model";
import type { ProjectRecord } from "../src/types/project";

// ── Mock data ─────────────────────────────────────────────────────────────────

export const MOCK_PROVIDERS = [
  {
    name: "anthropic",
    kind: "cloud",
    healthy: true,
    status: "healthy",
    default_model: "claude-sonnet-4-6",
    models: ["claude-opus-4-7", "claude-sonnet-4-6", "claude-opus-4-6"],
  },
  {
    name: "openai",
    kind: "cloud",
    healthy: true,
    status: "healthy",
    default_model: "gpt-4o",
    models: ["gpt-4o", "gpt-4o-mini"],
  },
  {
    name: "ollama",
    kind: "local",
    healthy: false,
    status: "open",
    default_model: "llama3.1:8b",
    models: [],
  },
  {
    name: "llamacpp",
    kind: "local",
    healthy: false,
    status: "open",
    default_model: "llama-3.2",
    models: [],
  },
];

export const MOCK_PRESETS = [
  {
    id: "anthropic",
    name: "Anthropic",
    kind: "cloud",
    protocol: "anthropic",
    base_url: "https://api.anthropic.com/v1",
    description: "Anthropic's Claude models.",
  },
  {
    id: "openai",
    name: "OpenAI",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.openai.com/v1",
    description: "OpenAI's GPT models.",
  },
  {
    id: "ollama",
    name: "Ollama",
    kind: "local",
    protocol: "openai",
    base_url: "http://127.0.0.1:11434/v1",
    description: "Local inference via Ollama.",
  },
  {
    id: "llamacpp",
    name: "llama.cpp",
    kind: "local",
    protocol: "openai",
    base_url: "http://127.0.0.1:8080/v1",
    description: "Local inference via llama.cpp.",
  },
];

export const MOCK_PROJECTS: ProjectRecord[] = [
  {
    id: "proj_e2e",
    name: "E2E workspace",
    roots: [
      {
        id: "root_e2e",
        path: "/tmp/hecate-e2e",
        kind: "workspace",
        active: true,
        created_at: "2026-05-14T12:00:00Z",
        updated_at: "2026-05-14T12:00:00Z",
      },
    ],
    default_root_id: "root_e2e",
    created_at: "2026-05-14T12:00:00Z",
    updated_at: "2026-05-14T12:00:00Z",
  },
  {
    id: "proj_e2e_workspace",
    name: "E2E workspace alternate",
    roots: [
      {
        id: "root_e2e_workspace",
        path: "/tmp/hecate-e2e-workspace",
        kind: "workspace",
        active: true,
        created_at: "2026-05-14T12:00:00Z",
        updated_at: "2026-05-14T12:00:00Z",
      },
    ],
    default_root_id: "root_e2e_workspace",
    created_at: "2026-05-14T12:00:00Z",
    updated_at: "2026-05-14T12:00:00Z",
  },
];

export const MOCK_MODELS: ModelRecord[] = [
  {
    id: "claude-opus-4-7",
    owned_by: "anthropic",
    metadata: { provider: "anthropic", provider_kind: "cloud", default: false },
  },
  {
    id: "claude-sonnet-4-6",
    owned_by: "anthropic",
    metadata: { provider: "anthropic", provider_kind: "cloud", default: true },
  },
  {
    id: "gpt-4o",
    owned_by: "openai",
    metadata: { provider: "openai", provider_kind: "cloud", default: true },
  },
  {
    id: "gpt-4o-mini",
    owned_by: "openai",
    metadata: { provider: "openai", provider_kind: "cloud", default: false },
  },
];

export const MOCK_TOOL_MODELS: ModelRecord[] = MOCK_MODELS.map((model) => ({
  ...model,
  metadata: {
    ...model.metadata,
    capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
  },
}));

// Old sessions remain selectable, but New must never be used to manufacture
// an ownerless conversation just to exercise legacy controls.
export function legacyChat(overrides: Partial<ChatSessionRecord> = {}): ChatSessionRecord {
  return {
    id: "legacy-chat",
    title: "Existing Hecate chat",
    agent_id: "hecate",
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    workspace: "/tmp/hecate-e2e",
    status: "idle",
    messages: [],
    ...overrides,
  };
}

export const MOCK_AGENT_ADAPTERS = [
  {
    id: "codex",
    name: "Codex",
    kind: "acp",
    command: "codex",
    embedded: true,
    available: false,
    status: "missing",
    error: "exec: codex not found",
    description:
      "Run Codex through Hecate's built-in Go ACP adapter as an external coding-agent session supervised by Hecate.",
    cost_mode: "external",
    docs_url: "https://github.com/hecatehq/codex-acp-adapter",
  },
  {
    id: "claude_code",
    name: "Claude Code",
    kind: "acp",
    command: "claude",
    embedded: true,
    available: false,
    status: "missing",
    error: "exec: claude not found",
    description:
      "Run Claude Code through Hecate's built-in Go ACP adapter as an external coding-agent session supervised by Hecate.",
    cost_mode: "external",
    docs_url: "https://github.com/hecatehq/claude-code-acp-adapter",
  },
  {
    id: "grok_build",
    name: "Grok Build",
    kind: "acp",
    command: "grok",
    args: ["--no-auto-update", "agent", "stdio"],
    available: false,
    status: "missing",
    error: "grok executable not found in PATH",
    description:
      "Run Grok Build through its ACP mode as a long-lived external coding-agent session supervised by Hecate.",
    cost_mode: "external",
    docs_url: "https://docs.grok.com/build/overview",
  },
  {
    id: "gemini_cli",
    name: "Gemini CLI",
    kind: "acp",
    command: "gemini",
    args: ["--acp", "--approval-mode", "default"],
    available: false,
    status: "missing",
    error: "gemini executable not found in PATH",
    description:
      "Run the installed Gemini CLI in its native ACP mode with separate CLI credentials.",
    cost_mode: "external",
    docs_url: "https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/acp-mode.md",
  },
];

export function mockExecutableTrust(
  adapterID: string,
  path: string,
  state: "approved" | "unapproved" = "approved",
) {
  const schemaVersion = "hecate.external-agent-executable.v1";
  const sha256 = createHash("sha256").update(`binary:${adapterID}:${path}`).digest("hex");
  const identityToken = `sha256:${createHash("sha256")
    .update(`identity:${adapterID}:${path}`)
    .digest("hex")}`;
  const identity = {
    schema_version: schemaVersion,
    identity_token: identityToken,
    invocation_path: path,
    canonical_path: path,
    sha256,
    coverage: "binary",
    file_id: `fixture:${adapterID}`,
    mode: 493,
    size_bytes: 4096,
    publisher: { status: "unavailable", platform: "linux" },
  };

  return {
    schema_version: schemaVersion,
    state,
    reason: state === "approved" ? "identity_approved" : "approval_required",
    current: identity,
    ...(state === "approved"
      ? {
          approved: identity,
          approved_by: "operator",
          approved_at: "2026-05-14T12:00:00Z",
        }
      : {}),
  };
}

// New model: providers are explicit. The list starts empty and stays empty
// until the operator adds at least one via POST /hecate/v1/settings/providers.
// Tests that need an existing provider opt into MOCK_SETTINGS_CONFIG_WITH_PROVIDERS.
export const MOCK_SETTINGS_CONFIG = {
  backend: "memory",
  providers: [] as Array<{
    id: string;
    name: string;
    preset_id?: string;
    custom_name?: string;
    kind: string;
    protocol: string;
    base_url: string;
    enabled: boolean;
    credential_configured: boolean;
    credential_source?: string;
  }>,
  tenants: [],
  api_keys: [],
  policy_rules: [],
};

// MOCK_SETTINGS_CONFIG_WITH_PROVIDERS — opt-in fixture for tests that need a
// pre-populated provider table (chat surfaces, lifecycle integration). Two
// cloud providers (one with a configured credential, one without) and one
// local provider. Each carries its preset_id so the edit modal hides the
// Name field (preset names are fixed) and the operator reaches for
// custom_name to disambiguate.
export const MOCK_SETTINGS_CONFIG_WITH_PROVIDERS = {
  backend: "memory",
  providers: [
    {
      id: "anthropic",
      name: "Anthropic",
      preset_id: "anthropic",
      kind: "cloud",
      protocol: "anthropic",
      base_url: "https://api.anthropic.com/v1",
      enabled: true,
      credential_configured: true,
      credential_source: "vault",
    },
    {
      id: "openai",
      name: "OpenAI",
      preset_id: "openai",
      kind: "cloud",
      protocol: "openai",
      base_url: "https://api.openai.com/v1",
      enabled: true,
      credential_configured: true,
      credential_source: "vault",
    },
    {
      id: "ollama",
      name: "Ollama",
      preset_id: "ollama",
      kind: "local",
      protocol: "openai",
      base_url: "http://127.0.0.1:11434/v1",
      enabled: true,
      credential_configured: false,
    },
  ],
  tenants: [],
  api_keys: [],
  policy_rules: [],
};

export const MOCK_FULL_PRESETS = [
  ...MOCK_PRESETS,
  {
    id: "alibaba",
    name: "Alibaba Cloud Qwen",
    kind: "cloud",
    protocol: "openai",
    base_url: "",
    description: "Alibaba Cloud Qwen provider.",
  },
  {
    id: "cerebras",
    name: "Cerebras",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.cerebras.ai/v1",
    description: "Cerebras provider.",
  },
  {
    id: "deepinfra",
    name: "DeepInfra",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.deepinfra.com/v1/openai",
    description: "DeepInfra provider.",
  },
  {
    id: "meta_muse",
    name: "Meta Muse",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.meta.ai/v1",
    description: "Connect Muse Spark, Wonder and Ember with a Meta Model API key.",
  },
  {
    id: "moonshot",
    name: "Moonshot AI",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.moonshot.ai/v1",
    description: "Moonshot AI provider.",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://openrouter.ai/api/v1",
    description: "OpenRouter provider.",
  },
  {
    id: "perplexity",
    name: "Perplexity",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.perplexity.ai",
    description: "Perplexity provider.",
  },
  {
    id: "requesty",
    name: "Requesty",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://router.requesty.ai/v1",
    description: "Requesty provider.",
  },
  {
    id: "vercel_ai_gateway",
    name: "Vercel AI Gateway",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://ai-gateway.vercel.sh/v1",
    description: "Vercel AI Gateway provider.",
  },
  {
    id: "cohere",
    name: "Cohere",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.cohere.ai/compatibility/v1",
    description: "Cohere hosted models.",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.deepseek.com/v1",
    description: "DeepSeek hosted models.",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai",
    description: "Google Gemini.",
  },
  {
    id: "fireworks",
    name: "Fireworks AI",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.fireworks.ai/inference/v1",
    description: "Fireworks AI serverless inference.",
  },
  {
    id: "groq",
    name: "Groq",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.groq.com/openai/v1",
    description: "Groq inference.",
  },
  {
    id: "huggingface",
    name: "Hugging Face",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://router.huggingface.co/v1",
    description: "Hugging Face Inference Providers.",
  },
  {
    id: "mistral",
    name: "Mistral",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.mistral.ai/v1",
    description: "Mistral hosted models.",
  },
  {
    id: "nvidia",
    name: "NVIDIA",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://integrate.api.nvidia.com/v1",
    description: "NVIDIA NIM inference.",
  },
  {
    id: "together_ai",
    name: "Together AI",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.together.ai/v1",
    description: "Together AI hosted models.",
  },
  {
    id: "xai",
    name: "xAI",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.x.ai/v1",
    description: "xAI Grok models.",
  },
  {
    id: "zai",
    name: "z.ai",
    kind: "cloud",
    protocol: "openai",
    base_url: "https://api.z.ai/api/paas/v4",
    description: "Zhipu z.ai GLM models.",
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    kind: "local",
    protocol: "openai",
    base_url: "http://127.0.0.1:1234/v1",
    description: "Local inference via LM Studio.",
  },
  {
    id: "localai",
    name: "LocalAI",
    kind: "local",
    protocol: "openai",
    base_url: "http://127.0.0.1:8080/v1",
    description: "Local inference via LocalAI.",
  },
];

// slugify mirrors the backend's slugify in handler_settings.go: lowercase,
// non-alphanumeric → "-", strip leading/trailing "-". Used to derive provider
// IDs at fixture-mock time so the in-memory list mirrors real backend state.
function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// ── Route mocking ─────────────────────────────────────────────────────────────

type SettingsConfig = typeof MOCK_SETTINGS_CONFIG_WITH_PROVIDERS;

export type GatewayMockOptions = {
  // Seed the /hecate/v1/settings response. Defaults to the
  // empty list — tests that need a populated table pass
  // MOCK_SETTINGS_CONFIG_WITH_PROVIDERS (or any custom shape).
  settingsConfig?: SettingsConfig;
  projects?: ProjectRecord[];
  models?: ModelRecord[];
  existingChat?: ChatSessionRecord;
  teammates?: ChatTeammateRecord[];
  teammatePresets?: ChatAgentPresetSnapshotRecord[];
};

export type GatewayMockState = {
  chatAttachmentUploads: Array<{
    session_id: string;
    attachment_id: string;
    filename: string;
    media_type: string;
    size_bytes: number;
    multipart_content_type: string;
  }>;
  chatAttachmentContentRequests: Array<{
    session_id: string;
    attachment_id: string;
  }>;
  chatMessagePayloads: Array<Record<string, unknown>>;
};

function parseMultipartFile(request: Request): {
  filename: string;
  mediaType: string;
  content: Buffer;
  requestContentType: string;
} {
  const requestContentType = request.headers()["content-type"] ?? "";
  const boundaryMatch = /(?:^|;\s*)boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(requestContentType);
  const boundaryValue = boundaryMatch?.[1] || boundaryMatch?.[2] || "";
  const body = request.postDataBuffer();
  if (!boundaryValue || !body) throw new Error("expected a multipart attachment upload");

  const boundary = Buffer.from(`--${boundaryValue}`);
  const nextBoundary = Buffer.from(`\r\n--${boundaryValue}`);
  const headerSeparator = Buffer.from("\r\n\r\n");
  let cursor = body.indexOf(boundary);

  while (cursor >= 0) {
    cursor += boundary.length;
    if (body.subarray(cursor, cursor + 2).toString() === "--") break;
    if (body.subarray(cursor, cursor + 2).toString() === "\r\n") cursor += 2;

    const headersEnd = body.indexOf(headerSeparator, cursor);
    if (headersEnd < 0) break;
    const headerText = body.subarray(cursor, headersEnd).toString("utf8");
    const contentStart = headersEnd + headerSeparator.length;
    const contentEnd = body.indexOf(nextBoundary, contentStart);
    if (contentEnd < 0) break;

    if (/content-disposition:\s*form-data;[^\r\n]*\bname="file"/i.test(headerText)) {
      const filename = /\bfilename="([^"]*)"/i.exec(headerText)?.[1] || "image";
      const mediaType = /^content-type:\s*([^\r\n]+)/im.exec(headerText)?.[1]?.trim() || "";
      return {
        filename,
        mediaType,
        content: Buffer.from(body.subarray(contentStart, contentEnd)),
        requestContentType,
      };
    }

    cursor = body.indexOf(boundary, contentEnd);
  }

  throw new Error("multipart attachment upload did not include the file field");
}

export async function mockGatewayAPIs(
  page: Page,
  opts: GatewayMockOptions = {},
): Promise<GatewayMockState> {
  const ok = (body: unknown) => ({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(body),
  });

  // Stateful clone — POST/DELETE/PATCH mutate this in place so a single
  // test can add → list → delete in one flow without re-mocking.
  const state: SettingsConfig = JSON.parse(
    JSON.stringify(opts.settingsConfig ?? MOCK_SETTINGS_CONFIG),
  );
  const projects: ProjectRecord[] = JSON.parse(JSON.stringify(opts.projects ?? MOCK_PROJECTS));
  const models = opts.models ?? MOCK_MODELS;
  const chatSessions: any[] = opts.existingChat ? [structuredClone(opts.existingChat)] : [];
  const stagedChatAttachments = new Map<
    string,
    { record: ChatAttachmentRecord; content: Buffer }
  >();
  const mockState: GatewayMockState = {
    chatAttachmentUploads: [],
    chatAttachmentContentRequests: [],
    chatMessagePayloads: [],
  };
  let chatSequence = 1;
  let chatAttachmentSequence = 1;

  const modelCapabilities = (provider: string, model: string) => {
    const selected =
      models.find(
        (entry) =>
          entry.id === model &&
          (!provider ||
            provider === "auto" ||
            entry.owned_by === provider ||
            entry.metadata?.provider === provider),
      ) ?? models.find((entry) => entry.id === model);
    return {
      tool_calling: "basic",
      streaming: true,
      source: "provider",
      ...selected?.metadata?.capabilities,
    };
  };

  await page.route("/healthz", (r) =>
    r.fulfill(ok({ status: "ok", time: "2026-04-25T00:00:00Z" })),
  );

  // Loopback handshake: stub a 403 by default so TokenGate-driven tests
  // see the manual-paste flow. Tests that specifically exercise the
  // auto-skip path can override this route with a 200 of their own.
  await page.route("/hecate/v1/whoami", (r) =>
    r.fulfill(
      ok({
        object: "session",
        data: {
          role: "operator",
          runtime_host: {
            id: "runtime_test",
            label: "Test host",
            runtime_mode: "local",
            operator_access: "local_operator",
            local_only_actions_available: true,
          },
        },
      }),
    ),
  );

  await page.route("/v1/models*", (r) => r.fulfill(ok({ object: "list", data: models })));

  await page.route("/hecate/v1/providers/status*", (r) =>
    r.fulfill(ok({ object: "list", data: MOCK_PROVIDERS })),
  );

  await page.route("/hecate/v1/providers/presets*", (r) =>
    r.fulfill(ok({ object: "list", data: MOCK_FULL_PRESETS })),
  );

  await page.route("/hecate/v1/projects*", async (route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const suffix = url.pathname.replace("/hecate/v1/projects", "").replace(/^\/+/, "");
    const parts = suffix ? suffix.split("/").map((part) => decodeURIComponent(part)) : [];
    const projectID = parts[0] || "";

    if (parts.length === 1 && projectID && method === "DELETE") {
      const index = projects.findIndex((project) => project.id === projectID);
      const [project] = index >= 0 ? projects.splice(index, 1) : [];
      const chatSessionsDeleted = chatSessions.filter(
        (session) => session.project_id === projectID,
      ).length;
      for (let i = chatSessions.length - 1; i >= 0; i -= 1) {
        if (chatSessions[i]?.project_id === projectID) chatSessions.splice(i, 1);
      }
      await route.fulfill(
        ok({
          object: "project_delete",
          data: {
            project_id: projectID,
            project_name: project?.name || "",
            chat_sessions_deleted: chatSessionsDeleted,
            project_work_rows_deleted: 0,
            project_skills_deleted: 0,
            memory_entries_deleted: 0,
            memory_candidates_deleted: 0,
          },
        }),
      );
      return;
    }

    await route.fulfill(ok({ object: "projects", data: projects }));
  });

  // The sidebar reads the visible directory and its activity together.
  // Never synthesize successful teammate or roster mutations.
  const teammates = opts.teammates ?? [];
  const roster = (projectID: string) =>
    teammates
      .filter((member) => member.project_id === projectID && member.membership_revision)
      .map((member) => ({
        teammate_id: member.id,
        membership_revision: member.membership_revision,
        project_id: projectID,
      }));
  await page.route("/hecate/v1/teammates", (route) =>
    route.request().method() === "GET"
      ? route.fulfill(ok({ object: "teammates", data: teammates }))
      : route.fallback(),
  );
  await page.route("/hecate/v1/projects/*/roster", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const id = new URL(route.request().url()).pathname.split("/")[4];
    return route.fulfill(ok({ object: "project_roster", data: roster(decodeURIComponent(id)) }));
  });
  await page.route("**/hecate/v1/teammate-activity?*", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const query = new URL(route.request().url()).searchParams;
    const projectID = query.get("project_id");
    const members = projectID
      ? roster(projectID).map(({ teammate_id, membership_revision }) => ({
          teammate_id,
          membership_revision,
        }))
      : [{ teammate_id: "personal" }, ...teammates.map(({ id }) => ({ teammate_id: id }))];
    return route.fulfill(
      ok({
        object: "teammate_activity",
        scope: query.get("scope"),
        project_id: projectID ?? undefined,
        data: members.map((member) => ({ ...member, status: "idle", goals: [] })),
        has_more: false,
      }),
    );
  });

  await page.route("/hecate/v1/agent-adapters*", (r) =>
    r.fulfill(ok({ object: "agent_adapters", data: MOCK_AGENT_ADAPTERS })),
  );

  await page.route("/hecate/v1/plugins*", (r) => r.fulfill(ok({ object: "plugins", data: [] })));
  await page.route("/hecate/v1/agent-presets", (r) =>
    r.fulfill(ok({ object: "agent_presets", data: [] })),
  );

  await page.route(/\/hecate\/v1\/chat\/sessions(?:\/.*)?(?:\?.*)?$/, async (route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const suffix = url.pathname.replace("/hecate/v1/chat/sessions", "").replace(/^\/+/, "");
    const parts = suffix ? suffix.split("/").map((part) => decodeURIComponent(part)) : [];
    const id = parts[0];
    const now = () => new Date("2026-05-14T12:00:00Z").toISOString();
    const findSession = () => chatSessions.find((session) => session.id === id);
    const sessionSummary = (session: any) => {
      const {
        messages: _messages,
        config_options: _configOptions,
        segments: _segments,
        ...summary
      } = session;
      return { message_count: session.messages?.length ?? 0, ...summary };
    };

    if (!id) {
      if (method === "GET") {
        await route.fulfill(
          ok({ object: "chat_sessions", data: chatSessions.map(sessionSummary) }),
        );
        return;
      }
      if (method === "POST") {
        const body = JSON.parse(request.postData() || "{}");
        const isExternalAgentID = Boolean(body.agent_id && body.agent_id !== "hecate");
        const adapter = MOCK_AGENT_ADAPTERS.find((item) => item.id === body.agent_id);
        const isExternal = isExternalAgentID;
        const teammate: ChatTeammateRecord | undefined =
          body.teammate_id === "personal"
            ? { id: "personal", name: "Hecate" }
            : opts.teammates?.find((item) => item.id === body.teammate_id);
        const presetID =
          teammate?.id === "personal" ? body.agent_preset_id : teammate?.agent_preset_id;
        const preset = opts.teammatePresets?.find((item) => item.id === presetID);
        const provider = body.provider || preset?.provider_hint || "auto";
        const model = body.model || preset?.model_hint || "";
        const session = {
          id: `chat-e2e-${chatSequence++}`,
          title:
            body.title || (isExternal ? `${adapter?.name || "Coding agent"} chat` : "Hecate chat"),
          agent_id: body.agent_id || "hecate",
          agent_name: adapter?.name || "",
          driver_kind: isExternal ? "acp" : "",
          native_session_id: isExternal ? `native-${chatSequence}` : "",
          provider,
          model,
          ...(preset && !body.project_id ? { agent_preset: preset } : {}),
          project_id: body.project_id || "",
          capabilities: modelCapabilities(provider, model),
          rtk_enabled: Boolean(body.rtk_enabled),
          ...(teammate ? { teammate, workspace_mode: "persistent" } : {}),
          workspace: body.workspace || (teammate ? "" : "/tmp/hecate-e2e"),
          workspace_branch: "",
          status: "idle",
          message_count: 0,
          created_at: now(),
          updated_at: now(),
          config_options: isExternal ? (body.config_options ?? []) : undefined,
          segments: [],
          messages: [],
        };
        chatSessions.unshift(session);
        await route.fulfill(ok({ object: "chat_session", data: session }));
        return;
      }
    }

    const session = findSession();
    if (!session) {
      if (parts[1] === "stream") {
        await route.fulfill({ status: 200, contentType: "text/event-stream", body: "" });
        return;
      }
      await route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({
          error: { type: "not_found", message: "agent chat session not found" },
        }),
      });
      return;
    }

    if (parts.length === 1) {
      if (method === "GET") {
        await route.fulfill(ok({ object: "chat_session", data: session }));
        return;
      }
      if (method === "PATCH") {
        const body = JSON.parse(request.postData() || "{}");
        if (typeof body.title === "string") {
          session.title = body.title;
          session.updated_at = now();
        }
        await route.fulfill(ok({ object: "chat_session", data: session }));
        return;
      }
      if (method === "DELETE") {
        const idx = chatSessions.indexOf(session);
        if (idx >= 0) chatSessions.splice(idx, 1);
        await route.fulfill(ok({ object: "deleted", data: { id } }));
        return;
      }
    }

    if (parts[1] === "stream") {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "" });
      return;
    }

    if (parts[1] === "cancel" && method === "POST") {
      const activeSegment = [...(session.segments ?? [])]
        .reverse()
        .find((segment: any) =>
          ["running", "in_progress", "awaiting_approval", "pending"].includes(
            String(segment.status || ""),
          ),
        );
      const assistant = [...(session.messages ?? [])]
        .reverse()
        .find((message: any) => message.role === "assistant");

      session.status = "cancelled";
      session.updated_at = now();
      if (activeSegment) {
        activeSegment.status = "cancelled";
        activeSegment.updated_at = now();
      }
      if (assistant) {
        assistant.status = "cancelled";
        assistant.error = assistant.error || "Stopped by operator.";
        assistant.completed_at = now();
        assistant.activities = [
          ...(assistant.activities ?? []).map((activity: any) =>
            ["running", "in_progress", "pending", "awaiting_approval"].includes(
              String(activity.status || ""),
            )
              ? { ...activity, status: "cancelled" }
              : activity,
          ),
          {
            id: `cancelled-${chatSequence}`,
            type: "cancelled",
            title: "Run cancelled",
            status: "cancelled",
            terminal: true,
            created_at: now(),
          },
        ];
      }
      await route.fulfill(ok({ object: "chat_session", data: session }));
      return;
    }

    if (parts[1] === "settings" && method === "PATCH") {
      const body = JSON.parse(request.postData() || "{}");
      if (typeof body.rtk_enabled === "boolean") session.rtk_enabled = body.rtk_enabled;
      session.updated_at = now();
      await route.fulfill(ok({ object: "chat_session", data: session }));
      return;
    }

    if (parts[1] === "config-options" && method === "POST") {
      const configID = parts[2];
      const body = JSON.parse(request.postData() || "{}");
      session.config_options = (session.config_options || []).map((option: any) => {
        if (option.id !== configID) return option;
        if (option.type === "boolean") return { ...option, current_bool: Boolean(body.value) };
        return { ...option, current_value: String(body.value ?? "") };
      });
      session.updated_at = now();
      await route.fulfill(ok({ object: "chat_session", data: session }));
      return;
    }

    if (parts[1] === "attachments" && method === "POST" && parts.length === 2) {
      const upload = parseMultipartFile(request);
      const attachmentID = `attachment-e2e-${chatAttachmentSequence++}`;
      const record: ChatAttachmentRecord = {
        id: attachmentID,
        session_id: id,
        filename: upload.filename,
        media_type: upload.mediaType,
        size_bytes: upload.content.byteLength,
        sha256: createHash("sha256").update(upload.content).digest("hex"),
        created_at: now(),
        content_url: `/hecate/v1/chat/sessions/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentID)}/content`,
      };
      stagedChatAttachments.set(attachmentID, { record, content: upload.content });
      mockState.chatAttachmentUploads.push({
        session_id: id,
        attachment_id: attachmentID,
        filename: record.filename,
        media_type: record.media_type,
        size_bytes: record.size_bytes,
        multipart_content_type: upload.requestContentType,
      });
      await route.fulfill(ok({ object: "chat_attachment", data: record }));
      return;
    }

    if (parts[1] === "attachments" && parts.length >= 3) {
      const attachmentID = parts[2];
      const staged = stagedChatAttachments.get(attachmentID);
      if (!staged || staged.record.session_id !== id) {
        await route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({
            error: { type: "not_found", message: "chat attachment not found" },
          }),
        });
        return;
      }
      if (method === "GET" && parts[3] === "content" && parts.length === 4) {
        mockState.chatAttachmentContentRequests.push({
          session_id: id,
          attachment_id: attachmentID,
        });
        await route.fulfill({
          status: 200,
          contentType: staged.record.media_type,
          headers: {
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          },
          body: staged.content,
        });
        return;
      }
      if (method === "DELETE" && parts.length === 3) {
        stagedChatAttachments.delete(attachmentID);
        await route.fulfill({ status: 204, body: "" });
        return;
      }
    }

    if (parts[1] === "messages" && method === "POST" && parts.length === 2) {
      const body = JSON.parse(request.postData() || "{}");
      mockState.chatMessagePayloads.push(body);
      const content = String(body.content || "");
      const executionMode =
        body.execution_mode ||
        (session.agent_id && session.agent_id !== "hecate" ? "external_agent" : "hecate_task");
      const toolsEnabled =
        executionMode === "external_agent" ? undefined : body.tools_enabled !== false;
      const sequence = chatSequence;
      const turnID = `turn_${sequence}`;
      const segmentID = `segment-${sequence}`;
      const isExternal = executionMode === "external_agent";
      const isTaskBacked = executionMode === "hecate_task" && toolsEnabled !== false;
      const recipient = session.teammate?.project_id
        ? opts.teammates?.find(
            (item) =>
              item.id === body.teammate_id &&
              item.membership_revision === body.expected_membership_revision &&
              item.execution_revision === body.expected_execution_revision,
          )
        : undefined;
      if (session.teammate && isTaskBacked) {
        session.workspace = `/tmp/managed/${id}`;
        session.task_id = `task_${id}`;
        session.latest_run_id = `run_${sequence}`;
      }
      const turnKind = isExternal
        ? "external_agent"
        : isTaskBacked
          ? "hecate_task"
          : "direct_model";
      const keepRunning = isExternal && content.includes("[[keep-running]]");
      const messageAttachments = Array.isArray(body.attachment_ids)
        ? body.attachment_ids
            .map((attachmentID: unknown) =>
              typeof attachmentID === "string"
                ? stagedChatAttachments.get(attachmentID)?.record
                : undefined,
            )
            .filter(
              (attachment: ChatAttachmentRecord | undefined): attachment is ChatAttachmentRecord =>
                Boolean(attachment && attachment.session_id === id),
            )
        : [];
      if (isExternal) {
        session.segments = [
          ...(session.segments ?? []),
          {
            id: segmentID,
            turn_kind: turnKind,
            execution_mode: executionMode,
            workspace: session.workspace,
            status: keepRunning ? "running" : "completed",
            message_count: 2,
            started_at: now(),
            updated_at: now(),
          },
        ];
      }
      session.messages.push(
        {
          id: `agent-msg-user-${sequence}`,
          ...(recipient ? { teammate: recipient } : {}),
          turn_id: turnID,
          turn_kind: turnKind,
          execution_mode: executionMode,
          segment_id: isExternal ? segmentID : undefined,
          role: "user",
          content,
          attachments: messageAttachments,
          tools_enabled: toolsEnabled,
          created_at: now(),
        },
        {
          id: `agent-msg-assistant-${sequence}`,
          ...(recipient ? { teammate: recipient } : {}),
          turn_id: turnID,
          turn_kind: turnKind,
          execution_mode: executionMode,
          segment_id: isExternal ? segmentID : undefined,
          role: "assistant",
          content:
            executionMode === "hecate_task" && toolsEnabled === false
              ? `Direct response to: ${content}`
              : keepRunning
                ? "I'll inspect that now."
                : `Agent response to: ${content}`,
          status: keepRunning ? "running" : "completed",
          raw_output: isExternal
            ? [
                `{"type":"agent_message_chunk","text":"${keepRunning ? "I'll inspect that now." : `Agent response to: ${content}`}"}`,
                `{"type":"session_update","status":"${keepRunning ? "running" : "completed"}"}`,
              ].join("\n")
            : undefined,
          activities: isExternal
            ? [
                {
                  id: `started-${sequence}`,
                  type: "started",
                  title: `${session.agent_name || "Coding agent"} started`,
                  status: "completed",
                  created_at: now(),
                },
                {
                  id: `thinking-${sequence}`,
                  type: "thinking",
                  title: "Thinking",
                  detail: "Read the prompt and planned the response.",
                  status: keepRunning ? "running" : "completed",
                  created_at: now(),
                },
                {
                  id: `stdout-${sequence}`,
                  type: "artifact",
                  title: "agent-stdout.txt",
                  status: "ready",
                  kind: "stdout",
                  artifact_id: `stdout-${sequence}`,
                  artifact_size_bytes: 32,
                  artifact_preview: "fake adapter wrote a transcript event",
                  created_at: now(),
                },
                ...(keepRunning
                  ? []
                  : [
                      {
                        id: `completed-${sequence}`,
                        type: "completed",
                        title: "Turn completed",
                        status: "completed",
                        terminal: true,
                        created_at: now(),
                      },
                    ]),
              ]
            : undefined,
          provider: body.provider || session.provider,
          model: body.model || session.model,
          workspace: session.workspace,
          tools_enabled: toolsEnabled,
          run_id: isTaskBacked ? `run_${sequence}` : undefined,
          request_id: `req_${sequence}`,
          trace_id: `trace_${sequence}`,
          cost_mode: executionMode === "external_agent" ? "external" : "hecate",
          created_at: now(),
        },
      );
      chatSequence += 1;
      session.provider = body.provider || session.provider;
      session.model = body.model || session.model;
      session.capabilities = modelCapabilities(session.provider, session.model);
      session.status = keepRunning ? "running" : "completed";
      session.message_count = session.messages.length;
      session.updated_at = now();
      await route.fulfill(ok({ object: "chat_session", data: session }));
      return;
    }

    await route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({
        error: { type: "not_found", message: "agent chat session route not found" },
      }),
    });
  });

  await page.route("/hecate/v1/approvals/pending", async (route) => {
    await route.fulfill(ok({ object: "pending_approvals", data: [], has_more: false }));
  });
  await page.route("/hecate/v1/teammate-inbox", async (route) => {
    await route.fulfill(ok({ object: "teammate_inbox", data: [], has_more: false }));
  });
  await page.route("/hecate/v1/chat/sessions/*/approvals*", async (route) => {
    await route.fulfill(ok({ object: "chat_approvals", data: [] }));
  });

  await page.route("/hecate/v1/observability/requests*", (r) =>
    r.fulfill(ok({ object: "list", data: [] })),
  );

  // Usage workspace: read-only cloud-token accounting. Default to empty so
  // the empty-state copy is what specs assert against; specs that need
  // populated data can re-register the route.
  await page.route("/hecate/v1/usage/events*", (r) =>
    r.fulfill(ok({ object: "usage_events", data: [] })),
  );
  await page.route("/hecate/v1/usage/summary*", (r) =>
    r.fulfill(
      ok({
        object: "usage_summary",
        data: {
          key: "global",
          scope: "global",
          backend: "memory",
          used_micros_usd: 0,
          used_usd: "$0.000000",
        },
      }),
    ),
  );

  // Bare /hecate/v1/settings (status) — register FIRST so the more-specific
  // /hecate/v1/settings/providers routes registered below win. Playwright
  // matches routes in REVERSE registration order (most recent first), so
  // specifics-last is the right ordering.
  await page.route("/hecate/v1/settings*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "settings", data: state }),
    });
  });

  await page.route("/hecate/v1/settings/browser", (route) =>
    route.fulfill(
      ok({
        object: "browser_settings",
        data: {
          readiness: {
            available: false,
            status: "not_configured",
            message: "No browser selected.",
          },
          source: "none",
          candidates: [],
          backend: "memory",
        },
      }),
    ),
  );

  // POST /hecate/v1/settings/providers → create. Slugifies the name to id,
  // appends to the in-memory list, and returns 201. Stateful so the next
  // GET /hecate/v1/settings reflects the new row.
  // DELETE /hecate/v1/settings/providers/{id} → drops the row.
  // PATCH /hecate/v1/settings/providers/{id} → applies name/base_url.
  // PUT  /hecate/v1/settings/providers/{id}/api-key → flips credential_configured.
  await page.route("/hecate/v1/settings/providers", async (route) => {
    if (route.request().method() === "POST") {
      const body = JSON.parse(route.request().postData() ?? "{}") as {
        name?: string;
        preset_id?: string;
        custom_name?: string;
        base_url?: string;
        api_key?: string;
        kind?: string;
        protocol?: string;
      };
      const id = slugify([body.name, body.custom_name].filter(Boolean).join(" "));
      if (!id) {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({
            error: { type: "invalid_request", message: "provider name is required" },
          }),
        });
        return;
      }
      if (state.providers.some((p) => p.id === id)) {
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({
            error: { type: "invalid_request", message: `provider with id "${id}" already exists` },
          }),
        });
        return;
      }
      const trimmedURL = (body.base_url ?? "").trim();
      if (trimmedURL) {
        const dup = state.providers.find((p) => (p.base_url ?? "").trim() === trimmedURL);
        if (dup) {
          await route.fulfill({
            status: 409,
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                type: "invalid_request",
                message: `base URL already used by provider "${dup.name || dup.id}"`,
              },
            }),
          });
          return;
        }
      }
      const record = {
        id,
        name: body.name ?? id,
        custom_name: body.custom_name,
        preset_id: body.preset_id,
        kind: body.kind || "cloud",
        protocol: body.protocol || "openai",
        base_url: trimmedURL,
        enabled: true,
        credential_configured: !!body.api_key,
        credential_source: body.api_key ? "vault" : undefined,
      };
      state.providers.push(record);
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ object: "settings_provider", data: record }),
      });
      return;
    }
    await route.continue();
  });

  await page.route("/hecate/v1/settings/providers/*", async (route) => {
    const url = route.request().url();
    const method = route.request().method();
    const tail = url.split("/hecate/v1/settings/providers/")[1] ?? "";
    const [rawID, sub] = tail.split("?")[0].split("/");
    const id = decodeURIComponent(rawID);

    if (sub === "api-key" && method === "PUT") {
      const body = JSON.parse(route.request().postData() ?? "{}") as { key?: string };
      const target = state.providers.find((p) => p.id === id);
      if (target) {
        if (body.key) {
          target.credential_configured = true;
          target.credential_source = "vault";
        } else {
          target.credential_configured = false;
          target.credential_source = undefined;
        }
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          object: "settings_provider_api_key",
          data: { id, status: body.key ? "set" : "cleared" },
        }),
      });
      return;
    }

    if (!sub && method === "DELETE") {
      const idx = state.providers.findIndex((p) => p.id === id);
      if (idx >= 0) state.providers.splice(idx, 1);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "settings_provider", id, deleted: true }),
      });
      return;
    }

    if (!sub && method === "PATCH") {
      const body = JSON.parse(route.request().postData() ?? "{}") as {
        name?: string;
        base_url?: string;
      };
      const target = state.providers.find((p) => p.id === id);
      if (target) {
        if (typeof body.name === "string" && body.name.trim() !== "")
          target.name = body.name.trim();
        if (typeof body.base_url === "string" && body.base_url.trim() !== "")
          target.base_url = body.base_url.trim();
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "settings_provider", data: target ?? null }),
      });
      return;
    }

    await route.continue();
  });

  // Register after the provider wildcard above: Playwright resolves routes in
  // reverse order, and /providers/* would otherwise shadow this exact probe.
  await page.route("/hecate/v1/settings/providers/local-discovery", async (route) => {
    await route.fulfill(
      ok({
        object: "local_provider_discovery",
        data: [
          {
            preset_id: "ollama",
            name: "Ollama",
            base_url: "http://127.0.0.1:11434/v1",
            probe_url: "http://127.0.0.1:11434/api/tags",
            status: "installed",
            command: "ollama",
            command_available: true,
            command_path: "/usr/local/bin/ollama",
            http_available: false,
            model_count: 0,
            models: [],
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
      }),
    );
  });

  const emptyPricebookImportDiff = {
    fetched_at: "2026-04-25T00:00:00Z",
    added: [],
    updated: [],
    skipped: [],
    unchanged: 0,
    applied: [],
    failed: [],
  };

  await page.route("/hecate/v1/settings/pricebook/import/preview", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    await route.fulfill(
      ok({
        object: "settings_pricebook_import_diff",
        data: emptyPricebookImportDiff,
      }),
    );
  });

  await page.route("/hecate/v1/settings/pricebook/import/apply", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    await route.fulfill(
      ok({
        object: "settings_pricebook_import_diff",
        data: emptyPricebookImportDiff,
      }),
    );
  });

  await page.route("/hecate/v1/system/retention/runs*", (r) =>
    r.fulfill(ok({ object: "list", data: [] })),
  );

  await page.route("/hecate/v1/system/reset-data", async (route) => {
    if (route.request().method() === "POST") {
      await route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            type: "conflict",
            message:
              "in-process data reset is unavailable until runtime-wide write quiescence is implemented; stop the runtime before clearing its configured state",
            user_message: "In-process data reset is unavailable.",
            operator_action:
              "Stop the runtime completely, then follow the deployment-specific state reset procedure.",
          },
        }),
      });
      return;
    }
    await route.fallback();
  });

  await page.route("/hecate/v1/system/stats*", (r) =>
    r.fulfill(ok({ object: "runtime_stats", data: {} })),
  );

  await page.route("/hecate/v1/system/mcp/cache*", (r) =>
    r.fulfill(
      ok({
        object: "mcp_cache_stats",
        data: { entries: 0, in_use: 0, idle: 0, max_entries: 0 },
      }),
    ),
  );

  await page.route("/hecate/v1/traces*", (r) => r.fulfill(ok({ object: "list", data: [] })));
  return mockState;
}

// ── Extended test fixture ─────────────────────────────────────────────────────

async function seedAdminToken(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.authToken", "e2e-test-token");
  });
}

export const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    await seedAdminToken(page);
    await mockGatewayAPIs(page);
    await use(page);
  },
});

export { expect } from "@playwright/test";
