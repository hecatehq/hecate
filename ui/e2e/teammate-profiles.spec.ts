import {
  test,
  expect,
  legacyChat,
  MOCK_PROJECTS,
  MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
  MOCK_TOOL_MODELS,
  mockGatewayAPIs,
} from "./fixtures";

const athena = { id: "tm_a", name: "Athena", description: "Architecture review" };

const settings = {
  models: MOCK_TOOL_MODELS,
  settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
  teammates: [athena],
};

test("phone separates Slack bot credentials by teammate and asks before disconnecting", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const gateway = await mockGatewayAPIs(page, {
    ...settings,
    projects: [],
    existingChat: legacyChat({
      id: "work",
      title: "Review",
      teammate: athena,
      workspace: "",
      workspace_mode: "persistent",
    }),
  });
  let connected = false;
  let granted = false;
  const writes: unknown[] = [];
  const ids = ["gmail", "calendar", "slack"];
  await page.route("**/settings/app-accounts/**", (route) => {
    const request = route.request();
    const owner = new URL(request.url()).pathname.split("/")[5];
    if (request.method() === "PUT") {
      expect(request.url()).toContain("/app-accounts/tm_a/slack");
      writes.push(request.postDataJSON());
      connected = true;
    }
    return route.fulfill({
      json: {
        object: "app_accounts",
        data: {
          owner_id: owner,
          apps: ids.map((id) => {
            const configured = id === "slack" && owner === athena.id && connected;
            return { id, configured, revision: configured ? "credential1" : "" };
          }),
        },
      },
    });
  });
  await page.route("**/teammates/*/apps**", (route) => {
    const request = route.request();
    const teammate = new URL(request.url()).pathname.split("/")[4];
    if (request.method() === "PUT") {
      expect(request.url()).toContain("/teammates/tm_a/apps/slack");
      writes.push(request.postDataJSON());
      granted = true;
    }
    return route.fulfill({
      json: {
        object: "teammate_apps",
        data: {
          teammate_id: teammate,
          apps: ids.map((id) => {
            const configured = id === "slack" && teammate === athena.id && connected;
            return {
              id,
              configured,
              revision: granted ? "next" : "initial",
              personal_configured: false,
              read: false,
              write: granted && configured,
              read_as_me: false,
            };
          }),
        },
      },
    });
  });
  await page.goto("/teammates");
  const profile = page.getByRole("dialog");
  const appAccess = profile.getByRole("button", { name: "App access" });
  const slack = profile.getByRole("button", { name: "Slack" });
  await page.getByRole("button", { name: "Profile for Athena" }).click();
  await appAccess.click();
  await slack.click();
  await profile.getByRole("button", { name: "Add Slack bot" }).click();
  const token = profile.getByLabel("Slack bot token");
  await token.fill("xoxb-fixture");
  expect(await profile.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(await token.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThan(320);
  await profile.getByRole("button", { name: "Save account" }).click();
  await expect(
    profile.getByRole("status").filter({ hasText: "Slack account saved." }),
  ).toBeVisible();
  await expect(slack).toBeFocused();
  await expect(slack).toHaveAccessibleDescription(
    "Off Slack account saved. Access starts off. Choose permissions below.",
  );
  await expect(profile.getByRole("button", { name: /Add my account/ })).toBeEnabled();
  await expect(profile.getByRole("checkbox", { name: /Post as this bot/ })).not.toBeChecked();
  await profile.getByRole("checkbox", { name: /Post as this bot/ }).check();
  expect(await profile.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await profile.getByRole("button", { name: "Save access" }).click();
  await expect(slack).toHaveAccessibleDescription("Write");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Profile for Hecate" }).click();
  await appAccess.click();
  await expect(slack).toHaveAccessibleDescription("Set up");
  await page.keyboard.press("Escape");
  await page.goto("/settings");
  const accounts = page.getByRole("region", { name: "App accounts" });
  await accounts.getByRole("button", { name: "Manage accounts" }).click();
  await accounts.getByRole("combobox", { name: "Account owner" }).selectOption(athena.id);
  const bot = accounts.getByRole("button", { name: "Slack" });
  await expect(bot).toHaveAccessibleDescription("Saved");
  await bot.click();
  await accounts.getByRole("button", { name: "Disconnect" }).click();
  await expect(accounts.getByText(/This teammate loses access/)).toBeVisible();
  await accounts.getByRole("button", { name: "Cancel" }).click();
  expect(writes).toEqual([
    { revision: "", credentials: { access_token: "xoxb-fixture" } },
    { revision: "initial", read: false, write: true, read_as_me: false },
  ]);
  expect(gateway.chatMessagePayloads).toEqual([]);
});

test("phone reviews an entire Slack post from the bot before an explicit decision", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const text = "Review this\n" + "unchanged".repeat(80) + "\nFinal line";
  const summary = ["slack_post", JSON.stringify({ text, channel: "C1234567" })];
  await mockGatewayAPIs(page, {
    ...settings,
    projects: [],
    existingChat: legacyChat({
      id: "work",
      title: "Review",
      teammate: athena,
      workspace_mode: "persistent",
      status: "awaiting_approval",
      task_id: "task",
      latest_run_id: "run",
      execution_mode: "hecate_task",
      messages: [
        { id: "q", role: "user", content: "Propose a message" },
        {
          id: "a",
          role: "assistant",
          content: "",
          status: "awaiting_approval",
          run_id: "run",
          activities: [
            {
              id: "task:approval:post",
              type: "approval",
              status: "awaiting_approval",
              kind: "connected_app_write",
              title: "Awaiting approval",
              approval_id: "post",
              action_summary: summary,
              needs_action: true,
            },
          ],
        },
      ],
    }),
  });
  const decisions: unknown[] = [];
  await page.route("/hecate/v1/tasks/task/approvals/post/resolve", (route) => {
    decisions.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await page.goto("/teammates?chat=work");
  const banner = page.getByTestId("hecate-task-approval-banner");
  await banner.waitFor();
  await expect(banner).toBeInViewport({ ratio: 0.99 });
  const review = banner.getByRole("button", { name: "Review" });
  await review.click();
  const dialog = page.getByRole("dialog", { name: "Post as this teammate’s Slack bot" });
  await expect(dialog.getByText("Athena", { exact: true })).toBeVisible();
  await expect(dialog.getByText("C1234567")).toBeInViewport();
  await expect(dialog.getByText(/Final line/)).toHaveText(text);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(decisions).toEqual([]);
  await review.click();
  const body = dialog.getByRole("region", { name: "Full app action" });
  await body.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(dialog.getByRole("button", { name: "Reject" })).toBeInViewport({ ratio: 0.99 });
  const approve = dialog.getByRole("button", { name: "Approve" });
  await expect(approve).toBeInViewport({ ratio: 0.99 });
  await approve.click();
  await expect.poll(() => decisions).toEqual([{ decision: "approve", reviewed_action: summary }]);
});

test("profile memory changes preserve other notebooks and retire the affected composer preview", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const hermes = { id: "tm_b", name: "Hermes" };
  const gateway = await mockGatewayAPIs(page, {
    ...settings,
    teammates: [athena, hermes],
    projects: [],
    existingChat: legacyChat({
      id: "work",
      title: "Review",
      teammate: athena,
      workspace: "",
      workspace_mode: "persistent",
    }),
  });
  const lesson = "Check prior decisions";
  const change = "Use documented conventions";
  const saved = new Set<string>();
  await page.route("**/teammates/*/memory**", (route) => {
    const url = new URL(route.request().url());
    const target = { scope: "personal", teammate_id: url.pathname.split("/")[4] };
    const op = url.pathname.split("/").at(-1);
    if (op === "recall")
      return route.fulfill({
        json: {
          object: "teammate_recall",
          data: {
            ...target,
            ...route.request().postDataJSON(),
            review_token: "private-review-token",
            lessons: [
              {
                id: "l1",
                version: 1,
                scope: "personal",
                selected: true,
                reason: "saved",
                text: lesson,
              },
            ],
          },
        },
      });
    if (op === "confirm") saved.add(target.teammate_id);
    const approved = saved.has(target.teammate_id);
    return route.fulfill({
      json: {
        object: "teammate_memory",
        data: {
          ...target,
          revision: approved ? "new" : "",
          lessons:
            approved || op === "preview"
              ? [
                  {
                    id: "l2",
                    status: "saved",
                    versions: [
                      {
                        text: change,
                        source: "operator",
                        created_at: "2026-07-14T08:30:00Z",
                        reusable: false,
                      },
                    ],
                  },
                ]
              : [],
          ...(op === "preview" ? { preview_digest: "reviewed" } : {}),
        },
      },
    });
  });
  await page.goto("/chats?chat=work");
  await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/teammates\?chat=work$/);
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Continue");
  await page.getByRole("button", { name: "Preview private lessons" }).click();
  const checkbox = page.getByRole("checkbox", { name: "Use these lessons" });
  await checkbox.check();
  await page.getByRole("button", { name: "Chat settings" }).click();
  await page.getByRole("button", { name: "Private memory for Athena" }).click();
  await page.getByRole("button", { name: "Add lesson" }).click();
  const draft = page.getByRole("textbox", { name: "Lesson text" });
  await draft.fill("Unsaved lesson");
  async function add(name: string) {
    await page.getByRole("button", { name: "Profile for " + name }).click();
    const profile = page.getByRole("dialog", { name: "Profile for " + name });
    await profile.getByRole("button", { name: "Private memory for " + name }).click();
    await profile.getByRole("button", { name: "Add lesson" }).click();
    await profile.getByRole("textbox", { name: "Lesson text" }).fill(change);
    await profile.getByRole("button", { name: "Preview change" }).click();
    await profile.getByRole("button", { name: "Confirm add" }).click();
    await expect(profile.getByRole("button", { name: "Correct lesson 1" })).toBeVisible();
    await page.keyboard.press("Escape");
  }
  await add("Hermes");
  await expect(draft).toHaveValue("Unsaved lesson");
  await expect(checkbox).toBeChecked();
  await page.getByRole("button", { name: "Chat settings" }).click();
  await add("Athena");
  await expect(checkbox).toHaveCount(0);
  await expect(page.getByText(lesson)).toHaveCount(0);
  await expect(composer).toHaveValue("Continue");
  expect(gateway.chatMessagePayloads).toHaveLength(0);
});

test("start a separate conversation with the same managed files without sending a message", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const source = legacyChat({
    id: "work",
    title: "Release checklist",
    teammate: athena,
    workspace_mode: "persistent",
    status: "completed",
    task_id: "task",
    latest_run_id: "run",
  });
  const gateway = await mockGatewayAPIs(page, { ...settings, projects: [], existingChat: source });
  const linked = legacyChat({
    id: "linked",
    title: "Next steps",
    teammate: { ...athena, workspace_origin_id: "work", workspace_source_run_id: "run" },
    workspace_mode: "persistent",
  });
  await page.route("/hecate/v1/chat/sessions", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({
      teammate_id: athena.id,
      workspace_from: { session_id: "work", run_id: "run" },
    });
    expect(body).not.toHaveProperty("workspace");
    return route.fulfill({ json: { object: "chat_session", data: linked } });
  });
  await page.route("/hecate/v1/chat/sessions/linked", (route) =>
    route.fulfill({ json: { object: "chat_session", data: linked } }),
  );
  await page.goto("/teammates");
  await page.getByRole("button", { name: "Profile for Athena" }).click();
  const profile = page.getByRole("dialog", { name: "Profile for Athena" });
  const picker = profile.getByRole("combobox", { name: "Workspace" });
  await expect(picker).toHaveValue("");
  await picker.selectOption("work");
  await expect(picker).toHaveAccessibleDescription(
    /Edits are shared.*original conversation starts a new Task/,
  );
  await profile.getByRole("button", { name: "New conversation" }).click();
  await expect(page).toHaveURL(/\/teammates\?chat=linked$/);
  await expect(page.getByText(/Tools on · Shared files/)).toBeVisible();
  await expect(page.getByText(/Previous messages aren’t copied/)).toBeVisible();
  await page.getByRole("button", { name: "Chat settings" }).click();
  await expect(page.getByText(/File edits are visible/)).toBeVisible();
  await page.getByRole("button", { name: "Profile for Athena" }).click();
  await expect(
    profile.getByRole("button", { name: /Release checklist.*Shared files/ }),
  ).toBeVisible();
  await picker.selectOption("work");
  await expect(picker).not.toHaveAccessibleDescription(/new Task/);
  expect(gateway.chatMessagePayloads).toEqual([]);
});

