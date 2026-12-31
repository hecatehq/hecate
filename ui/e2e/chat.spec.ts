import {
  expect,
  test as baseTest,
  legacyChat,
  mockGatewayAPIs,
  mockExecutableTrust,
  MOCK_MODELS,
  MOCK_TOOL_MODELS,
  MOCK_PROVIDERS,
  MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
} from "./fixtures";
import { Buffer } from "node:buffer";
import type { Page } from "@playwright/test";

// Teammate conversations need a tool-capable model. First-run tests override
// this fixture to exercise setup without a provider.
const test = baseTest.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await mockGatewayAPIs(page, {
      settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
      models: MOCK_TOOL_MODELS,
    });
    await use(page);
  },
});

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");
});

async function startPersonalConversation(page: Page) {
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await expect(page.getByText(/^Hecate · Tools (on|required)$/)).toBeVisible();
}

async function chooseComposerModel(page: Page, model = "claude-sonnet-4-6") {
  const modelBtn = page.getByRole("button", { name: /model picker/i });
  await expect(modelBtn).toBeVisible();
  if ((await modelBtn.textContent())?.includes(model)) return;

  await modelBtn.click();
  const menu = page.locator(".dropdown-menu").first();
  await expect(menu).toBeVisible();
  const filter = menu.getByPlaceholder("Filter models...");
  if (await filter.isVisible()) {
    await filter.fill(model);
  }
  await menu.locator("[role='option']").filter({ hasText: model }).first().click();
  await expect(modelBtn).toContainText(model);
}

async function startWithModel(page: Page) {
  await startPersonalConversation(page);
  await chooseComposerModel(page);
}

async function mockAvailableAgentAdapters(page: Page) {
  await page.route("/hecate/v1/agent-adapters*", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "agent_adapters",
        data: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex",
            embedded: true,
            available: true,
            status: "available",
            cost_mode: "external",
            executable_trust: mockExecutableTrust("codex", "/usr/local/bin/codex"),
          },
          {
            id: "claude_code",
            name: "Claude Code",
            kind: "acp",
            command: "claude",
            embedded: true,
            available: true,
            status: "available",
            cost_mode: "external",
            executable_trust: mockExecutableTrust("claude_code", "/usr/local/bin/claude"),
          },
          {
            id: "grok_build",
            name: "Grok Build",
            kind: "acp",
            command: "grok",
            args: ["--no-auto-update", "agent", "stdio"],
            available: true,
            status: "available",
            cost_mode: "external",
            executable_trust: mockExecutableTrust("grok_build", "/usr/local/bin/grok"),
          },
          {
            id: "gemini_cli",
            name: "Gemini CLI",
            kind: "acp",
            command: "gemini",
            args: ["--acp", "--approval-mode", "default"],
            available: true,
            status: "available",
            cost_mode: "external",
            executable_trust: mockExecutableTrust("gemini_cli", "/usr/local/bin/gemini"),
          },
        ],
      }),
    });
  });
}

test("renders the message textarea and send button", async ({ page }) => {
  await startPersonalConversation(page);
  await expect(page.locator("textarea")).toBeVisible();
  await expect(page.locator("button[type='submit']")).toBeVisible();
});

test("browser dictation records and inserts an editable draft", async ({ page }) => {
  let transcriptionContentType = "";
  await page.route("/hecate/v1/dictation/options", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "dictation_options",
        data: [
          {
            provider: "localai",
            provider_kind: "local",
            default_model: "whisper-1",
            available: true,
          },
        ],
      }),
    }),
  );
  await page.route("/hecate/v1/dictation/transcriptions", async (route) => {
    transcriptionContentType = route.request().headers()["content-type"] ?? "";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "dictation_transcription",
        data: {
          provider: "localai",
          provider_kind: "local",
          model: "whisper-1",
          text: "browser dictation draft",
        },
      }),
    });
  });
  await page.evaluate(() => {
    const stream = {
      getTracks: () => [{ stop() {} }],
    } as unknown as MediaStream;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: async () => stream },
    });
    Object.defineProperty(window, "MediaRecorder", {
      configurable: true,
      value: class BrowserRecorder extends EventTarget {
        static isTypeSupported(type: string) {
          return type === "audio/webm;codecs=opus";
        }

        readonly stream: MediaStream;
        readonly mimeType: string;
        state: RecordingState = "inactive";

        constructor(input: MediaStream, options?: MediaRecorderOptions) {
          super();
          this.stream = input;
          this.mimeType = options?.mimeType ?? "audio/webm";
        }

        start() {
          this.state = "recording";
        }

        stop() {
          this.state = "inactive";
          const event = new Event("dataavailable");
          Object.defineProperty(event, "data", {
            value: new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], {
              type: "audio/webm",
            }),
          });
          this.dispatchEvent(event);
          this.dispatchEvent(new Event("stop"));
        }
      },
    });
  });

  await startPersonalConversation(page);
  const start = page.getByRole("button", { name: "Start dictation" });
  await expect(page.getByRole("combobox", { name: "Dictation route" })).toHaveCount(0);
  await page.getByRole("button", { name: "Dictation options" }).click();
  await expect(start).toBeEnabled();
  await start.click();
  const stop = page.getByRole("button", { name: "Stop dictation recording" });
  await expect(stop).toBeEnabled();
  await stop.click();

  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue(
    "browser dictation draft",
  );
  expect(transcriptionContentType).toContain("multipart/form-data; boundary=");
});

test("browser-managed dictation inserts a draft without a provider upload", async ({ page }) => {
  let providerUploads = 0;
  await page.route("/hecate/v1/dictation/options", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "dictation_options", data: [] }),
    }),
  );
  await page.route("/hecate/v1/dictation/transcriptions", (route) => {
    providerUploads += 1;
    return route.fulfill({ status: 500 });
  });
  await page.addInitScript(() => {
    class BrowserManagedSpeechRecognition {
      lang = "";
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      onresult:
        | ((event: {
            resultIndex: number;
            results: Array<Array<{ transcript: string }> & { isFinal: boolean }>;
          }) => void)
        | null = null;
      onerror: ((event: Event) => void) | null = null;
      onend: (() => void) | null = null;

      start() {}

      stop() {
        const result = Object.assign([{ transcript: "browser-managed dictation draft" }], {
          isFinal: true,
        });
        this.onresult?.({ resultIndex: 0, results: [result] });
        this.onend?.();
      }

      abort() {}
    }
    Object.defineProperty(window, "SpeechRecognition", {
      configurable: true,
      value: BrowserManagedSpeechRecognition,
    });
  });
  await page.reload();
  await page.waitForSelector(".hecate-activitybar");

  await startPersonalConversation(page);
  const route = page.getByRole("combobox", { name: "Dictation route" });
  await page.getByRole("button", { name: "Dictation options" }).click();
  await expect(route).toHaveValue("");
  await route.selectOption("client:web-speech:browser-managed");
  await page.getByRole("button", { name: "Start dictation" }).click();
  await page.getByRole("button", { name: "Stop dictation recording" }).click();

  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue(
    "browser-managed dictation draft",
  );
  expect(providerUploads).toBe(0);
});

test("send button is disabled when message is empty", async ({ page }) => {
  await startPersonalConversation(page);
  await page.locator("textarea").fill("");
  await expect(page.locator("button[type='submit']")).toBeDisabled();
});

test("send button becomes enabled when message has content", async ({ page }) => {
  await startWithModel(page);
  await page.locator("textarea").fill("Hello");
  await expect(page.locator("button[type='submit']")).toBeEnabled();
});

test("empty Teammates workspace explains setup before the first send", async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await mockGatewayAPIs(page);
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");

  await expect(page.getByText("Hi, I’m Hecate")).toBeVisible();
  await expect(page.getByText(/Choose what powers Hecate/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Set up Hecate" })).toBeVisible();
  await expect(page.getByRole("button", { name: "New Hecate chat" })).toHaveCount(0);
  await page.getByRole("button", { name: "Open Connections" }).click();
  await expect(page.locator(".hecate-activitybar [aria-current='page']")).toHaveAttribute(
    "aria-label",
    /Connections/,
  );
});

test("model picker opens and lists models from mock data", async ({ page }) => {
  await startWithModel(page);
  // Wait for models to load, then open the picker
  const modelBtn = page.getByRole("button", { name: /model picker/i });
  await modelBtn.click();

  for (const m of MOCK_MODELS.filter((m) => m.metadata?.provider === "anthropic")) {
    await expect(page.locator(`.dropdown-menu`)).toContainText(m.id);
  }
});

test("model picker filters by search input", async ({ page }) => {
  await startWithModel(page);
  const modelBtn = page.getByRole("button", { name: /model picker/i });
  await modelBtn.click();

  const menu = page.locator(".dropdown-menu");
  await menu.locator("input").fill("claude");

  await expect(menu).toContainText("claude-sonnet-4-6");
  await expect(menu).not.toContainText("gpt");
});

test("Hecate composer provider and model controls match shared chat dropdowns", async ({
  page,
}) => {
  await startPersonalConversation(page);

  const providerBtn = page.getByRole("button", { name: /provider picker/i });
  await expect(providerBtn).toContainText("provider");
  await expect(providerBtn).toContainText("Anthropic");

  const modelBtn = page.getByRole("button", { name: /model picker/i });
  await chooseComposerModel(page);
  await expect(modelBtn).toContainText("claude-sonnet-4-6");
  await modelBtn.click();

  const menu = page.locator(".dropdown-menu");
  await expect(menu.getByPlaceholder("Filter models...")).toBeVisible();
  await menu.getByPlaceholder("Filter models...").fill("claude");
  await expect(menu).toContainText("claude-sonnet-4-6");
  await expect(menu).not.toContainText("gpt");
});

test("selecting a model closes the picker and updates the button label", async ({ page }) => {
  await startPersonalConversation(page);
  const modelBtn = page.getByRole("button", { name: /model picker/i });
  await modelBtn.click();

  await page.locator(".dropdown-menu").locator("text=claude-opus-4-7").first().click();

  await expect(page.locator(".dropdown-menu")).not.toBeVisible();
  await expect(modelBtn).toContainText("claude-opus-4-7");
});

test("named local connections submit their own provider and model", async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatToolsEnabled", "false");
    window.localStorage.setItem("hecate.providerFilter", "ollama");
  });
  const primary = MOCK_SETTINGS_CONFIG_WITH_PROVIDERS.providers.find(
    (entry) => entry.id === "ollama",
  )!;
  const dev = {
    ...primary,
    id: "ollama-dev",
    custom_name: "Dev",
    base_url: "http://127.0.0.1:11435/v1",
  };
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: { ...MOCK_SETTINGS_CONFIG_WITH_PROVIDERS, providers: [dev, primary] },
    models: [primary, dev].map(({ id }) => ({
      id: id + "-model",
      owned_by: id,
      metadata: {
        provider: id,
        provider_kind: "local",
        default: true,
        capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
      },
    })),
  });
  await page.route("/hecate/v1/providers/status*", (route) =>
    route.fulfill({
      json: {
        object: "provider_status",
        data: [primary, dev].map(({ id }) => ({
          name: id,
          kind: "local",
          healthy: true,
          status: "healthy",
          routing_ready: true,
          default_model: id + "-model",
          models: [id + "-model"],
        })),
      },
    }),
  );
  await page.goto("/");
  await startPersonalConversation(page);
  const picker = page.getByRole("button", { name: /provider picker/i });
  await picker.click();
  await page.getByRole("option", { name: "Ollama", exact: true }).click();
  await expect(picker).toHaveAccessibleName("Provider picker: Ollama");
  await expect(page.getByRole("button", { name: /model picker/i })).toContainText("ollama-model");
  await picker.click();
  await page.getByRole("option", { name: /Ollama \(Dev\)/ }).click();
  await expect(page.getByRole("button", { name: /model picker/i })).toContainText(
    "ollama-dev-model",
  );
  await page.getByRole("textbox", { name: "Message" }).fill("Check this route");
  await page.locator("button[type='submit']").click();
  await expect
    .poll(() => gateway.chatMessagePayloads[0])
    .toMatchObject({
      provider: "ollama-dev",
      model: "ollama-dev-model",
    });
});

test("provider picker shows healthy providers", async ({ page }) => {
  await startPersonalConversation(page);
  const healthyProviders = MOCK_PROVIDERS.filter((p) => p.healthy);
  const providerBtn = page.getByRole("button", { name: /provider picker/i });
  await providerBtn.click();

  const menu = page.locator(".dropdown-menu").first();
  for (const p of healthyProviders) {
    await expect(menu).toContainText(p.name, { ignoreCase: true });
  }
});

test("New chat keeps an unsent draft on the active empty chat", async ({ page }) => {
  await startWithModel(page);
  let createStarted = false;
  let createCount = 0;
  let releaseCreate: (() => void) | undefined;
  const createRelease = new Promise<void>((resolve) => {
    releaseCreate = resolve;
  });
  await page.route("/hecate/v1/chat/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    createStarted = true;
    createCount += 1;
    await createRelease;
    await route.fallback();
  });

  await page.locator("textarea").fill("some prior message");
  await page.getByRole("button", { name: "New conversation", exact: true }).evaluate((button) => {
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });
  await expect.poll(() => createStarted).toBe(true);
  await expect.poll(() => createCount).toBe(1);
  await expect(page.getByText("Starting teammate conversation…")).toBeVisible();
  await expect(page.locator("textarea")).toHaveCount(0);
  await expect(page.locator("button[type='submit']")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New conversation", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Stop active task" })).toHaveCount(0);
  await expect(page.getByText(/Hecate Chat is working/)).toHaveCount(0);

  releaseCreate?.();
  await expect(page.getByRole("link", { name: /Chat Hecate chat, Hecate/ })).toHaveCount(2);
  await expect(page.locator("textarea")).toHaveValue("");
  await page.locator('a[href*="chat=chat-e2e-1"]').click();
  await expect(page.locator("textarea")).toHaveValue("some prior message");
  await expect(page.locator("button[type='submit']")).toBeEnabled();
  await expect(page.getByRole("button", { name: "New conversation", exact: true })).toBeEnabled();
});

test("New chat creates an external-agent session with controls before the first prompt", async ({
  page,
}) => {
  let createBody: any = null;
  await page.route("/hecate/v1/agent-adapters*", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "agent_adapters",
        data: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex",
            embedded: true,
            available: true,
            status: "available",
            cost_mode: "external",
            executable_trust: mockExecutableTrust("codex", "/usr/local/bin/codex"),
          },
          {
            id: "claude_code",
            name: "Claude Code",
            kind: "acp",
            command: "claude",
            embedded: true,
            available: true,
            status: "available",
            cost_mode: "external",
            executable_trust: mockExecutableTrust("claude_code", "/usr/local/bin/claude"),
          },
          {
            id: "gemini_cli",
            name: "Gemini CLI",
            kind: "acp",
            command: "gemini",
            args: ["--acp", "--approval-mode", "default"],
            available: true,
            status: "available",
            cost_mode: "external",
            executable_trust: mockExecutableTrust("gemini_cli", "/usr/local/bin/gemini"),
          },
        ],
      }),
    });
  });
  await page.route("/hecate/v1/chat/sessions", async (route) => {
    if (route.request().method() !== "POST")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "chat_sessions", data: [] }),
      });
    createBody = JSON.parse(route.request().postData() ?? "{}");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "chat_session",
        data: {
          id: "agent-chat-codex-e2e",
          title: "Codex chat",
          agent_id: "codex",
          agent_name: "Codex",
          driver_kind: "acp",
          native_session_id: "native-codex-e2e",
          project_id: "proj_e2e",
          workspace: "/tmp/hecate-e2e",
          status: "idle",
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
          ],
          available_commands: [
            { name: "web", description: "Search the web", input_hint: "query" },
            { name: "plan", description: "Create a plan" },
          ],
          messages: [],
        },
      }),
    });
  });
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "external_agent");
    window.localStorage.setItem("hecate.agentAdapterID", "codex");
    window.localStorage.setItem("hecate.project", "proj_e2e");
  });
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");

  await expect(page.getByRole("button", { name: "New Codex chat", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New Codex chat", exact: true }).click();

  await expect
    .poll(() => createBody)
    .toMatchObject({
      agent_id: "codex",
      workspace: "/tmp/hecate-e2e",
    });
  await expect(page.getByRole("button", { name: "Model", exact: true })).toContainText("Fast");
  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.fill("/");
  const commands = page.getByRole("listbox", { name: "Message commands" });
  await expect(commands.getByRole("option", { name: "Insert /web command" })).toBeVisible();
  await expect(commands).toContainText("Search the web");
  await commands.getByRole("option", { name: "Insert /web command" }).click();
  await expect(composer).toHaveValue("/web ");

  await page.getByRole("button", { name: "Choose agent for new conversation" }).click();
  await expect(page.getByRole("option", { name: /Codex/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByRole("option", { name: /Claude Code/ })).not.toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

test("personal conversations do not inspect or inherit frozen workspace skills", async ({
  page,
}) => {
  const skill = {
    path: ".agents/skills/review/SKILL.md",
    name: "review",
    sha256: "a".repeat(64),
    bytes: 42,
  };
  await openExistingChat(page, legacyChat({ workspace_skills: [skill] }));
  await page.getByRole("button", { name: "Chat settings" }).click();
  await expect(page.getByText("review · aaaaaaaa")).toBeVisible();
  await expect(page.getByText(skill.path, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Choose skills" })).toHaveCount(0);
  const inspections: unknown[] = [];
  await page.route("/hecate/v1/workspace-skills", async (route) => {
    inspections.push(route.request().postDataJSON());
    await route.fulfill({ json: { object: "workspace_skills", data: [skill] } });
  });
  const createRequest = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/hecate/v1/chat/sessions"),
  );
  await startPersonalConversation(page);
  const create = (await createRequest).postDataJSON();
  expect(create).toMatchObject({ teammate_id: "personal", workspace_mode: "persistent" });
  expect(create).not.toHaveProperty("workspace_skills");
  expect(create).not.toHaveProperty("workspace");
  expect(inspections).toEqual([]);
});

test("New conversation uses a managed personal teammate even with tools off and no folder", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatToolsEnabled", "false");
    window.localStorage.setItem("hecate.agentWorkspaceMode", "in_place");
    window.localStorage.setItem("hecate.systemPrompt", "Old private instructions");
  });
  await page.goto("/");
  const createRequest = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/hecate/v1/chat/sessions"),
  );
  await startPersonalConversation(page);
  const create = (await createRequest).postDataJSON();
  expect(create).toMatchObject({
    agent_id: "hecate",
    teammate_id: "personal",
    workspace_mode: "persistent",
  });
  expect(create).not.toHaveProperty("workspace");
  expect(create).not.toHaveProperty("project_id");
  await chooseComposerModel(page);
  await expect(page.getByText("Hecate · Tools on")).toBeVisible();
  await page.getByRole("button", { name: "Chat settings" }).click();
  const settings = page.getByLabel("Chat settings panel");
  await expect(settings.getByText(/Tools are always on/)).toBeVisible();
  await expect(settings.getByRole("button", { name: /^Tools (on|off)$/ })).toHaveCount(0);
  await expect(settings.getByRole("combobox", { name: "Workspace mode" })).toHaveCount(0);
  await page.getByRole("button", { name: "Chat settings" }).click();
  const send = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/messages"),
  );
  await page.getByRole("textbox", { name: "Message" }).fill("inspect the workspace");
  await page.keyboard.press("Enter");
  const payload = (await send).postDataJSON();
  expect(payload).toMatchObject({ content: "inspect the workspace", tools_enabled: true });
  expect(payload).not.toHaveProperty("workspace");
  expect(payload).not.toHaveProperty("system_prompt");
  await expect(page.getByText("Agent response to: inspect the workspace")).toBeVisible();
});

test("a first-time model choice can start a personal draft without a folder", async ({ page }) => {
  const posts = observeSessionPosts(page);
  await page.goto("/chats");
  await expect(page).toHaveURL(/\/teammates$/);
  await expect(page.getByRole("button", { name: /model picker/i })).toBeVisible();
  await chooseComposerModel(page, "claude-opus-4-7");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Check this first");
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  expect(posts).toEqual([]);
});

async function openPersonalDraft(page: Page) {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const provider = {
    ...MOCK_SETTINGS_CONFIG_WITH_PROVIDERS.providers[0],
    default_model: "claude-sonnet-4-6",
  };
  await mockGatewayAPIs(page, {
    settingsConfig: {
      ...MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
      providers: [provider],
    },
    models: MOCK_TOOL_MODELS,
  });
  await page.addInitScript(() => {
    localStorage.setItem("hecate.chatToolsEnabled", "false");
    localStorage.setItem("hecate.model", "claude-sonnet-4-6");
    localStorage.setItem("hecate.systemPrompt", "Private instructions");
  });
  await page.goto("/chats");
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
}

function observeSessionPosts(page: Page) {
  const posts: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && path.startsWith("/hecate/v1/chat/sessions"))
      posts.push(path);
  });
  return posts;
}

