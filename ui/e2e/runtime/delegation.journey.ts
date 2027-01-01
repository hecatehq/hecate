import { randomUUID } from "node:crypto";
import type { ChatSessionResponse } from "../../src/types/chat";
import type { ProjectResponse } from "../../src/types/project";
import type { ProjectRosterMemberResponse, TeammateResponse } from "../../src/types/teammate";
import { expect, test } from "./fixture";
import { model } from "./model";

test("the approved helper reports back to the lead for this turn only", async ({
  page,
  request,
  runtime,
}) => {
  const api = runtime.url + "/hecate/v1";
  const created = await request.post(api + "/projects", { data: { name: "Release" } });
  await expect(created).toBeOK();
  const { data: project }: ProjectResponse = await created.json();

  async function addMember(name: string, instructions: string) {
    const saved = await request.post(api + "/teammates", {
      data: {
        name,
        job: {
          request_id: randomUUID().replaceAll("-", ""),
          instructions,
          provider: "fake",
          model,
        },
      },
    });
    await expect(saved).toBeOK();
    const { data: teammate }: TeammateResponse = await saved.json();
    const joined = await request.put(api + "/projects/" + project.id + "/roster/" + teammate.id, {
      data: {},
    });
    await expect(joined).toBeOK();
    const { data: membership }: ProjectRosterMemberResponse = await joined.json();
    return {
      teammate_id: teammate.id,
      expected_membership_revision: membership.membership_revision,
      expected_execution_revision: teammate.execution_revision,
    };
  }

  const lead = await addMember("Athena", "Coordinate release reviews.");
  const helperInstructions = "Verify the list of migration steps.";
  const helper = await addMember("Hermes", helperInstructions);
  const chat = await request.post(api + "/chat/sessions", {
    data: { agent_id: "hecate", project_id: project.id, provider: "fake", model, ...lead },
  });
  await expect(chat).toBeOK();
  const { data: session }: ChatSessionResponse = await chat.json();
  const url = runtime.url + "/teammates?chat=" + session.id;
  async function readSession() {
    const response = await request.get(api + "/chat/sessions/" + session.id);
    await expect(response).toBeOK();
    const { data }: ChatSessionResponse = await response.json();
    return data;
  }

  await page.goto(url);
  await page.getByText("Delegate this turn", { exact: true }).click();
  await page.getByRole("checkbox", { name: /Hermes.*Read-only/ }).check();
  const brief = "Check upgrade notes.";
  const report = "The backup instructions are missing.";
  const answer = "Add backup instructions before publishing.";
  const delegate = "delegate_to_teammate";
  runtime.upstream.replies.push(
    { name: delegate, args: { teammate_id: helper.teammate_id, brief } },
    report,
    answer,
  );
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: "Send message" });
  await composer.fill("Ask Hermes to check the release.");
  await send.click();

  // Keep the original composer mounted: reloading it could mask a stale grant.
  const approvalRegion = { name: "Pending Hecate Chat task approvals" };
  await expect(page.getByRole("region", approvalRegion)).toBeVisible();
  const review = await page.context().newPage();
  await review.goto(url);
  const pending = review.getByRole("region", approvalRegion);
  await expect(pending.getByRole("button", { name: /^Approve / })).toBeDisabled();
  await pending.getByRole("button", { name: "Open task" }).click();
  const task = review.getByTestId("task-approval-callout");
  await expect(task).toContainText(delegate + " teammate=" + helper.teammate_id);
  const { calls } = runtime.upstream;
  expect(calls).toHaveLength(1);
  await task.getByRole("button", { name: "Approve and resume" }).click();
  await expect.poll(async () => (await readSession()).status).toBe("completed");

  const settled = await readSession();
  expect(settled.messages).toHaveLength(4);
  const [user, ...replies] = settled.messages!;
  expect(settled.turns_used).toBe(1);
  expect(settled.task_id).toBe(replies[2].task_id);
  expect(settled.workspace).toMatch(/\S/);
  expect(user.turn_id).toMatch(/\S/);
  expect(replies.map((reply) => reply.teammate?.id)).toEqual([
    lead.teammate_id,
    helper.teammate_id,
    lead.teammate_id,
  ]);
  expect(new Set(replies.map((reply) => reply.task_id)).size).toBe(3);
  for (const reply of replies) {
    expect(reply).toMatchObject({
      role: "assistant",
      turn_id: user.turn_id,
      workspace: settled.workspace,
      task_id: expect.stringMatching(/\S/),
      run_id: expect.stringMatching(/\S/),
      status: "completed",
      turn_kind: "hecate_task",
    });
  }
  expect(calls).toHaveLength(3);
  const helperPrompt = JSON.stringify(calls[1].messages);
  expect(helperPrompt).toContain(brief);
  expect(helperPrompt).toContain(helperInstructions);
  expect(calls[1].tools?.map((t) => t.function.name)).not.toContain(delegate);
  const leadPrompt = JSON.stringify(calls[2].messages);
  expect(leadPrompt).toContain(report);
  expect(leadPrompt).not.toContain(helperInstructions);

  await page.bringToFront();
  await expect(page.getByText(report, { exact: true })).toBeVisible();
  await expect(page.getByText(answer, { exact: true })).toBeVisible();
  await expect(page.getByText("Delegate this turn", { exact: true })).toBeVisible();
  runtime.upstream.replies.push("Publish after verification.");
  await composer.fill("What next?");
  await send.click();
  await expect.poll(async () => (await readSession()).messages?.[5]?.status).toBe("completed");
  await expect(page.getByText("Publish after verification.", { exact: true })).toBeVisible();
  const followup = (await readSession()).messages![5];
  expect(followup.teammate?.id).toBe(lead.teammate_id);
  expect(followup.turn_id).toMatch(/\S/);
  expect(followup.turn_id).not.toBe(user.turn_id);
  expect(followup.task_id).toMatch(/\S/);
  expect(replies.map((reply) => reply.task_id)).not.toContain(followup.task_id);
  expect(calls).toHaveLength(4);
  expect(calls[3].tools?.map((t) => t.function.name)).not.toContain(delegate);
});
