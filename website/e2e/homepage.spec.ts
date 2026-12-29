import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const latestRelease = "https://github.com/hecatehq/hecate/releases/latest";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("publishes complete identity and sharing metadata", async ({ page, request }) => {
  const title = "Hecate — Local-first AI assistant for project work";
  await expect(page).toHaveTitle(title);

  const description = page.locator('meta[name="description"]');
  await expect(description).toHaveCount(1);
  await expect(description).toHaveAttribute("content", /open-source, local-first AI assistant/);
  const summary = await description.getAttribute("content");
  expect(summary).toContain("coding agent, a cloud model or a local model");

  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://hecate.sh/");
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#070b0c");
  for (const [attribute, prefix] of [
    ["property", "og"],
    ["name", "twitter"],
  ]) {
    const meta = (field: string) => page.locator(`meta[${attribute}="${prefix}:${field}"]`);
    await expect(meta("title")).toHaveAttribute("content", title);
    await expect(meta("description")).toHaveAttribute("content", summary!);
    await expect(meta("image")).toHaveAttribute(
      "content",
      "https://hecate.sh/product/chat-workspace-diff.png",
    );
    await expect(meta("image:alt")).toHaveAttribute(
      "content",
      /release checklist.*Git diff.*RELEASE\.md/,
    );
  }
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
    "content",
    "summary_large_image",
  );

  await expect(page.locator('script:not([type="application/ld+json"])')).toHaveCount(0);

  const [robots, sitemap, socialImage] = await Promise.all([
    request.get("/robots.txt"),
    request.get("/sitemap.xml"),
    request.get("/product/chat-workspace-diff.png"),
  ]);
  expect(robots.ok()).toBeTruthy();
  expect(await robots.text()).toContain("Sitemap: https://hecate.sh/sitemap.xml");
  expect(sitemap.ok()).toBeTruthy();
  expect(await sitemap.text()).toContain("<loc>https://hecate.sh/</loc>");
  expect(socialImage.ok()).toBeTruthy();
});

