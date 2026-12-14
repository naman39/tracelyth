/**
 * Browser smoke test for the dashboard, run by scripts/e2e/demo-golden.sh against the server
 * it started (which serves the built dashboard) after the synthetic demo runs are stored.
 */
import { defineConfig, devices } from "@playwright/test";

const base = process.env.TL_BASE_URL;
if (!base) throw new Error("TL_BASE_URL is required (scripts/e2e/demo-golden.sh sets it)");

export default defineConfig({
  testDir: ".",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  outputDir: process.env.TL_BROWSER_ARTIFACTS ?? "test-results",
  use: {
    baseURL: base,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
