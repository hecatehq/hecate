import { test, expect } from "./fixtures";

test("run summary links a failed command to its step on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const task = {
    id: "task-a",
    title: "Verify changes",
    status: "completed",
    latest_run_id: "run-b",
    execution_kind: "agent_loop",
  };
  const run = {
    id: "run-b",
    task_id: task.id,
    status: task.status,
    number: 1,
    model_call_count: 1,
    step_count: 1,
    artifact_count: 1,
  };
  const owner = { task_id: task.id, run_id: run.id };
  const step = {
    ...owner,
    id: "s1",
    index: 3,
    kind: "tool",
    tool_name: "shell_exec",
    title: "Run checks",
    status: "failed",
    input: { command: "go test ./... -token secret-arg" },
  };
  const patch = { ...owner, id: "a1", kind: "patch", status: "proposed", name: "server.ts.patch" };
  await page.route(/\/hecate\/v1\/task(s|-schedules)\b/, (route) => {
    const path = new URL(route.request().url()).pathname;
    const data = path.endsWith("/tasks")
      ? [task]
      : path.endsWith("/task-a")
        ? task
        : path.endsWith("/runs")
          ? [run]
          : path.endsWith("/steps")
            ? [step]
            : path.endsWith("/artifacts")
              ? [patch]
              : [];
    return route.fulfill({ json: { object: "list", data } });
  });
  await page.goto("/tasks?task=task-a&run=run-b");
  const summary = page.getByRole("region", { name: "Run summary" });
  await expect(summary).toContainText("server.ts · proposed");
  await expect(summary).not.toContainText("secret-arg");
  expect(await summary.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await summary.getByRole("button", { name: "go test · failed · step 3" }).click();
  const target = page.getByRole("button", { name: "Step Run checks" });
  await expect(target).toBeFocused();
  await expect(target).toHaveAttribute("aria-expanded", "true");
});
