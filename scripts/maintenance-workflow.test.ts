import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

function workflow(name: string) {
  return Bun.YAML.parse(
    readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8"),
  ) as {
    jobs: Record<
      string,
      {
        "runs-on": string;
        if?: string;
        needs?: string[];
        steps: { name?: string; run?: string; if?: string; with?: { name?: string } }[];
      }
    >;
  };
}

test("UI browser checks use an explicit Playwright-supported runner", () => {
  const job = workflow("test").jobs["typescript-e2e"];
  expect(job["runs-on"]).toBe("ubuntu-24.04");
  expect(job.steps).toContainEqual(
    expect.objectContaining({ run: "bunx playwright install-deps chromium" }),
  );
  expect(job.steps).toContainEqual(expect.objectContaining({ run: "bun run test:e2e" }));
});

test("the browser gate exercises the embedded binary even for Go-only changes", () => {
  const { jobs } = workflow("test");
  const job = jobs["typescript-e2e"];
  expect(job.needs).toContain("build-hecate");
  expect(job.if).toContain("!cancelled()");
  expect(job.if).toContain("needs.build-hecate.result == 'success'");
  expect(job.if).toContain("needs.typescript.result == 'skipped'");
  const download = job.steps.findIndex((step) => step.with?.name === "hecate-binary");
  const journey = job.steps.findIndex((step) => step.run?.includes("bun run test:journeys"));
  expect(download).toBeGreaterThanOrEqual(0);
  expect(journey).toBeGreaterThan(download);
  expect(job.steps[journey].if).toBeUndefined();
  expect(job.steps.find((step) => step.run === "bun run test:e2e")?.if).toBe(
    "needs.typescript.result == 'success'",
  );
});

test("nightly installs the documentation search tool before running maintenance", () => {
  const steps = workflow("maintenance").jobs.maintenance.steps;
  const install = steps.findIndex((step) => step.name === "Install maintenance tools");
  const run = steps.findIndex((step) => step.run === "just maintenance-nightly");
  expect(install).toBeGreaterThanOrEqual(0);
  expect(run).toBeGreaterThan(install);
  expect(steps[install].run).toContain("sudo apt-get install -y ripgrep");
});
