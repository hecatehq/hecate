import type { Page } from "@playwright/test";

import {
  expect,
  mockGatewayAPIs,
  MOCK_PROJECTS,
  MOCK_TOOL_MODELS,
  MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
  test,
} from "./fixtures";

test("start and reopen a teammate conversation without inheriting tools-off or project settings", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const teammates = [{ id: "teammate_1", name: "Athena" }];
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    projects: [],
    teammates,
    models: MOCK_TOOL_MODELS,
  });
  await page.addInitScript(() => {
    localStorage.setItem("hecate.chatToolsEnabled", "false");
    localStorage.setItem("hecate.agentWorkspaceMode", "in_place");
    localStorage.setItem("hecate.systemPrompt", "Do not copy this instruction");
  });
  await page.goto("/");
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  const request = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/hecate/v1/chat/sessions"),
  );
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  const create = (await request).postDataJSON();
  expect(create).toMatchObject({
    agent_id: "hecate",
    teammate_id: "personal",
    workspace_mode: "persistent",
  });
  expect(create).not.toHaveProperty("project_id");
  expect(create).not.toHaveProperty("workspace");
  await expect(page.getByText("Hecate · Tools required")).toBeVisible();
  await page.getByRole("button", { name: /Model picker:/ }).click();
  await page.getByRole("option", { name: /claude-sonnet-4-6/ }).click();
  await expect(page.getByText("Hecate · Tools on")).toBeVisible();
  await message.fill("Keep these notes");
  await page.getByRole("button", { name: "Send message" }).click();
  const answer = page.getByText("Agent response to: Keep these notes", { exact: true });
  await expect(answer).toBeVisible();
  expect(gateway.chatMessagePayloads).toHaveLength(1);
  expect(gateway.chatMessagePayloads[0]).toMatchObject({
    model: "claude-sonnet-4-6",
    tools_enabled: true,
  });
  expect(gateway.chatMessagePayloads[0]).not.toHaveProperty("workspace");
  expect(gateway.chatMessagePayloads[0].system_prompt).toBeFalsy();
  await message.fill("Private draft");
  await page.getByRole("button", { name: "Profile for Athena" }).click();
  await page
    .getByRole("dialog", { name: "Profile for Athena" })
    .getByRole("button", { name: "New conversation" })
    .click();
  await expect(page.getByText("Athena · Tools on")).toBeVisible();
  await expect(message).toHaveValue("");
  await expect(answer).toHaveCount(0);
  const personal = page.getByRole("link", { name: /Chat .*, Hecate/ });
  await page.getByRole("button", { name: "Resume with Hecate" }).click();
  await expect(answer).toBeVisible();
  await expect(message).toHaveValue("Private draft");
  await page.reload();
  await personal.click();
  await expect(page.getByText("Hecate · Tools on")).toBeVisible();
  await expect(answer).toBeVisible();
  expect(gateway.chatMessagePayloads).toHaveLength(1);
  await message.fill("Continue in the same folder");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Agent response to: Continue in the same folder")).toBeVisible();
  expect(gateway.chatMessagePayloads).toHaveLength(2);
  expect(gateway.chatMessagePayloads[1]).toMatchObject({ tools_enabled: true });
  expect(gateway.chatMessagePayloads[1]).not.toHaveProperty("workspace");
  expect(gateway.chatMessagePayloads[1]).not.toHaveProperty("system_prompt");
});

