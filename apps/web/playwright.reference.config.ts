import { defineConfig, devices } from "@playwright/test";

/**
 * National medicine list (ADR-063): a PRIVATE stack (own database, API on 3292, Vite on 5292) plus a fake signed feed on 4292 (TEST data only).
 *   createdb refcat_pharmacy_e2e; DATABASE_URL=... npx prisma7 migrate deploy && npm run seed && npm run seed:demo   (in apps/api)
 *   npx playwright test -c playwright.reference.config.ts
 * Never uses the founder's ports.
 */
const API_PORT = process.env.REF_E2E_API_PORT ?? "3292", WEB_PORT = process.env.REF_E2E_WEB_PORT ?? "5292", FEED_PORT = process.env.REF_E2E_FEED_PORT ?? "4292";
const DB = process.env.REF_E2E_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:5433/refcat_pharmacy_e2e?schema=public";
process.env.PHARMACY_API_ORIGIN = `http://127.0.0.1:${API_PORT}`; process.env.PHARMACY_WEB_PORT = WEB_PORT; process.env.REF_E2E_FEED_PORT = FEED_PORT;
export default defineConfig({
  testDir: "./e2e", testMatch: /reference-list\.spec\.ts/, timeout: 120_000, expect: { timeout: 15_000 }, fullyParallel: false, workers: 1, reporter: [["list"]], outputDir: "./test-results/reference-list",
  use: { baseURL: `http://127.0.0.1:${WEB_PORT}`, trace: "retain-on-failure", ...(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {}) },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    { command: "npm run start:swc -w api", cwd: "../..", url: `http://127.0.0.1:${API_PORT}/api/v1/health/ready`, reuseExistingServer: false, timeout: 120_000,
      env: { PORT: API_PORT, DATABASE_URL: DB, SWAGGER_ENABLED: "false", NODE_ENV: "development", JOBS_ENABLED: "false", SIGNIN_RATE_PER_IP_PER_MINUTE: "100000", KIORLY_REFERENCE_FEED_URL: `http://127.0.0.1:${FEED_PORT}/api/v1/reference/v1`, KIORLY_PRODUCT_KEY: "ff_test_key", KIORLY_PRODUCT_SECRET: "ff_test_secret_0123456789abcdef" } },
    { command: "npm run dev -w web", cwd: "../..", url: `http://127.0.0.1:${WEB_PORT}`, reuseExistingServer: false, timeout: 60_000, env: { PHARMACY_API_ORIGIN: `http://127.0.0.1:${API_PORT}`, PHARMACY_WEB_PORT: WEB_PORT } },
  ],
});
