import {
  expect,
  mockGatewayAPIs,
  MOCK_MODELS,
  MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
  test,
} from "./fixtures";

test("compare reviewed lessons without sending a chat or keeping test cases", async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const teammate = { id: "tm_benchmark", name: "Athena" };
  const target = { scope: "personal", teammate_id: teammate.id };
  const model = { provider: "lab", model: "small" };
  const gateway = await mockGatewayAPIs(page, {
    settingsConfig: MOCK_SETTINGS_CONFIG_WITH_PROVIDERS,
    projects: [],
    teammates: [teammate],
    models: [
      ...MOCK_MODELS,
      {
        id: model.model,
        owned_by: model.provider,
        metadata: { provider: model.provider, provider_kind: "local" },
      },
    ],
  });
  const calls: unknown[] = [];
  await page.route("/hecate/v1/teammates", (route) =>
    route.fulfill({ json: { object: "teammates", data: [teammate] } }),
  );
  await page.route("**/teammates/tm_benchmark/outcomes?scope=personal", (route) =>
    route.fulfill({
      json: { object: "teammate_outcomes", data: { ...target, sample_limit: 20, outcomes: [] } },
    }),
  );
  await page.route("**/teammates/tm_benchmark/benchmark/preview?scope=personal", (route) => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        object: "teammate_benchmark_preview",
        data: {
          ...target,
          ...model,
          review_token: "private-ticket",
          lessons: [
            {
              id: "l1",
              scope: "personal",
              reason: "saved",
              version: 1,
              selected: true,
              text: "Prefer the Bun package manager.",
            },
          ],
        },
      },
    });
  });
  await page.route("**/teammates/tm_benchmark/benchmark/run?scope=personal", (route) => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        object: "teammate_benchmark",
        data: {
          ...target,
          ...model,
          results: [{ without: "fail", with: "pass" }],
        },
      },
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Profiles", exact: true }).click();
  await page.getByRole("button", { name: "Profile for Athena" }).click();
  await page
    .getByRole("dialog", { name: "Profile for Athena" })
    .getByRole("button", { name: "New conversation" })
    .click();
  await expect(page.getByText("Athena · Tools required")).toBeVisible();
  await page.getByRole("button", { name: "Chat settings" }).click();
  await page.getByRole("button", { name: "Work history for Athena" }).press("Enter");
  await page.setViewportSize({ width: 390, height: 844 });
  const toggle = page.getByRole("button", { name: "Benchmark lessons" });
  await toggle.press("Enter");
  const benchmark = page.getByRole("region", { name: "Benchmark lessons for Athena" });
  await benchmark.getByRole("button", { name: "Benchmark model" }).click();
  await expect(benchmark.getByRole("option")).toHaveCount(1);
  await benchmark.getByRole("option", { name: "lab · small" }).click();
  const question = "Which package manager?";
  const expected = "Bun";
  const input = { ...model, cases: [{ question, expected }] };
  await benchmark.getByRole("textbox", { name: "Question 1" }).fill(question);
  await benchmark.getByRole("textbox", { name: "Expected answer 1" }).fill(expected);
  expect(calls).toEqual([]);
  await benchmark.getByRole("button", { name: "Review benchmark" }).press("Enter");
  await expect(benchmark).toContainText("Prefer the Bun package manager.");
  expect(await benchmark.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true,
  );
  expect(calls).toEqual([input]);
  await page.keyboard.press("Tab");
  await expect(benchmark.getByRole("button", { name: "Edit cases" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(benchmark.getByRole("button", { name: "Run benchmark" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(benchmark).toContainText("1 win · 0 regressions");
  expect(calls).toEqual([input, { ...input, review_token: "private-ticket" }]);
  expect(gateway.chatMessagePayloads).toEqual([]);
  await toggle.click();
  await toggle.click();
  await expect(benchmark.getByRole("textbox", { name: "Question 1" })).toHaveValue("");
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
    /Which package manager|private-ticket|Prefer the Bun/,
  );
});