test("returning from Projects keeps the Personal draft and its sidebar together", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const project = MOCK_PROJECTS[0];
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    models: MOCK_TOOL_MODELS,
    projects: [project],
  });
  await page.route(`/hecate/v1/projects/${project.id}`, (route) =>
    route.fulfill({ json: { object: "project", data: project } }),
  );
  await page.goto("/teammates");
  await page.getByRole("button", { name: /^Profile for / }).click();
  const created = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/hecate/v1/chat/sessions"),
  );
  await page.getByRole("dialog").getByRole("button", { name: "New conversation" }).click();
  expect((await created).postDataJSON()).toMatchObject({ teammate_id: "personal" });
  const conversation = page.getByRole("link", { name: /^Chat / });
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Keep this personal");
  await page.getByRole("link", { name: "Projects", exact: true }).click();
  await expect(page.getByRole("button", { name: "Project roster" })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("hecate.project")))
    .toBe(project.id);

  await page.getByRole("link", { name: "Teammates", exact: true }).click();
  await expect(message).toHaveValue("Keep this personal");
  await expect(page.getByRole("button", { name: "Project No project" })).toBeVisible();
  await expect(conversation).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("hecate.project"))).toBe(project.id);

  await page.getByRole("button", { name: "Expand projects" }).click();
  await page.getByRole("button", { name: "Project E2E workspace", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "New project teammate conversation" }),
  ).toBeVisible();
  await expect(conversation).toHaveCount(0);
  await page.getByRole("button", { name: "Project No project" }).click();
  await conversation.click();
  await expect(message).toHaveValue("Keep this personal");
  expect(gateway.chatMessagePayloads).toEqual([]);
  expect(gateway.chatAttachmentUploads).toEqual([]);
});

test("review a changed Personal work policy without losing or replaying the draft", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const policy = {
    id: "review",
    name: "Review",
    surface: "hecate_chat",
    tools_enabled: true,
    writes_allowed: false,
    network_allowed: false,
    approval_policy: "require",
  };
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    projects: [],
    models: MOCK_TOOL_MODELS,
    teammatePresets: [policy],
  });
  await page.route("/hecate/v1/agent-presets", (route) =>
    route.fulfill({ json: { object: "agent_presets", data: [policy] } }),
  );
  const creates: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/hecate/v1/chat/sessions")) {
      creates.push(req.postDataJSON().agent_preset_id);
    }
  });
  await page.goto("/");
  await page.getByRole("button", { name: /Model picker:/ }).click();
  await page.getByRole("option", { name: /claude-sonnet-4-6/ }).click();
  await page.getByRole("button", { name: "Work policy · Default" }).click();
  const picker = page.getByRole("combobox", { name: "Hecate · Work policy" });
  await picker.focus();
  await picker.selectOption("review");
  policy.writes_allowed = true;
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Keep the draft");
  await message.press("Enter");
  await expect(
    page.getByText(/Refresh work policies and select a policy again/).first(),
  ).toBeVisible();
  await expect(message).toHaveValue("Keep the draft");
  const refresh = page.getByRole("button", { name: "Refresh work policies" });
  await refresh.press("Enter");
  await expect(picker).toHaveAccessibleDescription(/Work policy changed.*Writes allowed/);
  await expect(picker).toHaveAttribute("aria-invalid", "true");
  await expect(refresh).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(picker).toBeFocused();
  await picker.press("r");
  await expect(picker).toHaveValue("review");
  await expect(message).toHaveValue("Keep the draft");
  expect(creates).toEqual([]);
  expect(gateway.chatMessagePayloads).toHaveLength(0);
  await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === "POST" && response.url().endsWith("/messages"),
    ),
    message.press("Enter"),
  ]);
  await expect(page.getByText("Agent response to: Keep the draft", { exact: true })).toBeVisible();
  expect(creates).toEqual(["review"]);
  expect(gateway.chatMessagePayloads).toHaveLength(1);
});

