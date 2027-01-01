import type { APIResponse } from "@playwright/test";
import type { CreateTaskPayload } from "../../src/lib/api";
import type { TeammateInboxResponse } from "../../src/types/approval-inbox";
import type { ProjectResponse } from "../../src/types/project";
import type {
  TaskResponse,
  TaskRunResponse,
  TaskRunsResponse,
  TaskScheduleOccurrencesResponse,
  TaskScheduleResponse,
} from "../../src/types/task";
import type { TeammateResponse } from "../../src/types/teammate";
import { test, expect } from "./fixture";
import { model } from "./model";

async function read<T>(response: APIResponse): Promise<T> {
  await expect(response).toBeOK();
  return response.json();
}

test("a failed project task triggers one teammate report that survives restart", async ({
  page,
  runtime,
  request,
}) => {
  const api = (path: string) => runtime.url + "/hecate/v1" + path;
  const { data: project } = await read<ProjectResponse>(
    await request.post(api("/projects"), { data: { name: "Lighthouse" } }),
  );
  const { data: member } = await read<TeammateResponse>(
    await request.post(api("/teammates"), { data: { name: "Athena" } }),
  );
  const membership = "/projects/" + project.id + "/roster/" + member.id;
  await expect(await request.put(api(membership), { data: {} })).toBeOK();
  const source: CreateTaskPayload = {
    project_id: project.id,
    title: "Build",
    prompt: "Private build instructions 4387",
    requested_provider: "fake",
    requested_model: model,
    workspace_mode: "persistent",
    execution_kind: "agent_loop",
  };
  const { data: watched } = await read<TaskResponse>(
    await request.post(api("/tasks"), { data: source }),
  );

  await page.goto(runtime.url + "/projects?project=" + project.id);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Project roster").click();
  await button("Recurring work for Athena").click();
  await button("New recurring work").click();
  await page.getByLabel("Task title").fill("Check builds");
  const instructions = "Summarize failure risks.";
  await page.getByLabel("Instructions for each run").fill(instructions);
  await page.getByRole("combobox", { name: "Work policy", exact: true }).selectOption("review_qa");
  await page.getByRole("button", { name: /Model picker:/ }).click();
  await page.getByRole("option", { name: model }).click();
  const created = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url() === api(membership + "/responsibilities"),
  );
  await button("Create Task for review").click();
  const { data: task }: TaskResponse = await (await created).json();
  await expect(page.getByText("Not scheduled", { exact: true })).toBeVisible();
  await button("Set schedule").click();
  await page.getByLabel("When a Task fails").check();
  await page.getByLabel("Watch project Task").selectOption(watched.id);
  await button("Save schedule").click();
  await expect(page.getByText("When a project Task fails", { exact: true })).toBeVisible();
  expect(runtime.upstream.calls).toHaveLength(0);

  // The runner rejects a blank final answer, so the watched Task fails without shell access.
  const answer = "Build reports need a new dependency check.";
  runtime.upstream.replies.push("   ", answer);
  const path = "/tasks/" + watched.id;
  const { data: run } = await read<TaskRunResponse>(
    await request.post(api(path + "/start"), { data: {} }),
  );
  await expect
    .poll(async () => (await read<TaskRunsResponse>(await request.get(api(path + "/runs")))).data)
    .toMatchObject([{ id: run.id, status: "failed" }]);
  const inbox = async () => read<TeammateInboxResponse>(await request.get(api("/teammate-inbox")));
  await expect
    .poll(async () => (await inbox()).reports, { timeout: 30_000 })
    .toMatchObject([
      { task_id: task.id, teammate_id: member.id, project_id: project.id, status: "completed" },
    ]);
  const [report] = (await inbox()).reports!;
  expect(report.run_id).toMatch(/\S/);
  expect(JSON.stringify(report)).not.toContain(answer);
  expect(JSON.stringify(report)).not.toContain(source.prompt);
  expect(runtime.upstream.calls).toHaveLength(2);
  expect(JSON.stringify(runtime.upstream.calls[0].messages)).toContain(source.prompt);
  const messages = JSON.stringify(runtime.upstream.calls[1].messages);
  expect(messages).toContain(instructions);
  expect(messages).not.toContain(source.prompt);

  await page.goto("about:blank");
  await runtime.restart();
  await page.goto(runtime.url + "/teammates");
  await button("Reports · 1").click();
  const dialog = page.getByRole("dialog", { name: "Inbox" });
  const link = dialog.getByRole("button", { name: /^Athena · Check builds/ });
  await expect(link).toBeVisible();
  await expect(dialog).not.toContainText(answer);
  await link.click();
  await expect(page.getByRole("region", { name: "Teammate report" })).toContainText(answer);
  const params = new URL(page.url()).searchParams;
  expect(params.get("task")).toBe(task.id);
  expect(params.get("run")).toBe(report.run_id);
  const taskPath = "/tasks/" + task.id;
  const { data: schedule } = await read<TaskScheduleResponse>(
    await request.get(api(taskPath + "/schedule")),
  );
  expect(schedule).toMatchObject({
    kind: "task_failed",
    enabled: true,
    source_task_id: watched.id,
  });
  const { data: occurrences } = await read<TaskScheduleOccurrencesResponse>(
    await request.get(api(taskPath + "/schedule/occurrences")),
  );
  expect(occurrences).toMatchObject([
    {
      id: report.occurrence_id,
      schedule_id: schedule.id,
      run_id: report.run_id,
      source_task_id: watched.id,
      source_run_id: run.id,
      status: "started",
    },
  ]);
  const { data: runs } = await read<TaskRunsResponse>(await request.get(api(taskPath + "/runs")));
  expect(runs).toMatchObject([
    { id: report.run_id, schedule_occurrence_id: report.occurrence_id, status: "completed" },
  ]);
  expect(runtime.upstream.calls).toHaveLength(2);
});
