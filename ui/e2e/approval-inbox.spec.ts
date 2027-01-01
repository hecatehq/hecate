import {
  test,
  expect,
  mockGatewayAPIs,
  MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
  MOCK_TOOL_MODELS,
} from "./fixtures";
import type { Page } from "@playwright/test";

async function setupGoal(page: Page, review = false) {
  const member = { id: "tm", name: "Athena", membership_revision: "rev", project_id: "proj_e2e" };
  const session = {
    id: "goal-chat",
    title: "Agent work",
    agent_id: "hecate",
    project_id: member.project_id,
    teammate: member,
    workspace: "/tmp/goal",
    workspace_mode: "persistent",
    provider: "openai",
    model: "gpt-4o-mini",
    status: "completed",
    messages: [],
    goal: {
      id: "goal",
      turn_id: "turn",
      status: review ? "review" : "blocked",
      steps: 1,
      teammate: member,
      objective: "Prepare the release",
      report: review ? "Release notes prepared." : "Which version?",
    },
  };
  let turn = session.goal.turn_id;
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/chat/sessions/"))
      writes.push(request.url());
  });
  await page.route("/hecate/v1/chat/sessions", (route) =>
    route.fulfill({ json: { object: "chat_sessions", data: [session] } }),
  );
  await page.route("/hecate/v1/chat/sessions/goal-chat", (route) =>
    route.fulfill({ json: { object: "chat_session", data: session } }),
  );
  await page.route("/hecate/v1/teammate-inbox", (route) =>
    route.fulfill({
      json: {
        object: "teammate_inbox",
        has_more: false,
        data:
          session.goal.status === "accepted"
            ? []
            : [
                {
                  source: "goal",
                  project_id: session.project_id,
                  teammate_id: member.id,
                  teammate_name: member.name,
                  session_id: session.id,
                  goal_id: session.goal.id,
                  turn_id: turn,
                  status: session.goal.status,
                  updated_at: new Date().toISOString(),
                },
              ],
      },
    }),
  );
  await page.goto("/tasks");
  const trigger = page.getByRole("button", { name: "Waiting for you · 1" });
  const dialog = page.getByRole("dialog", { name: "Inbox" });
  const openGoal = dialog.getByRole("button", {
    name: /^Athena · Goal (needs input|ready for review) · E2E workspace · Agent work/,
  });
  const summary = page.locator("summary").filter({ hasText: "Goal · @Athena" });
  return {
    session,
    writes,
    trigger,
    dialog,
    openGoal,
    summary,
    staleTurn: () => {
      turn = "older-turn";
    },
  };
}

test("a late task list cannot replace the inbox goal while Teammates loads", async ({ page }) => {
  let releaseTasks!: () => void;
  const tasks = new Promise<void>((resolve) => {
    releaseTasks = resolve;
  });
  await page.route("**/hecate/v1/tasks?*", async (route) => {
    await tasks;
    await route.fulfill({ json: { object: "tasks", data: [] } });
  });
  let releaseChat!: () => void;
  const chat = new Promise<void>((resolve) => {
    releaseChat = resolve;
  });
  const chatChunk = "**/src/features/chats/ChatView.tsx*";
  await page.route(chatChunk, async (route) => {
    await chat;
    await route.continue();
  });

  const { session, trigger, openGoal, summary, writes } = await setupGoal(page);
  try {
    await expect(page.getByText("Checking the task runtime for recent work.")).toBeVisible();
    await trigger.click();
    await Promise.all([page.waitForRequest(chatChunk), openGoal.click()]);
    await expect(page).toHaveURL("/teammates?chat=goal-chat");

    // Let Tasks finish its initial selection while the old workspace is still mounted.
    releaseTasks();
    await expect(page.getByText("Start a task", { exact: true })).toBeVisible();
    await expect(page).toHaveURL("/teammates?chat=goal-chat");
  } finally {
    releaseTasks();
    releaseChat();
  }
  await expect(summary).toBeFocused();
  await expect(page.getByText(session.goal.report)).toBeVisible();
  expect(writes).toEqual([]);
});

