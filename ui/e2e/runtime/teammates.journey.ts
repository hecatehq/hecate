import type { Page } from "@playwright/test";
import type { ChatSessionResponse } from "../../src/types/chat";
import type { ProjectResponse } from "../../src/types/project";
import type { TaskApprovalsResponse } from "../../src/types/task";
import { test, expect, type Runtime } from "./fixture";
import { model } from "./model";

async function openProjectConversation(page: Page, runtime: Runtime) {
  await page.goto(runtime.url + "/teammates");
  await page.getByRole("button", { name: "New teammate", exact: true }).click();
  const teammate = page.getByRole("dialog", { name: "New teammate" });
  await teammate
    .getByRole("textbox", { name: /What should/ })
    .fill("Check release documentation for missing migration steps.");
  await teammate.getByRole("textbox", { name: "Name", exact: true }).fill("Athena");
  await teammate.getByRole("combobox", { name: "Default model" }).selectOption({ label: model });
  await teammate.getByRole("button", { name: "Create teammate" }).click();
  await expect(page.getByRole("button", { name: "Profile for Athena" })).toBeVisible();
  return addProject(page, runtime, "Lighthouse");
}

async function addProject(page: Page, runtime: Runtime, name: string) {
  const calls = runtime.upstream.calls.length;
  await page.getByRole("link", { name: "Projects", exact: true }).click();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  const project = page.getByRole("dialog", { name: "Create project" });
  await project.getByLabel("Name").fill(name);
  await project.getByLabel("Purpose").fill("Ship the operator guide.");
  const projectCreated = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/hecate/v1/projects"),
  );
  await project.getByRole("button", { name: "Create project" }).click();
  const { data: record }: ProjectResponse = await (await projectCreated).json();
  expect(record.id).toMatch(/\S/);
  await page.getByRole("button", { name: "Project roster" }).click();
  const roster = page.getByRole("dialog", { name: "Project roster" });
  await roster.getByRole("button", { name: "Add teammate" }).click();
  await roster
    .getByRole("combobox", { name: "Teammate", exact: true })
    .selectOption({ label: "Athena" });
  await roster.getByRole("button", { name: "Add to project" }).click();
  await expect(roster.getByRole("button", { name: "Remove Athena from project" })).toBeVisible();
  expect(runtime.upstream.calls).toHaveLength(calls);
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Teammates", exact: true }).click();
  // Returning to Teammates can restore a conversation in a different project.
  await page.getByRole("button", { name: "Expand projects" }).click();
  const scope = page.getByRole("button", { name: "Project " + name, exact: true });
  await scope.click();
  await expect(scope).toHaveAttribute("aria-current", "true");
  await page.getByRole("button", { name: "New project teammate conversation" }).click();
  const created = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/hecate/v1/chat/sessions"),
  );
  await page.getByRole("button", { name: /^Athena Chat profile: .*Read-only/ }).click();
  const { data: session }: ChatSessionResponse = await (await created).json();
  expect(session).toMatchObject({
    project_id: record.id,
    teammate: {
      name: "Athena",
      project_id: session.project_id,
      membership_revision: expect.stringMatching(/\S/),
    },
    workspace_mode: "persistent",
  });
  await expect(page.getByRole("button", { name: /Project recipient: @Athena/ })).toBeVisible();
  expect(runtime.upstream.calls).toHaveLength(calls);
  return async () => {
    const res = await page.request.get(runtime.url + "/hecate/v1/chat/sessions/" + session.id);
    await expect(res).toBeOK();
    const { data }: ChatSessionResponse = await res.json();
    expect(data.teammate).toMatchObject({
      id: session.teammate!.id,
      membership_revision: session.teammate!.membership_revision,
    });
    return data;
  };
}

