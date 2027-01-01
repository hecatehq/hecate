import { defineConfig, devices } from "@playwright/test";

// These tests launch the built application, not Vite or its API mocks.
export default defineConfig({
  testMatch: "**/*.journey.ts",
  forbidOnly: !!process.env.CI,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  outputDir: "../../../output/playwright/runtime",
  use: {
    actionTimeout: 10_000,
    ...devices["Desktop Chrome"],
    locale: "en-US",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
});