test("recover a removed Personal policy on a phone only after confirming the change", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    projects: [],
    models: MOCK_TOOL_MODELS,
  });
  const policies = [
    {
      id: "review",
      name: "Review permissions for managed workspaces before publishing documentation",
      surface: "hecate_chat",
      tools_enabled: true,
      writes_allowed: false,
      network_allowed: false,
      browser_allowed: true,
      browser_allowed_origins: Array.from(
        { length: 8 },
        (_, index) => `https://host-${index}.example.org`,
      ),
      approval_policy: "require",
    },
  ];
  await page.route("/hecate/v1/agent-presets", (route) =>
    route.fulfill({ json: { object: "agent_presets", data: policies } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: /Model picker:/ }).click();
  await page.getByRole("option", { name: /claude-sonnet-4-6/ }).click();
  await page.getByRole("button", { name: "Work policy · Default" }).click();
  const picker = page.getByRole("combobox", { name: "Hecate · Work policy" });
  await picker.focus();
  await picker.selectOption("review");
  policies.length = 0;
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Keep me");
  await message.press("Enter");
  await expect(
    page.getByText(/Refresh work policies and select a policy again/).first(),
  ).toBeVisible();
  await page.setViewportSize({ width: 320, height: 568 });
  await page.getByRole("button", { name: "Back to teammates" }).click();
  await expect(page.getByRole("button", { name: "Close teammates sidebar" })).toBeVisible();
  await page.getByRole("button", { name: "Refresh work policies" }).click();
  await expect(picker).toHaveAccessibleDescription(/no longer available for Hecate/);
  await expect(picker).toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(picker).toBeFocused();
  await picker.press("d");
  const confirm = page.getByRole("button", { name: "Use policy for draft" });
  await expect(confirm).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toBeFocused();
  await expect(picker).toHaveAttribute("aria-invalid", "true");
  await picker.selectOption("");
  await confirm.click();
  await expect(picker).toHaveValue("");
  await page.getByRole("button", { name: "Close teammates sidebar" }).click();
  await expect(message).toHaveValue("Keep me");
  expect(gateway.chatMessagePayloads).toHaveLength(0);
  await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === "POST" && response.url().endsWith("/messages"),
    ),
    page.getByRole("button", { name: "Send message" }).click(),
  ]);
  await expect(page.getByText("Agent response to: Keep me", { exact: true })).toBeVisible();
  expect(gateway.chatMessagePayloads).toHaveLength(1);
});

