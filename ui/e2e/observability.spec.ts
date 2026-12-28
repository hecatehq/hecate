import { expect, test } from "./fixtures";

test("the Live switch has a compact horizontal track and a full phone touch target", async ({
  page,
}) => {
  await page.setViewportSize({ width: 370, height: 800 });
  await page.goto("/observability");
  const live = page.getByRole("switch", { name: "Live mode" });
  await expect(live).toBeChecked();
  const track = live.locator(".toggle");
  for (const label of ["Live", "Paused"]) {
    await expect(live).toHaveText(label);
    const target = await live.boundingBox();
    const pill = await track.boundingBox();
    expect(target!.height).toBeGreaterThanOrEqual(44);
    expect(target!.width).toBeGreaterThanOrEqual(44);
    expect(pill!.width).toBeGreaterThan(pill!.height);
    expect(pill!.height).toBeLessThanOrEqual(22);
    expect(Math.abs(pill!.y + pill!.height / 2 - target!.y - target!.height / 2)).toBeLessThan(1);
    // Hit the label or the padding above the track.
    if (label === "Live") await live.getByText(label).click();
    else await live.click({ position: { x: 10, y: 3 } });
  }
  await expect(live).toBeChecked();
});
