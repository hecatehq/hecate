import {
  expect,
  test,
  mockExecutableTrust,
  MOCK_TOOL_MODELS,
  MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
  mockGatewayAPIs,
} from "./fixtures";
import type { Page } from "@playwright/test";

// Teammates and Connections share provider setup. Connections also owns removal.
// Pure UI — relies on the stateful create/delete mocks in fixtures.ts.

async function expectComposerNotRunnable(page: Page) {
  if ((await page.locator("textarea").count()) > 0) {
    await expect(page.locator("button[type='submit']")).toBeDisabled();
  }
}

async function expectConnectionsWorkspace(page: Page) {
  await expect(
    page.getByRole("main").getByRole("heading", { level: 1, name: "Connections", exact: true }),
  ).toBeVisible();
}

test("adding and deleting a provider keeps chat available", async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");

  // Provider setup is available before creating a conversation.
  await expect(page.getByRole("button", { name: "Set up Hecate" })).toBeVisible();
  await expect(page.getByText(/Hi, I’m Hecate/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Open Connections/i })).toBeVisible();
  await expectComposerNotRunnable(page);

  // Move to Connections and add Ollama.
  await page.locator(".hecate-activitybar [aria-label^='Connections']").click();
  await expectConnectionsWorkspace(page);
  await page
    .getByRole("button", { name: /add provider/i })
    .first()
    .click();
  const dlg = page.getByRole("dialog");
  await dlg.getByRole("button", { name: "Local", exact: true }).click();
  await dlg.getByText("Ollama", { exact: true }).click();
  await dlg.getByRole("button", { name: "Add provider", exact: true }).click();
  await expect(page.locator("tbody tr", { hasText: "Ollama" })).toBeVisible();

  // Switch to Teammates — the provider-specific troubleshooting surface replaces
  // the first-run provider discovery once configuration exists but no models
  // are routable yet.
  await page.locator(".hecate-activitybar [aria-label^='Teammates']").click();
  await expect(page.getByText(/Load a model in Ollama/)).toBeVisible();
  await expectComposerNotRunnable(page);

  // Back to Connections, delete the row.
  await page.locator(".hecate-activitybar [aria-label^='Connections']").click();
  await expectConnectionsWorkspace(page);
  await page.getByTitle("Remove Ollama").click();
  await expect(page.getByRole("dialog", { name: "Remove provider?" })).toBeVisible();
  await page
    .getByRole("dialog", { name: "Remove provider?" })
    .getByRole("button", { name: "Remove provider", exact: true })
    .click();
  await expect(page.locator("tbody tr", { hasText: "Ollama" })).toHaveCount(0);

  // Teammates remains available after deleting the only configured provider by
  // returning to the same first-run setup surface.
  await page.locator(".hecate-activitybar [aria-label^='Teammates']").click();
  await expect(page.getByText(/Hi, I’m Hecate/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Open Connections/i })).toBeVisible();
  await expectComposerNotRunnable(page);
});

