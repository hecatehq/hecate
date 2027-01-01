import type { ChatSessionResponse } from "../../src/types/chat";
import type { TeammateMemoryResponse } from "../../src/types/teammate";
import { expect, test } from "./fixture";
import { model } from "./model";

test("private lessons persist across restarts but enter only reviewed tasks", async ({
  page,
  runtime,
}) => {
  const lesson = "Check the indigo release ledger before packaging.";
  const sessions = "/hecate/v1/chat/sessions";
  const created = await page.request.post(runtime.url + sessions, {
    data: { teammate_id: "personal", provider: "fake", model },
  });
  await expect(created).toBeOK();
  const { data: session }: ChatSessionResponse = await created.json();
  const open = () => page.goto(runtime.url + "/teammates?chat=" + session.id);
  const notebook = async () => {
    const res = await page.request.get(
      runtime.url + "/hecate/v1/teammates/personal/memory?scope=personal",
    );
    await expect(res).toBeOK();
    const { data }: TeammateMemoryResponse = await res.json();
    return data.lessons;
  };
  const read = async () => {
    const res = await page.request.get(runtime.url + sessions + "/" + session.id);
    await expect(res).toBeOK();
    const { data }: ChatSessionResponse = await res.json();
    return data;
  };
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const send = async (prompt: string, answer: string, preserved = false) => {
    const index = runtime.upstream.calls.length;
    runtime.upstream.replies.push(answer);
    if (preserved) await expect(message).toHaveValue(prompt);
    else await message.fill(prompt);
    await button("Send message").click();
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    await expect
      .poll(async () => (await read()).messages?.[index * 2 + 1]?.status)
      .toBe("completed");
    expect(runtime.upstream.calls).toHaveLength(index + 1);
    const turn = await read();
    expect(turn.task_id).toMatch(/\S/);
    const { messages } = runtime.upstream.calls[index];
    expect(messages).toContainEqual(
      expect.objectContaining({ role: "user", content: expect.stringContaining(prompt) }),
    );
    return { task: turn.task_id, messages };
  };

  await open();
  await message.fill("/remember " + lesson);
  await message.press("Enter");
  const dialog = page.getByRole("dialog", { name: /Private memory/ });
  await dialog.getByRole("button", { name: "Preview change" }).click();
  await expect(dialog.getByText(lesson, { exact: true })).toBeVisible();
  expect(await notebook()).toHaveLength(0);
  await dialog.getByRole("button", { name: "Confirm add" }).click();
  await expect(dialog).toBeHidden();
  expect(await notebook()).toHaveLength(1);
  expect((await read()).messages ?? []).toHaveLength(0);
  expect(runtime.upstream.calls).toHaveLength(0);

  await page.goto("about:blank");
  await runtime.restart();
  await open();
  const preview = button("Preview private lessons");
  await preview.click();
  await expect(page.getByText(lesson, { exact: true })).toBeVisible();
  const use = page.getByRole("checkbox", { name: "Use these lessons" });
  await expect(use).not.toBeChecked();
  const ordinary = await send("What is next?", "Review the package.");
  expect(JSON.stringify(ordinary.messages)).not.toContain(lesson);
  await preview.click();
  await use.check();
  const reviewed = await send("Review this release", "The checklist is ready.");
  expect(reviewed.task).not.toBe(ordinary.task);
  expect(JSON.stringify(reviewed.messages)).not.toContain("What is next?");
  expect(reviewed.messages.filter((m) => JSON.stringify(m.content).includes(lesson))).toMatchObject(
    [{ role: "user" }],
  );
  const followup = await send("And the next step?", "Verify the archive.");
  expect(followup.task).toBe(reviewed.task);
  expect(JSON.stringify(followup.messages).split(lesson)).toHaveLength(2);

  await message.fill("/forget");
  await message.press("Enter");
  await dialog.getByRole("button", { name: "Forget lesson 1" }).click();
  await dialog.getByRole("button", { name: "Confirm forget" }).click();
  await expect(dialog).toBeHidden();
  await page.goto("about:blank");
  await runtime.restart();
  await open();
  expect(await notebook()).toHaveLength(0);
  const draft = "Make another checklist";
  await message.fill(draft);
  const stale = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith(sessions + "/" + session.id + "/messages"),
  );
  await button("Send message").click();
  const rejection = await stale;
  expect(rejection.status()).toBe(409);
  expect(await rejection.json()).toMatchObject({ error: { type: "teammate.recall_stale" } });
  expect(runtime.upstream.calls).toHaveLength(3);
  await expect(
    page.getByText("Private lessons changed. Start fresh to send your draft."),
  ).toBeVisible();
  await button("Start fresh").click();
  const fresh = await send(draft, "New checklist created.", true);
  expect(fresh.task).not.toBe(reviewed.task);
  expect(JSON.stringify(fresh.messages)).not.toContain(lesson);
  expect(JSON.stringify(fresh.messages)).not.toContain("Review this release");
  expect(JSON.stringify(fresh.messages)).not.toContain("And the next step?");
  expect((await read()).messages).toHaveLength(8);
});
