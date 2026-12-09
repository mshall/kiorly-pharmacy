import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { demo, login } from "./helpers";

/** Vertical world-class wave 2 screens (Pharmacy): each renders in EN and AR, sets the direction, shows no error, and has no serious or critical axe violation. */
const SCREENS = ["/serials", "/delivery", "/insurance", "/forms", "/analytics", "/command-center", "/credentials", "/privacy", "/care", "/feedback", "/reconciliation"];

async function audit(page: Page, name: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(bad.map((v) => `${name}: ${v.id} (${v.nodes.length})`), JSON.stringify(bad.map((v) => ({ id: v.id, n: v.nodes.slice(0, 2).map((x) => x.html) })))).toEqual([]);
}

for (const lang of ["en", "ar"] as const) {
  test(`world-class screens render with no serious a11y issue (${lang})`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await login(page, demo.owner, lang);
    await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
    for (const path of SCREENS) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await expect(page.getByRole("alert").filter({ hasText: /error|خطأ/i })).toHaveCount(0);
      await audit(page, `${path}-${lang}`);
    }
    expect(errors).toEqual([]);
  });
}

test("phone width: the delivery driver view and care tabs fit without horizontal scroll", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page, demo.owner);
  for (const path of ["/delivery", "/care", "/serials", "/command-center"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(1);
  }
});

test("serial scan: an incomplete code shows the reason next to the field", async ({ page }) => {
  await login(page, demo.owner);
  await page.goto("/serials");
  await page.getByLabel("Pack code").fill("(01)06223000000018(10)L1");
  await page.getByRole("button", { name: "Record" }).click();
  await expect(page.getByRole("alert")).toContainText(/not a complete pack code/i);
});

test("public pages: verify and feedback links answer clearly without signing in", async ({ page }) => {
  await page.goto("/verify/NOTAREALCD");
  await expect(page.getByRole("heading", { name: "Document not found" })).toBeVisible();
  await audit(page, "verify");
  await page.goto("/feedback/not-a-token");
  await expect(page.getByRole("heading", { name: "Ratings moved to Kiorex" })).toBeVisible();
});

test("bank reconciliation: a statement imported from a file opens with its lines and passes axe at phone width", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await login(page, demo.owner);
  await page.goto("/reconciliation");
  const csv = `date,amount,reference,description\n2026-11-02,${(100 + Math.floor(Math.random() * 900)).toFixed(2)},E2E-${Date.now()},card batch\n2026-11-02,-5.00,FEE,bank fee\n`;
  await page.getByLabel(/Statement file/).setInputFiles({ name: "bank.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("button", { name: "Import" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Bank statement" })).toBeVisible();
  await expect(page.getByText("bank fee")).toBeVisible();
  await expect(page.getByRole("button", { name: "Prepare the close" })).toBeDisabled();
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(600); // let the page's enter transition finish before measuring contrast
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await audit(page, "/reconciliation-detail");
});

test("command center: a figure opens its formula and source records, and checking again lists actions", async ({ page }) => {
  await login(page, demo.owner);
  await page.goto("/command-center");
  await page.getByRole("button", { name: "How is this calculated?: Inventory value at cost" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("sum(latest stock valuation)")).toBeVisible();
  await audit(page, "command-center-detail");
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "To act on" }).click();
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByRole("button", { name: "Investigate" }).first()).toBeVisible();
  await page.getByRole("button", { name: "Investigate" }).first().click();
  await expect(page.getByRole("button", { name: "Record analysis" }).first()).toBeVisible();
  await audit(page, "command-center-actions");
  for (const name of ["Demand forecast", "Profitability", "Supplier prices"]) {
    await page.getByRole("tab", { name }).click();
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("alert")).toHaveCount(0);
    await audit(page, `command-center-${name}`);
  }
});