test("the first message confirms Personal teammate before uploading files or sending", async ({
  page,
}) => {
  const posts = observeSessionPosts(page);
  await openPersonalDraft(page);
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Use the notes");
  await page
    .getByLabel("Choose files")
    .setInputFiles({ name: "notes.md", mimeType: "text/plain", buffer: Buffer.from("one") });
  expect(posts).toEqual([]);
  const creation = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/hecate/v1/chat/sessions"),
  );
  const submit = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/messages"),
  );
  await page.getByRole("button", { name: "Send message" }).click();
  const body = (await creation).postDataJSON();
  expect(body).toMatchObject({
    agent_id: "hecate",
    teammate_id: "personal",
    workspace_mode: "persistent",
  });
  expect(body).not.toHaveProperty("workspace");
  expect(body).not.toHaveProperty("project_id");
  const turn = (await submit).postDataJSON();
  expect(turn).toMatchObject({
    content: "Use the notes",
    tools_enabled: true,
    attachment_ids: [expect.any(String)],
  });
  expect(turn).not.toHaveProperty("system_prompt");
  expect(turn).not.toHaveProperty("workspace");
  await expect(page.getByText("Agent response to: Use the notes")).toBeVisible();
  expect(posts).toEqual([
    "/hecate/v1/chat/sessions",
    "/hecate/v1/chat/sessions/chat-e2e-1/attachments",
    "/hecate/v1/chat/sessions/chat-e2e-1/messages",
  ]);
});

test("an unconfirmed personal recipient keeps the draft and files local", async ({ page }) => {
  const posts = observeSessionPosts(page);
  await openPersonalDraft(page);
  await page.route("/hecate/v1/chat/sessions", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fulfill({
      json: {
        object: "chat_session",
        data: legacyChat({ workspace: "", workspace_mode: "persistent" }),
      },
    });
  });
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Keep the notes private");
  await page.getByLabel("Choose files").setInputFiles({
    name: "notes.md",
    mimeType: "text/plain",
    buffer: Buffer.from("private notes"),
  });
  await expect(page.getByRole("button", { name: "Remove notes.md" })).toBeVisible();
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText(/did not confirm Hecate/)).toBeVisible();
  await expect(message).toHaveValue("Keep the notes private");
  await expect(page.getByRole("button", { name: "Remove notes.md" })).toBeVisible();
  expect(posts).toEqual(["/hecate/v1/chat/sessions"]);
});

test("a teammate never falls back to direct chat for a model without tool support", async ({
  page,
}) => {
  await page.route("/v1/models*", (route) =>
    route.fulfill({
      json: {
        object: "list",
        data: MOCK_TOOL_MODELS.map((m) =>
          m.id === "claude-sonnet-4-6"
            ? {
                ...m,
                metadata: {
                  ...m.metadata,
                  capabilities: { tool_calling: "none", streaming: true, source: "provider" },
                },
              }
            : m,
        ),
      },
    }),
  );
  const sends: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/messages")) sends.push(req.url());
  });
  await page.goto("/chats");
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  await expect(page.getByRole("button", { name: "Chat settings" })).toBeVisible();
  await chooseComposerModel(page);
  await expect(page.getByText("Choose a tool-capable model").first()).toBeVisible();
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Don't downgrade");
  await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();
  await message.press("Enter");
  await expect(message).toHaveValue("Don't downgrade");
  expect(sends).toEqual([]);
});

test("New external-agent chat asks for workspace without flashing an inline error", async ({
  page,
}) => {
  let createBody: any = null;
  await page.route("/hecate/v1/agent-adapters*", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "agent_adapters",
        data: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex",
            embedded: true,
            available: true,
            status: "available",
            cost_mode: "external",
            executable_trust: mockExecutableTrust("codex", "/usr/local/bin/codex"),
          },
        ],
      }),
    });
  });
  await page.route("/hecate/v1/chat/sessions", async (route) => {
    if (route.request().method() === "POST") {
      createBody = JSON.parse(route.request().postData() ?? "{}");
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: { type: "unexpected", message: "unexpected create" } }),
      });
      return;
    }
    await route.fallback();
  });
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "external_agent");
    window.localStorage.setItem("hecate.agentAdapterID", "codex");
    window.localStorage.removeItem("hecate.project");
  });
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");

  const chooseFolder = page.getByRole("button", {
    name: "Choose folder for Codex",
    exact: true,
  });
  await expect(chooseFolder).toBeVisible();
  await expect(chooseFolder).toBeEnabled();

  await expect(page.getByText("Choose a workspace", { exact: true })).toBeVisible();
  await expect(page.locator("textarea")).toHaveCount(0);
  await expect(page.getByText("Workspace required")).toHaveCount(0);
  await expect.poll(() => createBody).toBeNull();
});

test("New external-agent chat with model setup shows controls and composer together", async ({
  page,
}) => {
  let createBody: any = null;
  let createdSession: any = null;
  await page.route("/hecate/v1/agent-adapters*", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "agent_adapters",
        data: [
          {
            id: "grok_build",
            name: "Grok Build",
            kind: "acp",
            command: "grok",
            args: ["--no-auto-update", "agent", "stdio"],
            available: true,
            status: "available",
            cost_mode: "external",
            executable_trust: mockExecutableTrust("grok_build", "/usr/local/bin/grok"),
            config_options: [
              {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                current_value: "__hecate_no_model_selected__",
                options: [
                  { value: "__hecate_no_model_selected__", name: "Pick a model" },
                  { value: "grok-build-0429", name: "Grok Build 0429" },
                ],
              },
            ],
          },
        ],
      }),
    });
  });
  await page.route("/hecate/v1/chat/sessions", async (route) => {
    if (route.request().method() === "POST") {
      createBody = JSON.parse(route.request().postData() ?? "{}");
      createdSession = {
        id: "grok-build-e2e",
        title: "Grok Build chat",
        agent_id: "grok_build",
        agent_name: "Grok Build",
        driver_kind: "acp",
        native_session_id: "native-grok-build-e2e",
        project_id: "proj_e2e",
        workspace: "/tmp/hecate-e2e",
        status: "idle",
        config_options: createBody.config_options ?? [],
        messages: [],
      };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          object: "chat_session",
          data: createdSession,
        }),
      });
      return;
    }
    await route.fallback();
  });
  await page.route(
    "/hecate/v1/chat/sessions/grok-build-e2e/config-options/model",
    async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const body = JSON.parse(route.request().postData() ?? "{}");
      createdSession = {
        ...createdSession,
        config_options: (createdSession?.config_options ?? []).map((option: any) =>
          option.id === "model" ? { ...option, current_value: String(body.value ?? "") } : option,
        ),
      };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "chat_session", data: createdSession }),
      });
    },
  );
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "external_agent");
    window.localStorage.setItem("hecate.agentAdapterID", "grok_build");
    window.localStorage.setItem("hecate.project", "proj_e2e");
  });
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");

  await page.getByRole("button", { name: "New Grok Build chat", exact: true }).click();

  await expect.poll(() => createBody?.agent_id).toBe("grok_build");
  await expect(page.getByRole("link", { name: /Chat Grok Build chat, Grok Build/i })).toBeVisible();
  await expect(page.getByRole("button", { name: "Model", exact: true })).toContainText(
    "Pick a model",
  );
  await expect(page.locator("textarea")).toBeVisible();
  await page.locator("textarea").fill("Build a tiny app");
  await expect(page.locator("button[type='submit']")).toBeDisabled();

  await page.getByRole("button", { name: "Model", exact: true }).click();
  await page.getByRole("option", { name: "Grok Build 0429" }).click();

  await expect(page.getByRole("button", { name: "Model", exact: true })).toContainText(
    "Grok Build 0429",
  );
  await expect(page.locator("button[type='submit']")).toBeEnabled();
});

test("external-agent chat uses the shared fake lifecycle for transcript and delete", async ({
  page,
}) => {
  await mockAvailableAgentAdapters(page);
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "external_agent");
    window.localStorage.setItem("hecate.agentAdapterID", "claude_code");
    window.localStorage.setItem("hecate.project", "proj_e2e");
  });
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");

  await page.getByRole("button", { name: "New Claude Code chat", exact: true }).click();
  const chatRow = page.getByRole("link", {
    name: /Chat Claude Code chat, Claude Code/i,
  });
  await expect(chatRow).toBeVisible();

  await page.locator("textarea").fill("Summarize the current workspace");
  await page.locator("button[type='submit']").click();

  await expect(page.getByText("Summarize the current workspace", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Agent response to: Summarize the current workspace", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("raw agent output · 2 lines")).toBeHidden();
  await page.getByText("Message details", { exact: true }).click();
  await expect(page.getByText("completed", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("raw agent output · 2 lines")).toBeVisible();
  await page.getByText("raw agent output · 2 lines").click();
  await expect(page.getByText(/agent_message_chunk/)).toBeVisible();

  await chatRow.hover();
  await page.getByRole("button", { name: "Delete chat Claude Code chat" }).click();
  await page.getByRole("button", { name: "Delete chat", exact: true }).last().click();
  await expect(chatRow).toHaveCount(0);
});

test("external-agent running turns keep controls stable and request cancel through the fake backend", async ({
  page,
}) => {
  await mockAvailableAgentAdapters(page);
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "external_agent");
    window.localStorage.setItem("hecate.agentAdapterID", "grok_build");
    window.localStorage.setItem("hecate.project", "proj_e2e");
  });
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");

  let cancelPosts = 0;
  let releaseCancel!: () => void;
  const cancelResponseHeld = new Promise<void>((resolve) => {
    releaseCancel = resolve;
  });
  await page.route("/hecate/v1/chat/sessions/*/cancel", async (route) => {
    cancelPosts += 1;
    await cancelResponseHeld;
    await route.fallback();
  });

  await page.getByRole("button", { name: "New Grok Build chat", exact: true }).click();
  await expect(page.getByRole("link", { name: /Chat Grok Build chat, Grok Build/i })).toBeVisible();

  await page.locator("textarea").fill("Keep running while I inspect the controls [[keep-running]]");
  await page.locator("button[type='submit']").click();

  await expect(
    page.getByRole("button", { name: "Choose agent for new conversation" }),
  ).toBeVisible();
  await expect(page.locator("textarea")).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop coding agent" })).toBeVisible();

  const stop = page.getByRole("button", { name: "Stop coding agent" });
  await stop.click();
  const stopping = page.getByRole("button", { name: "Stopping coding agent..." });
  const stoppingStatus = page.getByRole("status").filter({ hasText: "Stopping coding agent..." });

  try {
    await expect.poll(() => cancelPosts).toBe(1);
    await expect(stopping).toBeDisabled();
    await expect(stopping).toHaveAttribute("title", "Stopping coding agent...");
    await expect(stoppingStatus).toBeVisible();
  } finally {
    releaseCancel();
  }

  await expect(stopping).toHaveCount(0);
  await expect(stoppingStatus).toHaveCount(0);
  await expect(page.getByText("cancelled").first()).toBeVisible();
});

test("New chat falls back to Hecate when the remembered external agent needs setup", async ({
  page,
}) => {
  let createBody: any = null;
  await page.route("/hecate/v1/agent-adapters*", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "agent_adapters",
        data: [
          {
            id: "codex",
            name: "Codex",
            kind: "acp",
            command: "codex",
            embedded: true,
            available: true,
            status: "available",
            cost_mode: "external",
          },
          {
            id: "claude_code",
            name: "Claude Code",
            kind: "acp",
            command: "claude",
            embedded: true,
            available: true,
            status: "available",
            cost_mode: "external",
          },
          {
            id: "grok_build",
            name: "Grok Build",
            kind: "acp",
            command: "grok",
            args: ["--no-auto-update", "agent", "stdio"],
            available: false,
            status: "missing",
            cost_mode: "external",
            error: "forced app CLI missing by HECATE_AGENT_ADAPTER_DEV_OVERRIDES",
          },
        ],
      }),
    });
  });
  await page.route("/hecate/v1/chat/sessions", async (route) => {
    if (route.request().method() !== "POST")
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "chat_sessions", data: [] }),
      });
    createBody = JSON.parse(route.request().postData() ?? "{}");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "chat_session",
        data: {
          id: "hecate-fallback-e2e",
          title: "Hecate chat",
          agent_id: "hecate",
          teammate: { id: "personal", name: "Hecate" },
          workspace_mode: "persistent",
          provider: "anthropic",
          model: "claude-sonnet-4-6",
          status: "created",
          messages: [],
        },
      }),
    });
  });
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "external_agent");
    window.localStorage.setItem("hecate.agentAdapterID", "grok_build");
    window.localStorage.removeItem("hecate.project");
  });
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");

  const newPersonalConversation = page.getByRole("button", {
    name: "New conversation",
    exact: true,
  });
  await expect(newPersonalConversation).toBeVisible();
  await expect(newPersonalConversation).toBeEnabled();

  await page.getByRole("button", { name: "Choose agent for new conversation" }).click();
  const grokOption = page.getByRole("option", { name: /Grok Build/ });
  await expect(grokOption).not.toHaveAttribute("aria-disabled");
  await expect(grokOption).toHaveAttribute(
    "title",
    /^Open Connections to set up Grok Build, then sign in with grok login\./,
  );

  await newPersonalConversation.click();
  await expect
    .poll(() => createBody)
    .toMatchObject({
      agent_id: "hecate",
      teammate_id: "personal",
    });
});

test("sidebar rename works for agent-chat sessions", async ({ page }) => {
  let title = "Codex chat";
  let patchBody: any = null;
  await page.route("/hecate/v1/chat/sessions", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "chat_sessions",
        data: [
          {
            id: "rename-chat-e2e",
            title,
            agent_id: "codex",
            project_id: "proj_e2e",
            workspace: "/tmp/hecate-e2e",
            status: "idle",
            message_count: 0,
            created_at: "2026-05-14T10:00:00Z",
            updated_at: "2026-05-14T10:00:00Z",
          },
        ],
      }),
    });
  });
  await page.route("/hecate/v1/chat/sessions/rename-chat-e2e", async (route) => {
    if (route.request().method() === "PATCH") {
      patchBody = JSON.parse(route.request().postData() ?? "{}");
      title = patchBody.title;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "chat_session",
        data: {
          id: "rename-chat-e2e",
          title,
          agent_id: "codex",
          project_id: "proj_e2e",
          workspace: "/tmp/hecate-e2e",
          status: "idle",
          messages: [],
          created_at: "2026-05-14T10:00:00Z",
          updated_at: "2026-05-14T10:01:00Z",
        },
      }),
    });
  });
  await page.route("/hecate/v1/chat/sessions/rename-chat-e2e/approvals*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_approvals", data: [] }),
    }),
  );
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "external_agent");
    window.localStorage.setItem("hecate.chatSessionID", "rename-chat-e2e");
    window.localStorage.setItem("hecate.project", "proj_e2e");
  });
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");

  await page.getByRole("link", { name: /Chat Codex chat, Codex/i }).hover();
  await page.getByRole("button", { name: "Rename chat Codex chat" }).click();
  const input = page.locator("input").nth(1);
  await expect(input).toHaveValue("Codex chat");
  await input.fill("Release notes review");
  await input.press("Enter");

  await expect.poll(() => patchBody).toEqual({ title: "Release notes review" });
  await expect(page.getByText("Release notes review").first()).toBeVisible();
});

async function openSavedConversationList(page: Page, existingChat = legacyChat()) {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    models: MOCK_TOOL_MODELS,
    existingChat,
  });
  await page.goto("/");
}

async function openExistingChat(page: Page, existingChat = legacyChat()) {
  await openSavedConversationList(page, existingChat);
  await page.getByRole("link", { name: /Chat Existing Hecate chat/ }).click();
  await expect(page.getByRole("button", { name: "Chat settings" })).toBeVisible();
}

test("existing chat system prompt editor opens and closes", async ({ page }) => {
  await openExistingChat(page);
  const settingsBtn = page.getByRole("button", { name: "Chat settings" });
  await settingsBtn.click();
  await expect(page.getByText("SYSTEM PROMPT / AGENT INSTRUCTIONS", { exact: true })).toBeVisible();
  await expect(page.locator("textarea").nth(1)).toBeVisible();

  await settingsBtn.click();
  await expect(
    page.getByText("SYSTEM PROMPT / AGENT INSTRUCTIONS", { exact: true }),
  ).not.toBeVisible();
});

async function startPendingPhoneDraft(page: Page) {
  await openPersonalDraft(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.fill("Start a personal conversation");
  const backToChats = page.getByRole("button", { name: "Back to teammates" });
  await backToChats.click();
  const closeChats = page.getByRole("button", { name: "Close teammates sidebar" });
  await expect(closeChats).toBeFocused();
  await closeChats.click();
  await expect(backToChats).toBeFocused();
  await expect(composer).toHaveValue("Start a personal conversation");

  let releaseCreate = () => {};
  const createReleased = new Promise<void>((resolve) => {
    releaseCreate = resolve;
  });
  await page.route("/hecate/v1/chat/sessions", async (route) => {
    if (route.request().method() === "POST") await createReleased;
    await route.fallback();
  });
  const create = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/hecate/v1/chat/sessions"),
  );
  await page.getByRole("button", { name: "Send message" }).click();
  await create;
  await expect(composer).not.toBeEditable();
  await backToChats.click();
  await expect(page.getByRole("complementary", { name: "Teammates" })).toBeVisible();
  await expect(closeChats).toBeFocused();
  await closeChats.click();
  await expect(backToChats).toBeFocused();
  return { releaseCreate, backToChats };
}

test("returns to the chat list without losing a pending phone draft", async ({ page }) => {
  const { releaseCreate } = await startPendingPhoneDraft(page);

  releaseCreate();
  await expect(page.getByRole("button", { name: "Chat settings" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open teammates sidebar" })).toBeFocused();
  await expect(page.getByText("Agent response to: Start a personal conversation")).toBeVisible();
});

test("does not steal focus after leaving pending phone draft navigation", async ({ page }) => {
  const { backToChats, releaseCreate } = await startPendingPhoneDraft(page);
  await page.locator(".chat-main-body").click({ position: { x: 10, y: 10 } });
  await expect(backToChats).not.toBeFocused();

  releaseCreate();
  await expect(page.getByRole("button", { name: "Chat settings" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open teammates sidebar" })).not.toBeFocused();
});

test("removes desktop workspace launchers on phones and restores the preferred app", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "hecate.workspaceOpen.defaultTarget",
      JSON.stringify({ v: 1, target: "zed" }),
    );
  });
  await openExistingChat(page);

  const launcher = page.getByRole("button", { name: /^Open workspace in / });
  const chooser = page.getByRole("button", { name: "Choose workspace opener" });
  const terminal = page.getByRole("menuitem", { name: "Terminal" });
  await expect(launcher).toHaveAccessibleName("Open workspace in Zed");
  await chooser.click();
  await expect(terminal).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Workspace changes" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Chat settings" })).toBeVisible();
  await expect(launcher).toHaveCount(0);
  await expect(chooser).toHaveCount(0);
  await expect(terminal).toHaveCount(0);

  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(launcher).toHaveAccessibleName("Open workspace in Zed");
  await expect(chooser).toHaveAttribute("aria-expanded", "false");
});

