import { expect, test } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");
});

test("renders the activity bar with all workspace buttons", async ({ page }) => {
  const nav = page.locator(".hecate-activitybar");
  await expect(nav).toBeVisible();

  for (const label of ["Teammates", "Connections", "Tasks", "Observability", "Usage", "Settings"]) {
    await expect(nav.locator(`[aria-label^="${label}"]`)).toBeVisible();
  }
});

test("shows the status bar with brand and session label", async ({ page }) => {
  const bar = page.locator(".hecate-statusbar");
  await expect(bar).toBeVisible();
  await expect(bar.locator(".hecate-statusbar__brand")).toHaveText("hecate");
  await expect(bar).toContainText("On Test host");
});

test("status bar shows configured provider count and model count", async ({ page }) => {
  const bar = page.locator(".hecate-statusbar");
  // Wait for dashboard data to load
  await expect(bar).toContainText("configured");
  await expect(bar).toContainText("models");
});

test("keeps the temporary storage warning visible across workspaces on a narrow phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const warning = page.getByRole("group", { name: "Temporary storage" });
  const summary = warning.locator("summary");
  await expect(summary).toBeInViewport({ ratio: 1 });
  await expect(summary).toContainText("loses teammates, conversations and tasks on restart");
  await summary.press("Enter");
  await expect(warning.getByText("HECATE_BACKEND=memory")).toBeInViewport({ ratio: 1 });
  expect(await warning.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await summary.press("Space");
  await expect(warning.getByText("HECATE_BACKEND=memory")).toBeHidden();
  await page.getByRole("link", { name: "Tasks", exact: true }).click();
  await expect(page).toHaveURL(/\/tasks$/);
  await expect(summary).toBeInViewport({ ratio: 1 });
});

test("adapts shell chrome for a phone viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("/healthz", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        status: "ok",
        time: "2026-04-25T00:00:00Z",
        version: "mobile-test",
      }),
    }),
  );
  await page.route("/hecate/v1/whoami", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        object: "session",
        data: {
          role: "operator",
          runtime_host: {
            id: "runtime_phone",
            label: "Pocket test host",
            runtime_mode: "remote_runtime",
            operator_access: "remote_supervision",
            local_only_actions_available: false,
          },
          remote_identity: {
            actor_id: "actor_phone",
            org_id: "org_phone",
            project_id: "project_phone",
            runtime_id: "runtime_phone",
          },
        },
      }),
    }),
  );
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");

  const statusbar = page.locator(".hecate-statusbar");
  const content = page.locator(".hecate-content");
  const nav = page.locator(".hecate-activitybar");
  const chatSidebar = page.locator(".chat-sidebar");
  const chatMainBody = page.locator(".chat-main-body");
  const sessionIdentity = statusbar.locator(".hecate-statusbar__session");

  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    "content",
    /viewport-fit=cover/,
  );

  await expect(nav).toHaveCSS("display", "grid");
  await expect(nav.getByRole("link")).toHaveCount(3);
  await expect(nav.getByRole("button", { name: "More" })).toBeVisible();
  await expect(statusbar.locator(".hecate-statusbar__brand")).toBeVisible();
  await expect(statusbar.locator(".hecate-statusbar__runtime")).toBeHidden();
  await expect(sessionIdentity).toHaveText("Supervising Pocket test host");
  await expect(sessionIdentity).toHaveAttribute("title", /run on that host/i);
  await expect(statusbar.locator(".hecate-statusbar__providers")).toBeHidden();
  await expect(statusbar.locator(".hecate-statusbar__models")).toBeHidden();

  const chatsButtonBox = await nav.locator('[aria-label="Teammates"]').boundingBox();
  expect(chatsButtonBox).not.toBeNull();
  expect(chatsButtonBox!.width).toBeGreaterThanOrEqual(44);
  expect(chatsButtonBox!.height).toBeGreaterThanOrEqual(44);

  const navGeometry = await nav.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
    children: Array.from(element.querySelectorAll("a, button")).map((child) => {
      const rect = child.getBoundingClientRect();
      return { left: rect.left, right: rect.right };
    }),
    bounds: (() => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right };
    })(),
  }));
  expect(navGeometry.scrollWidth).toBeLessThanOrEqual(navGeometry.clientWidth + 1);
  for (const child of navGeometry.children) {
    expect(child.left).toBeGreaterThanOrEqual(navGeometry.bounds.left - 1);
    expect(child.right).toBeLessThanOrEqual(navGeometry.bounds.right + 1);
  }

  const statusBox = await statusbar.boundingBox();
  const contentBox = await content.boundingBox();
  const navBox = await nav.boundingBox();
  expect(statusBox).not.toBeNull();
  expect(contentBox).not.toBeNull();
  expect(navBox).not.toBeNull();
  expect(statusBox!.y).toBeLessThan(contentBox!.y);
  expect(navBox!.y).toBeGreaterThan(contentBox!.y);

  await expect(page.getByRole("region", { name: "Connection options" })).toBeVisible();
  await expect(page.getByText("Hosted runtime", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back to teammates" }).click();
  const sidebarBox = await chatSidebar.boundingBox();
  expect(sidebarBox).not.toBeNull();
  expect(sidebarBox!.width).toBeGreaterThan(330);
  expect(sidebarBox!.height).toBeGreaterThan(500);
  await expect(page.locator(".chat-view")).toHaveClass(/chat-view--sidebar-open/);
  await expect(chatMainBody).toBeHidden();
  await page.getByRole("button", { name: "Close teammates sidebar" }).click();
  await expect(page.getByRole("button", { name: "Back to teammates" })).toBeFocused();
  await expect(chatMainBody).toBeVisible();
});