test("open a teammate request in its exact goal, keep the same chat and avoid sending a turn", async ({
  page,
}) => {
  const { session, writes, trigger, dialog, openGoal, summary, staleTurn } = await setupGoal(page);
  for (let i = 0; i < 2; i++) {
    await trigger.click();
    await expect(dialog).not.toContainText(session.goal.report);
    await openGoal.click();
    await expect(page).toHaveURL(/teammates\?chat=goal-chat/);
    await expect(summary).toBeFocused();
    await expect(page.getByText(session.goal.report)).toBeVisible();
    await summary.click();
  }
  staleTurn();
  await trigger.click();
  await openGoal.click();
  await expect(page.getByText(/This goal has changed/)).toBeVisible();
  await expect(page.getByText(session.goal.report)).not.toBeVisible();
  expect(writes).toEqual([]);
});

test("accept a teammate result from the inbox on a phone without launching more work", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 760 });
  const { session, trigger, openGoal, summary, writes } = await setupGoal(page, true);
  const path = "/hecate/v1/chat/sessions/goal-chat/goal/accept";
  let decision: unknown;
  await page.route(path, (route) => {
    decision = route.request().postDataJSON();
    session.goal.status = "accepted";
    Object.assign(session, {
      goal_reviews: [
        {
          goal_id: session.goal.id,
          turn_id: session.goal.turn_id,
          message_id: "result",
          action: "accepted",
          created_at: new Date().toISOString(),
        },
      ],
    });
    return route.fulfill({ json: { object: "chat_session", data: session } });
  });
  await trigger.click();
  await openGoal.click();
  await expect(summary).toBeFocused();
  await expect(page.getByText(session.goal.report)).toBeVisible();
  const accept = page.getByRole("button", { name: "Accept & close" });
  await accept.focus();
  await page.keyboard.press("Enter");
  await expect(summary).toContainText("Accepted");
  await expect(summary).toBeFocused();
  await expect(trigger).toBeHidden();
  await expect(accept).toBeHidden();
  expect(decision).toEqual({ goal_id: "goal", expected_turn_id: "turn" });
  await page.reload();
  await expect(summary).toContainText("Accepted");
  const history = page.locator("summary").filter({ hasText: "Review history" });
  await history.click();
  await expect(page.getByRole("listitem").filter({ hasText: "Accepted" })).toBeVisible();
  expect(writes.map((url) => new URL(url).pathname)).toEqual([path]);
});

test("review the current goal from the phone chat sidebar and settings", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { session, writes, trigger, openGoal, summary } = await setupGoal(page);
  async function reviewGoal() {
    await trigger.click();
    await openGoal.click();
    await expect(summary).toBeVisible();
    await expect(summary).toBeFocused();
    await expect(page.getByText(session.goal.report)).toBeVisible();
    await summary.click();
  }
  await reviewGoal();
  for (const name of ["Open teammates sidebar", "Chat settings"]) {
    await page.getByRole("button", { name }).click();
    await expect(summary).toBeHidden();
    await reviewGoal();
  }
  expect(writes).toEqual([]);
});

for (const run of [false, true]) {
  test(`review failed responsibility ${run ? "run" : "trigger"} from the inbox`, async ({
    page,
  }) => {
    const task = { id: "scheduled", title: "Check builds", status: "failed" };
    const occurrence = {
      id: "r1",
      task_id: task.id,
      status: task.status,
      number: 1,
      model_call_count: 0,
    };
    await page.route(/\/hecate\/v1\/task(s|-schedules)\b/, (route) => {
      const path = new URL(route.request().url()).pathname;
      const data = path.endsWith("/tasks")
        ? [task]
        : path.endsWith("/scheduled")
          ? task
          : path.endsWith("/runs") && run
            ? [occurrence]
            : [];
      return route.fulfill({ json: { object: "list", data } });
    });
    await page.route("/hecate/v1/teammate-inbox", (route) =>
      route.fulfill({
        json: {
          object: "teammate_inbox",
          has_more: false,
          data: [
            {
              source: "responsibility",
              project_id: "project-unknown",
              teammate_id: "tm",
              teammate_name: "Athena",
              task_id: task.id,
              title: task.title,
              occurrence_id: "occ",
              updated_at: new Date().toISOString(),
              ...(run
                ? { status: "run_failed", run_id: occurrence.id }
                : { status: "trigger_failed" }),
            },
          ],
        },
      }),
    );
    await page.goto("/");
    await page.getByRole("button", { name: "Waiting for you · 1" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: /Hide for this session/ }).click();
    await expect(dialog.getByRole("button", { name: /Show hidden/ })).toBeFocused();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Inbox", exact: true }).click();
    await dialog.getByRole("button", { name: /Show hidden/ }).click();
    await dialog
      .getByRole("button", {
        name: /^Athena · Responsibility .*Project · Check builds/,
      })
      .click();
    await expect(page).toHaveURL(run ? /task=scheduled&run=r1/ : /task=scheduled$/);
  });
}