test("inspect private teammate work history without sending a message", async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const member = { id: "tm_history", name: "Athena" };
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    projects: [],
    teammates: [member],
  });
  const reads: string[] = [];
  await page.route("**/teammates/tm_history/outcomes?*", (route) => {
    reads.push(new URL(route.request().url()).search);
    return route.fulfill({
      json: {
        object: "teammate_outcomes",
        data: {
          teammate_id: member.id,
          scope: "personal",
          sample_limit: 20,
          outcomes: [
            {
              task_id: "task_history",
              run_id: "run_history",
              kind: "conversation",
              status: "failed",
              started_at: "2026-03-01T10:00:00Z",
              elapsed_ms: 5100,
              provider: "openai",
              model: "review-model",
              execution_profile: "review",
              cost_micros_usd: null,
              total_tokens: null,
              reattempts: 1,
              lesson_delivery: "uncertain",
              tool_group: 1,
            },
            ...Array.from({ length: 5 }, (_, i) => ({
              task_id: "task_" + i,
              run_id: "run_" + i,
              kind: "conversation",
              status: "completed",
              started_at: new Date(Date.UTC(2026, 1, 25 - i)).toISOString(),
              provider: "openai",
              model: "review-model",
              execution_profile: "review",
              tool_group: 1,
              elapsed_ms: 420,
              cost_micros_usd: 1500,
              total_tokens: 90,
              reattempts: 0,
              lesson_delivery: "sent",
            })),
          ],
        },
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Profile for Athena" }).click();
  await page
    .getByRole("dialog", { name: "Profile for Athena" })
    .getByRole("button", { name: "New conversation" })
    .click();
  await expect(page.getByText("Athena · Tools required")).toBeVisible();
  await page.getByRole("button", { name: "Chat settings" }).click();
  const toggle = page.getByRole("button", { name: "Work history for Athena" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(reads).toEqual([]);
  await toggle.press("Enter");
  const history = page.getByRole("region", { name: "Work history for Athena" });
  await expect(history).toContainText("1 failed");
  await expect(history).toContainText("Retries and resumes: 1");
  await history.locator("summary").filter({ hasText: "More first-run failures" }).press("Enter");
  await expect(history.getByRole("row", { name: "Lessons sent 3 2" })).toBeVisible();
  await history.getByText(/Conversation · failed/).click();
  await expect(
    history.locator("details[open]").getByText("review-model", { exact: true }),
  ).toBeVisible();
  await expect(history.getByText("Delivery uncertain")).toBeVisible();
  expect(reads).toEqual(["?scope=personal"]);
  expect(gateway.chatMessagePayloads).toHaveLength(0);
});

async function openPersonalLessonChat(page: Page, text: string) {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const member = { id: "tm_lesson", name: "Athena" };
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    projects: [],
    teammates: [member],
    models: MOCK_TOOL_MODELS,
  });
  const lesson = {
    id: "l1",
    status: "saved",
    versions: [{ text, source: "operator", created_at: "2026-07-14T08:30:00Z", reusable: false }],
  };
  const requests: string[] = [];
  let saved = false;
  await page.route("**/teammates/tm_lesson/memory**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    expect(url.search).toBe("?scope=personal");
    const op = url.pathname.split("/").at(-1)!;
    requests.push(op);
    expect(request.method()).toBe(op === "memory" ? "GET" : "POST");
    if (op !== "memory") {
      expect(request.postDataJSON()).toMatchObject({
        action: "add",
        expected_revision: "",
        text,
        reusable: false,
      });
      if (op === "confirm") {
        expect(request.postDataJSON().preview_digest).toBe("reviewed");
        saved = true;
      }
    }
    return route.fulfill({
      json: {
        object: "teammate_memory",
        data: {
          scope: "personal",
          teammate_id: member.id,
          revision: saved ? "r1" : "",
          lessons: saved || op === "preview" ? [lesson] : [],
          ...(op === "preview" ? { preview_digest: "reviewed" } : {}),
        },
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Profile for Athena" }).click();
  await page
    .getByRole("dialog", { name: "Profile for Athena" })
    .getByRole("button", { name: "New conversation" })
    .click();
  await expect(page.getByText("Athena · Tools required")).toBeVisible();
  return { gateway, requests };
}

test("review a private lesson before saving, without sending a Chat message", async ({ page }) => {
  const text = "Check that dependencies are ready.";
  const { gateway, requests } = await openPersonalLessonChat(page, text);
  await page.getByRole("button", { name: "Chat settings" }).click();
  const name = "Private memory for Athena";
  const toggle = page.getByRole("button", { name });
  expect(requests).toEqual([]);
  await toggle.press("Enter");
  const memory = page.getByRole("region", { name });
  await memory.getByRole("button", { name: "Add lesson" }).click();
  await memory.getByRole("textbox", { name: "Lesson text" }).fill(text);
  await memory.getByRole("button", { name: "Preview change" }).click();
  await expect(memory.getByText("Review memory change")).toBeVisible();
  expect(requests).toEqual(["memory", "preview"]);
  await memory.getByRole("button", { name: "Confirm add" }).click();
  await expect(memory.getByRole("button", { name: "Correct lesson 1" })).toBeVisible();
  await toggle.click();
  await expect(page.getByText(text)).toHaveCount(0);
  await toggle.click();
  await expect(memory.getByText(text)).toBeVisible();
  expect(requests).toEqual(["memory", "preview", "confirm", "memory"]);
  expect(gateway.chatMessagePayloads).toHaveLength(0);
});

test("review private memory from the teammate composer without sending or queueing", async ({
  page,
}) => {
  const text = "we use Bun.";
  const { gateway, requests } = await openPersonalLessonChat(page, text);
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  const dialog = page.getByRole("dialog", { name: /Private memory/ });
  const expectPrivate = async () => {
    expect(gateway.chatMessagePayloads).toHaveLength(0);
    await expect(page.getByLabel("Queued messages")).toHaveCount(0);
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
      text,
    );
  };
  await page.getByRole("button", { name: /Model picker:/ }).click();
  await page.getByRole("option", { name: /claude-sonnet-4-6/ }).click();
  await page.getByRole("button", { name: "Chat settings" }).click();
  const notebook = page.getByRole("button", { name: "Private memory for Athena" });
  await notebook.click();
  await expect(page.getByText("No saved lessons yet.")).toBeVisible();
  expect(requests).toEqual(["memory"]);
  requests.length = 0;
  await message.fill("Remember that we use Bun.");
  await expectPrivate();
  expect(requests).toEqual([]);
  await message.press("Enter");
  const lesson = dialog.getByRole("textbox", { name: "Lesson text" });
  await expect(lesson).toHaveValue(text);
  await expect(lesson).toBeFocused();
  expect(requests).toEqual(["memory"]);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(lesson).toBeInViewport();
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  );
  await dialog.getByRole("button", { name: "Preview change" }).press("Enter");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(dialog.getByText(text, { exact: true })).toBeVisible();
  await expectPrivate();
  expect(requests).toEqual(["memory", "preview"]);
  await dialog.getByRole("button", { name: "Confirm add" }).press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(message).toHaveValue("");
  await expect(message).toBeFocused();
  await expect(notebook).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText(text, { exact: false })).toHaveCount(0);
  await expectPrivate();
  expect(requests).toEqual(["memory", "preview", "confirm"]);
});

const reviewer = {
  id: "inspect",
  name: "Release review",
  tools_enabled: true,
  writes_allowed: false,
  network_allowed: false,
  approval_policy: "require",
  provider_hint: "openai",
  model_hint: "gpt-4o-mini",
};

test("start a personal teammate chat using the reviewed profile and route", async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const member = {
    id: "tm_sam",
    name: "Sam",
    agent_preset_id: reviewer.id,
    agent_preset_name: reviewer.name,
    execution_revision: "policy-a",
  };
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    projects: [],
    teammates: [member],
    teammatePresets: [reviewer],
    models: MOCK_TOOL_MODELS,
  });
  await page.route("/hecate/v1/teammates", (route) =>
    route.fulfill({ json: { object: "teammates", data: [{ ...member, agent_preset: reviewer }] } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Profile for Sam" }).click();
  const profile = page.getByRole("dialog", { name: "Profile for Sam" });
  await expect(profile).toContainText("Release review");
  await expect(profile).toContainText("Read-only");
  const choice = profile.getByRole("button", { name: "New conversation" });
  const request = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/hecate/v1/chat/sessions"),
  );
  await choice.click();
  const body = (await request).postDataJSON();
  expect(body).toMatchObject({ teammate_id: member.id, expected_execution_revision: "policy-a" });
  for (const key of ["agent_preset_id", "provider", "model", "instructions"])
    expect(body).not.toHaveProperty(key);
  await expect(page.getByRole("button", { name: /Model picker:/ })).toContainText("gpt-4o-mini");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Review my release");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Agent response to: Review my release")).toBeVisible();
  expect(gateway.chatMessagePayloads[0]).toMatchObject({
    tools_enabled: true,
    model: "gpt-4o-mini",
  });
  expect(gateway.chatMessagePayloads[0]).not.toHaveProperty("expected_execution_revision");

  const lesson = "Check signatures on every release";
  const review = "private-review-token";
  await page.route("**/teammates/tm_sam/memory/recall?scope=personal", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ provider: "openai", model: "gpt-4o-mini" });
    await route.fulfill({
      json: {
        object: "teammate_recall",
        data: {
          scope: "personal",
          teammate_id: member.id,
          provider: "openai",
          model: "gpt-4o-mini",
          lessons: [
            {
              id: "one",
              version: 1,
              scope: "personal",
              selected: true,
              reason: "saved",
              text: lesson,
            },
          ],
          review_token: review,
        },
      },
    });
  });
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill("Check it again");
  await page.getByRole("button", { name: "Preview private lessons" }).click();
  await expect(page.getByText(lesson)).toBeVisible();
  const use = page.getByRole("checkbox", { name: "Use these lessons" });
  await expect(use).not.toBeChecked();
  await use.check();
  expect(gateway.chatMessagePayloads).toHaveLength(1);
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  expect(stored).not.toContain(lesson);
  expect(stored).not.toContain(review);
  await page.route(
    "**/chat/sessions/*/messages",
    async (route) => {
      const body = route.request().postDataJSON();
      expect(body.teammate_recall_token).toBe(review);
      expect(JSON.stringify(body)).not.toContain(lesson);
      await route.fulfill({
        status: 409,
        json: { error: { type: "teammate.recall_stale", message: "Private lessons changed." } },
      });
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Send message" }).click();
  await page.getByRole("button", { name: "Start fresh", exact: true }).click();
  await expect(draft).toHaveValue("Check it again");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Agent response to: Check it again")).toBeVisible();
  expect(gateway.chatMessagePayloads[1]).toMatchObject({ start_fresh: true });
  expect(gateway.chatMessagePayloads[1]).not.toHaveProperty("teammate_recall_token");
});

