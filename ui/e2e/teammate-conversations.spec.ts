import {
  expect,
  mockGatewayAPIs,
  MOCK_MODELS,
  MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
  test,
} from "./fixtures";

test("start and reopen a teammate conversation without inheriting tools-off or project settings", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const teammates = [{ id: "teammate_1", name: "Athena" }];
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    projects: [],
    teammates,
    models: MOCK_MODELS.map((model) => ({
      ...model,
      metadata: {
        ...model.metadata,
        capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
      },
    })),
  });
  await page.route("/hecate/v1/teammates", (route) =>
    route.fulfill({ json: { object: "teammates", data: teammates } }),
  );
  await page.addInitScript(() => {
    localStorage.setItem("hecate.chatToolsEnabled", "false");
    localStorage.setItem("hecate.agentWorkspaceMode", "in_place");
    localStorage.setItem("hecate.systemPrompt", "Do not copy this instruction");
  });
  await page.goto("/");
  const start = page.getByRole("button", { name: "New teammate conversation" });
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await start.click();
  const request = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/hecate/v1/chat/sessions"),
  );
  await page.getByRole("button", { name: "Personal teammate", exact: true }).click();
  const create = (await request).postDataJSON();
  expect(create).toMatchObject({
    agent_id: "hecate",
    teammate_id: "personal",
    workspace_mode: "persistent",
  });
  expect(create).not.toHaveProperty("project_id");
  expect(create).not.toHaveProperty("workspace");
  await expect(page.getByText("Personal teammate · Hecate · Tools on")).toBeVisible();
  await page.getByRole("button", { name: /Model picker:/ }).click();
  await page.getByRole("option", { name: /claude-sonnet-4-6/ }).click();
  await message.fill("Keep these notes");
  await page.getByRole("button", { name: "Send message" }).click();
  const answer = page.getByText("Agent response to: Keep these notes", { exact: true });
  await expect(answer).toBeVisible();
  expect(gateway.chatMessagePayloads).toHaveLength(1);
  expect(gateway.chatMessagePayloads[0]).toMatchObject({
    model: "claude-sonnet-4-6",
    tools_enabled: true,
  });
  expect(gateway.chatMessagePayloads[0]).not.toHaveProperty("workspace");
  expect(gateway.chatMessagePayloads[0].system_prompt).toBeFalsy();
  await message.fill("Private draft");
  await start.click();
  await page.getByRole("button", { name: "Athena", exact: true }).click();
  await expect(page.getByText("Personal teammate · Athena · Tools on")).toBeVisible();
  await expect(message).toHaveValue("");
  await expect(answer).toHaveCount(0);
  const personal = page.getByRole("link", { name: /Chat .*, Personal teammate/ });
  await personal.click();
  await expect(answer).toBeVisible();
  await expect(message).toHaveValue("Private draft");
  await page.reload();
  await personal.click();
  await expect(page.getByText("Personal teammate · Hecate · Tools on")).toBeVisible();
  await expect(answer).toBeVisible();
  expect(gateway.chatMessagePayloads).toHaveLength(1);
  await message.fill("Continue in the same folder");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Agent response to: Continue in the same folder")).toBeVisible();
  expect(gateway.chatMessagePayloads).toHaveLength(2);
  expect(gateway.chatMessagePayloads[1]).toMatchObject({ tools_enabled: true });
  expect(gateway.chatMessagePayloads[1]).not.toHaveProperty("workspace");
  expect(gateway.chatMessagePayloads[1]).not.toHaveProperty("system_prompt");
});

test("address one project member at a time and reopen a shared conversation", async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const projectID = "proj_e2e";
  const members = ["Athena", "Hermes"].map((name) => ({
    id: "tm_" + name,
    name,
    membership_revision: "rev_" + name,
    project_id: projectID,
  }));
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    teammates: members,
    models: MOCK_MODELS.map((model) => ({
      ...model,
      metadata: {
        ...model.metadata,
        capabilities: { tool_calling: "basic", streaming: true, source: "provider" },
      },
    })),
  });
  await page.route("/hecate/v1/teammates", (route) =>
    route.fulfill({
      json: { object: "teammates", data: [...members, { id: "other", name: "Not on roster" }] },
    }),
  );
  await page.route(`/hecate/v1/projects/${projectID}/roster`, (route) =>
    route.fulfill({
      json: {
        object: "project_roster",
        data: members.map((m) => ({
          teammate_id: m.id,
          project_id: projectID,
          membership_revision: m.membership_revision,
        })),
      },
    }),
  );
  await page.addInitScript((id) => localStorage.setItem("hecate.project", id), projectID);
  await page.goto("/");
  await page.getByRole("button", { name: "New project teammate conversation" }).click();
  const createRequest = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/hecate/v1/chat/sessions"),
  );
  await page.getByRole("button", { name: "Athena", exact: true }).click();
  expect((await createRequest).postDataJSON()).toMatchObject({
    project_id: projectID,
    teammate_id: "tm_Athena",
    expected_membership_revision: "rev_Athena",
    workspace: "/tmp/hecate-e2e",
    workspace_mode: "persistent",
  });
  const recipient = page.getByRole("button", { name: /^Project recipient: @/ });
  await expect(recipient).toHaveAccessibleName(/Athena/);
  await page.getByRole("button", { name: /Model picker:/ }).click();
  await page.getByRole("option", { name: /claude-sonnet-4-6/ }).click();
  const send = async (content: string) => {
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(content);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("Agent response to: " + content)).toBeVisible();
  };
  await send("Draft the plan");
  await recipient.click();
  await expect(page.getByRole("option", { name: "Not on roster" })).toHaveCount(0);
  await page.getByRole("option", { name: /Hermes/ }).click();
  await send("Review that plan");
  expect(gateway.chatMessagePayloads).toMatchObject(
    members.map((member) => ({
      teammate_id: member.id,
      expected_membership_revision: member.membership_revision,
      tools_enabled: true,
    })),
  );
  await page.reload();
  await page.getByRole("link", { name: /Chat .*, Athena/ }).click();
  await expect(recipient).toHaveAccessibleName(/Hermes/);
  for (const member of members) {
    await expect(page.getByText(`You to @${member.name}`, { exact: true })).toBeVisible();
  }
});

test("start a personal conversation from the phone sidebar", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "New teammate conversation" }).click();
  await page.getByRole("button", { name: "Personal teammate", exact: true }).click();
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(message).toBeVisible();
  await message.fill("Private phone draft");
  await page.getByRole("button", { name: "Open chats sidebar" }).click();
  await page.getByRole("link", { name: /Chat .*, Personal teammate/ }).click();
  await expect(message).toHaveValue("Private phone draft");
});