test("create a teammate, add them to a project, and recover the same conversation", async ({
  page,
  runtime,
}) => {
  const readSession = await openProjectConversation(page, runtime);
  runtime.upstream.replies.push("Add a backup step before updating.");
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Review the migration checklist");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Add a backup step before updating.", { exact: true })).toBeVisible();
  // Streamed text can be visible while the durable turn is still running.
  await expect.poll(async () => (await readSession()).messages?.[1]?.status).toBe("completed");
  const before = await readSession();
  expect(before.workspace).toMatch(/\S/);
  expect(before.messages).toHaveLength(2);
  expect(before.messages?.[1]).toMatchObject({
    turn_kind: "hecate_task",
    task_id: expect.stringMatching(/\S/),
    run_id: expect.stringMatching(/\S/),
    teammate: { name: "Athena" },
  });
  await page.goto("about:blank");
  await runtime.restart();
  await page.goto(runtime.url + "/teammates");
  await expect(page.getByText("No conversations outside projects yet")).toBeVisible();
  await page.getByRole("button", { name: "Expand projects" }).click();
  await page.getByRole("button", { name: "Project Lighthouse", exact: true }).click();
  await page.getByRole("link", { name: /Chat .*Athena/ }).click();
  await expect(page.getByText("Add a backup step before updating.", { exact: true })).toBeVisible();
  expect(runtime.upstream.calls).toHaveLength(1);
  const restored = await readSession();
  expect(restored.messages).toEqual(before.messages);
  expect(restored.workspace).toBe(before.workspace);

  // Recover context for the next turn, not just the previous transcript in the UI.
  runtime.upstream.replies.push("Back up the database.");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("What should I back up?");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Back up the database.", { exact: true })).toBeVisible();
  await expect.poll(async () => (await readSession()).messages?.[3]?.status).toBe("completed");
  expect(runtime.upstream.calls).toHaveLength(2);
  expect(runtime.upstream.calls[1].messages).toContainEqual(
    expect.objectContaining({ role: "assistant", content: "Add a backup step before updating." }),
  );
});

test("the same teammate keeps two projects' conversations and workspaces separate", async ({
  page,
  runtime,
}) => {
  const first = await openProjectConversation(page, runtime);
  runtime.upstream.replies.push("Private Lighthouse marker 3521.");
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: "Send message" });
  await composer.fill("Review private draft 7819");
  await send.click();
  await expect.poll(async () => (await first()).messages?.[1]?.status).toBe("completed");
  const lighthouse = await first();

  const second = await addProject(page, runtime, "Harbor");
  await expect(page.getByText("Private Lighthouse marker 3521.")).toBeHidden();
  runtime.upstream.replies.push("Harbor is ready.");
  await composer.fill("Review Harbor");
  await send.click();
  await expect(page.getByText("Harbor is ready.", { exact: true })).toBeVisible();
  await expect.poll(async () => (await second()).messages?.[1]?.status).toBe("completed");
  const harbor = await second();
  expect(harbor.teammate!.id).toBe(lighthouse.teammate!.id);
  expect(harbor.project_id).not.toBe(lighthouse.project_id);
  expect(harbor.workspace).toMatch(/\S/);
  expect(harbor.workspace).not.toBe(lighthouse.workspace);
  expect(harbor.messages).toHaveLength(2);
  expect((await first()).messages).toEqual(lighthouse.messages);
  expect(runtime.upstream.calls).toHaveLength(2);
  const payload = JSON.stringify(runtime.upstream.calls[1].messages);
  expect(payload).toContain("Review Harbor");
  expect(payload).not.toMatch(/private draft 7819|Private Lighthouse marker 3521/i);
});

