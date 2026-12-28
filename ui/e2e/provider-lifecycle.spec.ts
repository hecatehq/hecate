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
  await expect(page.getByRole("button", { name: "Connect a model" })).toBeVisible();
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
  const add = page.getByRole("button", { name: "Add provider", exact: true });
  await expect(add).toBeInViewport();
  await page.getByRole("button", { name: "Back to teammates" }).click();
  await expect(page.getByRole("button", { name: "Connect a model" })).toBeVisible();
  await page.getByRole("button", { name: "Close teammates sidebar" }).click();
  await add.click();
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
  const agents = page.getByText("Use a coding agent instead");
  await expect(page.getByRole("button", { name: "Review Claude Code" })).toHaveCount(0);
  await agents.press("Enter");
  await page.getByRole("button", { name: "Review Claude Code" }).click();
  await expectConnectionsWorkspace(page);
  await expect(page.getByTestId("external-agents-adapter-claude_code")).toBeFocused();
  await page.getByRole("link", { name: "Teammates" }).click();
  await agents.click();
  await page.getByRole("button", { name: "Select Grok Build" }).click();
  await expect(page.getByRole("button", { name: "Choose folder for Grok Build" })).toBeVisible();
  expect(writes).toEqual([]);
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
  await page.getByRole("button", { name: "Add provider", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Cloud", exact: true }).click();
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
  await expect(page.getByRole("textbox", { name: "Search conversations" })).toHaveCount(0);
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
