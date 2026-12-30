import {
  expect,
  test,
  legacyChat,
  mockGatewayAPIs,
  MOCK_MODELS,
  MOCK_TOOL_MODELS,
  MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
} from "./fixtures";
import type { Page } from "@playwright/test";

async function holdRequest(page: Page, path: string) {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(path, async (route) => {
    await ready;
    await route.fallback();
  });
  return release;
}

async function mockSavedConversation(page: Page, model: string) {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    models: MOCK_TOOL_MODELS,
    existingChat: legacyChat({
      id: "saved-conversation",
      title: "Release notes",
      model,
      teammate: { id: "tm_1", name: "Athena" },
      tools_enabled: true,
      execution_mode: "hecate_task",
      workspace_mode: "persistent",
      status: "completed",
      messages: [
        { id: "prompt", role: "user", content: "Check the plan", status: "completed" },
        { id: "reply", role: "assistant", content: "The plan is ready.", status: "completed" },
      ],
    }),
  });
}

test("reopening a teammate waits for the model list before suggesting setup", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSavedConversation(page, "claude-opus-4-7");
  const release = await holdRequest(page, "/v1/models*");
  const message = page.getByRole("textbox", { name: "Message" });
  try {
    await page.goto("/teammates?chat=saved-conversation");
    await expect(page.getByText("The plan is ready.")).toBeVisible();
    await expect(page.getByText("Loading models…")).toBeVisible();
    await expect(page.getByText(/Choose a tool-capable model/)).toHaveCount(0);
    await expect(page.getByText(/Choose a specific provider and model/)).toHaveCount(0);
    await expect(page.getByText(/Tools required/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Open Connections" })).toHaveCount(0);
    await message.fill("What's next?");
    await message.press("ControlOrMeta+Enter");
    await expect(message).toHaveValue("What's next?");
    await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.getByRole("button", { name: "Model picker: claude-opus-4-7" })).toBeVisible();
  await expect(page.getByText("Loading models…")).toHaveCount(0);
  await expect(message).toHaveValue("What's next?");
  await expect(page.getByText(/Choose a tool-capable model/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
});

test("a saved teammate still offers repair once discovery finds no tool support", async ({
  page,
}) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    models: MOCK_MODELS,
    existingChat: legacyChat({
      id: "empty-conversation",
      teammate: { id: "tm_1", name: "Athena", execution_revision: "rev_1" },
      tools_enabled: true,
      execution_mode: "hecate_task",
      workspace_mode: "persistent",
    }),
  });
  const release = await holdRequest(page, "/v1/models*");
  try {
    await page.goto("/teammates?chat=empty-conversation");
    await expect(page.getByText("Loading models…")).toBeVisible();
    await expect(page.getByText(/Choose a tool-capable model|No routable model/)).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.getByText("Choose a tool-capable model")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open Connections" })).toBeEnabled();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeEditable();
  await page.getByRole("textbox", { name: "Message" }).fill("Review this");
  await expect(page.getByRole("button", { name: "Send message" })).toBeDisabled();
});

test("a missing saved model requires an explicit replacement", async ({ page }) => {
  await mockSavedConversation(page, "retired-saved-model");
  const release = await holdRequest(page, "/v1/models*");
  const message = page.getByRole("textbox", { name: "Message" });
  const send = page.getByRole("button", { name: "Send message" });
  try {
    await page.goto("/teammates?chat=saved-conversation");
    await expect(page.getByText("Loading models…")).toBeVisible();
    await message.fill("Continue");
  } finally {
    release();
  }
  const picker = page.getByRole("button", { name: "Model picker: retired-saved-model" });
  await expect(picker).toBeVisible();
  await expect(send).toBeDisabled();
  await picker.click();
  await page.getByRole("option", { name: /claude-sonnet-4-6/ }).click();
  await expect(message).toHaveValue("Continue");
  await expect(send).toBeEnabled();
});

for (const outcome of ["empty", "failed"]) {
  test(`model repair is available during agent discovery (${outcome} catalog)`, async ({
    page,
  }) => {
    await mockSavedConversation(page, "claude-opus-4-7");
    const release = await holdRequest(page, "/hecate/v1/agent-adapters*");
    await page.route("/v1/models*", (route) =>
      outcome === "failed"
        ? route.fulfill({ status: 503, json: { error: "unavailable" } })
        : route.fulfill({ json: { object: "list", data: [] } }),
    );
    try {
      await page.goto("/teammates?chat=saved-conversation");
      await expect(page.getByText("The plan is ready.")).toBeVisible();
      const repair = page.getByRole("button", { name: "Open Connections" });
      await expect(repair).toBeEnabled();
      await expect(page.getByText("Loading models…")).toHaveCount(0);
      await repair.click();
      await expect(page).toHaveURL(/\/connections\b/);
    } finally {
      release();
    }
  });
}