test.describe("coarse-pointer landscape shell", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 844, height: 390 },
  });

  test("keeps touch targets and landscape safe-area layout active", async ({ page }) => {
    const session = {
      id: "landscape-chat-e2e",
      title: "Codex chat",
      agent_id: "codex",
      agent_name: "Codex",
      driver_kind: "acp",
      native_session_id: "native-landscape-e2e",
      project_id: "",
      workspace: "/tmp/hecate-e2e",
      status: "idle",
      message_count: 0,
      messages: [],
      created_at: "2026-05-14T10:00:00Z",
      updated_at: "2026-05-14T10:00:00Z",
    };
    await page.route("/hecate/v1/chat/sessions", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "chat_sessions", data: [session] }),
      }),
    );
    await page.route("/hecate/v1/chat/sessions/landscape-chat-e2e", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "chat_session", data: session }),
      }),
    );
    await page.route("/hecate/v1/chat/sessions/landscape-chat-e2e/approvals*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "chat_approvals", data: [] }),
      }),
    );
    await page.goto("/");
    await page.waitForSelector(".hecate-activitybar");

    expect(
      await page.evaluate(() => matchMedia("(hover: none) and (pointer: coarse)").matches),
    ).toBe(true);
    const chatsButton = page.locator('.hecate-activitybar [aria-label="Teammates"]');
    const chatsButtonBox = await chatsButton.boundingBox();
    expect(chatsButtonBox).not.toBeNull();
    expect(chatsButtonBox!.width).toBeGreaterThanOrEqual(44);
    expect(chatsButtonBox!.height).toBeGreaterThanOrEqual(44);
    await expect(chatsButton).toHaveCSS("touch-action", "manipulation");

    const protocol = await page.context().newCDPSession(page);
    await protocol.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { top: 24, bottom: 16 },
    });
    const statusbar = page.locator(".hecate-statusbar");
    const workarea = page.locator(".hecate-workarea");
    await expect(statusbar).toHaveCSS("padding-top", "24px");
    await expect(workarea).toHaveCSS("padding-top", "0px");
    await expect(workarea).toHaveCSS("padding-bottom", "16px");
    const bar = await statusbar.boundingBox();
    const area = await workarea.boundingBox();
    expect(bar!.y + bar!.height).toBeLessThanOrEqual(area!.y + 1);
    await protocol.detach();

    const renameButton = page.getByRole("button", { name: "Rename chat Codex chat" });
    await expect(renameButton).toBeVisible();
    const renameButtonBox = await renameButton.boundingBox();
    expect(renameButtonBox).not.toBeNull();
    expect(renameButtonBox!.width).toBeGreaterThanOrEqual(44);
    expect(renameButtonBox!.height).toBeGreaterThanOrEqual(44);

    await page.getByRole("link", { name: /Chat Codex chat, Codex/i }).click();
    await expect(page.locator(".chat-view")).not.toHaveClass(/chat-view--sidebar-open/);
    await expect(page.getByRole("button", { name: "Open teammates sidebar" })).toBeVisible();

    await page.getByRole("button", { name: "Chat settings" }).click();
    const mainBody = page.locator(".chat-main-body");
    const mainContent = page.locator(".chat-main-content");
    const settingsPanel = page.getByLabel("Chat settings panel");
    await expect(mainContent).toHaveCSS("display", "none");
    await expect(page.getByRole("separator", { name: "Resize right panel" })).toBeHidden();
    const mainBodyBox = await mainBody.boundingBox();
    const settingsPanelBox = await settingsPanel.boundingBox();
    expect(mainBodyBox).not.toBeNull();
    expect(settingsPanelBox).not.toBeNull();
    expect(Math.abs(settingsPanelBox!.width - mainBodyBox!.width)).toBeLessThanOrEqual(1);
  });
});

