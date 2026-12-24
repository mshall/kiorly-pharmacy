import { expect, test } from "@playwright/test";
import { DEMO_PASSWORD, demo, showPasswordForm } from "./helpers";

/**
 * Dose instructions (free text written by the prescriber, often English with a leading quantity such as "1 capsule three times daily") and strengths sit in an Arabic page.
 * Without bidi isolation the leading digit is reordered to the far end of the line ("capsule three times daily 1"), which reads like a different instruction.
 * They must be isolated (`<bdi>`) so the text keeps its own reading order. Wording is untouched; only the order it is shown in.
 */
test("prescription lines: dose instruction keeps its own reading order in Arabic", async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem("kiorly.lang", "ar"); } catch { /* ignore */ } });
  await page.goto("/login"); await showPasswordForm(page);
  await page.getByTestId("signin-email").fill(demo.pharmacist); await page.getByTestId("signin-password").fill(DEMO_PASSWORD); await page.getByTestId("signin-submit").click();
  await page.getByRole("navigation").waitFor();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await page.goto("/rx"); await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /مراجعة/ }).first().click();
  await page.waitForLoadState("networkidle");
  const sig = page.locator("td bdi").filter({ hasText: /^\d+\s+\p{L}/u }).first();
  await expect(sig, "the seeded prescription has an English dose line that starts with a quantity").toBeVisible();
  await expect(sig).toHaveCSS("unicode-bidi", "isolate");
  // visual order: the leading quantity is left of the first word (LTR reading order), not moved to the end of the line
  const order = await sig.evaluate((el) => {
    const t = el.firstChild as Text; const r = document.createRange();
    r.setStart(t, 0); r.setEnd(t, 1); const digit = r.getBoundingClientRect();
    const i = (t.textContent ?? "").search(/\p{L}/u); r.setStart(t, i); r.setEnd(t, i + 1); const word = r.getBoundingClientRect();
    return { digitX: digit.x, wordX: word.x };
  });
  expect(order.digitX).toBeLessThan(order.wordX);
});