test("refresh the directory instead of duplicating a teammate after an uncertain save", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await mockGatewayAPIs(page, { ...settings, projects: [] });
  let creates = 0;
  await page.route("/hecate/v1/teammates", (route) => {
    if (route.request().method() === "POST") {
      creates++;
      expect(route.request().postDataJSON()).toMatchObject({ name: "Hermes" });
      return route.abort();
    }
    return route.fulfill({
      json: {
        object: "teammates",
        data: creates ? [athena, { id: "tm_b", name: "Hermes" }] : [athena],
      },
    });
  });
  await page.goto("/teammates");
  const search = page.getByRole("textbox", { name: "Search teammates and conversations" });
  await search.fill("Athena");
  await page.getByRole("button", { name: "New teammate", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New teammate" });
  await dialog.getByRole("button", { name: /Use a saved profile/ }).click();
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Hermes");
  const save = dialog.getByRole("button", { name: "Create teammate" });
  await save.click();
  await expect(dialog.getByText(/Check Teammates/)).toBeVisible();
  await expect(save).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(page.getByRole("button", { name: "Profile for Hermes" })).toBeVisible();
  expect(creates).toBe(1);
});

test("browse profiles without creating work or disturbing a draft, then reopen the exact conversation", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const gateway = await mockGatewayAPIs(page, {
    ...settings,
    projects: [],
    existingChat: legacyChat({
      id: "work",
      title: "Review the build",
      teammate: athena,
      workspace: "",
      workspace_mode: "persistent",
    }),
  });
  let reads = 0;
  const sideEffects: string[] = [];
  page.on("request", (r) => {
    if (
      r.url().includes("/teammates/") ||
      (r.method() === "POST" && r.url().includes("/chat/sessions"))
    )
      sideEffects.push(r.url());
  });
  await page.route("/hecate/v1/teammates", (route) => {
    reads++;
    return route.fulfill({ json: { object: "teammates", data: [athena] } });
  });
  await page.goto("/chats");
  const person = page.getByRole("button", { name: "Profile for Athena" });
  await expect(person).toBeVisible();
  // StrictMode can cancel a mount request before it reaches the mock.
  const initialReads = reads;
  expect(initialReads).toBeGreaterThan(0);
  await expect(page).toHaveURL(/\/teammates$/);
  await page.getByRole("button", { name: /Model picker:/ }).click();
  await page.getByRole("option", { name: /claude-sonnet-4-6/ }).click();
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Do not send");
  expect(reads).toBe(initialReads);
  await person.press("Enter");
  const profile = page.getByRole("dialog", { name: "Profile for Athena" });
  await expect(profile.getByText("Review the build")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(person).toBeFocused();
  await person.click();
  await profile.getByRole("button", { name: "Edit teammate" }).click();
  await expect(page.getByRole("dialog", { name: "Edit teammate" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(profile).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(person).toBeFocused();
  await expect(composer).toHaveValue("Do not send");
  expect(sideEffects).toEqual([]);
  await person.click();
  await profile.getByText("Review the build").click();
  await expect(page).toHaveURL(/\/teammates\?chat=work$/);
  await expect(composer).toHaveValue("");
  expect(gateway.chatMessagePayloads).toHaveLength(0);
});

test("phone teammate rows resume the right conversation without starting work", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const conversation = legacyChat({
    id: "personal-review",
    title: "Release checklist",
    teammate: athena,
    workspace_mode: "persistent",
    updated_at: "2026-07-14T08:30:00Z",
  });
  await mockGatewayAPIs(page, { ...settings, existingChat: conversation });
  const projectID = MOCK_PROJECTS[0].id;
  const { messages, ...fields } = conversation;
  const summary = { ...fields, message_count: messages.length };
  // The same person also has newer work inside a project.
  await page.route("/hecate/v1/chat/sessions", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      json: {
        object: "chat_sessions",
        data: [
          {
            ...summary,
            id: "project-review",
            title: "Project release",
            project_id: projectID,
            teammate: { ...athena, project_id: projectID, membership_revision: "member" },
            updated_at: "2026-07-15T08:30:00Z",
          },
          summary,
        ],
      },
    });
  });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/hecate/v1/"))
      writes.push(request.url());
  });

  await page.goto("/teammates");
  const sidebar = page.getByRole("complementary", { name: "Teammates" });
  const resume = sidebar.getByRole("button", { name: "Resume with Athena" });
  await expect(resume).toBeVisible();
  await expect(sidebar.getByRole("button", { name: /^Profile for / }).first()).toHaveAccessibleName(
    "Profile for Hecate",
  );
  await expect(sidebar.getByRole("button", { name: /^(Conversations|Profiles)$/ })).toHaveCount(0);
  await expect(sidebar.getByText("Project release")).toHaveCount(0);
  expect(await sidebar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  for (const control of [resume, sidebar.getByRole("button", { name: "Profile for Athena" })]) {
    const rect = await control.boundingBox();
    expect(rect?.height).toBeGreaterThanOrEqual(44);
    expect(rect?.width).toBeGreaterThanOrEqual(44);
  }
  const search = sidebar.getByRole("textbox", { name: "Search teammates and conversations" });
  await search.fill("Athena");
  await expect(sidebar.getByRole("button", { name: "Profile for Hecate" })).toHaveCount(0);
  await resume.click();
  await expect(page).toHaveURL(/\/teammates\?chat=personal-review$/);
  await expect(page.getByRole("heading", { name: "Release checklist", exact: true })).toBeVisible();
  await expect(sidebar).toBeHidden();
  await page.getByRole("button", { name: "Open teammates sidebar" }).click();
  await expect(search).toHaveValue("Athena");
  await expect(resume).toBeVisible();
  expect(writes).toEqual([]);
});

