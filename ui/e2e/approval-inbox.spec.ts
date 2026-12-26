import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

async function setupGoal(page: Page) {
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
      status: "blocked",
      steps: 1,
      teammate: member,
      objective: "Prepare the release",
      report: "Which version?",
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
        data: [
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
  const dialog = page.getByRole("dialog", { name: "Waiting for you" });
  const openGoal = dialog.getByRole("button", {
    name: /^Athena · Goal needs input · E2E workspace · Chat/,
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
        name: /^Athena · Responsibility .*project-unknown · Task · Check builds/,
      })
      .click();
    await expect(page).toHaveURL(run ? /task=scheduled&run=r1/ : /task=scheduled$/);
  });
}

test("review a native decision from the global inbox", async ({ page }) => {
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
  await page.route(/\/hecate\/v1\/task(s|-schedules)\b/, (route) => {
    const path = new URL(route.request().url()).pathname;
    const data = path.endsWith("/tasks")
      ? [task]
      : path.endsWith("/task-a")
        ? task
        : path.endsWith("/runs")
          ? [run]
          : path.endsWith("/approvals")
            ? [approval]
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
  await expect(page.getByRole("button", { name: /Approve and resume/ })).toBeVisible();
});

test("reviewing an external permission opens its Chat and preserves the active session on repeat", async ({
  page,
}) => {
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
  };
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
        data: [
          {
            ...permission,
            tool_kind: "fs",
            tool_name: "write_file",
            status: "pending",
            expires_at: new Date(Date.now() + 300000).toISOString(),
          },
        ],
      },
    }),
  );
  await page.route("/hecate/v1/approvals/pending", (route) =>
    route.fulfill({
      json: {
        object: "pending_approvals",
        data: [{ ...permission, source: "external_agent", kind: "fs" }],
        has_more: false,
      },
    }),
  );
  await page.goto("/tasks");
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "Waiting for you · 1" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /session-1/ })
      .click();
    await expect(page).toHaveURL(/teammates\?chat=session-1/);
    await expect(page.getByTestId("agent-approval-banner-review")).toBeVisible();
  }
});