test("New in an empty project never falls back to personal or unowned chat", async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    models: MOCK_TOOL_MODELS,
  });
  await page.route("/hecate/v1/teammates", (route) =>
    route.fulfill({
      json: { object: "teammates", data: [{ id: "unassigned", name: "Not on roster" }] },
    }),
  );
  await page.route("/hecate/v1/projects/proj_e2e/roster", (route) =>
    route.fulfill({ json: { object: "project_roster", data: [] } }),
  );
  const creates: unknown[] = [];
  await page.route("/hecate/v1/chat/sessions", async (route) => {
    if (route.request().method() === "POST") creates.push(route.request().postDataJSON());
    await route.fallback();
  });
  await page.addInitScript(() => localStorage.setItem("hecate.project", "proj_e2e"));
  await page.goto("/");
  await page.getByRole("button", { name: "New project teammate conversation" }).click();
  await expect(page.getByText("Add a teammate to this project’s roster first.")).toBeVisible();
  await expect(page.getByRole("button", { name: "New conversation", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Personal teammate", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Not on roster" })).toHaveCount(0);
  const setup = page.getByRole("button", { name: "Open project roster" });
  await expect(setup).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(setup).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/projects\?project=proj_e2e&roster=1$/);
  const roster = page.getByRole("dialog", { name: "Project roster" });
  await expect(roster.getByRole("button", { name: "Add teammate" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(roster).toHaveCount(0);
  await expect(page).toHaveURL(/\/projects\?project=proj_e2e$/);
  await expect(page.getByRole("button", { name: "Project roster" })).toBeFocused();
  expect(creates).toEqual([]);
});

async function openProjectConversation(page: Page) {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const projectID = "proj_e2e";
  const members = ["Athena", "Hermes"].map((name) => ({
    id: "tm_" + name,
    name,
    membership_revision: "rev_" + name,
    project_id: projectID,
    ...(name === "Hermes"
      ? {
          agent_preset_id: reviewer.id,
          agent_preset_name: reviewer.name,
          execution_revision: "policy-review",
        }
      : {}),
  }));
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    teammates: members,
    models: MOCK_TOOL_MODELS,
  });
  await page.route("/hecate/v1/teammates", (route) =>
    route.fulfill({
      json: {
        object: "teammates",
        data: [
          members[0],
          { ...members[1], agent_preset: reviewer },
          { id: "other", name: "Not on roster" },
        ],
      },
    }),
  );
  await page.route(`/hecate/v1/projects/${projectID}/roster`, (route) =>
    route.fulfill({
      json: {
        object: "project_roster",
        data: members.map((m) => ({
          teammate_id: m.id,
          project_id: projectID,
          membership_revision: m.membership_revision,
        })),
      },
    }),
  );
  await page.addInitScript((id) => localStorage.setItem("hecate.project", id), projectID);
  await page.goto("/");
  await page.getByRole("button", { name: "New project teammate conversation" }).click();
  const createRequest = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/hecate/v1/chat/sessions"),
  );
  await page.getByRole("button", { name: "Athena", exact: true }).click();
  expect((await createRequest).postDataJSON()).toMatchObject({
    project_id: projectID,
    teammate_id: "tm_Athena",
    expected_membership_revision: "rev_Athena",
    workspace: "/tmp/hecate-e2e",
    workspace_mode: "persistent",
  });
  const recipient = page.getByRole("button", { name: /^Project recipient: @/ });
  await expect(recipient).toHaveAccessibleName(/Athena/);
  return { gateway, members, recipient };
}

