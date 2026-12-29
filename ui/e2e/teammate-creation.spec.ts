import {
  test,
  expect,
  MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
  MOCK_TOOL_MODELS,
  mockGatewayAPIs,
} from "./fixtures";

test("create a read-only teammate from instructions on a phone without launching work", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const gateway = await mockGatewayAPIs(page, {
    models: MOCK_TOOL_MODELS,
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    projects: [],
  });
  const name = "Release reviewer";
  const instructions = "Compare release notes with merged changes and flag omissions.";
  const posts: string[] = [];
  let saved = false;
  const teammate = {
    id: "tm_release",
    name,
    agent_preset_id: "policy",
    execution_revision: "revision",
    agent_preset: {
      id: "policy",
      name: "Release reviewer (teammate)",
      tools_enabled: true,
      approval_policy: "require",
      writes_allowed: false,
      network_allowed: false,
      browser_allowed: false,
      browser_interactions_allowed: false,
      provider_hint: "anthropic",
      model_hint: "claude-sonnet-4-6",
    },
  };
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      /\/(teammates|agent-presets|chat\/sessions|tasks|roster)\b/.test(request.url())
    )
      posts.push(new URL(request.url()).pathname);
  });
  await page.route("/hecate/v1/teammates", (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({
        name,
        job: {
          instructions,
          provider: "anthropic",
          model: "claude-sonnet-4-6",
          request_id: expect.stringMatching(/^[a-f0-9]{32}$/),
        },
      });
      saved = true;
      return route.fulfill({ status: 201, json: { object: "teammate", data: teammate } });
    }
    return route.fulfill({ json: { object: "teammates", data: saved ? [teammate] : [] } });
  });
  await page.goto("/teammates");
  await page.getByRole("button", { name: "Back to teammates" }).click();
  const profiles = page.getByRole("button", { name: "Profiles", exact: true });
  const add = page.getByRole("button", { name: "New teammate", exact: true });
  await expect(profiles.or(add).first()).toBeVisible();
  if (await profiles.isVisible()) await profiles.click();
  await add.click();
  const dialog = page.getByRole("dialog", { name: "New teammate" });
  await dialog.getByRole("textbox", { name: /What should/ }).fill(instructions);
  await page.keyboard.press("Escape");
  expect(posts).toEqual([]);
  await add.click();
  await dialog.getByRole("textbox", { name: /What should/ }).fill(instructions);
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  const model = dialog.getByRole("combobox", { name: "Default model" });
  await model.selectOption({ label: "claude-sonnet-4-6" });
  await expect(model).toHaveAccessibleDescription("Cloud · Anthropic");
  await expect(dialog.getByText(/read-only Work policy/)).toBeVisible();
  expect(
    await dialog.evaluate((el) =>
      [el, ...el.querySelectorAll("form")].every(
        (node) => node.scrollWidth <= node.clientWidth + 1,
      ),
    ),
  ).toBe(true);
  await dialog.getByRole("button", { name: "Create teammate" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Profile for Release reviewer" })).toBeVisible();
  expect(posts).toEqual(["/hecate/v1/teammates"]);
  expect(gateway.chatMessagePayloads).toHaveLength(0);
});