test("phone restores the expanded directory and history position after a slow reload", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const teammates = Array.from({ length: 20 }, (_, i) => ({
    id: "tm_" + i,
    name: "Reviewer " + i,
  }));
  await mockGatewayAPIs(page, {
    ...settings,
    teammates: [athena, ...teammates],
    projects: [],
    existingChat: legacyChat({
      id: "review",
      title: "Release checklist",
      teammate: athena,
      workspace_mode: "persistent",
    }),
  });
  await page.goto("/teammates");
  const sidebar = page.getByRole("complementary", { name: "Teammates" });
  const history = sidebar.getByRole("link", { name: /Chat Release checklist/ });
  await sidebar.getByRole("button", { name: /All teammates/ }).click();
  await expect(history).not.toBeInViewport();
  await history.scrollIntoViewIfNeeded();
  const linkTop = () => history.evaluate((el) => el.getBoundingClientRect().top);
  const position = await linkTop();
  await history.click();
  await expect(page).toHaveURL(/\/teammates\?chat=review$/);
  await expect(sidebar).toBeHidden();

  // The history link renders before the roster above it has loaded.
  let release!: () => void;
  const directory = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("/hecate/v1/teammates", async (route) => {
    if (route.request().method() === "GET") await directory;
    await route.fallback();
  });
  try {
    const requested = page.waitForRequest("/hecate/v1/teammates");
    await page.getByRole("button", { name: "Open teammates sidebar" }).click();
    await requested;
    await expect(history).toBeVisible();
  } finally {
    release();
  }
  await expect(sidebar.getByRole("button", { name: "Show fewer" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(history).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => Math.abs((await linkTop()) - position)).toBeLessThanOrEqual(1);
});

test("phone profiles open the selected empty roster without starting work", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const project = { ...MOCK_PROJECTS[0], id: "other", name: "Other project", roots: [] };
  await mockGatewayAPIs(page, { ...settings, projects: [MOCK_PROJECTS[0], project] });
  await page.route("/hecate/v1/projects/other", (route) =>
    route.fulfill({ json: { object: "project", data: project } }),
  );
  await page.route("/hecate/v1/projects/other/roster", (route) =>
    route.fulfill({ json: { object: "project_roster", data: [] } }),
  );
  const writes: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() !== "GET" &&
      /\/(chat\/sessions|roster|teammates|tasks)\b/.test(request.url())
    ) {
      writes.push(request.url());
    }
  });
  await page.goto("/teammates");
  await page.getByRole("button", { name: "Back to teammates" }).click();
  await page.getByRole("button", { name: "Expand projects" }).click();
  await page.getByRole("button", { name: "Project Other project", exact: true }).click();
  await page.getByRole("button", { name: "New project teammate conversation" }).click();
  await page.getByRole("button", { name: "Open project roster" }).click();
  await expect(page).toHaveURL(/\/projects\?project=other&roster=1$/);
  const roster = page.getByRole("dialog", { name: "Project roster" });
  await expect(roster.getByText(/Other project/)).toBeVisible();
  await expect(roster.getByRole("button", { name: "Add teammate" })).toBeEnabled();
  expect(await roster.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(writes).toEqual([]);
});

