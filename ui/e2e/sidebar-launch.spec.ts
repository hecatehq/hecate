import { expect, mockExecutableTrust, test } from "./fixtures";

test("the phone sidebar keeps controls together and shows app details on demand", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 680 });
  const path = "/Applications/Example.app/Contents/Resources/agent/vendor/bin/codex";
  const agent = {
    id: "codex",
    name: "Codex",
    command: "codex",
    kind: "acp",
    embedded: true,
    available: true,
    status: "available",
    cost_mode: "external",
    path,
    executable_trust: mockExecutableTrust("codex", path),
  };
  const chat = {
    id: "demo",
    title: "Review docs",
    agent_id: agent.id,
    status: "idle",
    workspace: "/tmp/example",
    messages: [],
  };
  await page.addInitScript(() => {
    localStorage.setItem("hecate.chatTarget", "external_agent");
    localStorage.setItem("hecate.agentAdapterID", "codex");
  });
  await page.route("/hecate/v1/agent-adapters", (route) =>
    route.fulfill({ json: { object: "agent_adapters", data: [agent] } }),
  );
  await page.route("/hecate/v1/chat/sessions", (route) =>
    route.fulfill({ json: { object: "chat_sessions", data: [chat] } }),
  );
  await page.route("/hecate/v1/chat/sessions/demo", (route) =>
    route.fulfill({ json: { object: "chat_session", data: chat } }),
  );

  const launches: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      /\/hecate\/v1\/(agent-adapters|chat\/sessions)/.test(request.url())
    )
      launches.push(request.url());
  });
  await page.goto("/teammates?chat=demo");
  await page.getByRole("button", { name: /^(Back to teammates|Open teammates sidebar)$/ }).click();
  const sidebar = page.getByRole("complementary", { name: "Teammates" });
  const button = (name: string) => sidebar.getByRole("button", { name, exact: true });
  const close = button("Close teammates sidebar");
  await expect(close).toBeFocused();
  for (const control of [close, button("Conversations"), button("Profiles")]) {
    const box = await control.boundingBox();
    expect(box?.y).toBe((await close.boundingBox())?.y);
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  const notice = "May start Codex. No message is sent.";
  await expect(button("New Codex chat")).toHaveAccessibleDescription(notice);
  const details = sidebar.locator("summary").filter({ hasText: notice });
  const executable = sidebar.getByText(path);
  await expect(executable).toBeHidden();
  await details.press("Enter");
  await expect(executable).toBeVisible();
  expect(
    await executable.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth,
    ),
  ).toBe(true);
  await details.press("Space");
  await expect(executable).toBeHidden();
  await button("Profiles").click();
  await expect(button("Profiles")).toHaveAttribute("aria-pressed", "true");
  await button("Conversations").click();
  await expect(button("New Codex chat")).toBeVisible();
  expect(launches).toEqual([]);
});