test("a narrow browser keeps four labelled targets and restores the wide rail on resize", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const nav = page.getByRole("navigation", { name: "Workspace navigation" });
  const more = nav.getByRole("button", { name: "More" });
  await expect(nav.locator(".hecate-activitybtn__label")).toHaveText([
    "Teammates",
    "Projects",
    "Tasks",
    "More",
  ]);
  await expect(page.getByRole("link", { name: "Switch Hecate instance" })).toHaveCount(0);
  for (const item of await nav.locator("a, button").all()) {
    await expect(item.locator("span")).toBeVisible();
    const box = await item.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
  }
  await more.click();
  const menu = page.getByRole("dialog", { name: "More Hecate screens" });
  for (const name of ["Connections", "Observability", "Usage", "Settings"]) {
    await expect(menu.getByRole("link", { name })).toBeInViewport();
  }
  await expect(menu.getByRole("button", { name: /theme/i })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await more.click();
  await menu.getByRole("link", { name: "Connections" }).click();
  await expect(page).toHaveURL(/\/connections$/);
  await expect(menu).toHaveCount(0);
  await expect(more).toHaveAttribute("aria-current", "page");
  await page.setViewportSize({ width: 640, height: 720 });
  await more.click();
  await expect(menu.getByRole("link", { name: "Connections" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.setViewportSize({ width: 641, height: 720 });
  await expect(menu).toHaveCount(0);
  await expect(nav.getByRole("link")).toHaveCount(7);
  await expect(nav.getByRole("link", { name: "Connections" })).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(menu).toHaveCount(0);
});

test("phone appearance follows the system until explicitly changed and can follow it again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("dialog", { name: "More Hecate screens" })
    .getByRole("link", { name: "Settings" })
    .click();
  const group = page.getByRole("radiogroup", { name: "Theme" });
  const system = group.getByRole("radio", { name: "System" });
  const light = group.getByRole("radio", { name: "Light" });
  await expect(system).toBeChecked();
  await expect(group).toBeInViewport();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await system.press("ArrowRight");
  await expect(light).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.reload();
  await expect(light).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.emulateMedia({ colorScheme: "dark", forcedColors: "active" });
  await expect(group.getByText("Light", { exact: true })).toHaveCSS(
    "text-decoration-line",
    "underline",
  );
  await page.emulateMedia({ colorScheme: "dark", forcedColors: "none" });
  await system.check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("link", { name: "Teammates", exact: true }).click();
  await expect(group).toHaveCount(0);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("stacks settings maintenance controls for a phone viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("dialog", { name: "More Hecate screens" })
    .getByRole("link", { name: "Settings" })
    .click();

  const controls = page.locator(".retention-controls");
  const cleanupButton = page.locator(".retention-cleanup-button");
  await expect(controls).toHaveCSS("flex-direction", "column");
  await expect(cleanupButton).toBeVisible();

  const controlsBox = await controls.boundingBox();
  const buttonBox = await cleanupButton.boundingBox();
  expect(controlsBox).not.toBeNull();
  expect(buttonBox).not.toBeNull();
  expect(buttonBox!.width).toBeGreaterThan(280);
  expect(buttonBox!.y).toBeGreaterThan(controlsBox!.y + 40);

  const pluginsHeader = page.locator(".settings-section-header").filter({ hasText: "Plugins" });
  const pluginsCopy = pluginsHeader.locator(".settings-section-header__copy");
  const pluginsAction = pluginsHeader.locator(".settings-section-header__actions");
  await expect(pluginsHeader).toHaveCSS("flex-wrap", "wrap");
  const pluginsCopyBox = await pluginsCopy.boundingBox();
  const pluginsActionBox = await pluginsAction.boundingBox();
  expect(pluginsCopyBox).not.toBeNull();
  expect(pluginsActionBox).not.toBeNull();
  expect(pluginsCopyBox!.width).toBeGreaterThan(300);
  expect(pluginsActionBox!.y).toBeGreaterThanOrEqual(pluginsCopyBox!.y + pluginsCopyBox!.height);
});

test("uses a single task pane and viewport-contained task sheet on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/hecate/v1/tasks?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "list", data: [] }),
    }),
  );
  await page.route("**/hecate/v1/task-schedules?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ object: "task_schedules", data: [] }),
    }),
  );
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");

  await page.locator('.hecate-activitybar [aria-label="Tasks"]').click();
  const workspace = page.locator(".tasks-workspace");
  await expect(workspace).toHaveClass(/tasks-workspace--index-open/);
  await expect(page.getByText("Start a task")).toBeHidden();

  await page.getByRole("button", { name: "New task" }).click();
  const dialog = page.getByRole("dialog", { name: "New task" });
  await expect(dialog).toBeVisible();
  const dialogBox = await dialog.boundingBox();
  expect(dialogBox).not.toBeNull();
  expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
  expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(390);

  const command = page.getByRole("textbox", { name: "Shell command" });
  await expect(command).toHaveCSS("font-size", "16px");
  const commandBox = await command.boundingBox();
  expect(commandBox).not.toBeNull();
  expect(commandBox!.height).toBeGreaterThanOrEqual(44);
});

