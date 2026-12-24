import { defineConfig, devices } from "@playwright/test";

/** WCAG 2.2 AA audit against a running stack (API + web, seeded demo tenant). A11Y_BASE_URL defaults to the CI web port 5192. Not started here: the CI web-e2e job already runs both servers. */
export default defineConfig({
  testDir: "./e2e",
  testMatch: /(a11y-wcag22|rtl-sig-isolation)\.spec\.ts/,
  timeout: 600_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: process.env.A11Y_BASE_URL ?? "http://127.0.0.1:5192", ...(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {}) },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