test("first-run setup stays reachable on a phone and adds a provider in place", async ({
  page,
}) => {
  const sessions: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/chat/sessions"))
      sessions.push(request.url());
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/teammates");
  const add = page.getByRole("button", { name: "Local model", exact: true });
  await expect(add).toBeInViewport();
  await page.getByRole("button", { name: "Back to teammates" }).click();
  await expect(page.getByRole("button", { name: "Set up Hecate" })).toBeVisible();
  await page.getByRole("button", { name: "Set up Hecate" }).click();
  await expect(page.getByRole("heading", { name: "Hi, I’m Hecate" })).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await add.click();
  await page.getByRole("button", { name: "Browse local providers" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Ollama", { exact: true }).click();
  await dialog.getByRole("button", { name: "Add provider", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/teammates$/);
  await expect(page.getByText("Load a model in Ollama")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open Connections" })).toBeVisible();
  const refresh = page.getByRole("button", { name: "Refresh models" });
  let attempts = 0;
  await page.route("/v1/models*", (route) => {
    if (new URL(route.request().url()).searchParams.get("refresh") === "1") {
      attempts++;
      if (attempts === 1) return route.fulfill({ status: 503 });
    }
    const model = {
      id: "local-tools",
      owned_by: "ollama",
      metadata: {
        provider: "ollama",
        provider_kind: "local",
        capabilities: { tool_calling: "basic", source: "catalog" },
      },
    };
    return route.fulfill({ json: { object: "list", data: attempts >= 3 ? [model] : [] } });
  });
  await refresh.click();
  await expect(page.getByText(/Couldn’t refresh models/)).toBeVisible();
  await refresh.click();
  await expect(page.getByText(/No models available yet/)).toBeVisible();
  await refresh.click();
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(message).toBeFocused();
  await expect(page.getByRole("button", { name: /Model picker: local-tools/i })).toBeVisible();
  await page.reload();
  await expect(message).toBeVisible();
  expect(attempts).toBe(3);
  expect(sessions).toEqual([]);
});

test("first-run agent choices lead to the exact app review or folder without launching", async ({
  page,
}) => {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/(agent-adapters|chat)\//.test(request.url()))
      writes.push(request.url());
  });
  await page.route("/hecate/v1/agent-adapters*", (route) =>
    route.fulfill({
      json: {
        object: "agent_adapters",
        data: [
          ["grok_build", "Grok Build", "grok"],
          ["claude_code", "Claude Code", "claude"],
        ].map(([id, name, command]) => ({
          id,
          name,
          command,
          kind: "acp",
          available: true,
          status: "available",
          cost_mode: "external",
          executable_trust: mockExecutableTrust(
            id,
            "/usr/local/bin/" + command,
            id === "grok_build" ? "approved" : "unapproved",
          ),
        })),
      },
    }),
  );
  await page.goto("/teammates");
  const agents = page.getByRole("button", { name: "Coding agent", exact: true });
  await expect(page.getByRole("button", { name: "Review Claude Code" })).toHaveCount(0);
  await agents.press("Enter");
  await page.getByRole("button", { name: "Review Claude Code" }).click();
  await expectConnectionsWorkspace(page);
  await expect(page.getByTestId("external-agents-adapter-claude_code")).toBeFocused();
  await page.getByRole("link", { name: "Teammates" }).click();
  await agents.click();
  await page.getByRole("button", { name: "Select Grok Build" }).click();
  await expect(page.getByRole("button", { name: "Choose folder for Grok Build" })).toBeVisible();
  await expect(page.getByText("Powered by Grok Build")).toBeVisible();
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route("/hecate/v1/agent-adapters*", async (route) => {
    await gate;
    await route.fallback();
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByRole("link", { name: "Teammates", exact: true })).toBeVisible();
  resume();
  await expect(page.getByText("Powered by Grok Build")).toBeVisible();
  await page.route("/hecate/v1/workspace-dialog", (route) =>
    route.fulfill({ json: { object: "workspace_dialog", data: { path: "/tmp/agent-first" } } }),
  );
  await page.getByRole("button", { name: "Choose folder", exact: true }).click();
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(composer).toBeVisible();
  await expect(page.getByText("/tmp/agent-first", { exact: true }).first()).toBeVisible();
  await composer.fill("Help me plan this change");
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Change setup" })).toHaveCount(0);
  await composer.fill("");
  await page.getByRole("button", { name: "Change setup" }).click();
  await expect(agents).toBeVisible();
  await agents.click();
  await page.getByRole("button", { name: "Select Grok Build" }).click();
  await expect(page.getByRole("button", { name: "Choose folder", exact: true })).toBeVisible();
  expect(writes).toEqual([]);
});

async function routeApprovedGrok(page: Page) {
  await page.route("/hecate/v1/agent-adapters*", (route) =>
    route.fulfill({
      json: {
        object: "agent_adapters",
        data: [
          {
            id: "grok_build",
            name: "Grok Build",
            command: "grok",
            kind: "acp",
            available: true,
            status: "available",
            cost_mode: "external",
            executable_trust: mockExecutableTrust("grok_build", "/usr/local/bin/grok", "approved"),
          },
        ],
      },
    }),
  );
  await page.route("/hecate/v1/workspace-dialog", (route) =>
    route.fulfill({ json: { object: "workspace_dialog", data: { path: "/tmp/work" } } }),
  );
}

test("a failed discovery on reload keeps the chosen coding agent", async ({ page }) => {
  await routeApprovedGrok(page);
  await page.goto("/teammates");
  await page.getByRole("button", { name: "Coding agent", exact: true }).click();
  await page.getByRole("button", { name: "Select Grok Build" }).click();
  await expect(page.getByText("Powered by Grok Build")).toBeVisible();
  let offline = true;
  await page.route("/hecate/v1/agent-adapters*", (route) =>
    offline ? route.fulfill({ status: 503 }) : route.fallback(),
  );
  await page.reload();
  await expect(page.getByRole("heading", { name: "Couldn’t load coding agents" })).toBeVisible();
  offline = false;
  await page.reload();
  await expect(page.getByText("Powered by Grok Build")).toBeVisible();
});

test("starting a coding agent from the sidebar keeps the first draft without sending", async ({
  page,
}) => {
  await routeApprovedGrok(page);
  const posts: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/messages")) posts.push(req.url());
  });
  await page.goto("/teammates");
  await page.getByRole("button", { name: "Coding agent", exact: true }).click();
  await page.getByRole("button", { name: "Select Grok Build" }).click();
  await page.getByRole("button", { name: "Choose folder", exact: true }).click();
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.fill("Remember the unsent draft");
  const create = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/chat/sessions"),
  );
  await page.getByRole("button", { name: "New Grok Build chat", exact: true }).click();
  const session = (await create).postDataJSON();
  expect(session).toMatchObject({ agent_id: "grok_build", workspace: "/tmp/work" });
  expect(session.title).not.toContain("Remember the unsent draft");
  await expect(page.getByText(/^Powered by Grok Build ·/)).toBeVisible();
  await expect(box).toHaveValue("Remember the unsent draft");
  expect(posts).toEqual([]);
});