test("opens a saved phone conversation for reading until the user taps Message", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await openExistingChat(page);
  const back = page.getByRole("button", { name: "Open teammates sidebar" });
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(back).toBeFocused();
  await expect(message).not.toBeFocused();
  await message.click();
  await expect(message).toBeFocused();
  await message.fill("Keep my draft");
  await back.click();
  await page.getByRole("link", { name: /Chat Existing Hecate chat/ }).click();
  await expect(back).toBeFocused();
  await expect(message).toHaveValue("Keep my draft");
});

for (const toPhone of [true, false]) {
  test(`uses the current layout when a saved phone conversation finishes loading on ${toPhone ? "mobile" : "desktop"}`, async ({
    page,
  }) => {
    const phone = { width: 375, height: 667 };
    const desktop = { width: 1280, height: 720 };
    await page.setViewportSize(toPhone ? desktop : phone);
    await openSavedConversationList(page);
    await page.route(
      /\/chat\/sessions\/legacy-chat(?:\?.*)?$/,
      async (route) => {
        await page.setViewportSize(toPhone ? phone : desktop);
        await route.fallback();
      },
      { times: 1 },
    );
    await page.getByRole("link", { name: /Chat Existing Hecate chat/ }).click();
    await expect(page.getByRole("button", { name: "Chat settings" })).toBeVisible();
    if (toPhone) {
      await expect(page.getByRole("button", { name: "Open teammates sidebar" })).toBeFocused();
    } else {
      await expect(page.getByRole("complementary", { name: "Teammates" })).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeFocused();
    }
  });
}

test.describe("phone in landscape", () => {
  test.use({ hasTouch: true, viewport: { width: 667, height: 375 } });

  test("leaves room to tap a saved conversation below the controls", async ({ page }) => {
    // The iPhone 17 Pro left 262 points for Teammates between the system bars.
    await page.setViewportSize({ width: 874, height: 300 });
    await openSavedConversationList(page);
    const sidebar = page.getByRole("complementary", { name: "Teammates" });
    const saved = sidebar.getByRole("link", { name: /Chat Existing Hecate chat/ });
    await expect(saved).toBeVisible();
    const list = sidebar.locator(".entity-index-list");
    expect(await list.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(88);
    await saved.scrollIntoViewIfNeeded();
    await expect(saved).toBeInViewport({ ratio: 0.9 });
    await saved.tap();
    await expect(page.getByRole("button", { name: "Open teammates sidebar" })).toBeFocused();
  });

  test("rotating the mobile app dismisses the keyboard without sending the draft", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Reflect.set(window, "__TAURI_INTERNALS__", {});
      Object.defineProperty(navigator, "userAgent", { value: "HecateMobile" });
    });
    await openExistingChat(page);
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    const instances = page.getByRole("link", { name: "Switch Hecate instance" });
    const header = page.getByRole("button", { name: "Open teammates sidebar" });
    await expect(instances).toBeInViewport({ ratio: 1 });
    // Keep instance navigation above the conversation and clear of the keyboard.
    const bar = await instances.boundingBox();
    const back = await header.boundingBox();
    expect(bar!.height).toBeGreaterThanOrEqual(44);
    expect(bar!.y + bar!.height).toBeLessThanOrEqual(back!.y + 1);
    await expect(page.locator(".hecate-statusbar__brand")).toBeHidden();
    await message.fill("Keep editing");
    await expect(message).toBeFocused();
    // In landscape, iOS can overlay the return link and clock just above the field.
    const controls = page.getByRole("group", { name: "Hecate message controls" });
    const row = await controls.boundingBox();
    const composer = await message.boundingBox();
    expect(composer!.y - row!.y - row!.height).toBeGreaterThanOrEqual(44);
    // Some mobile WebViews shrink the layout viewport for the keyboard.
    for (const width of [740, 640]) {
      await page.setViewportSize({ width, height: 178 });
      await expect(message).toBeFocused();
      await expect(message).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("button", { name: "Send message" })).toBeInViewport({ ratio: 1 });
      await instances.scrollIntoViewIfNeeded();
      await expect(instances).toBeInViewport({ ratio: 1 });
      await page.setViewportSize({ width, height: 375 });
      await expect(message).toBeInViewport({ ratio: 1 });
    }
    await page.evaluate(() => screen.orientation.dispatchEvent(new Event("change")));
    await expect(message).not.toBeFocused();
    await expect(message).toHaveValue("Keep editing");
    await message.tap();
    await expect(message).toBeFocused();
  });

  test("keeps all four attached files, dictation and Send reachable", async ({ page }) => {
    await openPersonalDraft(page);
    const composer = page.getByRole("group", { name: "Message composer" });
    const message = composer.getByRole("textbox", { name: "Message", exact: true });
    const send = composer.getByRole("button", { name: "Send message" });
    const draft = "Use these notes\n".repeat(12);
    await message.fill(draft);
    const files = [1, 2, 3, 4].map((n) => ({
      name: `notes-${n}.txt`,
      mimeType: "text/plain",
      buffer: Buffer.from("sample"),
    }));
    await page.getByLabel("Choose files").setInputFiles(files);
    const remove = composer.getByRole("button", { name: /^Remove notes-/ });
    await expect(remove).toHaveCount(4);
    await expect(remove.first()).toBeInViewport({ ratio: 1 });
    expect((await remove.first().boundingBox())!.width).toBeGreaterThanOrEqual(44);
    await expect(composer).toBeInViewport({ ratio: 0.98 });
    await expect(send).toBeInViewport({ ratio: 1 });
    const options = composer.getByRole("button", { name: "Dictation options" });
    await options.tap();
    const route = composer.getByRole("combobox", { name: "Dictation route" });
    for (const viewport of [
      { width: 667, height: 375 },
      { width: 375, height: 667 },
      { width: 320, height: 568 },
    ]) {
      await page.setViewportSize(viewport);
      await expect(composer).toBeInViewport({ ratio: 0.98 });
      for (const control of [route, send, message, remove.first(), remove.last()]) {
        await control.scrollIntoViewIfNeeded();
        await expect(control).toBeInViewport({ ratio: 0.95 });
      }
      await send.tap({ trial: true });
      await expect(message).toHaveValue(draft);
    }
    await page.setViewportSize({ width: 667, height: 375 });
    for (let count = 4; count > 0; count--) {
      await remove.last().tap();
      await expect(remove).toHaveCount(count - 1);
    }
    await options.tap();
    await expect(send).toBeInViewport();
  });

  test("keeps Send alongside a multiline draft and scrolls long messages", async ({ page }) => {
    await openExistingChat(page);
    const composer = page.getByRole("group", { name: "Message composer" });
    const message = composer.getByRole("textbox", { name: "Message", exact: true });
    const send = composer.getByRole("button", { name: "Send message" });
    await message.tap();
    await message.fill("First line");
    await message.press("Enter");
    await message.pressSequentially("Second line");
    await expect(message).toHaveValue("First line\nSecond line");
    await expect(send).toBeEnabled();
    const longDraft = "A longer draft that can scroll.\n".repeat(12);
    for (const width of [667, 874]) {
      await page.setViewportSize({ width, height: 375 });
      await message.fill(longDraft);
      const field = await message.boundingBox();
      const button = await send.boundingBox();
      expect(field).not.toBeNull();
      expect(button).not.toBeNull();
      // iOS landscape can leave less than 60 points between system controls.
      expect(field!.height).toBeLessThanOrEqual(56);
      const visibleLines = await message.evaluate(
        (el) => el.clientHeight / Number.parseFloat(getComputedStyle(el).lineHeight),
      );
      expect(visibleLines).toBeCloseTo(2, 1);
      expect(button!.x).toBeGreaterThanOrEqual(field!.x + field!.width);
      expect(button!.y + button!.height).toBeLessThanOrEqual(field!.y + field!.height + 1);
      expect(button!.height).toBeGreaterThanOrEqual(44);
      expect(await message.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      expect(await composer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    await page.setViewportSize({ width: 375, height: 667 });
    await expect(message).toHaveValue(longDraft);
    // On the SE, the keyboard and tab bar leave about 215 points above Send.
    const portrait = await message.boundingBox();
    expect(portrait).not.toBeNull();
    expect(portrait!.height).toBeLessThanOrEqual(180);
    await expect(message).toHaveCSS("overflow-y", "auto");
    await expect(send).toBeInViewport();
  });
});

test("uses a full-width replacement panel and phone-sized chat controls", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openExistingChat(page);

  const composer = page.getByRole("textbox", { name: "Message" });
  const settingsButton = page.getByRole("button", { name: "Chat settings" });
  const sendButton = page.getByRole("button", { name: "Send message" });
  await composer.fill("Keep this phone draft");

  const openChatsButton = page.getByRole("button", { name: "Open teammates sidebar" });
  await expect(openChatsButton).toBeVisible();
  await openChatsButton.click();
  const chatSidebar = page.getByRole("complementary", { name: "Teammates" });
  await expect(chatSidebar).toBeVisible();
  await expect(page.locator(".entity-detail-pane")).toHaveCSS("display", "none");
  const closeChatsButton = page.getByRole("button", { name: "Close teammates sidebar" });
  await expect(closeChatsButton).toBeFocused();
  await closeChatsButton.click();
  await expect(chatSidebar).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open teammates sidebar" })).toBeFocused();
  await expect(composer).toHaveValue("Keep this phone draft");

  await expect(composer).toHaveCSS("font-size", "16px");
  for (const control of [settingsButton, sendButton]) {
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }

  await settingsButton.click();

  const mainBody = page.locator(".chat-main-body");
  const mainContent = page.locator(".chat-main-content");
  const settingsPanel = page.getByLabel("Chat settings panel");
  await expect(settingsPanel).toBeFocused();
  await expect(mainContent).toHaveCSS("display", "none");
  await expect(page.getByRole("separator", { name: "Resize right panel" })).toBeHidden();

  const workspaceMode = settingsPanel.getByRole("combobox", { name: "Workspace mode" });
  await expect(workspaceMode).toHaveCSS("font-size", "16px");
  const workspaceModeBox = await workspaceMode.boundingBox();
  expect(workspaceModeBox).not.toBeNull();
  expect(workspaceModeBox!.height).toBeGreaterThanOrEqual(44);

  const mainBodyBox = await mainBody.boundingBox();
  const settingsPanelBox = await settingsPanel.boundingBox();
  expect(mainBodyBox).not.toBeNull();
  expect(settingsPanelBox).not.toBeNull();
  expect(Math.abs(settingsPanelBox!.x - mainBodyBox!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(settingsPanelBox!.width - mainBodyBox!.width)).toBeLessThanOrEqual(1);

  await settingsButton.click();
  await expect(settingsPanel).toHaveCount(0);
  await expect(mainContent).not.toHaveCSS("display", "none");
  await expect(composer).toHaveValue("Keep this phone draft");
  await expect(settingsButton).toBeFocused();
});

test("keeps desktop file controls and dictation setup actions separate", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.route("/hecate/v1/dictation/options", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "dictation_options",
        data: [
          {
            provider: "openai",
            provider_kind: "cloud",
            default_model: "gpt-4o-mini-transcribe",
            available: false,
            unavailable_reason: "provider credentials are missing",
          },
        ],
      }),
    }),
  );
  await page.evaluate(() => {
    Object.defineProperty(window, "SpeechRecognition", {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(window, "webkitSpeechRecognition", {
      configurable: true,
      value: undefined,
    });
  });
  await startWithModel(page);

  const composerActions = page.getByRole("group", { name: "Composer actions" });
  await page.getByRole("button", { name: "Dictation options" }).click();
  const dictationRoute = page.getByRole("combobox", { name: "Dictation route" });
  const dictationSetup = page.getByRole("button", { name: "Set up dictation provider" });
  const actionItems = [
    { name: "file button", locator: page.getByRole("button", { name: "Files", exact: true }) },
    {
      name: "file guidance",
      locator: composerActions.locator(".chat-composer-attachment-copy"),
    },
    {
      name: "dictation button",
      locator: page.getByRole("button", { name: "Start dictation" }),
    },
    {
      name: "dictation route",
      locator: dictationRoute,
    },
    {
      name: "dictation status",
      locator: composerActions.locator(".chat-composer-dictation-status"),
    },
    {
      name: "dictation setup",
      locator: dictationSetup,
    },
    {
      name: "send button",
      locator: page.getByRole("button", { name: "Send message" }),
    },
  ];

  for (const item of actionItems) await expect(item.locator).toBeVisible();
  const dictationRouteLabel = page.getByText("Dictation route", { exact: true });
  await expect(dictationRouteLabel).toHaveClass("sr-only");
  await expect(dictationRouteLabel).toHaveCSS("position", "absolute");
  const dictationRouteLabelBox = await dictationRouteLabel.boundingBox();
  expect(dictationRouteLabelBox).not.toBeNull();
  expect(dictationRouteLabelBox!.width).toBeLessThanOrEqual(1);
  expect(dictationRouteLabelBox!.height).toBeLessThanOrEqual(1);

  async function expectSeparatedActions() {
    const actionsBox = await composerActions.boundingBox();
    expect(actionsBox).not.toBeNull();
    const attachmentControls = composerActions.locator(".chat-composer-attachment-controls");
    const dictationControls = composerActions.locator(".chat-composer-dictation");
    for (const surface of [composerActions, attachmentControls, dictationControls]) {
      expect(
        await surface.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
      ).toBe(true);
    }
    await expect(attachmentControls).toHaveCSS("overflow", "visible");
    await expect(dictationControls).toHaveCSS("overflow", "visible");

    const itemBoxes = [];
    for (const item of actionItems) {
      const box = await item.locator.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(actionsBox!.x - 1);
      expect(box!.x + box!.width).toBeLessThanOrEqual(actionsBox!.x + actionsBox!.width + 1);
      expect(box!.y).toBeGreaterThanOrEqual(actionsBox!.y - 1);
      expect(box!.y + box!.height).toBeLessThanOrEqual(actionsBox!.y + actionsBox!.height + 1);
      itemBoxes.push({ ...box!, name: item.name });
    }
    expect(itemBoxes.find((item) => item.name === "file guidance")!.width).toBeGreaterThanOrEqual(
      120,
    );
    for (let left = 0; left < itemBoxes.length; left += 1) {
      for (let right = left + 1; right < itemBoxes.length; right += 1) {
        const a = itemBoxes[left]!;
        const b = itemBoxes[right]!;
        const horizontalOverlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1;
        const verticalOverlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1;
        expect(horizontalOverlap && verticalOverlap, `${a.name} overlaps ${b.name}`).toBe(false);
      }
    }
  }

  await expectSeparatedActions();
  await page.getByRole("button", { name: "Chat settings" }).click();
  await expect(page.getByLabel("Chat settings panel")).toBeVisible();
  await expect(page.getByRole("separator", { name: "Resize right panel" })).toBeVisible();
  const splitComposerBox = await page
    .getByRole("group", { name: "Message composer" })
    .boundingBox();
  expect(splitComposerBox).not.toBeNull();
  expect(splitComposerBox!.width).toBeLessThanOrEqual(360);
  await expectSeparatedActions();
  await dictationRoute.focus();
  await expect(dictationRoute).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dictationSetup).toBeFocused();
  await expect(dictationSetup).toHaveCSS("outline-style", "solid");
  await expect(dictationSetup).toHaveCSS("outline-offset", "2px");
  const clippingAncestors = await dictationSetup.evaluate((element) => {
    const clippedBy = [];
    for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      if (style.overflowX !== "visible" || style.overflowY !== "visible") {
        clippedBy.push(ancestor.className || ancestor.tagName);
      }
      if (ancestor.classList.contains("chat-composer-surface")) break;
    }
    return clippedBy;
  });
  expect(clippingAncestors).toEqual([]);
  await page.getByRole("button", { name: "Chat settings" }).click();
  await expect(page.getByLabel("Chat settings panel")).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expectSeparatedActions();
});

test("keeps repair actions out of active dictation in a narrow desktop composer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.route("/hecate/v1/dictation/options", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { message: "dictation routes unavailable" } }),
    }),
  );
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.dictationProvider", "client:web-speech:browser-managed");
    class BrowserManagedSpeechRecognition {
      lang = "";
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      onresult: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onend: (() => void) | null = null;

      start() {}

      stop() {}

      abort() {}
    }
    Object.defineProperty(window, "SpeechRecognition", {
      configurable: true,
      value: BrowserManagedSpeechRecognition,
    });
  });
  await page.reload();
  await page.waitForSelector(".hecate-activitybar");
  await startWithModel(page);

  const retry = page.getByRole("button", { name: "Retry dictation route check" });
  await page.getByRole("button", { name: "Dictation options" }).click();
  await expect(retry).toBeVisible();
  await page.getByRole("button", { name: "Chat settings" }).click();
  await expect(page.getByLabel("Chat settings panel")).toBeVisible();
  const splitComposerBox = await page
    .getByRole("group", { name: "Message composer" })
    .boundingBox();
  expect(splitComposerBox).not.toBeNull();
  expect(splitComposerBox!.width).toBeLessThanOrEqual(360);

  await page.getByRole("button", { name: "Start dictation" }).click();

  const composerActions = page.getByRole("group", { name: "Composer actions" });
  const dictationControls = composerActions.locator(".chat-composer-dictation");
  const activeItems = [
    {
      name: "stop dictation",
      locator: page.getByRole("button", { name: "Stop dictation recording" }),
    },
    {
      name: "dictation route",
      locator: page.getByRole("combobox", { name: "Dictation route" }),
    },
    {
      name: "dictation status",
      locator: composerActions.locator(".chat-composer-dictation-status"),
    },
    { name: "dictation duration", locator: page.getByLabel(/^Dictation duration /) },
    { name: "send", locator: page.getByRole("button", { name: "Send message" }) },
  ];
  await expect(retry).toHaveCount(0);
  expect(
    await dictationControls.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  ).toBe(true);

  const actionsBox = await composerActions.boundingBox();
  expect(actionsBox).not.toBeNull();
  const itemBoxes = [];
  for (const item of activeItems) {
    await expect(item.locator).toBeVisible();
    const box = await item.locator.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(actionsBox!.x - 1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(actionsBox!.x + actionsBox!.width + 1);
    expect(box!.y).toBeGreaterThanOrEqual(actionsBox!.y - 1);
    expect(box!.y + box!.height).toBeLessThanOrEqual(actionsBox!.y + actionsBox!.height + 1);
    itemBoxes.push({ ...box!, name: item.name });
  }
  for (let left = 0; left < itemBoxes.length; left += 1) {
    for (let right = left + 1; right < itemBoxes.length; right += 1) {
      const a = itemBoxes[left]!;
      const b = itemBoxes[right]!;
      const horizontalOverlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1;
      const verticalOverlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1;
      expect(horizontalOverlap && verticalOverlap, `${a.name} overlaps ${b.name}`).toBe(false);
    }
  }
});