test("review a background goal through Inbox after restart without rerunning it", async ({
  page,
  runtime,
}) => {
  const readSession = await openProjectConversation(page, runtime);
  const report = "The upgrade checklist is ready for review.";
  runtime.upstream.replies.push({
    name: "report_goal_progress",
    args: { status: "completed", report },
  });
  await page.getByRole("button", { name: "Background goal" }).click();
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Prepare the upgrade checklist");
  await page.getByRole("button", { name: "Start goal" }).click();
  const summary = page.locator("summary").filter({ hasText: "Goal · @Athena" });
  await expect(summary).toContainText("Waiting for approval");
  const approval = page.getByRole("region", { name: "Pending Hecate Chat task approvals" });
  await expect(approval.getByRole("button", { name: /^Approve / })).toBeDisabled();
  await approval.getByRole("button", { name: "Open task" }).click();
  const task = page.getByTestId("task-approval-callout");
  await expect(task).toContainText("report_goal_progress status=completed");
  await task.getByRole("button", { name: "Approve and resume" }).click();
  await expect.poll(async () => (await readSession()).goal?.status).toBe("review");
  const before = await readSession();
  await page.goto("about:blank");
  await runtime.restart();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(runtime.url + "/tasks");
  await page.getByRole("button", { name: "Waiting for you · 1" }).click();
  await page
    .getByRole("dialog", { name: "Inbox" })
    .getByRole("button", { name: /^Athena · Goal ready for review · Lighthouse/ })
    .click();
  await expect(page.getByText(report, { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Accept & close" }).click();
  await expect(summary).toContainText("Accepted");
  await page.reload();
  await expect(summary).toContainText("Accepted");
  const after = await readSession();
  expect(after.goal).toMatchObject({ id: before.goal!.id, status: "accepted" });
  expect(after.goal_reviews).toEqual([
    expect.objectContaining({ action: "accepted", turn_id: before.goal!.turn_id }),
  ]);
  expect(runtime.upstream.calls).toHaveLength(1);
});

test("rejecting a teammate tool request stops the turn and clears the pending approval", async ({
  page,
  runtime,
}) => {
  const readSession = await openProjectConversation(page, runtime);
  runtime.upstream.replies.push({ name: "list_dir", args: { path: "." } });
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Inspect the workspace");
  await page.getByRole("button", { name: "Send message" }).click();
  const pending = page.getByRole("region", { name: "Pending Hecate Chat task approvals" });
  await expect(pending).toContainText("list_dir");
  await pending.getByRole("button", { name: /^Reject / }).click();
  await expect(pending).toBeHidden();
  await expect.poll(async () => (await readSession()).messages?.at(-1)?.status).toBe("cancelled");
  await page.reload();
  await expect(page.getByText("Inspect the workspace", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Inbox", exact: true })).toBeVisible();
  const turn = (await readSession()).messages!.at(-1)!;
  const result = await page.request.get(
    runtime.url + "/hecate/v1/tasks/" + turn.task_id + "/approvals",
  );
  await expect(result).toBeOK();
  const { data }: TaskApprovalsResponse = await result.json();
  expect(data).toEqual([expect.objectContaining({ run_id: turn.run_id, status: "rejected" })]);
  await expect(pending).toBeHidden();
  expect(runtime.upstream.calls).toHaveLength(1);
});

test("an open conversation cannot start work for a teammate removed by another tab", async ({
  page,
  runtime,
  context,
}) => {
  const readSession = await openProjectConversation(page, runtime);
  const session = await readSession();
  const projects = await context.newPage();
  await projects.goto(runtime.url + "/projects?project=" + session.project_id);
  await projects.getByRole("button", { name: "Project roster" }).click();
  const roster = projects.getByRole("dialog", { name: "Project roster" });
  await roster.getByRole("button", { name: "Remove Athena from project" }).click();
  await roster.getByRole("button", { name: "Confirm removal" }).click();
  await expect(roster).toContainText("No teammates yet");
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Do not start this turn");
  const refusal = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      r.url().endsWith("/chat/sessions/" + session.id + "/messages"),
  );
  await page.getByRole("button", { name: "Send message" }).click();
  const response = await refusal;
  expect(response.status()).toBe(409);
  expect(await response.json()).toMatchObject({
    error: { message: expect.stringMatching(/project teammate.*no longer available/i) },
  });
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(composer).toHaveValue("Do not start this turn");
  expect((await readSession()).messages ?? []).toHaveLength(0);
  expect(runtime.upstream.calls).toHaveLength(0);
});