const reportFinding = "Two builds need investigation.";

async function openReport(page: Page, answer = reportFinding) {
  await page.setViewportSize({ width: 360, height: 760 });
  const task = {
    id: "scheduled",
    title: "Check builds",
    status: "completed",
    latest_run_id: "newer",
    project_id: "proj_e2e",
    execution_kind: "agent_loop",
    prompt: "Private scheduled instructions",
    workspace_mode: "ephemeral",
    teammate: { teammate_id: "tm", name: "Athena", membership_revision: "rev", role_id: "qa" },
  };
  const run = {
    id: "run-1",
    status: "completed",
    task_id: task.id,
    project_id: task.project_id,
    number: 1,
    model_call_count: 1,
    schedule_id: "schedule",
    schedule_occurrence_id: "occ",
    scheduled_for: "2026-03-16T12:00:00Z",
    workspace_path: "/tmp/private-scheduled-run",
    artifact_count: 2,
  };
  const artifact = {
    id: "answer",
    task_id: task.id,
    run_id: run.id,
    kind: "summary",
    name: "agent-final-answer.txt",
    storage_kind: "inline",
    mime_type: "text/plain",
    status: "ready",
    content_text: answer,
  };
  const writes: string[] = [];
  const reads: string[] = [];
  await page.route(/\/hecate\/v1\/task(s|-schedules)\b/, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== "GET") writes.push(path);
    if (path.endsWith("/artifacts")) reads.push(path);
    if (path.endsWith("/stream")) {
      const event = { data: { run, terminal: true, sequence: 1, activity: [], artifacts: [] } };
      return route.fulfill({
        contentType: "text/event-stream",
        body: `data: ${JSON.stringify(event)}\n\n`,
      });
    }
    const data = path.endsWith("/tasks")
      ? [task]
      : path.endsWith("/scheduled")
        ? task
        : path.endsWith("/runs")
          ? [{ ...run, id: "newer", number: 2, schedule_occurrence_id: "next" }, run]
          : path.endsWith("/run-1/artifacts")
            ? [
                artifact,
                {
                  ...artifact,
                  id: "output",
                  kind: "stdout",
                  name: "output.txt",
                  content_text: "Private tool output",
                },
              ]
            : [];
    return route.fulfill({ json: { object: "list", data } });
  });
  await page.route("/hecate/v1/teammate-inbox", (route) =>
    route.fulfill({
      json: {
        object: "teammate_inbox",
        data: [],
        has_more: false,
        reports_have_more: false,
        reports: [
          {
            source: "responsibility",
            task_id: task.id,
            title: task.title,
            project_id: task.project_id,
            teammate_id: task.teammate.teammate_id,
            teammate_name: task.teammate.name,
            occurrence_id: run.schedule_occurrence_id,
            run_id: run.id,
            status: "completed",
            updated_at: new Date().toISOString(),
            step_count: 2,
            artifact_count: run.artifact_count,
          },
        ],
      },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Reports · 1" }).click();
  const dialog = page.getByRole("dialog", { name: "Inbox" });
  const link = dialog.getByRole("button", { name: /^Athena · Check builds/ });
  await expect(link).toBeVisible();
  await expect(dialog).not.toContainText(reportFinding);
  expect(reads).toEqual([]);
  const stream = page.waitForResponse(/\/run-1\/stream\?/);
  await link.click();
  await stream;
  await expect(page).toHaveURL(/task=scheduled&run=run-1/);
  await expect(page.getByRole("region", { name: "Teammate report" })).toContainText(reportFinding);
  await expect(page.getByRole("heading", { name: "Teammate report" })).toBeFocused();
  expect(reads).toEqual(["/hecate/v1/tasks/scheduled/runs/run-1/artifacts"]);
  return { link, run, reads, writes };
}

test("open a proactive report on a phone, even when a newer run exists by the time it opens", async ({
  page,
}) => {
  const { link, run, reads, writes } = await openReport(page);
  await page.getByRole("button", { name: "Back to tasks" }).click();
  await expect(page.getByRole("region", { name: "Teammate report" })).toBeHidden();
  await page.getByRole("button", { name: "Reports · 1" }).click();
  await link.click();
  await expect(page.getByRole("heading", { name: "Teammate report" })).toBeFocused();
  // A stale event can't substitute a different run, even if the Task still exists.
  await page.route("/hecate/v1/tasks/scheduled/runs", (route) =>
    route.fulfill({
      json: { object: "list", data: [{ ...run, id: "newer", schedule_occurrence_id: "next" }] },
    }),
  );
  await page.getByRole("button", { name: "Reports · 1" }).click();
  await link.click();
  await expect(page.getByText(/This teammate report is no longer available/)).toBeVisible();
  await expect(page.getByText(reportFinding)).toHaveCount(0);
  expect(reads.some((path) => path.includes("/newer/"))).toBe(false);
  expect(writes).toEqual([]);
});

async function openMessageSender(page: Page) {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const project_id = "proj_e2e";
  const members = [
    { id: "tm", name: "Athena", project_id, membership_revision: "rev" },
    { id: "peer", name: "Hermes", project_id, membership_revision: "new" },
  ];
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    teammates: members,
    models: MOCK_TOOL_MODELS,
  });
  await page.route("/hecate/v1/teammates", (r) =>
    r.fulfill({ json: { object: "teammates", data: members } }),
  );
  await page.route("/hecate/v1/projects/proj_e2e/roster", (r) =>
    r.fulfill({
      json: {
        object: "project_roster",
        data: members.map((m) => ({
          project_id,
          teammate_id: m.id,
          membership_revision: m.membership_revision,
        })),
      },
    }),
  );
  const source = { sender_id: "tm", sender_revision: "rev", task_id: "scheduled", run_id: "run-1" };
  const preview = {
    ...source,
    project_id,
    recipient_id: "peer",
    recipient_revision: "new",
    excerpt: reportFinding,
    truncated: false,
    preview_digest: "digest",
  };
  const receipt = {
    ...source,
    project_id,
    recipient_id: "peer",
    recipient_revision: "new",
    id: "m1",
    created_at: "2026-07-14T08:30:00Z",
  };
  const posts: unknown[] = [];
  const review = {
    task_id: "review",
    run_id: "review-run",
    project_id,
    teammate_id: "peer",
    teammate_name: "Hermes",
    source_task_id: source.task_id,
    source_run_id: source.run_id,
    status: "queued",
    updated_at: new Date().toISOString(),
  };
  await page.route("**/roster/peer/messages**", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    expect(url.searchParams.get("expected_membership_revision")).toBe("new");
    if (req.method() === "POST") {
      posts.push(req.postDataJSON());
      if (url.pathname.endsWith("/preview"))
        return route.fulfill({ json: { object: "teammate_message_review", data: preview } });
      if (url.pathname.endsWith("/review"))
        return route.fulfill({ status: 201, json: { object: "teammate_review", data: review } });
      return route.fulfill({ status: 201, json: { object: "teammate_message", data: receipt } });
    }
    if (url.pathname.endsWith("/m1"))
      return route.fulfill({
        json: { object: "teammate_message_review", data: { ...preview, ...receipt } },
      });
    return route.fulfill({ json: { object: "teammate_messages", data: [receipt] } });
  });
  await page.addInitScript((id) => localStorage.setItem("hecate.project", id), project_id);
  const { writes } = await openReport(page);
  await page.getByRole("button", { name: "Message teammate" }).click();
  const send = page.getByRole("dialog", { name: "Message teammate" });
  await send.getByRole("combobox", { name: "Recipient" }).selectOption("peer");
  await expect(send).toContainText(reportFinding);
  return { send, source, posts, writes, gateway, review, project_id };
}