test("keeps the phone composer controls contained when dictation needs setup", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("/hecate/v1/dictation/options", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "dictation_options",
        data: [
          {
            provider: "openai",
            provider_kind: "cloud",
            default_model: "gpt-4o-mini-transcribe",
            available: false,
            unavailable_reason: "provider credentials are missing",
          },
        ],
      }),
    }),
  );
  await page.evaluate(() => {
    Object.defineProperty(window, "SpeechRecognition", {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(window, "webkitSpeechRecognition", {
      configurable: true,
      value: undefined,
    });
  });
  await page.getByRole("button", { name: "Back to teammates" }).click();
  await startWithModel(page);

  const textarea = page.getByRole("textbox", { name: "Message" });
  const form = textarea.locator("xpath=ancestor::form");
  const messageComposer = page.getByRole("group", { name: "Message composer" });
  const composerActions = page.getByRole("group", { name: "Composer actions" });
  await page.getByRole("button", { name: "Dictation options" }).click();
  const dictationRoute = page.getByRole("combobox", { name: "Dictation route" });
  const imageStatus = composerActions.locator(".chat-composer-attachment-copy");
  const dictationStatus = composerActions.locator(".chat-composer-dictation-status");
  const dictationSetup = page.getByRole("button", { name: "Set up dictation provider" });
  const controls = [
    page.getByRole("button", { name: /Provider picker:/ }),
    page.getByRole("button", { name: /Model picker:/ }),
    page.getByRole("button", { name: "Add files or actions", exact: true }),
    page.getByRole("button", { name: "Start dictation" }),
    dictationSetup,
    page.getByRole("button", { name: "Send message" }),
  ];

  await expect(textarea).toHaveAttribute("placeholder", "Message…");
  const dictationRouteLabel = page.getByText("Dictation route", { exact: true });
  await expect(dictationRouteLabel).toHaveClass("sr-only");
  await expect(dictationRouteLabel).toHaveCSS("position", "absolute");
  const dictationRouteLabelBox = await dictationRouteLabel.boundingBox();
  expect(dictationRouteLabelBox).not.toBeNull();
  expect(dictationRouteLabelBox!.width).toBeLessThanOrEqual(1);
  expect(dictationRouteLabelBox!.height).toBeLessThanOrEqual(1);
  for (const control of controls) await expect(control).toBeVisible();
  for (const item of [dictationRoute, imageStatus, dictationStatus])
    await expect(item).toBeVisible();

  for (const surface of [form, messageComposer, composerActions]) {
    const geometry = await surface.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
  }

  const actionsBox = await composerActions.boundingBox();
  expect(actionsBox).not.toBeNull();
  const actionItems = [
    ...controls.slice(2).map((locator, index) => ({
      name: ["add button", "dictation button", "dictation setup", "send button"][index]!,
      locator,
      touchTarget: true,
    })),
    { name: "dictation route", locator: dictationRoute, touchTarget: true },
    { name: "image status", locator: imageStatus, touchTarget: false },
    { name: "dictation status", locator: dictationStatus, touchTarget: false },
  ];
  const actionBoxes = [];
  for (const item of actionItems) {
    const box = await item.locator.boundingBox();
    expect(box).not.toBeNull();
    if (item.touchTarget) {
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
    expect(box!.x).toBeGreaterThanOrEqual(actionsBox!.x - 1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(actionsBox!.x + actionsBox!.width + 1);
    expect(box!.y).toBeGreaterThanOrEqual(actionsBox!.y - 1);
    expect(box!.y + box!.height).toBeLessThanOrEqual(actionsBox!.y + actionsBox!.height + 1);
    actionBoxes.push({ ...box!, name: item.name });
  }
  for (let left = 0; left < actionBoxes.length; left += 1) {
    for (let right = left + 1; right < actionBoxes.length; right += 1) {
      const a = actionBoxes[left]!;
      const b = actionBoxes[right]!;
      const horizontalOverlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1;
      const verticalOverlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1;
      expect(horizontalOverlap && verticalOverlap, `${a.name} overlaps ${b.name}`).toBe(false);
    }
  }
  await dictationSetup.focus();
  await expect(dictationSetup).toBeFocused();
});

test("phone + preserves the draft and keeps private memory and compaction explicit", async ({
  page,
}) => {
  await openExistingChat(
    page,
    legacyChat({
      teammate: { id: "personal", name: "Hecate" },
      workspace_mode: "persistent",
      messages: Array.from({ length: 10 }, (_, i) => ({
        id: "message-" + i,
        role: i % 2 ? "assistant" : "user",
        status: "completed",
        content: "Message " + i,
      })),
    }),
  );
  await page.setViewportSize({ width: 360, height: 740 });
  const composer = page.getByRole("textbox", { name: "Message" });
  const add = page.getByRole("button", { name: "Add files or actions" });
  const actions = page.getByRole("dialog", { name: "Add to message" });
  const compact = actions.getByRole("button", { name: "Summarize older messages" });
  await add.click();
  await expect(actions.getByRole("button", { name: "Attach files" })).toBeEnabled();
  await expect(compact).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();
  await add.click();
  const chooser = page.waitForEvent("filechooser");
  await actions.getByRole("button", { name: "Attach files" }).click();
  await (await chooser).setFiles([]);
  await add.click();
  await compact.click();
  await expect(composer).toHaveValue("/compact ");
  await expect(page.getByRole("button", { name: "Summarize", exact: true })).toBeEnabled();
  await expect(composer).toBeFocused();

  await composer.fill("Prefer short answers");
  await add.click();
  await expect(compact).toHaveCount(0);
  await actions.getByRole("button", { name: "Remember privately" }).click();
  await expect(composer).toHaveValue("/remember Prefer short answers");
  await expect(composer).toBeFocused();
  await expect(page.getByRole("button", { name: "Review memory" })).toBeVisible();
});

test("moves focus into and back from a phone replacement panel opened by slash command", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Back to teammates" }).click();
  await startWithModel(page);

  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.fill("/settings");
  await composer.press("Escape");
  await page.getByRole("button", { name: "Send message" }).click();

  const settingsPanel = page.getByLabel("Chat settings panel");
  await expect(settingsPanel).toBeFocused();
  await page.getByRole("button", { name: "Chat settings" }).click();
  await expect(settingsPanel).toHaveCount(0);
  await expect(composer).toBeFocused();
});

test("Enter-switch toggle is visible in the input toolbar and clickable", async ({ page }) => {
  await startWithModel(page);
  // The label is one of "↵ to send" or "⌘+↵ to send" / "Ctrl+↵ to send" depending on OS.
  const toggle = page.locator("button").filter({ hasText: /↵ to send/ });
  await expect(toggle).toBeVisible();
  const before = await toggle.textContent();
  await toggle.click();
  // After click, label should change.
  await expect(toggle).not.toHaveText(before ?? "");
});

test("Enter-switch preference persists across reload via localStorage", async ({ page }) => {
  await startWithModel(page);
  const toggle = page.locator("button").filter({ hasText: /↵ to send/ });
  const initial = await toggle.textContent();
  await toggle.click();
  const after = await toggle.textContent();
  expect(after).not.toBe(initial);

  await page.reload();
  await page.waitForSelector(".hecate-activitybar");
  await startWithModel(page);
  const reloaded = page.locator("button").filter({ hasText: /↵ to send/ });
  await expect(reloaded).toHaveText(after ?? "");
});

test("workspace selection persists across reload", async ({ page }) => {
  await page.locator(".hecate-activitybar [aria-label^='Connections']").click();
  await expect(page.locator(".hecate-activitybar [aria-current='page']")).toHaveAttribute(
    "aria-label",
    /Connections/,
  );

  await page.reload();
  await page.waitForSelector(".hecate-activitybar");
  await expect(page.locator(".hecate-activitybar [aria-current='page']")).toHaveAttribute(
    "aria-label",
    /Connections/,
  );
});

// A failing /v1/chat/completions surfaces inline beneath the chat header.
// Toast is gone for chat errors — the chat surface owns its own banner so a
// single source of truth shows up next to the input. The "api key is
// required for cloud provider X" wire message is humanized into a
// Connections repair action before reaching the DOM.
test("chat error renders inline with the humanized message", async ({ page }) => {
  await startWithModel(page);
  await page.route(/\/hecate\/v1\/chat\/sessions\/[^/]+\/messages$/, (route) =>
    route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          type: "gateway_error",
          message: "api key is required for cloud provider anthropic when stub mode is disabled",
        },
      }),
    }),
  );

  await page.locator("textarea").first().fill("hello");
  await page.locator("button[type='submit']").click();

  // Inline banner under the chat header carries the humanized message.
  await expect(page.getByText(/has no API key/i).first()).toBeVisible();
});

test("agent chat renders indented fenced code blocks as code", async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "agent");
    window.localStorage.setItem("hecate.chatSessionID", "markdown-fence-e2e");
  });

  const session = {
    id: "markdown-fence-e2e",
    title: "Markdown fence",
    agent_id: "hecate",
    provider: "ollama",
    model: "qwen2.5-coder",
    workspace: "/tmp/e2e",
    status: "completed",
    message_count: 2,
    messages: [
      { id: "m-user", role: "user", content: "show commands", created_at: "2026-04-21T10:00:00Z" },
      {
        id: "m-agent",
        role: "assistant",
        content: [
          "Next steps:",
          "",
          "1. Review local changes:",
          "  ```sh",
          "git status",
          "git diff -- README.md",
          "  ```",
        ].join("\n"),
        provider: "ollama",
        model: "qwen2.5-coder",
        status: "completed",
        created_at: "2026-04-21T10:00:01Z",
      },
    ],
  };

  await page.route("/hecate/v1/chat/sessions", (route) => {
    if (route.request().method() !== "GET") {
      void route.fallback();
      return;
    }
    void route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "chat_sessions",
        data: [{ ...session, messages: undefined }],
      }),
    });
  });
  await page.route("/hecate/v1/chat/sessions/markdown-fence-e2e", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_session", data: session }),
    }),
  );
  await page.route("/hecate/v1/chat/sessions/markdown-fence-e2e/approvals*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "list", data: [] }),
    }),
  );

  await page.reload();
  await page.waitForSelector(".hecate-activitybar");

  const codeBlock = page.locator("pre").filter({ hasText: "git status" });
  await expect(codeBlock).toBeVisible();
  await expect(codeBlock).toContainText("git diff -- README.md");
  await expect(page.locator("code").filter({ hasText: "sh" })).toHaveCount(0);
});

test("agent chat previews failed tool stdout and stderr in Advanced details", async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "agent");
    window.localStorage.setItem("hecate.chatSessionID", "failed-tool-output-e2e");
  });

  const session = {
    id: "failed-tool-output-e2e",
    title: "Failed tool",
    agent_id: "hecate",
    provider: "ollama",
    model: "qwen2.5-coder",
    workspace: "/tmp/e2e",
    status: "completed",
    message_count: 2,
    messages: [
      {
        id: "m-user",
        role: "user",
        turn_kind: "hecate_task",
        content: "why did git fail?",
        created_at: "2026-04-21T10:00:00Z",
      },
      {
        id: "m-agent",
        role: "assistant",
        turn_kind: "hecate_task",
        execution_mode: "hecate_task",
        content: "The command failed while inspecting git state.",
        provider: "ollama",
        model: "qwen2.5-coder",
        status: "failed",
        task_id: "task_failed",
        run_id: "run_failed",
        created_at: "2026-04-21T10:00:01Z",
        activities: [
          {
            id: "tool_git",
            type: "tool_call",
            title: "git_exec (failed)",
            status: "failed",
            kind: "git",
            detail: "git_exec - failed",
          },
          {
            id: "stdout",
            type: "artifact",
            title: "git-stdout.txt",
            status: "ready",
            artifact_id: "art_stdout",
            artifact_size_bytes: 41,
            artifact_preview: "On branch feature/chat-message-queue",
          },
          {
            id: "stderr",
            type: "artifact",
            title: "git-stderr.txt",
            status: "ready",
            artifact_id: "art_stderr",
            artifact_size_bytes: 57,
            artifact_preview: "fatal: not a git repository",
          },
          {
            id: "empty-stderr",
            type: "artifact",
            title: "shell-stderr.txt",
            status: "ready",
            artifact_id: "art_empty_stderr",
            artifact_size_bytes: 0,
          },
          { id: "terminal", type: "failed", title: "Run failed", status: "failed", terminal: true },
        ],
      },
    ],
  };

  await page.route("/hecate/v1/chat/sessions", (route) => {
    if (route.request().method() !== "GET") {
      void route.fallback();
      return;
    }
    void route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "chat_sessions",
        data: [{ ...session, messages: undefined }],
      }),
    });
  });
  await page.route("/hecate/v1/chat/sessions/failed-tool-output-e2e", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_session", data: session }),
    }),
  );
  await page.route("/hecate/v1/chat/sessions/failed-tool-output-e2e/approvals*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "list", data: [] }),
    }),
  );

  await page.reload();
  await page.waitForSelector(".hecate-activitybar");

  await page.getByText(/1 (failed )?tool/).click();
  await page.getByText("Advanced").first().click();

  await expect(page.getByText(/Preview the related run output/)).toHaveCount(0);
  await page.getByText(/Output and artifacts/).click();
  await expect(page.getByText("git-stdout.txt")).toBeVisible();
  await page.getByText("Output", { exact: true }).first().click();
  await expect(page.getByText("On branch feature/chat-message-queue")).toBeVisible();
  await expect(page.getByText("git-stderr.txt")).toBeVisible();
  await page.getByText("Output", { exact: true }).nth(1).click();
  await expect(page.getByText("fatal: not a git repository")).toBeVisible();
  await expect(page.getByText("No output preview was captured for this snapshot.")).toHaveCount(0);
});

for (const start of ["before", "after"] as const) {
  test(`add one detected provider ${start} opening an existing conversation`, async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await mockGatewayAPIs(page, { existingChat: start === "after" ? legacyChat() : undefined });
    const created: Array<Record<string, unknown>> = [];
    await page.route("/hecate/v1/settings/providers", async (route) => {
      if (route.request().method() === "POST") {
        created.push(JSON.parse(route.request().postData() ?? "{}"));
      }
      await route.fallback();
    });

    await page.goto("/");
    await page.waitForSelector(".hecate-activitybar");
    if (start === "after")
      await page.getByText("Existing Hecate chat", { exact: true }).first().click();

    if (start === "before")
      await page.getByRole("button", { name: "Local model", exact: true }).click();
    await expect(page.getByText("Detected locally")).toBeVisible();
    await expect(page.getByText("Ollama", { exact: true })).toBeVisible();
    await expect(page.getByText("LM Studio", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add Ollama" })).toContainText("Installed");
    await expect(page.getByRole("button", { name: "Add LM Studio" })).toContainText("Running");
    await expect(page.getByRole("button", { name: "Open Connections" })).toHaveCount(1);

    await page.getByRole("button", { name: "Add LM Studio" }).click();

    await expect
      .poll(() => created.map((body) => String(body.preset_id)).sort((a, b) => a.localeCompare(b)))
      .toEqual(["lmstudio"]);
    if (start === "before") {
      await expect(page.getByText("Load a model in LM Studio")).toBeVisible();
      await expect(page.getByRole("button", { name: "Refresh models" })).toBeEnabled();
    } else {
      await expect(page.getByText("No routable model")).toBeVisible();
      await expect(page.getByText(/refresh Connections after loading a model/)).toBeVisible();
    }
    await expect(page.getByText("Hi, I’m Hecate")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add Ollama" })).toHaveCount(0);
  });
}

test("local provider quick-add makes the Personal teammate ready to work", async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await mockGatewayAPIs(page);
  const createdPresets = new Set<string>();

  await page.route("/hecate/v1/settings/providers", async (route) => {
    if (route.request().method() === "POST") {
      const body = JSON.parse(route.request().postData() ?? "{}") as { preset_id?: string };
      if (body.preset_id) createdPresets.add(body.preset_id);
    }
    await route.fallback();
  });
  await page.route("/hecate/v1/settings/providers/local-discovery", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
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
      }),
    });
  });
  await page.route("/hecate/v1/providers/status*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "list",
        data: [
          ...(createdPresets.has("lmstudio")
            ? [
                {
                  name: "lmstudio",
                  kind: "local",
                  healthy: false,
                  status: "pending",
                  default_model: "",
                  models: [],
                  model_count: 0,
                },
              ]
            : []),
          ...(createdPresets.has("ollama")
            ? [
                {
                  name: "ollama",
                  kind: "local",
                  healthy: true,
                  status: "healthy",
                  default_model: "llama3.1:8b",
                  models: ["llama3.1:8b"],
                  model_count: 1,
                },
              ]
            : []),
        ],
      }),
    });
  });
  await page.route("/v1/models*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "list",
        data: createdPresets.has("ollama")
          ? [
              {
                id: "llama3.1:8b",
                owned_by: "ollama",
                metadata: {
                  provider: "ollama",
                  provider_kind: "local",
                  default: true,
                  capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
                },
              },
            ]
          : [],
      }),
    });
  });

  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");
  await page.getByRole("button", { name: "Local model", exact: true }).click();
  await expect(page.getByText("Detected locally")).toBeVisible();

  await page.getByRole("button", { name: "Add Ollama" }).click();

  await expect.poll(() => [...createdPresets]).toEqual(["ollama"]);
  await expect(page.getByRole("heading", { name: "What should we work on?" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeFocused();
  await expect(page.getByRole("button", { name: /model picker/i })).toContainText("llama3.1:8b");
  await expect(page.getByText("No routable model")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add Ollama" })).toHaveCount(0);
});

test("Existing Hecate Chat sends direct model turns when selected model lacks tools", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "agent");
    window.localStorage.setItem("hecate.providerFilter", "ollama");
    window.localStorage.setItem("hecate.model", "smollm2:135m");
  });
  await mockGatewayAPIs(page, {
    existingChat: legacyChat({ model: "smollm2:135m", provider: "ollama", workspace: "" }),
    settingsConfig: {
      providers: [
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
    },
  });
  await page.route("/hecate/v1/providers/status*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "list",
        data: [
          {
            name: "ollama",
            kind: "local",
            healthy: true,
            status: "healthy",
            default_model: "smollm2:135m",
            models: ["smollm2:135m"],
            model_count: 1,
          },
        ],
      }),
    }),
  );
  await page.route("/v1/models*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "list",
        data: [
          {
            id: "smollm2:135m",
            owned_by: "ollama",
            metadata: {
              provider: "ollama",
              provider_kind: "local",
              default: true,
              capabilities: { tool_calling: "none", streaming: true, source: "provider" },
            },
          },
        ],
      }),
    }),
  );
  let messagePayload: Record<string, unknown> | null = null;
  await page.route(/\/hecate\/v1\/chat\/sessions\/[^/]+\/messages$/, async (route) => {
    messagePayload = await route.request().postDataJSON();
    const url = new URL(route.request().url());
    const sessionID = decodeURIComponent(url.pathname.split("/").at(-2) ?? "chat-direct-e2e");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "chat_session",
        data: {
          id: sessionID,
          title: "Hecate chat",
          agent_id: "hecate",
          provider: "ollama",
          model: "smollm2:135m",
          status: "completed",
          message_count: 2,
          messages: [
            {
              id: "direct-user-e2e",
              turn_id: "turn_direct_e2e",
              turn_kind: "direct_model",
              execution_mode: "hecate_task",
              tools_enabled: false,
              role: "user",
              content: "tell a tiny joke",
              created_at: "2026-05-14T12:00:00Z",
            },
            {
              id: "direct-assistant-e2e",
              turn_id: "turn_direct_e2e",
              turn_kind: "direct_model",
              execution_mode: "hecate_task",
              tools_enabled: false,
              role: "assistant",
              content: "Direct response to: tell a tiny joke",
              status: "completed",
              provider: "ollama",
              model: "smollm2:135m",
              request_id: "req_direct_e2e",
              trace_id: "trace_direct_e2e",
              cost_mode: "hecate",
              created_at: "2026-05-14T12:00:01Z",
            },
          ],
          created_at: "2026-05-14T12:00:00Z",
          updated_at: "2026-05-14T12:00:01Z",
        },
      }),
    });
  });

  await page.goto("/");
  await page.getByRole("link", { name: /Chat Existing Hecate chat/ }).click();
  await page.waitForSelector(".hecate-activitybar");
  await expect(page.getByRole("button", { name: /provider picker/i })).toContainText("Ollama");
  await chooseComposerModel(page, "smollm2:135m");
  await expect(page.getByRole("button", { name: /model picker/i })).toContainText("smollm2:135m");

  await page.locator("textarea").fill("tell a tiny joke");
  await page.locator("button[type='submit']").click();

  await expect(page.locator("body")).toContainText("Direct response to: tell a tiny joke");
  await expect(page.locator("body")).toContainText("Turn direct_e2e");
  await expect(page.locator("body")).not.toContainText("agent turn failed");
  await expect
    .poll(() => messagePayload)
    .toMatchObject({
      // UI sends tools_enabled and omits execution_mode for
      // Hecate-side turns; backend derives the dispatch.
      tools_enabled: false,
      provider: "ollama",
      model: "smollm2:135m",
    });
});

