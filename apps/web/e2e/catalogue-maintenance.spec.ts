import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { API, apiLogin, demo, login } from "./helpers";

/**
 * Catalogue import (CSV/Excel wizard) and catalogue reset (soft delete, undo) of ONE pharmacy, private stack, SYNTHETIC rows labelled E2E.
 * 1280 and 360 px, English and Arabic RTL, axe serious and critical = 0.
 */
const axe = async (page: Page, name: string) => { await page.mouse.move(0, 0); await page.waitForTimeout(300); const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze(); const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical"); expect(bad.map((v) => `${name}: ${v.id} (${v.nodes.length})`), JSON.stringify(bad.map((v) => ({ id: v.id, n: v.nodes.slice(0, 2).map((x) => x.html) })))).toEqual([]); };
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const tag = Date.now().toString(36);
const csv = (n: string) => `name,arabic name,active ingredient,strength,dosage form,pack size,barcode,price,supplier code\nE2E Alpha ${tag}-${n},اختبار ألفا,E2E-Generic,500 mg,tablet,20,,12.50,E2E-A-${tag}-${n}\nE2E Beta ${tag}-${n},اختبار بيتا,E2E-Generic,250 mg,tablet,20,,8,E2E-B-${tag}-${n}\nE2E Bad ${tag}-${n},,E2E-Generic,100 mg,tablet,20,123,5,E2E-C-${tag}-${n}\n`;
let ownerToken = "";
const ownCount = async (request: import("@playwright/test").APIRequestContext, q: string) => { const tkn = (ownerToken ||= await apiLogin(request, demo.owner)); const r = await request.get(`${API}/api/v1/catalogue/drugs?q=${encodeURIComponent(q)}&pageSize=100`, { headers: { Authorization: `Bearer ${tkn}` } }); return ((await r.json()).items as unknown[]).length; };

/** Sign-ins are rate limited per account, so only the first test uses the form; the others reuse the owner's API token. */
async function enter(page: Page, request: import("@playwright/test").APIRequestContext, lang: "en" | "ar") {
  const tkn = (ownerToken ||= await apiLogin(request, demo.owner));
  await page.addInitScript(([t, l]) => { try { localStorage.setItem("kiorly.token", t!); localStorage.setItem("kiorly.lang", l!); } catch { /* ignore */ } }, [tkn, lang]);
  await page.goto("/catalogue");
}

async function importFile(page: Page, content: string, name = "catalogue.csv", mode = "ADD_NEW") {
  await page.getByTestId("open-import").click();
  await expect(page.getByTestId("import-wizard")).toBeVisible();
  await page.getByTestId(`mode-${mode}`).check();
  await page.getByTestId("import-file").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(content, "utf8") });
  await expect(page.getByTestId("import-file-ok")).toBeVisible();
}