test("forward one report and review it in a different teammate's mailbox after reload", async ({
  page,
}) => {
  const { send, source, posts, writes, gateway, project_id } = await openMessageSender(page);
  await send.getByRole("button", { name: "Send to mailbox" }).click();
  await expect(send).toContainText("Sent to Hermes");
  expect(posts).toEqual([source, { ...source, preview_digest: "digest" }]);
  expect(writes).toEqual([]);
  await page.setViewportSize({ width: 1150, height: 800 });
  await page.goto("/teammates");
  await page.getByRole("button", { name: "Profile for Hermes" }).click();
  const profile = page.getByRole("dialog", { name: "Profile for Hermes" });
  await profile.getByRole("button", { name: "Messages", exact: true }).click();
  await expect(profile).not.toContainText(reportFinding);
  await profile.getByRole("button", { name: "Review message" }).click();
  await expect(profile).toContainText("> " + reportFinding);
  const create = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/chat/sessions"),
  );
  await profile.getByRole("button", { name: "Open draft" }).click();
  const payload = (await create).postDataJSON();
  expect(payload).toMatchObject({
    project_id,
    teammate_id: "peer",
    expected_membership_revision: "new",
  });
  expect(JSON.stringify(payload)).not.toContain(reportFinding);
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
    /> Two builds need investigation/,
  );
  expect(gateway.chatMessagePayloads).toEqual([]);
});