test("Hecate Chat preserves exact Task Run and source Turn navigation", async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "agent");
    window.localStorage.setItem("hecate.project", "proj_e2e_workspace");
  });
  await mockGatewayAPIs(page);

  await page.route("/v1/models*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "list",
        data: [
          {
            id: "qwen2.5",
            owned_by: "lmstudio",
            metadata: {
              provider: "lmstudio",
              provider_kind: "local",
              capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
            },
          },
        ],
      }),
    }),
  );

  const sessions: any[] = [
    legacyChat({
      id: "chat-hecate-e2e",
      title: "show diff",
      project_id: "proj_e2e_workspace",
      provider: "",
      model: "qwen2.5",
      capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
      workspace: "/tmp/hecate-e2e-workspace",
    }),
  ];
  await page.route("/hecate/v1/chat/sessions", (route) =>
    route.fulfill({ json: { object: "chat_sessions", data: sessions } }),
  );
  await page.route("/hecate/v1/chat/sessions/chat-hecate-e2e", async (route) => {
    if (route.request().method() !== "GET") {
      await route.fulfill({ status: 405, body: "" });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_session", data: sessions[0] }),
    });
  });

  await page.route("/hecate/v1/chat/sessions/chat-hecate-e2e/stream", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: "",
    }),
  );

  let messagePayload: Record<string, unknown> | null = null;
  await page.route("/hecate/v1/chat/sessions/chat-hecate-e2e/messages", async (route) => {
    messagePayload = await route.request().postDataJSON();
    const completed = {
      ...sessions[0],
      task_id: "task-hecate-e2e",
      latest_run_id: "run-hecate-e2e",
      status: "completed",
      message_count: 2,
      messages: [
        {
          id: "msg-user-e2e",
          turn_id: "turn-hecate-e2e",
          turn_kind: "hecate_task",
          execution_mode: "hecate_task",
          segment_id: "task:task-hecate-e2e",
          task_id: "task-hecate-e2e",
          run_id: "run-hecate-e2e",
          role: "user",
          content: "show diff",
          created_at: "2026-05-06T10:00:00Z",
        },
        {
          id: "msg-assistant-e2e",
          turn_id: "turn-hecate-e2e",
          turn_kind: "hecate_task",
          execution_mode: "hecate_task",
          segment_id: "task:task-hecate-e2e",
          task_id: "task-hecate-e2e",
          run_id: "run-hecate-e2e",
          role: "assistant",
          content: "Command output:\n\n```diff\n+changed line\n```",
          provider: "lmstudio",
          model: "qwen2.5",
          status: "completed",
          cost_mode: "hecate",
          activities: [
            {
              id: "run",
              type: "task_run",
              status: "completed",
              title: "Backing task",
              detail: "completed · task-hecate-e2e · run-hecate-e2e",
            },
            {
              id: "done",
              type: "completed",
              status: "completed",
              title: "Run completed",
              detail: "completed",
            },
          ],
          created_at: "2026-05-06T10:00:01Z",
        },
      ],
    };
    sessions.splice(0, sessions.length, completed);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_session", data: completed }),
    });
  });

  const task = {
    id: "task-hecate-e2e",
    title: "show diff",
    prompt: "show diff",
    execution_kind: "agent_loop",
    execution_profile: "chat_agent",
    origin_kind: "chat",
    origin_id: "chat-hecate-e2e",
    status: "completed",
    latest_run_id: "run-hecate-e2e",
    latest_run_step_count: 0,
    latest_run_artifact_count: 0,
  };
  const run = {
    id: "run-hecate-e2e",
    task_id: "task-hecate-e2e",
    number: 1,
    status: "completed",
    model_call_count: 1,
    model: "qwen2.5",
    provider: "lmstudio",
    source_ref: {
      kind: "chat_turn",
      chat_session_id: "chat-hecate-e2e",
      turn_id: "turn-hecate-e2e",
      message_id: "msg-assistant-e2e",
    },
  };
  await page.route(/\/hecate\/v1\/tasks(?:\/.*)?(?:\?.*)?$/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const suffix = url.pathname.replace("/hecate/v1/tasks", "").replace(/^\/+/, "");
    const parts = suffix ? suffix.split("/").map((part) => decodeURIComponent(part)) : [];
    if (request.method() !== "GET") {
      await route.fulfill({ status: 405, body: "" });
      return;
    }
    if (parts.length === 0) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "tasks", data: [task] }),
      });
      return;
    }
    if (parts.length === 1 && parts[0] === task.id) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "task", data: task }),
      });
      return;
    }
    if (parts[0] !== task.id) {
      await route.fulfill({ status: 404, body: "" });
      return;
    }
    if (parts.length === 2 && parts[1] === "runs") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "task_runs", data: [run] }),
      });
      return;
    }
    if (parts.length === 2 && parts[1] === "approvals") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "task_approvals", data: [] }),
      });
      return;
    }
    if (parts[1] === "runs" && parts[2] === run.id && parts[3] === "stream") {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "" });
      return;
    }
    if (parts[1] === "runs" && parts[2] === run.id && parts[3] === "steps") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "task_steps", data: [] }),
      });
      return;
    }
    if (parts[1] === "runs" && parts[2] === run.id && parts[3] === "artifacts") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "task_artifacts", data: [] }),
      });
      return;
    }
    if (parts[1] === "runs" && parts[2] === run.id && parts[3] === "events") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "task_run_events", data: [], next_after_sequence: 0 }),
      });
      return;
    }
    await route.fulfill({ status: 404, body: "" });
  });

  await page.goto("/");
  await page.getByRole("link", { name: /Chat show diff/ }).click();
  await page.waitForSelector(".hecate-activitybar");

  await page.getByRole("button", { name: "Add LM Studio" }).click();
  await expect(page.getByRole("button", { name: "Add Ollama" })).toHaveCount(0);
  await expect(page.getByText("1 configured")).toBeVisible();

  await page.getByRole("button", { name: /model picker/i }).click();
  await page.locator(".dropdown-menu").locator("text=qwen2.5").first().click();
  await expect(page.getByText("Tools on · /tmp/hecate-e2e-workspace")).toBeVisible();

  await page.locator("textarea").fill("show diff");
  await page.locator("button[type='submit']").click();

  await expect(page.locator("body")).toContainText("+changed line");
  await expect(page.locator("body")).not.toContainText("Hecate Agent turn completed.");
  await expect
    .poll(() => messagePayload)
    .toMatchObject({
      tools_enabled: true,
      model: "qwen2.5",
      workspace: "/tmp/hecate-e2e-workspace",
    });
  await expect(page.locator("body")).toContainText("qwen2.5");

  const details = page.locator("#msg-assistant-e2e").getByText("Message details", { exact: true });
  await details.focus();
  await details.press("Enter");
  const runLink = page.getByRole("link", { name: /Open Run run-hecate/i });
  await expect(runLink).toHaveAttribute("href", "/tasks?task=task-hecate-e2e&run=run-hecate-e2e");
  await runLink.click();
  await expect(page).toHaveURL(/\/tasks\?task=task-hecate-e2e&run=run-hecate-e2e$/);
  const taskHeading = page.getByRole("heading", { name: "show diff" });
  await expect(taskHeading).toBeFocused();

  const sourceLink = page.getByRole("link", { name: "Open source Chat Turn" });
  await expect(sourceLink).toHaveAttribute(
    "href",
    "/teammates?chat=chat-hecate-e2e&message=msg-assistant-e2e",
  );
  await sourceLink.click();
  await expect(page).toHaveURL(/\/teammates\?chat=chat-hecate-e2e&message=msg-assistant-e2e$/);
  await expect(page.getByText("Command output:")).toBeVisible();
  await expect(page.locator("#msg-assistant-e2e")).toBeFocused();

  await page.goBack();
  await expect(page).toHaveURL(/\/tasks\?task=task-hecate-e2e&run=run-hecate-e2e$/);
});

test("Existing Hecate Chat can move tools on, tools off, then tools on again in one transcript", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "agent");
    window.localStorage.setItem("hecate.project", "proj_e2e_workspace");
  });
  await mockGatewayAPIs(page, {
    settingsConfig: {
      providers: [
        {
          id: "lmstudio",
          name: "LM Studio",
          preset_id: "lmstudio",
          kind: "local",
          protocol: "openai",
          base_url: "http://127.0.0.1:1234/v1",
          enabled: true,
          credential_configured: false,
        },
      ],
      tenants: [],
      api_keys: [],
      policy_rules: [],
    },
  });

  await page.route("/v1/models*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "list",
        data: [
          {
            id: "qwen2.5",
            owned_by: "lmstudio",
            metadata: {
              provider: "lmstudio",
              provider_kind: "local",
              capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
            },
          },
        ],
      }),
    }),
  );

  let createSessionCount = 0;
  const submittedTurns: Array<Record<string, unknown>> = [];
  const messages: Array<Record<string, unknown>> = [];
  let session: Record<string, unknown> = {
    ...legacyChat({
      id: "chat-tools-switch-e2e",
      title: "tools switch",
      project_id: "proj_e2e_workspace",
      provider: "lmstudio",
      model: "qwen2.5",
      workspace: "/tmp/hecate-e2e-workspace",
      capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
    }),
    messages,
  };
  let taskApprovalResolved = false;
  let decisions = 0;
  let readBeforeSettlement = false;

  function completeFirstTaskApproval() {
    taskApprovalResolved = true;
    const assistant = messages.find((message) => message.id === "msg-assistant-1") as
      | Record<string, unknown>
      | undefined;
    if (!assistant) return;
    assistant.content = "Tools answer one from qwen2.5";
    assistant.status = "completed";
    assistant.activities = [
      {
        id: "approval-1",
        type: "approval",
        status: "approved",
        title: "Approval approved",
        detail: "shell_exec - approved",
        approval_id: "appr-tools-1",
        needs_action: false,
        action_summary: ["git status --short"],
        action_summary_incomplete: false,
      },
      {
        id: "task-1",
        type: "task_run",
        status: "completed",
        title: "Backing task",
        detail: "completed · task-tools-1 · run-tools-1",
      },
      {
        id: "model-calls-1",
        type: "model_calls",
        status: "completed",
        title: "Thinking",
        detail: "2 model calls completed",
      },
    ];
    session = {
      ...session,
      status: "completed",
      message_count: messages.length,
      messages,
    };
  }

  await page.route("/hecate/v1/chat/sessions", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "chat_sessions", data: [session] }),
      });
      return;
    }
    if (route.request().method() === "POST") createSessionCount += 1;
    await route.fulfill({ status: 405, body: "" });
  });

  await page.route("/hecate/v1/chat/sessions/chat-tools-switch-e2e/stream", (route) => {
    // Let the first read after approval see the original pending snapshot.
    // Only a reconnected stream can deliver the final answer.
    if (readBeforeSettlement && !taskApprovalResolved) completeFirstTaskApproval();
    return route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body:
        taskApprovalResolved && submittedTurns.length === 1
          ? `event: done\ndata: ${JSON.stringify({ object: "chat_session", data: session })}\n\n`
          : "",
    });
  });

  await page.route("/hecate/v1/chat/sessions/chat-tools-switch-e2e/approvals*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_approvals", data: [] }),
    }),
  );

  await page.route("/hecate/v1/chat/sessions/chat-tools-switch-e2e", async (route) => {
    const afterDecision = decisions > 0;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_session", data: session }),
    });
    if (afterDecision) readBeforeSettlement = true;
  });

  await page.route(
    "/hecate/v1/tasks/task-tools-1/approvals/appr-tools-1/resolve",
    async (route) => {
      decisions += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          object: "task_approval",
          data: { id: "appr-tools-1", status: "approved" },
        }),
      });
    },
  );

  await page.route("/hecate/v1/chat/sessions/chat-tools-switch-e2e/messages", async (route) => {
    const body = await route.request().postDataJSON();
    submittedTurns.push(body);
    const turn = submittedTurns.length;
    // Hecate-owned turns always use hecate_task; tools_enabled carries
    // the task-runtime vs direct-provider axis.
    const executionMode = body.execution_mode || "hecate_task";
    const isHecateAgent = executionMode === "hecate_task" && body.tools_enabled !== false;
    const agentTurn = submittedTurns.filter(
      (t) => (t.execution_mode || "hecate_task") === "hecate_task" && t.tools_enabled !== false,
    ).length;
    const taskID = isHecateAgent ? `task-tools-${agentTurn}` : "";
    const runID = isHecateAgent ? `run-tools-${agentTurn}` : "";
    const firstTaskNeedsApproval = isHecateAgent && agentTurn === 1 && !taskApprovalResolved;
    const assistantContent = firstTaskNeedsApproval
      ? ""
      : isHecateAgent
        ? `Tools answer ${taskID.endsWith("-1") ? "one" : "two"} from ${body.model}`
        : `Direct model answer from ${body.model}`;
    const turnKind = isHecateAgent ? "hecate_task" : "direct_model";

    messages.push(
      {
        id: `msg-user-${turn}`,
        turn_id: `turn-tools-${turn}`,
        turn_kind: turnKind,
        execution_mode: executionMode,
        tools_enabled: isHecateAgent,
        segment_id: isHecateAgent ? `task:${taskID}` : `model:${turn}`,
        task_id: isHecateAgent ? taskID : undefined,
        provider: body.provider || "",
        model: body.model,
        role: "user",
        content: body.content,
        created_at: `2026-05-06T10:00:0${turn}Z`,
      },
      {
        id: `msg-assistant-${turn}`,
        turn_id: `turn-tools-${turn}`,
        turn_kind: turnKind,
        execution_mode: executionMode,
        tools_enabled: isHecateAgent,
        segment_id: isHecateAgent ? `task:${taskID}` : `model:${turn}`,
        task_id: isHecateAgent ? taskID : undefined,
        run_id: isHecateAgent ? runID : undefined,
        role: "assistant",
        content: assistantContent,
        provider: body.provider || "",
        model: body.model,
        status: firstTaskNeedsApproval ? "awaiting_approval" : "completed",
        cost_mode: isHecateAgent ? "hecate" : "provider",
        activities: firstTaskNeedsApproval
          ? [
              {
                id: "approval-1",
                type: "approval",
                status: "awaiting_approval",
                kind: "agent_loop_tool_call",
                title: "Awaiting approval",
                detail: "Agent requested tools that require approval: shell_exec",
                approval_id: "appr-tools-1",
                needs_action: true,
                action_summary: ["git status --short"],
                action_summary_incomplete: false,
              },
              {
                id: `task-${turn}`,
                type: "task_run",
                status: "awaiting_approval",
                title: "Backing task",
                detail: `awaiting approval · ${taskID} · ${runID}`,
              },
            ]
          : isHecateAgent
            ? [
                {
                  id: `task-${turn}`,
                  type: "task_run",
                  status: "completed",
                  title: "Backing task",
                  detail: `completed · ${taskID} · ${runID}`,
                },
                {
                  id: `done-${turn}`,
                  type: "completed",
                  status: "completed",
                  title: "Run completed",
                  detail: "completed",
                },
              ]
            : [],
        created_at: `2026-05-06T10:00:0${turn}Z`,
      },
    );

    session = {
      ...session,
      provider: body.provider || "",
      model: body.model,
      capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
      workspace: body.workspace || "/tmp/hecate-e2e-workspace",
      task_id: isHecateAgent ? taskID : session?.task_id,
      latest_run_id: isHecateAgent ? runID : session?.latest_run_id,
      status: firstTaskNeedsApproval ? "awaiting_approval" : "completed",
      message_count: messages.length,
      messages,
    };

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_session", data: session }),
    });
  });

  await page.goto("/");
  await page.getByRole("link", { name: /Chat tools switch/ }).click();
  await page.waitForSelector(".hecate-activitybar");

  await page.getByRole("button", { name: /model picker/i }).click();
  await page.locator(".dropdown-menu").locator("text=qwen2.5").first().click();
  await expect(page.getByText("Tools on · /tmp/hecate-e2e-workspace")).toBeVisible();

  await page.getByRole("textbox", { name: "Message" }).fill("first with tools");
  await page.locator("button[type='submit']").click();
  await expect(page.getByTestId("hecate-task-approval-banner")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("hecate-task-approval-banner")).toBeVisible();
  await page.getByRole("button", { name: /Approve Agent tool call/i }).click();
  await expect(page.locator("body")).toContainText("Tools answer one from qwen2.5");
  await expect(page.getByTestId("hecate-task-approval-banner")).toBeHidden();
  expect(decisions).toBe(1);
  expect(submittedTurns).toHaveLength(1);

  await page.getByRole("button", { name: "Chat settings" }).click();
  await page.getByRole("button", { name: "Tools on", exact: true }).click();
  await expect(page.getByText("Tools off · /tmp/hecate-e2e-workspace")).toBeVisible();
  await page.getByRole("textbox", { name: "Message" }).fill("direct model turn");
  await page.locator("button[type='submit']").click();
  await expect(page.locator("body")).toContainText("Direct model answer from qwen2.5");

  await page.getByRole("button", { name: "Tools off", exact: true }).click();
  await expect(page.getByText("Tools on · /tmp/hecate-e2e-workspace")).toBeVisible();
  await page.getByRole("textbox", { name: "Message" }).fill("tools again");
  await page.locator("button[type='submit']").click();
  await expect(page.locator("body")).toContainText("Tools answer two from qwen2.5");
  await expect(page.getByLabel("Tools on segment using qwen2.5")).toHaveCount(2);
  await expect(page.getByLabel("Tools off segment using qwen2.5")).toHaveCount(1);

  expect(createSessionCount).toBe(0);
  // UI sends tools_enabled (boolean) for Hecate-side turns and omits
  // the legacy execution_mode literal. The three-turn sequence is
  // tools-on / tools-off / tools-on.
  expect(submittedTurns.map((turn) => turn.tools_enabled)).toEqual([true, false, true]);
  expect(submittedTurns.map((turn) => turn.content)).toEqual([
    "first with tools",
    "direct model turn",
    "tools again",
  ]);
  expect(submittedTurns.filter((turn) => turn.tools_enabled === true)).toEqual([
    expect.objectContaining({ model: "qwen2.5", workspace: "/tmp/hecate-e2e-workspace" }),
    expect.objectContaining({ model: "qwen2.5", workspace: "/tmp/hecate-e2e-workspace" }),
  ]);
});

