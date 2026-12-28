import { expect, test } from "./fixtures";

test("fits the task filter and new task action on a phone and keeps the filter on resize", async ({
  page,
}) => {
  await page.route("**/hecate/v1/tasks?*", (route) =>
    route.fulfill({ json: { object: "tasks", data: [] } }),
  );
  await page.route("**/hecate/v1/task-schedules?*", (route) =>
    route.fulfill({ json: { object: "task_schedules", data: [] } }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tasks");
  const picker = page.getByRole("combobox", { name: "Filter tasks" });
  const create = page.getByRole("button", { name: "New task" });
  await expect(picker).toHaveValue("all");
  await expect(picker.getByRole("option")).toHaveText([
    "All tasks",
    "Needs attention",
    "Scheduled",
    "Conversations",
  ]);
  await picker.selectOption("attention");

  for (const width of [390, 320, 296, 288]) {
    await page.setViewportSize({ width, height: 640 });
    await expect(picker).toBeInViewport({ ratio: 1 });
    await expect(create).toBeInViewport({ ratio: 1 });
    const field = (await picker.boundingBox())!;
    const action = (await create.boundingBox())!;
    expect(field.y).toBe(action.y);
    expect(field.x + field.width).toBeLessThan(action.x);
    expect(Math.min(field.height, action.height)).toBeGreaterThanOrEqual(44);
  }

  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(picker).toHaveCount(0);
  const filters = page.getByRole("group", { name: "Filter tasks" });
  await expect(filters.getByRole("button", { name: "Needs attention" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await filters.getByRole("button", { name: "Conversations" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(picker).toHaveValue("chat");
  await expect(filters).toHaveCount(0);
  await create.click();
  await expect(page.getByRole("dialog", { name: "New task" })).toBeVisible();
});