test("clicking a nav button switches the active workspace", async ({ page }) => {
  await page.locator(".hecate-activitybar [aria-label^='Observability']").click();
  await expect(page.locator(".hecate-activitybar [aria-current='page']")).toHaveAttribute(
    "aria-label",
    /Observability/,
  );
});

test("workspace navigation keeps the current view visible while the next chunk loads", async ({
  page,
}) => {
  await page.goto("/");
  await page.waitForSelector(".hecate-activitybar");
  const main = page.getByRole("main");
  await expect(page.getByText("Hi, I’m Hecate")).toBeVisible();

  let releaseUsageChunk: (() => void) | null = null;
  const usageChunkRequested = new Promise<void>((resolve) => {
    void page.route("**/src/features/usage/UsageView.tsx*", async (route) => {
      resolve();
      await new Promise<void>((release) => {
        releaseUsageChunk = release;
      });
      await route.continue();
    });
  });

  await page.locator(".hecate-activitybar [aria-label^='Usage']").click();
  await usageChunkRequested;

  await expect(page.getByText("Hi, I’m Hecate")).toBeVisible();
  await expect(page.getByText("Loading workspace…")).toHaveCount(0);

  releaseUsageChunk?.();
  await expect(main.getByText("Usage", { exact: true })).toBeVisible();
});

test("cold workspace loading fallback is centered in the content area", async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("hecate.workspace", "usage");
  });

  let releaseUsageChunk: (() => void) | null = null;
  await page.route("**/src/features/usage/UsageView.tsx*", async (route) => {
    await new Promise<void>((release) => {
      releaseUsageChunk = release;
    });
    await route.continue();
  });

  await page.goto("/");

  const main = page.getByRole("main");
  const content = main.locator(".console-content");
  const fallback = main.getByRole("status");
  const label = fallback.getByText("Loading workspace…", { exact: true });
  await expect(label).toHaveText("Loading workspace…");
  await expect(page.getByText("Loading…", { exact: true })).toHaveCount(0);

  const contentBox = await content.boundingBox();
  const labelBox = await label.boundingBox();
  expect(contentBox).not.toBeNull();
  expect(labelBox).not.toBeNull();

  const contentCenterX = contentBox!.x + contentBox!.width / 2;
  const contentCenterY = contentBox!.y + contentBox!.height / 2;
  const labelCenterX = labelBox!.x + labelBox!.width / 2;
  const labelCenterY = labelBox!.y + labelBox!.height / 2;
  expect(Math.abs(labelCenterX - contentCenterX)).toBeLessThan(12);
  expect(Math.abs(labelCenterY - contentCenterY)).toBeLessThan(12);

  releaseUsageChunk?.();
  await expect(fallback).toHaveCount(0);
  await expect(main.getByText("Usage", { exact: true })).toBeVisible();
});

test("number keys do not switch workspaces while the app is focused", async ({ page }) => {
  await page.locator(".hecate-activitybar [aria-label^='Connections']").click();
  await expect(page.locator(".hecate-activitybar [aria-current='page']")).toHaveAttribute(
    "aria-label",
    /Connections/,
  );
  await page.keyboard.press("1");
  await expect(page.locator(".hecate-activitybar [aria-current='page']")).toHaveAttribute(
    "aria-label",
    /Connections/,
  );
});

test("Usage nav button activates the Usage workspace", async ({ page }) => {
  await page.locator(".hecate-activitybar [aria-label^='Usage']").click();
  await expect(page.locator(".hecate-activitybar [aria-current='page']")).toHaveAttribute(
    "aria-label",
    /Usage/,
  );
});

test("Settings nav button activates the Settings workspace", async ({ page }) => {
  await page.locator(".hecate-activitybar [aria-label^='Settings']").click();
  await expect(page.locator(".hecate-activitybar [aria-current='page']")).toHaveAttribute(
    "aria-label",
    /Settings/,
  );
});
