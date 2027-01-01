import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: 4,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: process.env.E2E_URL ?? "http://127.0.0.1:5197",
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
  },
  // Set E2E_URL to test an app that is already running.
  webServer: process.env.E2E_URL
    ? undefined
    : {
        // Uses the deployment in .env.local, or sets up a local one.
        command:
          'pnpm exec convex dev --start "vite --host 127.0.0.1 --port 5197 --strictPort"',
        url: "http://127.0.0.1:5197",
        timeout: 120_000,
        reuseExistingServer: !process.env.CI,
      },
});