async function selectProjectModel(page: Page) {
  const provider = page.getByRole("button", { name: /Provider picker:/ });
  if (!(await provider.textContent())?.includes("OpenAI")) {
    await provider.click();
    await page
      .getByRole("option", { name: /OpenAI/ })
      .first()
      .click();
  }
  await page.getByRole("button", { name: /Model picker:/ }).click();
  await page.getByRole("option", { name: /gpt-4o-mini/ }).click();
}

test("phone project actions prepare a plan or goal without starting work", async ({ page }) => {
  await openProjectConversation(page);
  await selectProjectModel(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const input = page.getByRole("textbox", { name: "Message" });
  const add = page.getByRole("button", { name: "Add files or actions" });
  const actions = page.getByRole("dialog", { name: "Add to message" });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/chat/sessions/"))
      writes.push(request.url());
  });
  await add.click();
  await actions.getByRole("button", { name: "Draft a project plan" }).click();
  await expect(input).toHaveValue("/plan ");
  const draft = page.getByRole("button", { name: "Draft plan" });
  await expect(draft).toBeDisabled();
  await input.fill("/plan Prepare the release");
  await expect(draft).toBeEnabled();
  await input.fill("Prepare the release");
  await add.click();
  await actions.getByRole("button", { name: "Work toward a goal" }).click();
  await expect(input).toHaveValue("Prepare the release");
  await expect(page.getByRole("button", { name: "Start goal" })).toBeVisible();
  expect(writes).toEqual([]);
});