for (const [lang, w] of [["en", 1280], ["en", 360], ["ar", 1280], ["ar", 360]] as const) {
  test.describe.serial(`import and reset: ${lang} at ${w}px`, () => {
    const n = `${lang}${w}`;
    test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: w, height: 900 }); });

    test("import wizard: template, mapping, dry run with an error report, apply with progress, idempotent", async ({ page, request }) => {
      await enter(page, request, lang);
      await page.getByTestId("open-import").click();
      await expect(page.getByTestId("import-wizard")).toBeVisible(); expect(await noOverflow(page)).toBe(true); await axe(page, "wizard step 1");
      for (const f of ["csv", "xlsx"] as const) { const [d] = await Promise.all([page.waitForEvent("download"), page.getByTestId(`tpl-${f}`).click()]); expect(d.suggestedFilename()).toBe(`catalogue-import-template.${f}`); }
      await page.getByTestId("mode-ADD_NEW").check();
      await page.getByTestId("import-file").setInputFiles({ name: "catalogue.csv", mimeType: "text/csv", buffer: Buffer.from(csv(`${n}a`), "utf8") });
      await expect(page.getByTestId("import-file-ok")).toBeVisible();
      await page.getByTestId("import-next").click();
      await expect(page.getByTestId("map-brandName")).toHaveValue("0"); await expect(page.getByTestId("map-gtin")).toHaveValue("6"); expect(await noOverflow(page)).toBe(true); await axe(page, "wizard step 2");
      await page.getByTestId("import-review").click();
      await expect(page.getByTestId("import-errors")).toBeVisible();
      const plan = page.getByTestId("import-plan"); await expect(plan).toContainText("2");
      await axe(page, "wizard step 3"); expect(await noOverflow(page)).toBe(true);
      const [rep] = await Promise.all([page.waitForEvent("download"), page.getByTestId("import-error-report").click()]); expect(rep.suggestedFilename()).toMatch(/^import-errors-.*\.csv$/);
      await expect(page.getByTestId("import-apply")).toBeDisabled(); // a row has an error: nothing is imported until the admin chooses to skip it
      await page.getByTestId("import-skip-invalid").check(); await expect(page.getByTestId("import-apply")).toBeEnabled();
      await page.getByTestId("import-apply").click();
      await expect(page.getByTestId("import-done")).toBeVisible(); await expect(page.getByTestId("import-done")).toContainText("2");
      await axe(page, "wizard done"); await page.getByTestId("import-close").click();
      expect(await ownCount(request, `E2E Alpha ${tag}-${n}a`)).toBe(1);
      // the same file again adds nothing
      await importFile(page, csv(`${n}a`)); await page.getByTestId("import-next").click(); await page.getByTestId("import-review").click();
      await expect(page.getByTestId("import-apply")).toBeDisabled();
      expect(await ownCount(request, `E2E Alpha ${tag}-${n}a`)).toBe(1);
    });

    test("import with a renamed column needs the mapping step", async ({ page, request }) => {
      await enter(page, request, lang);
      await importFile(page, `Item,Gen,Conc,Type,Box,Cost\nE2E Delta ${n}-${tag},E2E-Gen,10 mg,tablet,30,4\n`);
      await page.getByTestId("import-next").click();
      await expect(page.getByTestId("map-missing")).toBeVisible(); await expect(page.getByTestId("import-review")).toBeDisabled();
      await page.getByTestId("map-brandName").selectOption("0"); await page.getByTestId("map-activeIngredient").selectOption("1"); await page.getByTestId("map-strength").selectOption("2");
      await page.getByTestId("map-dosageForm").selectOption("3"); await page.getByTestId("map-packSize").selectOption("4"); await page.getByTestId("map-price").selectOption("5");
      await expect(page.getByTestId("import-review")).toBeEnabled();
      await page.getByTestId("import-review").click(); await expect(page.getByTestId("import-apply")).toBeEnabled();
      await page.getByTestId("import-apply").click(); await expect(page.getByTestId("import-done")).toBeVisible();
    });

    test("reset dialog: live summary, what is kept, backup, typed confirmation, success toast with undo", async ({ page, request }) => {
      await enter(page, request, lang);
      await importFile(page, csv(`${n}b`).split("\n").slice(0, 3).join("\n") + "\n", "x.csv"); await page.getByTestId("import-next").click(); await page.getByTestId("import-review").click(); await page.getByTestId("import-apply").click(); await expect(page.getByTestId("import-done")).toBeVisible(); await page.getByTestId("import-close").click();
      const before = await ownCount(request, "E2E");
      await page.getByTestId("open-reset").click();
      const dlg = page.getByTestId("reset-dialog"); await expect(dlg).toBeVisible(); await expect(page.getByTestId("reset-summary")).toBeVisible();
      await expect(page.getByRole("alert").first()).toBeVisible();
      expect(await noOverflow(page)).toBe(true); await axe(page, "reset dialog");
      const submit = page.getByTestId("reset-submit"); await expect(submit).toBeDisabled();
      await page.getByTestId("reset-confirm").fill("wrong"); await expect(submit).toBeDisabled();
      const [bk] = await Promise.all([page.waitForEvent("download"), page.getByTestId("reset-backup").click()]); expect(bk.suggestedFilename()).toMatch(/^catalogue-backup-.*\.csv$/);
      await page.getByTestId("reset-confirm").fill(lang === "ar" ? "إعادة تعيين" : "reset"); await expect(submit).toBeEnabled();
      await page.getByTestId("reset-confirm").fill(""); await expect(submit).toBeDisabled();
      await page.getByTestId("reset-confirm").fill(await page.getByTestId("reset-name").innerText()); await expect(submit).toBeEnabled();
      await submit.click();
      await expect(page.getByTestId("reset-dialog")).toHaveCount(0);
      const undo = page.getByRole("status").getByRole("button").first(); await expect(undo).toBeVisible();
      expect(await ownCount(request, "E2E")).toBe(0);
      await undo.click();
      await expect.poll(() => ownCount(request, "E2E")).toBe(before);
    });

    test("the undo banner survives a reload and restores the items", async ({ page, request }) => {
      await enter(page, request, lang);
      const before = await ownCount(request, "E2E"); expect(before).toBeGreaterThan(0);
      await page.getByTestId("open-reset").click(); await page.getByTestId("reset-confirm").fill("RESET"); await page.getByTestId("reset-submit").click();
      await expect(page.getByTestId("reset-dialog")).toHaveCount(0);
      await page.reload(); await expect(page.getByTestId("reset-undo-banner")).toBeVisible(); await axe(page, "undo banner"); expect(await noOverflow(page)).toBe(true);
      expect(await ownCount(request, "E2E")).toBe(0);
      await page.getByTestId("reset-undo").click();
      await expect.poll(() => ownCount(request, "E2E")).toBe(before);
    });
  });
}

test.describe("permissions", () => {
  test("only the owner sees Reset (and Replace); a cashier sees neither import nor reset; the API refuses them", async ({ page, request }) => {
    for (const [who, reset, imp] of [[demo.manager, false, true], [demo.cashier, false, false], [demo.owner, true, true]] as const) {
      await login(page, who, "en"); await page.goto("/catalogue");
      await expect(page.getByTestId("open-reset")).toHaveCount(reset ? 1 : 0); await expect(page.getByTestId("open-import")).toHaveCount(imp ? 1 : 0);
      if (who === demo.manager) { await page.getByTestId("open-import").click(); await expect(page.getByTestId("mode-REPLACE")).toHaveCount(0); }
      await page.evaluate(() => { try { localStorage.clear(); } catch { /* ignore */ } });
    }
    const t = await apiLogin(request, demo.manager);
    expect((await request.post(`${API}/api/v1/catalogue/reset`, { headers: { Authorization: `Bearer ${t}` }, data: { confirmText: "RESET" } })).status()).toBe(403);
  });
});