test("phone profiles stay on the selected roster without opening a thread", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const project = MOCK_PROJECTS[0];
  const roster = { project_id: project.id, membership_revision: "member-now" };
  const member = { ...athena, ...roster };
  await mockGatewayAPIs(page, {
    ...settings,
    teammates: [member],
    existingChat: legacyChat({
      id: "prior",
      title: "Old discussion",
      project_id: project.id,
      teammate: member,
      workspace_mode: "persistent",
    }),
  });
  const reads: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/sessions/prior")) reads.push(r.url());
  });
  await page.route("/hecate/v1/teammates", (route) =>
    route.fulfill({
      json: { object: "teammates", data: [athena, { id: "other", name: "Not on roster" }] },
    }),
  );
  await page.route("/hecate/v1/projects/" + project.id + "/roster", (route) =>
    route.fulfill({
      json: { object: "project_roster", data: [{ ...roster, teammate_id: athena.id }] },
    }),
  );
  await page.goto("/teammates");
  await page.getByRole("button", { name: "Expand projects" }).click();
  await page.getByRole("button", { name: "Project " + project.name, exact: true }).click();
  await expect(page.getByRole("button", { name: "New teammate", exact: true })).toHaveCount(0);
  const person = page.getByRole("button", { name: "Profile for Athena" });
  await person.click();
  const profile = page.getByRole("dialog", { name: "Profile for Athena" });
  await expect(profile.getByText("Old discussion")).toBeVisible();
  expect(await profile.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(reads).toEqual([]);
  const creating = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith("/chat/sessions"),
  );
  await profile.getByRole("button", { name: "New conversation" }).click();
  expect((await creating).postDataJSON()).toMatchObject({
    project_id: project.id,
    teammate_id: athena.id,
    expected_membership_revision: roster.membership_revision,
  });
});