test("Existing direct chat stages and renders an image through the browser attachment flow", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "agent");
    window.localStorage.setItem("hecate.chatToolsEnabled", "false");
    window.localStorage.setItem("hecate.providerFilter", "openai");
    window.localStorage.setItem("hecate.model", "gpt-4o");
    window.localStorage.setItem("hecate.project", "proj_e2e");
  });
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    existingChat: legacyChat({ project_id: "proj_e2e", model: "gpt-4o", provider: "openai" }),
    models: MOCK_MODELS.map((model) =>
      model.id === "gpt-4o"
        ? {
            ...model,
            metadata: {
              ...model.metadata,
              capabilities: {
                tool_calling: "basic",
                image_input: "supported",
                streaming: true,
                source: "provider",
              },
            },
          }
        : model,
    ),
  });

  await page.goto("/");
  await page.getByRole("link", { name: /Chat Existing Hecate chat/ }).click();
  await page.waitForSelector(".hecate-activitybar");
  const providerPicker = page.getByRole("button", { name: /provider picker/i });
  if (!(await providerPicker.textContent())?.includes("OpenAI")) {
    await providerPicker.click();
    await page
      .locator(".dropdown-menu")
      .first()
      .locator("[role='option']")
      .filter({ hasText: "OpenAI" })
      .first()
      .click();
  }
  await chooseComposerModel(page, "gpt-4o");
  await expect(page.getByText("Tools off · /tmp/hecate-e2e")).toBeVisible();

  const image = {
    name: "browser-vision.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  };
  const picker = page.getByLabel("Choose files");
  await expect(picker).toBeEnabled();

  await picker.setInputFiles(image);
  await expect(page.getByRole("button", { name: "Remove browser-vision.png" })).toBeVisible();
  await page.getByRole("button", { name: "Remove browser-vision.png" }).click();
  await expect(page.getByRole("button", { name: "Remove browser-vision.png" })).toHaveCount(0);
  expect(gateway.chatAttachmentUploads).toHaveLength(0);

  await picker.setInputFiles(image);
  await expect(page.getByRole("button", { name: "Remove browser-vision.png" })).toBeVisible();
  await page.getByRole("textbox", { name: "Message" }).fill("Describe this image");
  await page.locator("button[type='submit']").click();

  await expect.poll(() => gateway.chatAttachmentUploads.length).toBe(1);
  const uploaded = gateway.chatAttachmentUploads[0];
  expect(uploaded).toMatchObject({
    session_id: "legacy-chat",
    filename: "browser-vision.png",
    media_type: "image/png",
    size_bytes: image.buffer.byteLength,
  });
  expect(uploaded?.multipart_content_type).toMatch(/^multipart\/form-data;\s*boundary=/i);

  await expect.poll(() => gateway.chatMessagePayloads.length).toBe(1);
  expect(gateway.chatMessagePayloads[0]?.attachment_ids).toEqual([uploaded?.attachment_id]);
  expect(gateway.chatMessagePayloads[0]?.tools_enabled).toBe(false);
  await expect(page.locator('[aria-label="Queued messages"]')).toHaveCount(0);

  await expect(page.getByRole("group", { name: "Attached images" })).toBeVisible();
  // Visible attachment previews load automatically. Clicking a transient Load
  // button races that observer and can wait on a control that has unmounted.
  await page.getByRole("group", { name: "Attached images" }).scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      gateway.chatAttachmentContentRequests.some(
        (request) =>
          request.session_id === "legacy-chat" && request.attachment_id === uploaded?.attachment_id,
      ),
    )
    .toBe(true);
  const previewButton = page.getByRole("button", { name: "Open browser-vision.png" });
  await expect(previewButton).toBeVisible();
  await expect(page.getByRole("img", { name: "browser-vision.png" })).toBeVisible();
  await previewButton.click();
  const previewDialog = page.getByRole("dialog", {
    name: "Image preview: browser-vision.png",
  });
  await expect(previewDialog).toBeVisible();
  await expect(previewDialog.getByRole("img", { name: "browser-vision.png" })).toBeVisible();
  await previewDialog.getByRole("button", { name: "Close" }).click();
  await expect(previewDialog).toHaveCount(0);
  await expect(previewButton).toBeFocused();
  await expect(page.locator("body")).toContainText("Direct response to: Describe this image");
});

test("External Agent stages arbitrary files and downloads them only on request", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
  });
  await mockAvailableAgentAdapters(page);
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "external_agent");
    window.localStorage.setItem("hecate.agentAdapterID", "claude_code");
    window.localStorage.setItem("hecate.project", "proj_e2e");
  });

  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");
  await page.getByRole("button", { name: "New Claude Code chat", exact: true }).click();

  const file = {
    name: "browser-report.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("external-agent-report"),
  };
  const picker = page.getByLabel("Choose files");
  await expect(picker).toBeEnabled();
  await expect(picker).not.toHaveAttribute("accept");
  await picker.setInputFiles(file);
  await expect(page.getByRole("button", { name: "Remove browser-report.pdf" })).toBeVisible();
  await page.getByRole("textbox", { name: "Message" }).fill("Review the attached report");
  await page.getByRole("button", { name: "Send message" }).click();

  await expect.poll(() => gateway.chatAttachmentUploads.length).toBe(1);
  const uploaded = gateway.chatAttachmentUploads[0];
  expect(uploaded).toMatchObject({
    filename: "browser-report.pdf",
    media_type: "application/pdf",
    size_bytes: file.buffer.byteLength,
  });
  await expect.poll(() => gateway.chatMessagePayloads.length).toBe(1);
  expect(gateway.chatMessagePayloads[0]).toMatchObject({
    execution_mode: "external_agent",
    attachment_ids: [uploaded?.attachment_id],
  });
  expect(gateway.chatMessagePayloads[0]).not.toHaveProperty("tools_enabled");

  await expect(page.getByRole("group", { name: "Attached files" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Download browser-report.pdf" })).toBeVisible();
  expect(gateway.chatAttachmentContentRequests).toHaveLength(0);

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download browser-report.pdf" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("browser-report.pdf");
  await expect
    .poll(() => gateway.chatAttachmentContentRequests)
    .toContainEqual({
      session_id: "chat-e2e-1",
      attachment_id: uploaded?.attachment_id,
    });
});

test("Existing Hecate Chat falls back to direct chat when the selected model has no tools", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "agent");
    window.localStorage.setItem("hecate.providerFilter", "ollama");
    window.localStorage.setItem("hecate.model", "qwen2.5-coder");
  });
  await mockGatewayAPIs(page, {
    settingsConfig: {
      providers: [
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
    },
  });

  await page.route("/v1/models*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "list",
        data: [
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
      }),
    }),
  );
  await page.route("/hecate/v1/providers/status*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "list",
        data: [
          {
            name: "ollama",
            kind: "local",
            healthy: true,
            status: "healthy",
            default_model: "qwen2.5-coder",
            models: ["qwen2.5-coder", "smollm2:135m"],
            model_count: 2,
          },
        ],
      }),
    }),
  );

  const submittedTurns: Array<Record<string, unknown>> = [];
  let session: Record<string, unknown> = legacyChat({
    id: "chat-no-tools-model-e2e",
    title: "plain model",
    provider: "ollama",
    model: "qwen2.5-coder",
    workspace: "",
    capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
  });
  await page.route("/hecate/v1/chat/sessions", (route) =>
    route.fulfill({ json: { object: "chat_sessions", data: [session] } }),
  );

  await page.route("/hecate/v1/chat/sessions/chat-no-tools-model-e2e/stream", (route) =>
    route.fulfill({ status: 200, contentType: "text/event-stream", body: "" }),
  );
  await page.route("/hecate/v1/chat/sessions/chat-no-tools-model-e2e", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_session", data: session }),
    }),
  );
  await page.route("/hecate/v1/chat/sessions/chat-no-tools-model-e2e/messages", async (route) => {
    const body = await route.request().postDataJSON();
    submittedTurns.push(body);
    session = {
      ...session,
      status: "completed",
      message_count: 2,
      messages: [
        {
          id: "msg-user-direct",
          execution_mode: body.execution_mode || "hecate_task",
          tools_enabled: body.tools_enabled !== false,
          provider: body.provider || "",
          model: body.model,
          role: "user",
          content: body.content,
          created_at: "2026-05-06T10:00:00Z",
        },
        {
          id: "msg-assistant-direct",
          execution_mode: body.execution_mode || "hecate_task",
          tools_enabled: body.tools_enabled !== false,
          provider: body.provider || "",
          model: body.model,
          role: "assistant",
          content: `Direct answer from ${body.model}`,
          status: "completed",
          cost_mode: "provider",
          created_at: "2026-05-06T10:00:01Z",
        },
      ],
    };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_session", data: session }),
    });
  });

  await page.goto("/");
  await page.getByRole("link", { name: /Chat plain model/ }).click();
  await page.waitForSelector(".hecate-activitybar");

  await page.getByRole("button", { name: /model picker/i }).click();
  await page.locator(".dropdown-menu").locator("text=smollm2:135m").first().click();
  await expect(page.getByText("Direct chat · tools unavailable")).toBeVisible();

  await page.getByRole("textbox", { name: "Message" }).fill("tell a joke");
  await page.locator("button[type='submit']").click();
  await expect(page.locator("body")).toContainText("Direct answer from smollm2:135m");

  expect(submittedTurns).toEqual([
    expect.objectContaining({
      tools_enabled: false,
      provider: "ollama",
      model: "smollm2:135m",
      content: "tell a joke",
    }),
  ]);
  expect(submittedTurns[0]).not.toHaveProperty("workspace");
});

test("Hecate Chat separates live guidance from queued turns after refresh", async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "agent");
    window.localStorage.setItem("hecate.chatSessionID", "chat-busy-e2e");
    window.localStorage.setItem(
      "hecate.chatTargetBySessionID",
      JSON.stringify({ "chat-busy-e2e": "model" }),
    );
    window.localStorage.setItem("hecate.project", "proj_e2e_workspace");
  });
  await mockGatewayAPIs(page, {
    settingsConfig: {
      providers: [
        {
          id: "lmstudio",
          name: "LM Studio",
          preset_id: "lmstudio",
          kind: "local",
          protocol: "openai",
          base_url: "http://127.0.0.1:1234/v1",
          enabled: true,
          credential_configured: false,
        },
      ],
      tenants: [],
      api_keys: [],
      policy_rules: [],
    },
  });

  const session = {
    id: "chat-busy-e2e",
    title: "busy tools turn",
    agent_id: "hecate",
    provider: "lmstudio",
    model: "qwen2.5",
    capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
    workspace: "/tmp/hecate-e2e-workspace",
    task_id: "task-busy-e2e",
    latest_run_id: "run-busy-e2e",
    status: "running",
    message_count: 2,
    segments: [
      {
        id: "model:first",
        execution_mode: "hecate_task",
        tools_enabled: false,
        provider: "lmstudio",
        model: "qwen2.5",
        status: "completed",
        message_count: 2,
      },
      {
        id: "task:task-busy-e2e",
        execution_mode: "hecate_task",
        provider: "lmstudio",
        model: "qwen2.5",
        task_id: "task-busy-e2e",
        latest_run_id: "run-busy-e2e",
        status: "running",
        message_count: 1,
      },
    ],
    messages: [
      {
        id: "msg-user",
        execution_mode: "hecate_task",
        segment_id: "task:task-busy-e2e",
        task_id: "task-busy-e2e",
        role: "user",
        content: "inspect",
        created_at: "2026-05-06T10:00:00Z",
      },
      {
        id: "msg-assistant",
        execution_mode: "hecate_task",
        segment_id: "task:task-busy-e2e",
        task_id: "task-busy-e2e",
        run_id: "run-busy-e2e",
        role: "assistant",
        content: "",
        status: "running",
        model: "qwen2.5",
        created_at: "2026-05-06T10:00:01Z",
        activities: [
          {
            id: "hecate_task_run:run-busy-e2e",
            type: "task_run",
            status: "running",
            title: "Backing task",
            detail: "running",
          },
        ],
      },
    ],
  };
  let messagePosts = 0;
  const guidancePosts: Array<{ content: string; client_request_id: string }> = [];
  await page.route("/hecate/v1/tasks/task-busy-e2e/runs/run-busy-e2e/steer", (route) => {
    const payload = route.request().postDataJSON() as {
      content: string;
      client_request_id: string;
    };
    guidancePosts.push(payload);
    return route.fulfill({
      json: {
        object: "task.run.steering",
        data: {
          id: "guidance-e2e",
          content: payload.content,
          status: "pending",
          sequence: 1,
          created_at: "2026-10-27T10:00:00Z",
          replay: false,
        },
      },
    });
  });

  await page.route("/v1/models*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "list",
        data: [
          {
            id: "qwen2.5",
            owned_by: "lmstudio",
            metadata: {
              provider: "lmstudio",
              provider_kind: "local",
              capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
            },
          },
        ],
      }),
    }),
  );
  await page.route("/hecate/v1/chat/sessions", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_sessions", data: [session] }),
    }),
  );
  await page.route("/hecate/v1/chat/sessions/chat-busy-e2e", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_session", data: session }),
    }),
  );
  await page.route("/hecate/v1/chat/sessions/chat-busy-e2e/stream", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: "",
    }),
  );
  await page.route("/hecate/v1/chat/sessions/chat-busy-e2e/approvals*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_approvals", data: [] }),
    }),
  );
  await page.route("/hecate/v1/chat/sessions/chat-busy-e2e/messages", (route) => {
    messagePosts += 1;
    return route.fulfill({ status: 500, body: "send should be blocked by the UI" });
  });

  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");

  await expect(page.getByText("Tools on · /tmp/hecate-e2e-workspace")).toBeVisible();
  await expect(page.getByRole("button", { name: "Fixed model: qwen2.5" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop active task" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open task", exact: true })).toBeVisible();
  await expect(page.getByText("Backing task")).toBeVisible();

  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Inspect before editing");
  await page.getByRole("button", { name: "Send guidance now" }).focus();
  await page.getByRole("button", { name: "Send guidance now" }).press("Enter");
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("");
  expect(guidancePosts).toEqual([
    { content: "Inspect before editing", client_request_id: expect.any(String) },
  ]);
  expect(messagePosts).toBe(0);

  await page.locator("textarea").fill("try direct while busy");
  await expect(page.getByRole("button", { name: "Queue message" })).toBeVisible();
  await page.getByRole("button", { name: "Queue message" }).click();
  await expect(page.getByLabel("Queued messages")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Queued message 1" })).toHaveValue(
    "try direct while busy",
  );
  expect(messagePosts).toBe(0);
});

test("Hecate Chat rehydrates an awaiting-approval task and resolves it after refresh", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "agent");
    window.localStorage.setItem("hecate.chatSessionID", "chat-approval-refresh-e2e");
    window.localStorage.setItem("hecate.project", "proj_e2e_workspace");
  });
  await mockGatewayAPIs(page, {
    settingsConfig: {
      providers: [
        {
          id: "lmstudio",
          name: "LM Studio",
          preset_id: "lmstudio",
          kind: "local",
          protocol: "openai",
          base_url: "http://127.0.0.1:1234/v1",
          enabled: true,
          credential_configured: false,
        },
      ],
      tenants: [],
      api_keys: [],
      policy_rules: [],
    },
  });

  let approvalResolved = false;
  const pendingSession = {
    id: "chat-approval-refresh-e2e",
    title: "approval refresh",
    agent_id: "hecate",
    provider: "lmstudio",
    model: "qwen2.5",
    capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
    workspace: "/tmp/hecate-e2e-workspace",
    task_id: "task-approval-refresh-e2e",
    latest_run_id: "run-approval-refresh-e2e",
    status: "awaiting_approval",
    message_count: 2,
    segments: [
      {
        id: "task:task-approval-refresh-e2e",
        execution_mode: "hecate_task",
        provider: "lmstudio",
        model: "qwen2.5",
        task_id: "task-approval-refresh-e2e",
        latest_run_id: "run-approval-refresh-e2e",
        status: "awaiting_approval",
        message_count: 2,
      },
    ],
    messages: [
      {
        id: "msg-user-approval",
        execution_mode: "hecate_task",
        segment_id: "task:task-approval-refresh-e2e",
        task_id: "task-approval-refresh-e2e",
        role: "user",
        content: "show git diff",
        created_at: "2026-05-06T10:00:00Z",
      },
      {
        id: "msg-assistant-approval",
        execution_mode: "hecate_task",
        segment_id: "task:task-approval-refresh-e2e",
        task_id: "task-approval-refresh-e2e",
        run_id: "run-approval-refresh-e2e",
        role: "assistant",
        content: "",
        status: "awaiting_approval",
        model: "qwen2.5",
        created_at: "2026-05-06T10:00:01Z",
        activities: [
          {
            id: "task:approval:appr-refresh-e2e",
            type: "approval",
            status: "awaiting_approval",
            kind: "agent_loop_tool_call",
            title: "Awaiting approval",
            detail: "Agent requested tools that require approval: git_exec",
            approval_id: "appr-refresh-e2e",
            needs_action: true,
            action_summary: ["git status --short"],
            action_summary_incomplete: false,
          },
          {
            id: "hecate_task_run:run-approval-refresh-e2e",
            type: "task_run",
            status: "awaiting_approval",
            title: "Backing task",
            detail: "awaiting approval",
          },
        ],
      },
    ],
  };
  const completedSession = {
    ...pendingSession,
    status: "completed",
    messages: [
      pendingSession.messages[0],
      {
        ...pendingSession.messages[1],
        content: "The current diff touches ui/e2e/chat.spec.ts.",
        status: "completed",
        activities: [
          {
            id: "task:approval:appr-refresh-e2e",
            type: "approval",
            status: "approved",
            kind: "agent_loop_tool_call",
            title: "Approval approved",
            detail: "git_exec - approved",
            approval_id: "appr-refresh-e2e",
            needs_action: false,
            action_summary: ["git status --short"],
            action_summary_incomplete: false,
          },
          {
            id: "hecate_task_run:run-approval-refresh-e2e",
            type: "task_run",
            status: "completed",
            title: "Backing task",
            detail: "completed",
          },
          {
            id: "model-calls-refresh",
            type: "model_calls",
            status: "completed",
            title: "Thinking",
            detail: "2 model calls completed",
          },
        ],
      },
    ],
    segments: [{ ...pendingSession.segments[0], status: "completed" }],
  };
  const currentSession = () => (approvalResolved ? completedSession : pendingSession);

  await page.route("/v1/models*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "list",
        data: [
          {
            id: "qwen2.5",
            owned_by: "lmstudio",
            metadata: {
              provider: "lmstudio",
              provider_kind: "local",
              capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
            },
          },
        ],
      }),
    }),
  );
  await page.route("/hecate/v1/chat/sessions", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_sessions", data: [currentSession()] }),
    }),
  );
  await page.route("/hecate/v1/chat/sessions/chat-approval-refresh-e2e", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_session", data: currentSession() }),
    }),
  );
  await page.route("/hecate/v1/chat/sessions/chat-approval-refresh-e2e/stream", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: "",
    }),
  );
  await page.route("/hecate/v1/chat/sessions/chat-approval-refresh-e2e/approvals*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_approvals", data: [] }),
    }),
  );
  await page.route(
    "/hecate/v1/tasks/task-approval-refresh-e2e/approvals/appr-refresh-e2e/resolve",
    async (route) => {
      approvalResolved = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          object: "task_approval",
          data: { id: "appr-refresh-e2e", status: "approved" },
        }),
      });
    },
  );

  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");

  await expect(page.getByTestId("hecate-task-approval-banner")).toBeVisible();
  await expect(
    page
      .getByTestId("hecate-task-approval-banner")
      .getByRole("button", { name: "Open task", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();
  await expect(page.getByText("New messages will queue.", { exact: true })).toBeVisible();
  await expect(page.getByText("Review needed", { exact: true })).toBeVisible();
  await expect(page.getByLabel(/segment using qwen2\.5/)).toContainText("Waiting for approval");
  const pending = page.locator("#msg-assistant-approval");
  await expect(pending.locator(".badge").filter({ hasText: "Waiting for approval" })).toBeVisible();
  await expect(pending.getByText(/Waiting for agent output/)).toHaveCount(0);
  await expect(pending.getByText("Message details")).toBeVisible();
  await expect(pending.getByRole("button", { name: "Copy turn debug bundle" })).toHaveCount(0);

  await page.getByRole("button", { name: /Approve Agent tool call/i }).click();
  await expect(page.getByTestId("hecate-task-approval-banner")).toBeHidden();
  await expect(page.locator("body")).toContainText("The current diff touches ui/e2e/chat.spec.ts.");
  await expect(page.getByText("New messages will queue.", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send message" })).toBeVisible();
});

test("configured provider with no models shows troubleshooting, not detected-provider setup", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await mockGatewayAPIs(page, {
    settingsConfig: {
      providers: [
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
    },
  });
  await page.route("/v1/models*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "list", data: [] }),
    }),
  );
  await page.route("/hecate/v1/providers/status*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "provider_status",
        data: [
          {
            name: "ollama",
            kind: "local",
            healthy: true,
            status: "healthy",
            base_url: "http://127.0.0.1:11434/v1",
            models: [],
            model_count: 0,
          },
        ],
      }),
    }),
  );

  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");
  await startPersonalConversation(page);

  await expect(page.getByText("No routable model")).toBeVisible();
  await expect(page.getByText(/refresh Connections after loading a model/)).toBeVisible();
  await expect(page.getByText("Hi, I’m Hecate")).toHaveCount(0);
  await expect(page.getByText("Detected locally")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add Ollama" })).toHaveCount(0);
});

