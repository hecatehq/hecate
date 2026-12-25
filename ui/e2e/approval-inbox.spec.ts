import { test, expect } from "./fixtures";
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
    await expect(page).toHaveURL(/chats\?chat=session-1/);
    await expect(page.getByTestId("agent-approval-banner-review")).toBeVisible();
  }
});