test("request a single independent review and open the review and the exact original from Inbox", async ({
  page,
}) => {
  const { send, source, posts, writes, gateway, review } = await openMessageSender(page);
  await send.getByRole("checkbox", { name: "Request a one-time review" }).check();
  await expect(send).toContainText("empty, read-only workspace");
  const submit = send.getByRole("button", { name: "Send & request review" });
  await expect(submit).toBeDisabled();
  await send.getByRole("button", { name: "Any provider" }).click();
  await send.getByRole("option", { name: /OpenAI/ }).click();
  await send.getByRole("button", { name: /Model picker/ }).click();
  await send.getByRole("option", { name: "gpt-4o-mini" }).click();
  await expect(submit).toBeDisabled();
  await send.getByRole("spinbutton", { name: "Cost ceiling (USD)" }).fill("0.25");
  await submit.click();
  await expect(send).toContainText("Review Task created for Hermes");
  expect(posts).toEqual([
    source,
    {
      ...source,
      preview_digest: "digest",
      requested_provider: "openai",
      requested_model: "gpt-4o-mini",
      budget_micros_usd: 250000,
    },
  ]);
  const result = "Check whether both builds use the new cache.";
  const task = {
    id: review.task_id,
    project_id: review.project_id,
    execution_kind: "agent_loop",
    origin_kind: "teammate_review",
    origin_id: source.run_id,
    review_source_task_id: source.task_id,
    title: "Review teammate report",
    prompt: reportFinding,
    status: "completed",
    latest_run_id: review.run_id,
    teammate: { teammate_id: "peer", membership_revision: "new", name: "Hermes", role_id: "" },
  };
  const run = {
    id: review.run_id,
    task_id: task.id,
    project_id: review.project_id,
    status: "completed",
    number: 1,
    model_call_count: 1,
  };
  const answer = {
    id: "final",
    task_id: task.id,
    run_id: run.id,
    kind: "summary",
    name: "agent-final-answer.txt",
    storage_kind: "inline",
    mime_type: "text/plain",
    status: "ready",
    content_text: result,
  };
  await page.route(/\/hecate\/v1\/tasks\/review\b/, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== "GET") writes.push(path);
    if (path.endsWith("/stream")) {
      const event = {
        data: { run, terminal: true, sequence: 1, activity: [], artifacts: [answer] },
      };
      return route.fulfill({
        contentType: "text/event-stream",
        body: `data: ${JSON.stringify(event)}\n\n`,
      });
    }
    const data = path.endsWith("/review")
      ? task
      : path.endsWith("/runs")
        ? [run]
        : path.endsWith("/artifacts")
          ? [answer]
          : [];
    return route.fulfill({ json: { object: path.endsWith("/review") ? "task" : "list", data } });
  });
  await page.route("/hecate/v1/teammate-inbox", (route) =>
    route.fulfill({
      json: {
        object: "teammate_inbox",
        data: [],
        has_more: false,
        reviews: [{ ...review, status: "completed" }],
        reviews_have_more: false,
      },
    }),
  );
  await send.getByRole("button", { name: "Open review Task" }).click();
  await expect(page).toHaveURL(/task=review&run=review-run/);
  const heading = page.getByRole("heading", { name: "Teammate review" });
  await expect(heading).toBeFocused();
  await expect(page.getByRole("region", { name: "Teammate review" })).toContainText(result);
  await expect(page.getByRole("button", { name: "Message teammate" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Set schedule" })).toHaveCount(0);
  await page.reload();
  const trigger = page.getByRole("button", { name: "Reviews · 1" });
  await trigger.click();
  const inbox = page.getByRole("dialog", { name: "Inbox" });
  await expect(inbox).not.toContainText(result);
  await expect(inbox).not.toContainText(reportFinding);
  await inbox.getByRole("button", { name: /^Open original: Hermes/ }).click();
  await expect(page).toHaveURL(/task=scheduled&run=run-1/);
  await expect(page.getByRole("heading", { name: "Teammate report" })).toBeFocused();
  await trigger.click();
  await inbox.getByRole("button", { name: /^Hermes · Review complete/ }).click();
  await expect(heading).toBeFocused();
  expect(writes).toEqual([]);
  expect(gateway.chatMessagePayloads).toEqual([]);
});

async function previewReportFollowUp(page: Page, membership = "rev") {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const profile = {
    id: "inspect",
    name: "Build reviewer",
    tools_enabled: true,
    writes_allowed: false,
    network_allowed: false,
    approval_policy: "require",
    provider_hint: "openai",
    model_hint: "gpt-4o-mini",
  };
  const member = {
    id: "tm",
    name: "Athena",
    project_id: "proj_e2e",
    membership_revision: membership,
    agent_preset_id: profile.id,
    agent_preset_name: profile.name,
    execution_revision: "current-profile",
  };
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    teammates: [member],
    teammatePresets: [profile],
    models: MOCK_TOOL_MODELS,
  });
  await page.route("/hecate/v1/teammates", (r) =>
    r.fulfill({ json: { object: "teammates", data: [{ ...member, agent_preset: profile }] } }),
  );
  await page.route("/hecate/v1/projects/proj_e2e/roster", (r) =>
    r.fulfill({
      json: {
        object: "project_roster",
        data: [
          {
            project_id: member.project_id,
            teammate_id: member.id,
            membership_revision: membership,
            role_id: "qa",
          },
        ],
      },
    }),
  );
  const creates: unknown[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/hecate/v1/chat/sessions"))
      creates.push(req.postDataJSON());
  });
  const { writes } = await openReport(
    page,
    reportFinding + "\n" + "More findings. ".repeat(600) + "End of long answer",
  );
  await page.getByRole("button", { name: "Ask Athena" }).click();
  const preview = page.getByRole("dialog", { name: "Ask Athena" });
  await expect(preview).toBeVisible();
  return { gateway, creates, preview, writes };
}