test("phone sends its first message through the chosen coding agent with no provider", async ({
  page,
}) => {
  const unexpected: string[] = [];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("/hecate/v1/agent-adapters*", (route) =>
    route.fulfill({
      json: {
        object: "agent_adapters",
        data: [
          {
            id: "claude_code",
            name: "Claude Code",
            command: "claude",
            kind: "acp",
            available: true,
            status: "available",
            cost_mode: "external",
            executable_trust: mockExecutableTrust(
              "claude_code",
              "/usr/local/bin/claude",
              "approved",
            ),
          },
        ],
      },
    }),
  );
  let folder = "/tmp/wrong-folder";
  await page.route("/hecate/v1/workspace-dialog", (route) =>
    route.fulfill({ json: { object: "workspace_dialog", data: { path: folder } } }),
  );
  page.on("request", (req) => {
    if (
      req.method() === "POST" &&
      /settings\/providers|agent-adapters|\/v1\/(chat\/completions|messages)/.test(req.url())
    )
      unexpected.push(req.url());
  });
  await page.goto("/teammates");
  await page.getByRole("button", { name: "Coding agent", exact: true }).click();
  await page.getByRole("button", { name: "Select Claude Code" }).click();
  await page.getByRole("button", { name: "Choose folder", exact: true }).click();
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(box).toBeInViewport();
  await expect(page.getByText("/tmp/wrong-folder", { exact: true }).first()).toBeVisible();
  folder = "/tmp/selected-folder";
  await page.getByRole("button", { name: "Change folder", exact: true }).click();
  await expect(page.getByText("/tmp/selected-folder", { exact: true }).first()).toBeVisible();
  await box.fill("Summarize this folder");
  await expect(page.getByRole("button", { name: "Change folder", exact: true })).toHaveCount(0);
  const create = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/chat/sessions"),
  );
  const message = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/messages"),
  );
  await page.getByRole("button", { name: "Send message" }).click();
  const session = (await create).postDataJSON();
  expect(session).toMatchObject({ agent_id: "claude_code", workspace: "/tmp/selected-folder" });
  expect(session).not.toHaveProperty("teammate_id");
  expect((await message).postDataJSON()).toMatchObject({
    content: "Summarize this folder",
    execution_mode: "external_agent",
  });
  await expect(page.getByText(/^Powered by Claude Code ·/)).toBeVisible();
  expect(unexpected).toEqual([]);
});