test("start a background goal, reopen it and explicitly continue after a blocker", async ({
  page,
}) => {
  const { members } = await openProjectConversation(page);
  await selectProjectModel(page);
  const objective = "Prepare the release";
  const requests: Record<string, unknown>[] = [];
  let sessionID = "";
  let reopened = false;
  const snapshot = (status: "running" | "blocked" | "review") => ({
    object: "chat_session",
    data: {
      id: sessionID,
      title: "Hecate chat",
      agent_id: "hecate",
      project_id: members[0].project_id,
      teammate: members[0],
      workspace: "/tmp/goal",
      workspace_mode: "persistent",
      provider: "openai",
      model: "gpt-4o-mini",
      status: status === "running" ? "running" : "completed",
      task_id: "task1",
      latest_run_id: "run1",
      capabilities: { tool_calling: "basic" },
      goal: {
        id: "goal1",
        turn_id: status === "review" ? "turn2" : "goal1",
        objective,
        teammate: members[0],
        status,
        steps: status === "review" ? 2 : 1,
        report: status === "blocked" ? "Which version?" : undefined,
      },
      messages: [
        {
          id: "message1",
          turn_id: "goal1",
          turn_kind: "hecate_task",
          role: "user",
          teammate: members[0],
          content: objective,
        },
      ],
    },
  });
  await page.route(/\/hecate\/v1\/chat\/sessions\/[^/]+$/, (route) =>
    sessionID && route.request().method() === "GET"
      ? route.fulfill({ json: snapshot("running") })
      : route.fallback(),
  );
  await page.route("/hecate/v1/chat/sessions/*/stream", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: `event: session_update\ndata: ${JSON.stringify(snapshot(reopened ? "blocked" : "running"))}\n\n`,
    }),
  );
  await page.route("/hecate/v1/chat/sessions/*/messages", (route) => {
    sessionID = new URL(route.request().url()).pathname.split("/").at(-2) ?? "";
    requests.push(route.request().postDataJSON());
    return route.fulfill({
      status: 202,
      json: snapshot(requests.length === 1 ? "running" : "review"),
    });
  });
  await page.getByRole("button", { name: "Background goal" }).click();
  await page.getByText("Goal helpers", { exact: true }).press("Enter");
  const helper = page.getByRole("checkbox", { name: /Hermes.*Release review.*Read-only/ });
  await expect(helper).not.toBeChecked();
  await helper.press("Space");
  await expect(
    page.getByText(/returns to verify and report within the 3-task limit/),
  ).toBeVisible();
  await expect(page.getByText("Goal helpers: Hermes")).toBeVisible();
  await page.setViewportSize({ width: 360, height: 600 });
  const composer = page.locator("form.chat-composer");
  await expect(composer).toHaveCSS("overflow-y", "auto");
  await expect(composer).toBeInViewport({ ratio: 0.99 });
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill(objective);
  await page.getByRole("button", { name: "Start goal" }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByText(/Goal · @Athena · Working/)).toBeVisible();
  expect(requests[0]).toMatchObject({
    goal: { action: "start" },
    delegation_targets: [
      {
        teammate_id: "tm_Hermes",
        expected_membership_revision: "rev_Hermes",
        expected_execution_revision: "policy-review",
      },
    ],
    client_request_id: expect.any(String),
    teammate_id: members[0].id,
    content: objective,
  });
  await page.reload();
  reopened = true;
  await page.getByRole("link", { name: /Chat .*, Athena/ }).click();
  await page.getByText(/Goal · @Athena · Needs input/).click();
  await expect(page.getByText(/Which version/)).toBeVisible();
  expect(requests).toHaveLength(1);
  await page.getByRole("button", { name: "Continue this goal" }).click();
  await expect(page.getByText("Goal helpers", { exact: true })).toBeVisible();
  await message.fill("Use version 2");
  await page.getByRole("button", { name: "Continue goal" }).click();
  await expect(page.getByText(/Goal · @Athena · Ready for review · 2 tasks/)).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({
    goal: { action: "continue", goal_id: "goal1", expected_turn_id: "goal1" },
    teammate_id: members[0].id,
    content: "Use version 2",
  });
  expect(requests[1].client_request_id).not.toBe(requests[0].client_request_id);
  expect(requests[1]).not.toHaveProperty("delegation_targets");
});