test("review a bounded report excerpt and send only the edited draft to its original teammate", async ({
  page,
}) => {
  const { gateway, creates, preview, writes } = await previewReportFollowUp(page);
  const source = "/tasks?task=scheduled&run=run-1";
  await expect(preview).toContainText("Build reviewer");
  await expect(preview).toContainText("E2E workspace");
  await expect(preview).toContainText("New managed copy of /tmp/hecate-e2e");
  await expect(preview).toContainText("> " + reportFinding);
  await expect(preview).toContainText(source);
  await expect(preview).not.toContainText("End of long answer");
  const reviewedDraft = await preview.getByText("Unverified report (excerpt)").textContent();
  expect(creates).toHaveLength(0);
  await preview.getByRole("button", { name: "Open draft" }).click();
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(message).toHaveValue(/Two builds need investigation/);
  const draft = await message.inputValue();
  expect(draft).toBe(reviewedDraft);
  expect(draft).toContain(source);
  expect(draft).not.toMatch(
    /Private tool output|Private scheduled instructions|private-scheduled-run|End of long answer/,
  );
  const owner = {
    teammate_id: "tm",
    expected_membership_revision: "rev",
    expected_execution_revision: "current-profile",
  };
  expect(creates).toMatchObject([
    {
      ...owner,
      agent_id: "hecate",
      project_id: "proj_e2e",
      workspace_mode: "persistent",
      workspace: "/tmp/hecate-e2e",
    },
  ]);
  expect(JSON.stringify(creates)).not.toContain(reportFinding);
  expect(gateway.chatMessagePayloads).toHaveLength(0);
  const edited = "Which build blocks the release?\n\n" + draft;
  await message.fill(edited);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect
    .poll(() => gateway.chatMessagePayloads)
    .toMatchObject([
      {
        ...owner,
        content: edited,
        tools_enabled: true,
        model: "gpt-4o-mini",
      },
    ]);
  expect(gateway.chatAttachmentUploads).toHaveLength(0);
  expect(writes).toEqual([]);
});