test("a teammate can own a live goal in someone else's conversation", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const project = MOCK_PROJECTS[0];
  const hermes = {
    id: "tm_b",
    name: "Hermes",
    project_id: project.id,
    membership_revision: "starter",
  };
  const owner = { ...athena, project_id: project.id, membership_revision: "owner" };
  const gateway = await mockGatewayAPIs(page, {
    ...settings,
    teammates: [hermes, owner],
    existingChat: legacyChat({
      id: "review",
      title: "Release checks",
      status: "running",
      project_id: project.id,
      teammate: hermes,
      workspace_mode: "persistent",
    }),
  });
  const work: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (
      url.pathname.startsWith("/hecate/v1/chat/sessions/") ||
      (url.pathname === "/hecate/v1/chat/sessions" && r.method() !== "GET")
    )
      work.push(url.pathname);
  });
  await page.route("/hecate/v1/teammates", (route) =>
    route.fulfill({
      json: { object: "teammates", data: [athena, { id: hermes.id, name: hermes.name }] },
    }),
  );
  await page.route("/hecate/v1/projects/" + project.id + "/roster", (route) =>
    route.fulfill({
      json: {
        object: "project_roster",
        data: [hermes, owner].map((m) => ({
          teammate_id: m.id,
          project_id: project.id,
          membership_revision: m.membership_revision,
        })),
      },
    }),
  );
  let status = "running";
  await page.route("**/hecate/v1/teammate-activity?*", (route) => {
    const q = new URL(route.request().url()).searchParams;
    if (q.get("scope") === "personal")
      return route.fulfill({
        json: { object: "teammate_activity", scope: "personal", data: [], has_more: false },
      });
    expect(q.get("project_id")).toBe(project.id);
    return route.fulfill({
      json: {
        object: "teammate_activity",
        scope: "project",
        project_id: project.id,
        has_more: false,
        data: [
          { teammate_id: hermes.id, membership_revision: "starter", status: "idle", goals: [] },
          {
            teammate_id: athena.id,
            membership_revision: "owner",
            status,
            goals: [
              {
                session_id: "review",
                goal_id: "initial",
                turn_id: "launch",
                launch_steps: 2,
                updated_at: "2026-07-14T08:30:00Z",
                status,
              },
            ],
          },
        ],
      },
    });
  });
  await page.goto("/teammates");
  await page.getByRole("button", { name: "Expand projects" }).click();
  await page.getByRole("button", { name: "Project " + project.name, exact: true }).click();
  const person = page.getByRole("button", { name: "View Athena" });
  await expect(person).toHaveAccessibleDescription(/Working/);
  await expect(
    page.getByRole("button", { name: "Resume with Hermes" }),
  ).toHaveAccessibleDescription("Release checks");
  await person.click();
  const profile = page.getByRole("dialog", { name: "Profile for Athena" });
  const goal = profile
    .getByRole("region", { name: "Background goals" })
    .getByRole("button", { name: /Release checks/ });
  await expect(goal).toContainText("Working");
  status = "awaiting_approval";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(goal).toContainText("Waiting for approval · 2 tasks this launch");
  expect(await profile.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(work).toEqual([]);
  await goal.click();
  await expect(page).toHaveURL(/\/teammates\?chat=review$/);
  await expect(page.getByRole("heading", { name: "Release checks", exact: true })).toBeVisible();
  expect(gateway.chatMessagePayloads).toEqual([]);
});