test("selected-model readiness can switch to the backend-suggested fallback model", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await mockGatewayAPIs(page, {
    settingsConfig: {
      providers: [
        {
          id: "anthropic",
          name: "Anthropic",
          preset_id: "anthropic",
          kind: "cloud",
          protocol: "anthropic",
          base_url: "https://api.anthropic.com/v1",
          enabled: true,
          credential_configured: false,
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
        },
      ],
      tenants: [],
      api_keys: [],
      policy_rules: [],
    },
  });
  await page.route("/v1/models*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "list",
        data: [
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
                operator_action: "Add an Anthropic API key, or use a routable fallback.",
                suggested_models: ["gpt-4o-mini"],
              },
            },
          },
          {
            id: "gpt-4o-mini",
            owned_by: "openai",
            metadata: {
              provider: "openai",
              provider_kind: "cloud",
              capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
            },
          },
        ],
      }),
    }),
  );
  await page.route("/hecate/v1/providers/status*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "provider_status",
        data: [
          {
            name: "anthropic",
            kind: "cloud",
            healthy: true,
            status: "healthy",
            models: ["claude-sonnet-4-6"],
            model_count: 1,
            routing_ready: false,
            routing_blocked_reason: "credential_missing",
          },
          {
            name: "openai",
            kind: "cloud",
            healthy: true,
            status: "healthy",
            models: ["gpt-4o-mini"],
            model_count: 1,
            routing_ready: true,
          },
        ],
      }),
    }),
  );
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatToolsEnabled", "false");
    window.localStorage.setItem("hecate.providerFilter", "auto");
    window.localStorage.setItem("hecate.model", "claude-sonnet-4-6");
  });

  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");
  await page.getByRole("button", { name: "New conversation", exact: true }).click();

  await chooseComposerModel(page, "gpt-4o-mini");
  await expect(page.getByRole("button", { name: /model picker/i })).toContainText("gpt-4o-mini");
  await page.locator("textarea").fill("hello");
  await expect(page.locator("button[type='submit']")).toBeEnabled();
});

// External-agent approval happy path. Seeds an active session with one
// pending approval, then exercises the operator path: catch-up refetch
// populates the banner, Review opens the modal, Allow resolves, and the
// banner clears.
test("agent approval banner: review, allow, banner clears", async ({ page }) => {
  await reviewAgentApproval(page, "v1");
});

test("ACP v2 shows the exact command and permits one operation", async ({ page }) => {
  await reviewAgentApproval(page, "v2");
});

async function reviewAgentApproval(page: Page, version: "v1" | "v2") {
  const command = version === "v2";
  const scopeChoices = command ? ["once"] : ["once", "session"];
  // Seed the persisted active session before the page loads, so the
  // dashboard fan-out runs the catch-up refetch on mount.
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatSessionID", "a-e2e-1");
    window.localStorage.setItem("hecate.chatTarget", "external_agent");
  });

  // The dashboard fan-out asks for /hecate/v1/chat/sessions on mount
  // and prunes any stored activeSessionID that isn't in the list. So
  // a-e2e-1 must appear here for the catch-up refetch to fire.
  await page.route("/hecate/v1/chat/sessions", (route) => {
    if (route.request().method() !== "GET") {
      void route.fulfill({ status: 405, body: "" });
      return;
    }
    void route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "chat_sessions",
        data: [
          {
            id: "a-e2e-1",
            title: "E2E approval test",
            agent_id: "codex",
            status: "running",
            message_count: 0,
          },
        ],
      }),
    });
  });

  // Approvals refetch — returns the pending row until the resolve
  // POST fires, then returns an empty list. This matches what a
  // backend would actually do (the row is the source of truth, not
  // the call count) and stays stable under React 19 strict-mode
  // double-fires of the catch-up effect.
  let approvalResolved = false;
  await page.route("/hecate/v1/chat/sessions/a-e2e-1/approvals*", (route) => {
    if (approvalResolved) {
      void route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "list", data: [] }),
      });
      return;
    }
    void route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "list",
        data: [
          {
            id: "ap-e2e-1",
            session_id: "a-e2e-1",
            adapter_id: "codex",
            tool_kind: command ? "shell_exec" : "fs",
            tool_name: command ? "Run checks" : "write_file",
            status: "pending",
            acp_options: [{ option_id: "approve_once", kind: "allow_once", name: "Approve once" }],
            scope_choices: scopeChoices,
            created_at: "2026-04-21T10:00:00Z",
            expires_at: "2026-04-21T10:05:00Z",
          },
        ],
      }),
    });
  });

  await page.route("/hecate/v1/chat/sessions/a-e2e-1/approvals/ap-e2e-1", (route) => {
    void route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "chat_approval",
        data: {
          id: "ap-e2e-1",
          session_id: "a-e2e-1",
          adapter_id: "codex",
          tool_kind: command ? "shell_exec" : "fs",
          tool_name: command ? "Run checks" : "write_file",
          status: "pending",
          acp_options: [{ option_id: "approve_once", kind: "allow_once", name: "Approve once" }],
          scope_choices: scopeChoices,
          operation: command
            ? {
                command: "go test ./...",
                cwd: "/tmp/e2e/subproject",
                description: "Test the edited package",
                tool_call_id: "tool-7",
                terminal_id: "terminal-1",
              }
            : undefined,
          created_at: "2026-04-21T10:00:00Z",
          expires_at: "2026-04-21T10:05:00Z",
        },
      }),
    });
  });

  let resolveCalls = 0;
  let submitted: unknown;
  await page.route("/hecate/v1/chat/sessions/a-e2e-1/approvals/ap-e2e-1/resolve", (route) => {
    submitted = route.request().postDataJSON();
    resolveCalls += 1;
    approvalResolved = true;
    void route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "chat_approval",
        data: {
          id: "ap-e2e-1",
          session_id: "a-e2e-1",
          adapter_id: "codex",
          tool_kind: command ? "shell_exec" : "fs",
          status: "resolved",
          acp_options: [],
          decision: "approve",
          scope: "once",
          path: "operator",
          created_at: "2026-04-21T10:00:00Z",
          expires_at: "2026-04-21T10:05:00Z",
          resolved_at: "2026-04-21T10:00:30Z",
        },
      }),
    });
  });

  // Override the default agent-chat route so the active session
  // resolves to a real record (the default mock returns 404 for any
  // POST/PATCH/etc.; GET-by-id is unstubbed and we want a 200 here).
  await page.route("/hecate/v1/chat/sessions/a-e2e-1", (route) => {
    void route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "chat_session",
        data: {
          id: "a-e2e-1",
          title: "E2E approval test",
          agent_id: "codex",
          workspace: "/tmp/e2e",
          status: "running",
          messages: [],
        },
      }),
    });
  });

  await page.reload();
  await page.waitForSelector(".hecate-activitybar");

  // Pending banner shows up after the catch-up refetch fires.
  const banner = page.getByTestId("agent-approval-banner");
  await expect(banner).toBeVisible();
  await expect(banner.getByTestId("agent-approval-banner-review")).toBeVisible();

  // Click Review — modal opens and fetches the full row.
  await banner.getByTestId("agent-approval-banner-review").click();
  await expect(page.getByTestId("agent-approval-modal-submit")).toBeVisible();
  await expect(page.getByTestId("agent-approval-modal-loading")).toBeHidden();

  if (command) {
    const details = page.getByRole("region", { name: "Operation details" });
    await expect(details).toContainText("Test the edited package");
    await expect(details).toContainText("go test ./...");
    await expect(details).toContainText("/tmp/e2e/subproject");
    await expect(details).toContainText("tool-7");
    await expect(details).toContainText("terminal-1");
    await expect(page.getByTestId("agent-approval-modal-scope-session")).toHaveCount(0);
  }

  // Allow with the seeded defaults.
  await page.getByTestId("agent-approval-modal-submit").click();

  // Modal closes; banner clears (second refetch returned an empty
  // list, and the optimistic remove also fires).
  await expect(page.getByTestId("agent-approval-modal-submit")).toBeHidden();
  await expect(page.getByTestId("agent-approval-banner")).toBeHidden();
  expect(resolveCalls).toBe(1);
  expect(submitted).toMatchObject({
    decision: "approve",
    scope: "once",
    selected_option: "approve_once",
  });
}

test("workspace review keeps Git guidance in the panel without a duplicate notification", async ({
  page,
}) => {
  await openExistingChat(page);
  const guidance = "Review needs a Git checkout. Open Files to browse this folder.";
  const base = "/hecate/v1/chat/sessions/legacy-chat";
  await page.route(base + "/workspace-diff", (route) =>
    route.fulfill({
      status: 400,
      json: {
        error: { type: "invalid_request", message: "private diagnostic", user_message: guidance },
      },
    }),
  );
  await page.route(base + "/workspace-files", (route) =>
    route.fulfill({ json: { data: { workspace: "/tmp/hecate-e2e", files: [] } } }),
  );
  await page.getByRole("button", { name: "Workspace changes" }).click();
  const panel = page.getByLabel("Workspace changes panel");
  await expect(panel.getByRole("tabpanel", { name: "Review" })).toContainText(guidance);
  await expect(page.getByText(guidance, { exact: true })).toHaveCount(1);
  await expect(page.getByText("Could not load the current workspace diff.")).toHaveCount(0);
  await panel.getByRole("tab", { name: "Files" }).click();
  await expect(page.getByText(guidance)).toHaveCount(0);
  await panel.getByRole("tab", { name: "Review" }).click();
  await expect(panel.getByText(guidance)).toBeVisible();
});

test("workspace changes review inspects and discards a current file", async ({ page }) => {
  const readmeDiff = [
    "diff --git a/README.md b/README.md",
    "index 1111111..2222222 100644",
    "--- a/README.md",
    "+++ b/README.md",
    "@@ -1,1 +1,2 @@",
    " old line",
    "+current line",
  ].join("\n");
  const runtimeAPIDiff = [
    "diff --git a/docs/runtime-api.md b/docs/runtime-api.md",
    "index 3333333..4444444 100644",
    "--- a/docs/runtime-api.md",
    "+++ b/docs/runtime-api.md",
    "@@ -1,1 +1,2 @@",
    " existing line",
    "+kept line",
  ].join("\n");
  const runtimeReviewEntry = {
    id: "entry-runtime-working",
    layer: "working_tree",
    path: "docs/runtime-api.md",
    additions: 4,
    deletions: 0,
    status: "modified",
    preview: { kind: "text_diff", content: runtimeAPIDiff },
  };
  const readmeReviewEntry = {
    id: "entry-readme-working",
    layer: "working_tree",
    path: "README.md",
    additions: 2,
    deletions: 1,
    status: "modified",
    preview: { kind: "text_diff", content: readmeDiff },
  };

  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatSessionID", "a-diff-1");
    window.localStorage.setItem("hecate.chatTarget", "external_agent");
  });

  await page.route("/hecate/v1/chat/sessions", (route) => {
    if (route.request().method() !== "GET") {
      void route.fulfill({ status: 405, body: "" });
      return;
    }
    void route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "chat_sessions",
        data: [
          {
            id: "a-diff-1",
            title: "Diff review",
            agent_id: "codex",
            status: "completed",
            message_count: 2,
          },
        ],
      }),
    });
  });

  const sessionBody = {
    object: "chat_session",
    data: {
      id: "a-diff-1",
      title: "Diff review",
      agent_id: "codex",
      workspace: "/tmp/e2e",
      status: "completed",
      messages: [
        { id: "m-user", role: "user", content: "update docs", created_at: "2026-04-21T10:00:00Z" },
        {
          id: "m-agent",
          role: "assistant",
          content: "Updated the docs.",
          agent_id: "codex",
          agent_name: "Codex",
          status: "completed",
          diff_stat:
            "README.md | 3 ++-\ndocs/runtime-api.md | 4 ++++\n2 files changed, 6 insertions(+), 1 deletion(-)",
          diff: readmeDiff,
          created_at: "2026-04-21T10:00:01Z",
        },
      ],
    },
  };

  await page.route("/hecate/v1/chat/sessions/a-diff-1", (route) => {
    void route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(sessionBody),
    });
  });

  await page.route("/hecate/v1/chat/sessions/a-diff-1/approvals*", (route) => {
    void route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "list", data: [] }),
    });
  });

  await page.route("/hecate/v1/chat/sessions/a-diff-1/workspace-diff", (route) => {
    if (route.request().method() === "POST") {
      void route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          object: "chat_workspace_diff",
          data: {
            workspace: "/tmp/e2e",
            revision: "sha256:after-readme",
            diff_stat: "docs/runtime-api.md | 4 ++++\n1 file changed, 4 insertions(+)",
            diff: runtimeAPIDiff,
            has_changes: true,
            files: [
              {
                path: runtimeReviewEntry.path,
                additions: runtimeReviewEntry.additions,
                deletions: runtimeReviewEntry.deletions,
                status: runtimeReviewEntry.status,
              },
            ],
            review_complete: true,
            layers: [
              { kind: "staged", complete: true, files: [] },
              { kind: "working_tree", complete: true, files: [runtimeReviewEntry] },
              { kind: "untracked", complete: true, files: [] },
            ],
            discard: { available: true, revision: "sha256:after-readme" },
          },
        }),
      });
      return;
    }
    void route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "chat_workspace_diff",
        data: {
          workspace: "/tmp/e2e",
          revision: "sha256:reviewed-workspace",
          diff_stat:
            "README.md | 3 ++-\ndocs/runtime-api.md | 4 ++++\n2 files changed, 6 insertions(+), 1 deletion(-)",
          diff: `${readmeDiff}\n${runtimeAPIDiff}`,
          has_changes: true,
          files: [
            {
              path: readmeReviewEntry.path,
              additions: readmeReviewEntry.additions,
              deletions: readmeReviewEntry.deletions,
              status: readmeReviewEntry.status,
            },
            {
              path: runtimeReviewEntry.path,
              additions: runtimeReviewEntry.additions,
              deletions: runtimeReviewEntry.deletions,
              status: runtimeReviewEntry.status,
            },
          ],
          review_complete: true,
          layers: [
            { kind: "staged", complete: true, files: [] },
            {
              kind: "working_tree",
              complete: true,
              files: [runtimeReviewEntry, readmeReviewEntry],
            },
            { kind: "untracked", complete: true, files: [] },
          ],
          discard: { available: true, revision: "sha256:reviewed-workspace" },
        },
      }),
    });
  });

  await page.route("/hecate/v1/chat/sessions/a-diff-1/workspace-files", (route) => {
    void route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "chat_workspace_files",
        data: {
          workspace: "/tmp/e2e",
          files: [
            { path: "README.md", name: "README.md", kind: "file", status: "modified" },
            { path: "docs", name: "docs", kind: "directory" },
            {
              path: "docs/runtime-api.md",
              name: "runtime-api.md",
              kind: "file",
              status: "modified",
            },
          ],
        },
      }),
    });
  });

  let rawPathDiffRequests = 0;
  await page.route("/hecate/v1/chat/sessions/a-diff-1/workspace-diff/files/**", (route) => {
    rawPathDiffRequests += 1;
    void route.fulfill({ status: 500, body: "layered review must not request path URLs" });
  });

  let discardedPaths: string[] | null = null;
  let discardedRevision: string | null = null;
  await page.route("/hecate/v1/chat/sessions/a-diff-1/workspace-diff/revert", async (route) => {
    const request = (await route.request().postDataJSON()) as {
      paths: string[];
      expected_revision: string;
    };
    discardedPaths = request.paths;
    discardedRevision = request.expected_revision;
    void route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "chat_workspace_diff",
        data: {
          workspace: "/tmp/e2e",
          revision: "sha256:after-readme",
          diff_stat: "docs/runtime-api.md | 4 ++++\n1 file changed, 4 insertions(+)",
          diff: runtimeAPIDiff,
          has_changes: true,
          files: [
            {
              path: runtimeReviewEntry.path,
              additions: runtimeReviewEntry.additions,
              deletions: runtimeReviewEntry.deletions,
              status: runtimeReviewEntry.status,
            },
          ],
          review_complete: true,
          layers: [
            { kind: "staged", complete: true, files: [] },
            { kind: "working_tree", complete: true, files: [runtimeReviewEntry] },
            { kind: "untracked", complete: true, files: [] },
          ],
          discard: { available: true, revision: "sha256:after-readme" },
        },
      }),
    });
  });

  await page.reload();
  await page.waitForSelector(".hecate-activitybar");

  await expect(page.getByText("Updated the docs.")).toBeVisible();
  const workspaceChangesButton = page.getByRole("button", { name: "Workspace changes" });
  await expect(workspaceChangesButton).toBeVisible();
  await workspaceChangesButton.click();
  const workspaceChangesPanel = page.getByLabel("Workspace changes panel");
  await expect(
    workspaceChangesPanel.getByRole("region", { name: "Workspace review" }),
  ).toBeInViewport();
  await expect(workspaceChangesPanel.getByText("2 review entries")).toBeVisible();
  await expect(page.getByRole("region", { name: "Staged changes" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Working tree changes" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Untracked changes" })).toBeVisible();
  await expect(page.getByText("Read only")).toHaveCount(2);

  const runtimeDiffPreview = workspaceChangesPanel.getByTestId("workspace-review-diff-preview");
  await expect(runtimeDiffPreview).toBeVisible();
  await expect(runtimeDiffPreview.getByTestId("diff-viewer")).toBeAttached();
  const runtimeReviewed = workspaceChangesPanel.getByRole("checkbox", {
    name: "Mark working tree docs/runtime-api.md as reviewed",
  });
  await runtimeReviewed.focus();
  await page.keyboard.press("Space");
  await expect(workspaceChangesPanel.getByText("1 of 2 previews reviewed")).toBeVisible();
  await workspaceChangesButton.click();
  await expect(workspaceChangesPanel).not.toBeVisible();
  await workspaceChangesButton.click();
  await expect(runtimeReviewed).toBeChecked();
  await workspaceChangesPanel.getByRole("button", { name: "Next unreviewed" }).click();
  const openedReadme = page.getByRole("button", { name: /^Collapse diff README\.md;/ });
  await expect(openedReadme).toBeFocused();
  await page.keyboard.press("Enter");
  const readmeToggle = page.getByRole("button", { name: /^Expand diff README\.md;/ });
  await readmeToggle.focus();
  await page.keyboard.press("Enter");
  const readmeDiffPreview = page.getByRole("region", { name: "diff README.md" });
  await expect(readmeDiffPreview).toBeVisible();
  await expect(readmeDiffPreview.getByTestId("diff-viewer")).toBeAttached();
  await expect.poll(() => rawPathDiffRequests).toBe(0);

  const discardReadme = page.getByRole("button", { name: "Discard README.md" });
  await discardReadme.focus();
  await page.keyboard.press("Enter");
  const confirmDiscardReadme = page.getByRole("button", { name: "Confirm discard README.md" });
  await expect(confirmDiscardReadme).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => discardedPaths).toEqual(["README.md"]);
  await expect.poll(() => discardedRevision).toBe("sha256:reviewed-workspace");
  await expect(workspaceChangesPanel.getByText("1 review entry")).toBeVisible();
  await expect(workspaceChangesPanel.getByText("1 of 1 preview reviewed")).toBeVisible();
  await expect(page.getByRole("button", { name: "Discard README.md" })).toHaveCount(0);
  await expect.poll(() => rawPathDiffRequests).toBe(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(workspaceChangesPanel).toBeFocused();
  await expect(
    workspaceChangesPanel.getByRole("region", { name: "Workspace review" }),
  ).toBeInViewport();
  await expect(page.locator(".chat-main-content")).toHaveCSS("display", "none");
  const reviewTab = page.getByRole("tab", { name: "Review" });
  const filesTab = page.getByRole("tab", { name: "Files" });
  for (const tab of [reviewTab, filesTab]) {
    const box = await tab.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }
  await expect(page.getByRole("textbox", { name: "Search workspace changes" })).toHaveCSS(
    "font-size",
    "16px",
  );

  await filesTab.click();
  const workspaceFileList = page.getByLabel("Workspace file tree");
  await expect(workspaceFileList).toBeVisible();
  await expect(page.getByRole("tree", { name: "Workspace file tree" })).toHaveCount(0);
  await expect(page.getByRole("treeitem")).toHaveCount(0);
  await expect(workspaceFileList.getByRole("button", { name: "Expand folder docs" })).toBeVisible();
});