test("rejoining the project does not authorize a follow-up to an old report", async ({ page }) => {
  const { gateway, creates, preview } = await previewReportFollowUp(page, "rejoined");
  await expect(preview.getByRole("alert")).toContainText("membership is no longer active");
  await expect(preview.getByRole("button", { name: "Open draft" })).toBeDisabled();
  const refresh = preview.getByRole("button", { name: "Refresh teammates" });
  await refresh.focus();
  await page.keyboard.press("Enter");
  await expect(preview.getByRole("alert")).toContainText("membership is no longer active");
  await expect(preview.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Ask Athena" })).toBeFocused();
  await expect(page.getByRole("region", { name: "Teammate report" })).toContainText(reportFinding);
  expect(creates).toHaveLength(0);
  expect(gateway.chatMessagePayloads).toHaveLength(0);
});

test("the phone inbox focuses the exact pending task request even from the task index", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/approvals"))
      writes.push(request.url());
  });
  const task = {
    id: "task-a",
    title: "Compile changes",
    status: "awaiting_approval",
    latest_run_id: "run-b",
    execution_kind: "shell",
  };
  const run = {
    id: "run-b",
    task_id: task.id,
    status: task.status,
    number: 1,
    model_call_count: 0,
  };
  const approval = {
    id: "decision",
    task_id: task.id,
    run_id: run.id,
    status: "pending",
    kind: "shell_command",
    created_at: new Date().toISOString(),
    reason: "Confirm the build",
  };
  const other = { ...approval, id: "another", reason: "Check dependencies" };
  let pending = [other, approval];
  await page.route(/\/hecate\/v1\/task(s|-schedules)\b/, (route) => {
    const path = new URL(route.request().url()).pathname;
    const data = path.endsWith("/tasks")
      ? [task]
      : path.endsWith("/task-a")
        ? task
        : path.endsWith("/runs")
          ? [run]
          : path.endsWith("/approvals")
            ? pending
            : [];
    return route.fulfill({ json: { object: "list", data } });
  });
  await page.route("/hecate/v1/approvals/pending", (route) =>
    route.fulfill({
      json: {
        object: "pending_approvals",
        data: [{ ...approval, source: "task" }],
        has_more: false,
      },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Waiting for you · 1" }).click();
  await page.getByRole("button", { name: /Task · shell command/i }).click();
  await expect(page).toHaveURL(/task=task-a&run=run-b/);
  const target = page
    .getByRole("group", { name: "Shell execution" })
    .filter({ hasText: approval.reason });
  await expect(target).toBeFocused();
  await expect(target.getByRole("button", { name: /Approve and resume/ })).toBeVisible();
  await page.getByRole("button", { name: "Back to tasks" }).click();
  await page.getByRole("button", { name: "Waiting for you · 1" }).click();
  await page.getByRole("button", { name: /Task · shell command/i }).click();
  await expect(target).toBeFocused();
  pending = [other];
  await page.getByRole("button", { name: "Waiting for you · 1" }).click();
  await page.getByRole("button", { name: /Task · shell command/i }).click();
  await expect(page.getByText(/no longer pending/)).toBeVisible();
  await expect(page.getByText(other.reason)).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("reviewing an external permission on a phone opens its exact dialog even from the sidebar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/approvals"))
      writes.push(request.url());
  });
  const session = {
    id: "session-1",
    title: "Agent work",
    agent_id: "claude_code",
    status: "running",
    messages: [],
  };
  const permission = {
    id: "permission",
    session_id: session.id,
    adapter_id: session.agent_id,
    created_at: new Date().toISOString(),
    tool_kind: "file_write",
    tool_name: "Write release notes",
    status: "pending",
    acp_options: [{ option_id: "allow_once", kind: "allow_once", name: "Allow once" }],
    scope_choices: ["once"],
    expires_at: new Date(Date.now() + 300000).toISOString(),
  };
  const others = ["first", "second"].map((id) => ({
    ...permission,
    id,
    tool_name: "Other request",
  }));
  const pending = [...others, permission];
  let live = true;
  await page.route("/hecate/v1/chat/sessions", (route) =>
    route.fulfill({ json: { object: "chat_sessions", data: [session] } }),
  );
  await page.route("/hecate/v1/chat/sessions/session-1", (route) =>
    route.fulfill({ json: { object: "chat_session", data: session } }),
  );
  await page.route("/hecate/v1/chat/sessions/session-1/approvals*", (route) =>
    route.fulfill({
      json: {
        object: "list",
        data: pending,
      },
    }),
  );
  await page.route("/hecate/v1/chat/sessions/session-1/approvals/permission", (route) =>
    route.fulfill({ json: { object: "chat_approval", data: permission } }),
  );
  await page.route("/hecate/v1/approvals/pending", (route) =>
    route.fulfill({
      json: {
        object: "pending_approvals",
        data: live
          ? [
              {
                id: permission.id,
                adapter_id: permission.adapter_id,
                session_id: permission.session_id,
                created_at: permission.created_at,
                source: "external_agent",
                kind: permission.tool_kind,
              },
            ]
          : [],
        has_more: false,
      },
    }),
  );
  await page.goto("/tasks");
  const modal = page.getByRole("dialog", { name: "Agent approval" });
  async function review(expire = false) {
    await page.getByRole("button", { name: "Waiting for you · 1" }).click();
    await expect(
      page.getByRole("dialog").getByRole("button", { name: /file write.*Agent work/ }),
    ).toBeVisible();
    if (expire) live = false;
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /file write.*Agent work/ })
      .click();
  }
  for (const panel of [null, "Open teammates sidebar", "Chat settings"]) {
    if (panel) await page.getByRole("button", { name: panel }).click();
    await review();
    await expect(page).toHaveURL(/teammates\?chat=session-1/);
    await expect(modal.getByText(/Write release notes/)).toBeVisible();
    await expect(modal.getByText(/Other request/)).toHaveCount(0);
    await expect(modal).not.toContainText(/ACP|allow_once|claude_code/i);
    if (!panel) await page.keyboard.press("Escape");
    else if (panel === "Chat settings")
      await page.locator(".dialog-backdrop").click({ position: { x: 4, y: 4 } });
    else await modal.getByRole("button", { name: "Close", exact: true }).click();
    await expect(modal).toHaveCount(0);
    await expect(page.getByTestId("agent-approval-banner-review").first()).toBeVisible();
  }
  // The session store can still contain a pending record with no live waiter.
  await review(true);
  await expect(page.getByText(/no longer pending/)).toBeVisible();
  await expect(modal).toHaveCount(0);
  expect(writes).toEqual([]);
});