test("keeps navigation semantic, keyboard reachable, and internally valid", async ({ page }) => {
  await expect(page.locator("header")).toHaveCount(1);
  await expect(page.locator("main")).toHaveCount(1);
  await expect(page.locator("footer")).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Your AI project assistant.");
  await expect(page.locator("footer")).toContainText("open-source, local-first AI assistant");

  await page.keyboard.press("Tab");
  const skipLink = page.getByRole("link", { name: "Skip to content" });
  await expect(skipLink).toBeFocused();
  await expect(skipLink).toBeVisible();
  await expect(skipLink).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(page.locator("main")).toBeFocused();

  const fragments = await page
    .locator('a[href^="#"]')
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  for (const fragment of fragments) {
    expect(fragment, "same-page link must have a non-empty fragment").toMatch(/^#[\w-]+$/);
    await expect(page.locator(fragment!)).toHaveCount(1);
  }

  const insecureExternalLinks = await page.locator('a[href^="http:"]').count();
  expect(insecureExternalLinks).toBe(0);
});

test("describes release destinations and platform readiness truthfully", async ({ page }) => {
  const primaryReleaseLinks = page.getByRole("link", { name: "View latest release" });
  await expect(primaryReleaseLinks).toHaveCount(2);
  for (const link of await primaryReleaseLinks.all()) {
    await expect(link).toHaveAttribute("href", latestRelease);
  }

  const platformLinks = page.locator(".download-row");
  await expect(platformLinks).toHaveCount(3);
  for (const link of await platformLinks.all()) {
    await expect(link).toHaveAttribute("href", latestRelease);
    await expect(link).toContainText("View release");
  }

  await expect(page.getByRole("group", { name: "Desktop release platforms" })).toHaveCount(1);
  await expect(platformLinks.nth(0)).toContainText("macOS");
  await expect(platformLinks.nth(0)).toContainText("Apple Silicon · launch-tested");
  await expect(platformLinks.nth(1)).toContainText("Linux");
  await expect(platformLinks.nth(1)).toContainText("experimental");
  await expect(platformLinks.nth(2)).toContainText("Windows");
  await expect(platformLinks.nth(2)).toContainText("experimental");
});

test("shows the setup choices and explains who handles approval requests", async ({ page }) => {
  const setup = page.getByRole("region", { name: "Choose what powers Hecate." });
  await expect(setup.locator("li strong")).toHaveText([
    "Coding agent",
    "Cloud model",
    "Local model",
  ]);
  await expect(setup).toContainText("installed coding agent uses its own sign-in");
  await expect(setup).toContainText("without adding a model provider");
  const agents = setup.getByRole("listitem").filter({ hasText: "Coding agent" });
  for (const agent of [
    "Claude Code",
    "Codex",
    "Grok Build",
    "Gemini CLI",
    "DeepSeek Harness",
    "Mistral Vibe",
  ]) {
    await expect(agents).toContainText(agent);
  }
  await expect(setup).toContainText("OpenRouter, Fireworks AI, Meta Muse");
  await expect(setup).toContainText("Ollama or LM Studio");
  await expect(setup).toContainText("model with tool support");
  await expect(setup).toContainText("Other teammates are optional");
  await expect(setup).toContainText("No project");
  await expect(setup).toContainText("New teammate beside search");
  await expect(setup).not.toContainText("Profiles");
  const workflow = page.locator("#operator-loop");
  await expect(workflow).toContainText("check the app in Connections");
  await expect(workflow).toContainText("only if you trust it");
  await expect(workflow).toContainText("choose a Git folder");
  await expect(workflow).toContainText("release checklist");
  await expect(workflow).toContainText("RELEASE.md");
  await expect(workflow).toContainText("allow or deny the request");
  await expect(workflow).toContainText("Read the Git diff");
  await expect(page.locator("#acp")).toContainText(
    "Hecate shows its progress, permission requests and Git diffs",
  );
  await expect(page.locator("#acp")).toContainText("Cairnline tracks project roles");
  await expect(page.locator("#acp")).toContainText("Assigning work does not grant tool access");
  const editor = page.locator("#acp article").filter({ hasText: "hecate acp serve" });
  await expect(editor).toContainText("Start Hecate locally");
  await expect(editor).toContainText("chooses the model automatically");
  await expect(editor).toContainText("default Task policy");
  await expect(editor).toContainText("ACP clients can’t select a profile");
  await expect(page.locator(".trust")).toContainText("outside Hecate’s task sandbox");
  await expect(
    page.getByText("The agent can take other actions without asking.", { exact: false }),
  ).toBeVisible();
});

test("loads bounded, described product imagery without layout overflow", async ({ page }) => {
  const belowFoldImages = page.locator(".product-figure img");
  await expect(belowFoldImages).toHaveCount(3);
  await expect(page.locator(".product-figure--review img")).toHaveAttribute(
    "alt",
    /release checklist.*Git diff.*RELEASE\.md/,
  );
  await expect(page.locator(".product-figure--approval img")).toHaveAttribute(
    "alt",
    /permission to edit RELEASE\.md/,
  );
  for (const image of await belowFoldImages.all()) {
    await expect(image).toHaveAttribute("loading", "lazy");
    await image.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        image.evaluate(
          (element) =>
            (element as HTMLImageElement).complete &&
            (element as HTMLImageElement).naturalWidth > 0,
        ),
      )
      .toBeTruthy();
    // Keep the entire screenshot visible, including the last lines of the diff.
    const clippedHeight = await image.evaluate((img: HTMLImageElement) => {
      const { width, height } = img.getBoundingClientRect();
      return (width * img.naturalHeight) / img.naturalWidth - height;
    });
    expect(Math.abs(clippedHeight)).toBeLessThan(1);
  }

  const images = page.locator("img");
  const imageState = await images.evaluateAll((images) =>
    images.map((image) => ({
      alt: image.getAttribute("alt"),
      complete: (image as HTMLImageElement).complete,
      height: image.getAttribute("height"),
      naturalHeight: (image as HTMLImageElement).naturalHeight,
      naturalWidth: (image as HTMLImageElement).naturalWidth,
      width: image.getAttribute("width"),
    })),
  );
  expect(imageState.length).toBeGreaterThanOrEqual(5);
  for (const image of imageState) {
    expect(image.alt).not.toBeNull();
    expect(Number(image.width)).toBeGreaterThan(0);
    expect(Number(image.height)).toBeGreaterThan(0);
    expect(image.complete).toBeTruthy();
    expect(image.naturalWidth).toBeGreaterThan(0);
    expect(image.naturalHeight).toBeGreaterThan(0);
  }

  await expect(page.locator(".hero__media img")).toHaveAttribute("fetchpriority", "high");

  await page.evaluate(() => {
    document.documentElement.style.scrollBehavior = "auto";
    window.scrollTo(0, 0);
  });

  const layout = await page.evaluate(() => {
    const interactive = Array.from(document.querySelectorAll<HTMLElement>("a, button"));
    const viewportWidth = document.documentElement.clientWidth;
    return {
      documentWidth: document.documentElement.scrollWidth,
      outside: interactive
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            label: element.textContent?.trim() ?? "",
            left: rect.left + window.scrollX,
            right: rect.right + window.scrollX,
          };
        })
        .filter(({ left, right }) => left < -1 || right > viewportWidth + 1),
      viewportWidth,
    };
  });
  expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(layout.outside).toEqual([]);

  const primaryAction = page.locator(".hero").getByRole("link", { name: "View latest release" });
  await expect(primaryAction).toHaveCount(1);
  const firstViewport = await page.evaluate(() => {
    const bounds = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector)!;
      const rect = element.getBoundingClientRect();
      return {
        bottom: rect.bottom + window.scrollY,
        top: rect.top + window.scrollY,
        visible: getComputedStyle(element).display !== "none",
      };
    };
    return {
      action: bounds(".hero .button--primary"),
      status: bounds(".hero__status"),
      title: bounds("h1"),
    };
  });
  expect(firstViewport.title.top).toBeLessThan(page.viewportSize()!.height / 2);
  expect(firstViewport.action.top).toBeGreaterThanOrEqual(0);
  expect(firstViewport.action.bottom).toBeLessThanOrEqual(page.viewportSize()!.height);
  if (firstViewport.status.visible) {
    expect(firstViewport.status.bottom).toBeLessThanOrEqual(page.viewportSize()!.height);
  }
});

test("meets automated WCAG A and AA checks", async ({ page }) => {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  expect(results.violations).toEqual([]);
});
