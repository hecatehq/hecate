import { expect, test } from "./fixtures";

test("explains recovery before dispatch and opens the new Run on mobile", async ({ page }) => {
  const task = {
    id: "task_failed",
    title: "Check changes",
    prompt: "Check changes",
    status: "failed",
    execution_kind: "agent_loop",
    workspace_mode: "in_place",
    latest_run_id: "run_failed",
  };
  const run = {
    id: task.latest_run_id,
    task_id: task.id,
    number: 1,
    status: "failed",
    model_call_count: 2,
  };
  const resumed = { ...run, id: "run_resumed", number: 2, status: "completed" };
  const requests: string[] = [];
  await page.route("**/hecate/v1/task-schedules?*", (route) =>
    route.fulfill({ json: { object: "task_schedules", data: [] } }),
  );
  await page.route("**/hecate/v1/tasks**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/hecate/v1/tasks", "");
    if (request.method() === "POST") {
      requests.push(path);
      return route.fulfill({ json: { object: "task_run", data: resumed } });
    }
    if (path.endsWith("/stream")) {
      return route.fulfill({ contentType: "text/event-stream", body: "" });
    }
    if (path === "") return route.fulfill({ json: { object: "tasks", data: [task] } });
    if (path === `/${task.id}`) return route.fulfill({ json: { object: "task", data: task } });
    if (path.endsWith("/runs")) {
      return route.fulfill({
        json: { object: "task_runs", data: requests.length ? [resumed, run] : [run] },
      });
    }
    return route.fulfill({ json: { object: "list", data: [] } });
  });

  await page.goto(`/tasks?task=${task.id}&run=${run.id}`);
  const controls = page.getByRole("group", { name: "Recovery options for Run #1" });
  await controls.waitFor({ state: "visible" });
  const retry = page.getByRole("button", { name: "Retry as new Run" });
  const resume = page.getByRole("button", { name: "Resume in new Run" });
  await expect(retry).toHaveAccessibleDescription(/new conversation.*current folder/);
  await expect(resume).toHaveAccessibleDescription(/saved conversation.*current folder/);
  const desktop = (await controls.boundingBox())!;
  const desktopResume = (await resume.boundingBox())!;
  expect(desktopResume.y).toBe((await retry.boundingBox())!.y);
  expect(desktopResume.x).toBeGreaterThanOrEqual(desktop.x + desktop.width / 2);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(resume).toBeInViewport();
  const retryBox = (await retry.boundingBox())!;
  const resumeBox = (await resume.boundingBox())!;
  expect(resumeBox.y).toBeGreaterThan(retryBox.y + retryBox.height);
  expect(resumeBox.x + resumeBox.width).toBeLessThanOrEqual(390);
  expect(requests).toEqual([]);
  await resume.press("Enter");
  await expect(page).toHaveURL(/run=run_resumed$/);
  await expect(resume).toHaveCount(0);
  expect(requests).toEqual([`/${task.id}/runs/${run.id}/resume`]);
});