test("delegate to one reviewed project member for only the next message", async ({ page }) => {
  const { gateway } = await openProjectConversation(page);
  await selectProjectModel(page);
  await page.getByText("Delegate this turn", { exact: true }).press("Enter");
  const choice = page.getByRole("checkbox", { name: /Hermes.*Release review.*Read-only/ });
  await expect(choice).not.toBeChecked();
  await choice.press("Space");
  await expect(page.getByText("Delegate this turn: Hermes")).toBeVisible();
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Have Hermes check the plan");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Agent response to: Have Hermes check the plan")).toBeVisible();
  expect(gateway.chatMessagePayloads[0]).toMatchObject({
    teammate_id: "tm_Athena",
    expected_membership_revision: "rev_Athena",
    delegation_targets: [
      {
        teammate_id: "tm_Hermes",
        expected_membership_revision: "rev_Hermes",
        expected_execution_revision: "policy-review",
      },
    ],
    provider: "openai",
    model: "gpt-4o-mini",
  });
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
    "delegation_targets",
  );
  await message.fill("What next?");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Agent response to: What next?")).toBeVisible();
  expect(gateway.chatMessagePayloads[1]).not.toHaveProperty("delegation_targets");
});

test("address one project member at a time and reopen a shared conversation", async ({ page }) => {
  const { gateway, members, recipient } = await openProjectConversation(page);
  await page.getByRole("button", { name: /Model picker:/ }).click();
  await page.getByRole("option", { name: /claude-sonnet-4-6/ }).click();
  const send = async (content: string) => {
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(content);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("Agent response to: " + content)).toBeVisible();
  };
  await send("Draft the plan");
  await recipient.click();
  await expect(page.getByRole("option", { name: "Not on roster" })).toHaveCount(0);
  await page.getByRole("option", { name: /Hermes/ }).click();
  await expect(page.getByText(/Chat profile: Release review.*Read-only/)).toBeVisible();
  await send("Review that plan");
  expect(gateway.chatMessagePayloads[0]).not.toHaveProperty("expected_execution_revision");
  expect(gateway.chatMessagePayloads[1]).toMatchObject({
    expected_execution_revision: "policy-review",
    model: "claude-sonnet-4-6",
  });
  expect(gateway.chatMessagePayloads).toMatchObject(
    members.map((member) => ({
      teammate_id: member.id,
      expected_membership_revision: member.membership_revision,
      tools_enabled: true,
    })),
  );
  await page.reload();
  await page.getByRole("link", { name: /Chat .*, Athena/ }).click();
  await expect(recipient).toHaveAccessibleName(/Hermes/);
  for (const member of members) {
    await expect(page.getByText(`You to @${member.name}`, { exact: true })).toBeVisible();
  }
});

test("start a personal conversation from the phone sidebar", async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    models: MOCK_TOOL_MODELS,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Back to teammates" }).click();
  await page.getByRole("button", { name: "New conversation", exact: true }).click();
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(message).toBeVisible();
  await message.fill("Private phone draft");
  await page.getByRole("button", { name: "Open teammates sidebar" }).click();
  await page.getByRole("link", { name: /Chat .*, Hecate/ }).click();
  await expect(message).toHaveValue("Private phone draft");
});
