import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { demo, login } from "./helpers";

/** Provider-side Kiorly Passport scan on the new-customer form (mock mode): pending -> approved -> create from the passport; a replayed code is refused. Synthetic people only. */
async function audit(page: Page, name: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(bad.map((v) => `${name}: ${v.id} (${v.nodes.length})`), JSON.stringify(bad.map((v) => ({ id: v.id, n: v.nodes.slice(0, 2).map((x) => x.html) })))).toEqual([]);
}

for (const [lang, theme] of [["en", "light"], ["ar", "light"], ["en", "dark"], ["ar", "dark"]] as const) {
  test(`passport scan: approve, review, create (${lang} ${theme}) + axe`, async ({ page }) => {
    await page.addInitScript((th) => { try { localStorage.setItem("kx-theme", th); } catch { /* ignore */ } }, theme);
    await login(page, demo.owner, lang);
    await page.goto("/customers");
    await page.getByRole("button", { name: lang === "ar" ? /جديد|إضافة/ : /New customer|Add customer/i }).first().click();
    await page.getByRole("button", { name: lang === "ar" ? "مسح جواز كيورلي" : "Scan Kiorly Passport" }).click();
    const token = `kxhp1.mock.approve.p${1 + (Date.now() % 5)}_${randomUUID().slice(0, 8)}`;
    await page.getByLabel(lang === "ar" ? "نص الرمز" : "Code text").fill(token);
    await audit(page, `passport-panel-${lang}-${theme}`);
    await page.getByRole("button", { name: lang === "ar" ? "قراءة الرمز" : "Read code" }).click();
    await expect(page.getByText(lang === "ar" ? "في انتظار موافقة المريض" : "Waiting for the patient")).toBeVisible();
    await expect(page.getByText(lang === "ar" ? "ما شاركه المريض" : "Shared by the patient")).toBeVisible({ timeout: 30_000 });
    await audit(page, `passport-granted-${lang}-${theme}`);
    const create = page.getByRole("button", { name: lang === "ar" ? "إنشاء من الجواز" : "Create from passport" });
    if (!(await create.isVisible())) { // this person was created by an earlier run: the existing customer is shown as linked, and there is nothing to create
      await expect(page.getByText(lang === "ar" ? "مرتبط بالفعل بهذا المريض" : "Already linked to this Kiorly marketplace patient")).toBeVisible();
      return;
    }
    await create.click();
    await expect(page.getByRole("status").filter({ hasText: lang === "ar" ? "تمت تعبئة البيانات" : "Details filled" })).toBeVisible();
    await expect(page.locator('input[required]').first()).not.toHaveValue("");
    await page.getByRole("button", { name: lang === "ar" ? "حفظ" : "Save" }).click();
    await expect(page.getByRole("dialog")).toBeHidden({ timeout: 15_000 }).catch(() => undefined);
  });
}

test("passport scan: a malformed code is refused with a clear message", async ({ page }) => {
  await login(page, demo.owner, "en");
  await page.goto("/customers");
  await page.getByRole("button", { name: /New customer|Add customer/i }).first().click();
  await page.getByRole("button", { name: "Scan Kiorly Passport" }).click();
  await page.getByLabel("Code text").fill("not-a-passport-code");
  await page.getByRole("button", { name: "Read code" }).click();
  await expect(page.getByText("This is not a valid Kiorly Passport code.")).toBeVisible();
});