type ClaudeAdapterFixture = {
  available?: boolean;
  authStatus?: string;
  healthStatus?: "ready" | "auth_required" | "not_installed" | "error";
};

type ExternalAdapterFixture = ClaudeAdapterFixture & {
  id: string;
  name: string;
  command: string;
  args?: string[];
  failedSignIn?: boolean;
};

async function openExternalAgentReadinessFixture(page: Page, fixture: ExternalAdapterFixture) {
  const sessionID = `${fixture.id}-onboarding-e2e`;
  const adapter = {
    id: fixture.id,
    name: fixture.name,
    kind: "acp",
    command: fixture.command,
    args: fixture.args,
    available: fixture.available ?? true,
    status: fixture.available === false ? "missing" : "available",
    error: fixture.available === false ? `${fixture.command} command not found` : undefined,
    description: `Run ${fixture.name} through ACP as a long-lived external coding-agent session supervised by Hecate.`,
    cost_mode: "external",
    auth_status: fixture.authStatus ?? "unknown",
    auth_error:
      fixture.authStatus === "unauthenticated"
        ? `Run ${fixture.command.replace(/\s+.*/, "")} login`
        : undefined,
    executable_trust:
      fixture.available === false
        ? undefined
        : mockExecutableTrust(fixture.id, `/usr/local/bin/${fixture.command}`),
  };
  const status = fixture.available === false ? "not_installed" : (fixture.healthStatus ?? "ready");

  await page.route("/hecate/v1/agent-adapters*", async (route) => {
    const method = route.request().method();
    const url = route.request().url();
    if (method === "POST" && url.includes(`/${fixture.id}/probe`)) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          object: "agent_adapter_probe",
          data: {
            adapter:
              status === "ready"
                ? { ...adapter, auth_status: "ok", auth_error: undefined }
                : adapter,
            health: {
              adapter_id: fixture.id,
              status,
              stage:
                status === "ready"
                  ? "ready"
                  : status === "not_installed"
                    ? "lookup"
                    : "new_session",
              path: fixture.available === false ? undefined : `/usr/local/bin/${fixture.command}`,
              hint:
                status === "auth_required"
                  ? `${fixture.name} needs local sign-in before use.`
                  : undefined,
              error:
                status === "not_installed" ? `${fixture.command} command not found` : undefined,
              duration_ms: 20,
            },
          },
        }),
      });
      return;
    }
    if (method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "agent_adapters", data: [adapter] }),
      });
      return;
    }
    await route.continue();
  });

  const session = {
    id: sessionID,
    title: `${fixture.name} chat`,
    agent_id: fixture.id,
    agent_name: fixture.name,
    driver_kind: "acp",
    native_session_id: `native-${fixture.id}-e2e`,
    project_id: "proj_e2e",
    workspace: "/tmp/hecate-e2e",
    status: fixture.failedSignIn ? "failed" : "idle",
    message_count: fixture.failedSignIn ? 1 : 0,
    config_options: [],
    messages: fixture.failedSignIn
      ? [
          {
            id: "auth-failure",
            role: "assistant",
            agent_id: fixture.id,
            agent_name: fixture.name,
            turn_kind: "external_agent",
            status: "failed",
            agent_failure_kind: "auth_required",
            content: "",
            error: "Review your credentials in Connections.",
          },
        ]
      : [],
    created_at: "2026-05-14T10:00:00Z",
    updated_at: "2026-05-14T10:00:00Z",
  };
  await page.route(/\/hecate\/v1\/chat\/sessions(?:\/.*)?(?:\?.*)?$/, async (route) => {
    const method = route.request().method();
    const path = new URL(route.request().url()).pathname;
    if (method === "GET" && path === "/hecate/v1/chat/sessions") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "chat_sessions", data: [session] }),
      });
      return;
    }
    if (method === "GET" && path === `/hecate/v1/chat/sessions/${sessionID}`) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "chat_session", data: session }),
      });
      return;
    }
    if (method === "GET" && path === `/hecate/v1/chat/sessions/${sessionID}/stream`) {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "" });
      return;
    }
    if (method === "GET" && path === `/hecate/v1/chat/sessions/${sessionID}/approvals`) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "chat_approvals", data: [] }),
      });
      return;
    }
    await route.continue();
  });

  await page.addInitScript(
    ({ adapterID, chatSessionID }) => {
      window.localStorage.setItem("hecate.chatTarget", "external_agent");
      window.localStorage.setItem("hecate.agentAdapterID", adapterID);
      window.localStorage.setItem("hecate.project", "proj_e2e");
      window.localStorage.setItem("hecate.chatSessionID", chatSessionID);
    },
    { adapterID: fixture.id, chatSessionID: sessionID },
  );
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");
  await expect(page.getByText(fixture.name).first()).toBeVisible();
}

for (const fixture of [
  {
    id: "grok_build",
    name: "Grok Build",
    command: "grok",
  },
  { id: "deepseek_harness", name: "DeepSeek Harness", command: "dsh" },
  { id: "gemini_cli", name: "Gemini CLI", command: "gemini" },
  { id: "mistral_vibe", name: "Mistral Vibe", command: "vibe-acp" },
]) {
  test(`failed ${fixture.name} sign-in opens the matching Connections row without launching anything`, async ({
    page,
  }) => {
    const mutations: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "POST" && /^\/hecate\/v1\/(agent-adapters|chat)\//.test(path)) {
        mutations.push(path);
      }
    });
    await openExternalAgentReadinessFixture(page, { ...fixture, failedSignIn: true });
    const button = page.getByRole("button", { name: `Open ${fixture.name} sign-in settings` });
    await button.press("Enter");
    await expect(page.getByTestId(`external-agents-adapter-${fixture.id}`)).toBeVisible();
    expect(mutations).toEqual([]);
  });
}

async function openClaudeExternalAgent(page: Page, fixture: ClaudeAdapterFixture = {}) {
  const adapter = {
    id: "claude_code",
    name: "Claude Code",
    kind: "acp",
    command: "claude",
    embedded: true,
    available: fixture.available ?? true,
    status: fixture.available === false ? "missing" : "available",
    error: fixture.available === false ? "claude command not found" : undefined,
    description:
      "Run Claude Code through Hecate's built-in Go ACP adapter as an external coding-agent session supervised by Hecate.",
    cost_mode: "external",
    auth_status: fixture.authStatus ?? "unknown",
    auth_error: fixture.authStatus === "unauthenticated" ? "Run claude /login" : undefined,
    executable_trust:
      fixture.available === false
        ? undefined
        : mockExecutableTrust("claude_code", "/usr/local/bin/claude"),
    claude_code_cli:
      fixture.available === false
        ? { available: false }
        : { available: true, path: "/usr/local/bin/claude" },
  };

  await page.route("/hecate/v1/agent-adapters*", async (route) => {
    const method = route.request().method();
    const url = route.request().url();
    if (method === "POST" && url.includes("/claude_code/probe")) {
      const status =
        fixture.available === false ? "not_installed" : (fixture.healthStatus ?? "ready");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          object: "agent_adapter_probe",
          data: {
            adapter:
              status === "ready"
                ? { ...adapter, auth_status: "ok", auth_error: undefined }
                : adapter,
            health: {
              adapter_id: "claude_code",
              status,
              stage:
                status === "ready"
                  ? "ready"
                  : status === "not_installed"
                    ? "lookup"
                    : "new_session",
              path: fixture.available === false ? undefined : "/usr/local/bin/claude",
              hint: status === "auth_required" ? "Claude Code isn't signed in." : undefined,
              error: status === "not_installed" ? "claude command not found" : undefined,
              duration_ms: 20,
            },
          },
        }),
      });
      return;
    }
    if (method === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "agent_adapters", data: [adapter] }),
      });
      return;
    }
    await route.continue();
  });

  const session = {
    id: "claude-code-onboarding-e2e",
    title: "Claude Code chat",
    agent_id: "claude_code",
    agent_name: "Claude Code",
    driver_kind: "acp",
    native_session_id: "native-claude-code-e2e",
    project_id: "proj_e2e",
    workspace: "/tmp/hecate-e2e",
    status: "idle",
    message_count: 0,
    config_options: [],
    messages: [],
    created_at: "2026-05-14T10:00:00Z",
    updated_at: "2026-05-14T10:00:00Z",
  };
  await page.route("/hecate/v1/chat/sessions*", async (route) => {
    const method = route.request().method();
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (method === "GET" && path === "/hecate/v1/chat/sessions") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "chat_sessions", data: [session] }),
      });
      return;
    }
    if (
      method === "GET" &&
      path.startsWith("/hecate/v1/chat/sessions/claude-code-onboarding-e2e") &&
      !path.endsWith("/stream") &&
      !path.endsWith("/approvals")
    ) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "chat_session", data: session }),
      });
      return;
    }
    if (method === "GET" && path === "/hecate/v1/chat/sessions/claude-code-onboarding-e2e/stream") {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "" });
      return;
    }
    if (
      method === "GET" &&
      path === "/hecate/v1/chat/sessions/claude-code-onboarding-e2e/approvals"
    ) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "chat_approvals", data: [] }),
      });
      return;
    }
    await route.continue();
  });
  await page.route("/hecate/v1/chat/sessions/claude-code-onboarding-e2e", async (route) => {
    if (route.request().method() !== "GET") {
      await route.fulfill({ status: 405, body: "" });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_session", data: session }),
    });
  });
  await page.route("/hecate/v1/chat/sessions/claude-code-onboarding-e2e/stream", (route) =>
    route.fulfill({ status: 200, contentType: "text/event-stream", body: "" }),
  );
  await page.route("/hecate/v1/chat/sessions/claude-code-onboarding-e2e/approvals*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "chat_approvals", data: [] }),
    }),
  );

  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "external_agent");
    window.localStorage.setItem("hecate.agentAdapterID", "claude_code");
    window.localStorage.setItem("hecate.project", "proj_e2e");
    window.localStorage.setItem("hecate.chatSessionID", "claude-code-onboarding-e2e");
  });
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");
  await expect(page.getByText("Claude Code").first()).toBeVisible();
}

test("Claude Code setup appears when the adapter is not installed", async ({ page }) => {
  await openClaudeExternalAgent(page, { available: false, healthStatus: "not_installed" });

  await expect(page.getByText("Claude Code is unavailable")).toBeVisible();
  await expect(page.getByText(/Install Claude Code, then sign in with Claude Code/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Install" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Auth" })).toBeVisible();
  await page.locator("textarea").fill("hello from Claude Code");
  await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();
});

test("Claude Code setup is cleared after a ready probe", async ({ page }) => {
  await openClaudeExternalAgent(page, {
    available: true,
    authStatus: "unknown",
    healthStatus: "ready",
  });

  await expect(page.getByText("Set up Claude Code")).toHaveCount(0);
  await expect(page.locator("textarea")).toBeVisible();
});

test("Claude Code cached auth guidance does not block a prepared session", async ({ page }) => {
  await openClaudeExternalAgent(page, {
    available: true,
    authStatus: "unauthenticated",
    healthStatus: "auth_required",
  });

  await expect(page.getByText("Set up Claude Code")).toHaveCount(0);
  await page.locator("textarea").fill("hello from Claude Code");
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
});

test("Gemini CLI cached auth guidance does not block a prepared session", async ({ page }) => {
  await openExternalAgentReadinessFixture(page, {
    id: "gemini_cli",
    name: "Gemini CLI",
    command: "gemini",
    available: true,
    authStatus: "unauthenticated",
    healthStatus: "auth_required",
  });

  await expect(page.getByText("Set up Gemini CLI")).toHaveCount(0);
  await page.locator("textarea").fill("hello from Gemini CLI");
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
});

test("Grok Build cached auth guidance does not block a prepared session", async ({ page }) => {
  await openExternalAgentReadinessFixture(page, {
    id: "grok_build",
    name: "Grok Build",
    command: "grok",
    args: ["--no-auto-update", "agent", "stdio"],
    available: true,
    authStatus: "unauthenticated",
    healthStatus: "auth_required",
  });

  await expect(page.getByText("Set up Grok Build")).toHaveCount(0);
  await page.locator("textarea").fill("hello from Grok Build");
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
});

test("Claude Code chat is enabled when local CLI auth is verified", async ({ page }) => {
  await openClaudeExternalAgent(page, {
    available: true,
    authStatus: "ok",
    healthStatus: "ready",
  });

  await expect(page.getByText("Set up Claude Code")).toHaveCount(0);
  await expect(page.locator("textarea")).toBeVisible();
  await page.locator("textarea").fill("hello from Claude Code");
  await expect(page.locator("button[type='submit']")).toBeEnabled();
});

test("ACP v2 keeps background activity live and stops only the selected terminal", async ({
  page,
}) => {
  await mockAvailableAgentAdapters(page);
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.chatTarget", "external_agent");
    window.localStorage.setItem("hecate.agentAdapterID", "claude_code");
    window.localStorage.setItem("hecate.chatSessionID", "chat-stops");
    window.localStorage.setItem("hecate.project", "proj_e2e");
  });
  const stops: unknown[] = [];
  let broadStops = 0;
  const dispatch = "Dispatch approved tools from model call 1";
  const activity = {
    id: "terminal:term",
    type: "terminal",
    title: "Build_release_preview_for_the_application_workspace",
    status: "running",
    live: true,
    cancel_token: "opaque",
    detail: "go build",
  };
  const session = {
    id: "chat-stops",
    title: "Build project",
    agent_id: "claude_code",
    agent_name: "Claude Code",
    driver_kind: "acp",
    native_session_id: "native-claude",
    project_id: "proj_e2e",
    workspace: "/tmp/hecate-e2e",
    status: "completed",
    message_count: 2,
    config_options: [],
    messages: [
      {
        id: "m1",
        role: "user",
        turn_kind: "external_agent",
        content: "Run a build",
        created_at: "2026-10-19T13:00:00Z",
      },
      {
        id: "m2",
        role: "assistant",
        turn_kind: "external_agent",
        execution_mode: "external_agent",
        agent_id: "claude_code",
        agent_name: "Claude Code",
        status: "completed",
        content: "Build started.",
        activities: [
          { type: "control", title: dispatch, status: "completed" },
          activity,
          { type: "completed", title: "Done", status: "completed" },
        ],
        created_at: "2026-10-19T13:00:02Z",
      },
    ],
    created_at: "2026-10-19T13:00:00Z",
    updated_at: "2026-10-19T13:00:02Z",
  };
  const snapshot = { object: "chat_session", data: session };
  await page.route("/hecate/v1/chat/sessions", (route) =>
    route.fulfill({
      json: { object: "chat_sessions", data: [{ ...session, messages: undefined }] },
    }),
  );
  await page.route("/hecate/v1/chat/sessions/chat-stops", (route) =>
    route.fulfill({ json: snapshot }),
  );
  await page.route("/hecate/v1/chat/sessions/chat-stops/approvals*", (route) =>
    route.fulfill({ json: { object: "chat_approvals", data: [] } }),
  );
  await page.route("/hecate/v1/chat/sessions/chat-stops/stream", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: "event: snapshot\ndata: " + JSON.stringify(snapshot) + "\n\n",
    }),
  );
  await page.route("/hecate/v1/chat/sessions/chat-stops/cancel", (route) => {
    broadStops++;
    return route.fulfill({ status: 409 });
  });
  await page.route("/hecate/v1/chat/sessions/chat-stops/activities/cancel", (route) => {
    stops.push(route.request().postDataJSON());
    activity.live = false;
    activity.status = "cancelled";
    activity.cancel_token = "";
    activity.detail = "Build stopped";
    return route.fulfill({ status: 202, json: { accepted: true } });
  });
  await page.goto("/");
  const button = page.getByRole("button", { name: `Stop terminal ${activity.title}` });
  await expect(button).toBeVisible();
  await expect(page.locator("textarea").first()).toBeEnabled();
  await page.setViewportSize({ width: 320, height: 600 });
  const timeline = page.locator("details").filter({ has: button });
  await expect(timeline).toBeVisible();
  for (const label of [dispatch, activity.title]) {
    const text = timeline.getByText(label, { exact: true });
    await expect(text).toBeVisible();
    expect(
      await text.evaluate((element) => {
        const bounds = element.closest("details")!.getBoundingClientRect();
        const rect = element.getBoundingClientRect();
        return (
          rect.left >= bounds.left &&
          rect.right <= bounds.right &&
          element.scrollWidth <= element.clientWidth + 1
        );
      }),
      label,
    ).toBe(true);
  }
  await expect(button).toBeInViewport();
  const stop = await button.boundingBox();
  const title = await timeline.getByText(activity.title, { exact: true }).boundingBox();
  expect(title!.x + title!.width).toBeLessThanOrEqual(stop!.x);
  await button.click();
  await expect(page.getByText("Build stopped")).toBeVisible();
  await expect(button).toHaveCount(0);
  expect(stops).toEqual([
    { message_id: "m2", activity_id: "terminal:term", cancel_token: "opaque" },
  ]);
  expect(broadStops).toBe(0);
});