test("first send keeps the draft and files local if the runtime returns another coding agent", async ({
  page,
}) => {
  const posts: string[] = [];
  await routeApprovedGrok(page);
  await page.route("/hecate/v1/chat/sessions", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          json: {
            object: "chat_session",
            data: { id: "other", agent_id: "claude_code", workspace: "/tmp/work" },
          },
        })
      : route.fallback(),
  );
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().includes("/chat/sessions"))
      posts.push(req.url() + " " + req.postData());
  });
  await page.goto("/teammates");
  await page.getByRole("button", { name: "Coding agent", exact: true }).click();
  await page.getByRole("button", { name: "Select Grok Build" }).click();
  await page.getByRole("button", { name: "Choose folder", exact: true }).click();
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.fill("Keep the notes private");
  await page.getByLabel("Choose files").setInputFiles({
    name: "notes.md",
    mimeType: "text/plain",
    buffer: Buffer.from("private file"),
  });
  await expect(page.getByRole("button", { name: "Remove notes.md" })).toBeVisible();
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText(/did not confirm the selected coding agent/).first()).toBeVisible();
  await expect(box).toHaveValue("Keep the notes private");
  await expect(page.getByRole("button", { name: "Remove notes.md" })).toBeVisible();
  expect(posts).toHaveLength(1);
  expect(posts[0]).not.toMatch(/Keep the notes|notes.md|private file/);
});

test("saving a tool-capable cloud provider returns to the first message without sending it", async ({
  page,
}) => {
  const sessions: string[] = [];
  let created = false;
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    if (request.url().endsWith("/settings/providers")) created = true;
    if (request.url().includes("/chat/sessions")) sessions.push(request.url());
  });
  await page.route("/v1/models*", (route) =>
    route.fulfill({
      json: {
        object: "list",
        data: created
          ? MOCK_TOOL_MODELS.filter((model) => model.metadata?.provider === "anthropic")
          : [],
      },
    }),
  );
  await page.goto("/teammates");
  const cloud = page.getByRole("button", { name: "Cloud model", exact: true });
  const search = page.getByRole("textbox", { name: "Search teammates and conversations" });
  await expect(cloud).toBeVisible();
  await expect(search).toHaveCount(0);
  await cloud.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("searchbox", { name: "Search providers" })).toBeVisible();
  await dialog.getByText("Anthropic", { exact: true }).click();
  await dialog.locator("input[type='password']").fill("fixture-key");
  await dialog.getByRole("button", { name: "Add provider", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/teammates$/);
  await expect(
    page.getByRole("button", { name: /Model picker: claude-sonnet-4-6/i }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "What should we work on?" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Work policy · Default" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(search).toBeVisible();
  await expect(page.getByRole("button", { name: "Profile for Hecate" })).toBeVisible();
  await page.getByRole("textbox", { name: "Message" }).fill("Help me write a checklist");
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  expect(sessions).toEqual([]);
});

test("switching away from an empty local provider clears its refresh error without sending", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    models: MOCK_TOOL_MODELS.filter((model) => model.metadata?.provider === "anthropic"),
  });
  await page.goto("/teammates");
  const picker = page.getByRole("button", { name: /Provider picker:/ });
  await picker.click();
  await page.getByRole("option", { name: "Ollama" }).click();
  await expect(page.getByRole("heading", { name: "Load a model in Ollama" })).toBeVisible();
  await page.route("/v1/models?refresh=1", (route) => route.fulfill({ status: 503 }));
  await page.getByRole("button", { name: "Refresh models" }).click();
  await expect(page.getByText(/Couldn’t refresh models/)).toBeVisible();
  await picker.click();
  await page.getByRole("option", { name: "OpenAI" }).click();
  await expect(page.getByRole("heading", { name: "Hecate needs a model" })).toBeVisible();
  await expect(page.getByText(/Couldn’t refresh models/)).toHaveCount(0);
  await picker.click();
  await page.getByRole("option", { name: "Anthropic" }).click();
  await expect(
    page.getByRole("button", { name: /Model picker: claude-sonnet-4-6/i }),
  ).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeEditable();
  expect(gateway.chatMessagePayloads).toEqual([]);
});
