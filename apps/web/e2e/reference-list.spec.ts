import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { demo, login } from "./helpers";
import { FakeFeed } from "./fake-reference-feed";

/**
 * National medicine list in the Pharmacy (ADR-063), private stack, fake signed feed, SYNTHETIC rows labelled TEST:
 * empty state -> the platform publishes -> Update now -> read-only list with source, licence and as-of -> adopt -> the pharmacy's own price -> the drug is in the catalogue.
 * 1280 and 360 px, English and Arabic RTL, light and dark, axe serious and critical = 0.
 */
const feed = new FakeFeed("DRUG_EG", Number(process.env.REF_E2E_FEED_PORT ?? 4292));
const item = (k: string, nameEn: string, nameAr: string | null = null, payload: Record<string, unknown> = {}) => ({ itemKey: k, code: k, nameEn, nameAr, payload: { edaRegNo: k, tradeNameEn: nameEn, genericName: "TEST-GENERIC", strength: "100", strengthUnit: "mg", dosageForm: "TEST-FORM-TABLET", packDetails: "TEST PACK 10", applicant: "TEST APPLICANT", ...payload } });
const axe = async (page: Page, name: string) => { await page.mouse.move(0, 0); await page.waitForTimeout(300); const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze(); const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical"); expect(bad.map((v) => `${name}: ${v.id} (${v.nodes.length})`), JSON.stringify(bad.map((v) => ({ id: v.id, n: v.nodes.slice(0, 2).map((x) => x.html) })))).toEqual([]); };
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test.describe.serial("national list: empty, sync, read-only, adopt", () => {
  test.beforeAll(async () => { await feed.start(); });
  test.afterAll(async () => { await feed.stop(); });

  test("empty first: the default tab says the list is being licensed and offers the official EDA search", async ({ page }) => {
    await login(page, demo.owner, "en");
    await page.goto("/catalogue");
    await expect(page.getByTestId("national-list")).toBeVisible();
    await expect(page.locator("#tab-national")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("The national list is being licensed")).toBeVisible();
    await expect(page.getByTestId("eda-link")).toHaveAttribute("href", /edaegypt\.gov\.eg/);
    await expect(page.getByTestId("ref-provenance")).toContainText(/Read-only/); await expect(page.getByTestId("ref-provenance")).toContainText(/Permission pending/);
    await axe(page, "empty");
  });

  test("the platform publishes, Update now pulls it: a read-only list with source, licence, as-of; search in Arabic; no edit controls", async ({ page }) => {
    feed.publish([item("TEST-REG-1", "TEST BRAND ALPHA", "ألفا اختبار"), item("TEST-REG-2", "TEST BRAND BETA", null, { dosageForm: "TEST-FORM-SYRUP" }), item("TEST-REG-3", "TEST BRAND GAMMA", null, { genericName: null })]);
    await login(page, demo.owner, "en"); await page.goto("/catalogue");
    await page.getByTestId("ref-sync-now").click();
    await expect(page.getByTestId("ref-row-TEST-REG-1")).toBeVisible();
    await expect(page.getByTestId("ref-provenance")).toContainText(/TEST data, not the national list/); await expect(page.getByTestId("ref-asof")).toContainText("2026-11-01");
    await expect(page.getByTestId("ref-attribution")).toContainText("TEST fixture");
    await page.getByTestId("ref-search").fill("الفا");
    await expect(page.getByTestId("ref-row-TEST-REG-1")).toBeVisible(); await expect(page.getByTestId("ref-row-TEST-REG-2")).toHaveCount(0);
    await page.getByTestId("ref-search").fill("");
    await page.getByTestId("ref-form").selectOption("TEST-FORM-SYRUP");
    await expect(page.getByTestId("ref-row-TEST-REG-2")).toBeVisible(); await expect(page.getByTestId("ref-row-TEST-REG-1")).toHaveCount(0);
    await page.getByTestId("ref-form").selectOption("");
    await expect(page.getByTestId("national-list").getByRole("button", { name: /edit|delete|remove/i })).toHaveCount(0);
  });

  test("adopt: the pharmacist confirms the class and types the pharmacy's own price; the drug is in the catalogue as from the national list; the entry can not be adopted twice", async ({ page }) => {
    await login(page, demo.owner, "en"); await page.goto("/catalogue");
    await page.getByTestId("adopt-TEST-REG-1").click();
    await expect(page.getByTestId("adopt-submit")).toBeDisabled(); // class required
    await page.getByTestId("adopt-class").selectOption("RX"); await page.getByTestId("adopt-price").fill("75.50");
    await axe(page, "adopt-dialog");
    await page.getByTestId("adopt-submit").click();
    await expect(page.getByTestId("ref-row-TEST-REG-1")).toContainText(/In my catalogue/);
    await expect(page.getByTestId("adopt-TEST-REG-1")).toHaveCount(0);
    await page.locator("#tab-drugs").click();
    await page.getByPlaceholder(/./).first().fill("TEST BRAND ALPHA");
    await expect(page.getByRole("row", { name: /TEST BRAND ALPHA/ })).toContainText(/National list/);
    await page.getByRole("row", { name: /TEST BRAND ALPHA/ }).getByRole("button").last().click();
    await expect(page.getByText("75.50 EGP").first()).toBeVisible(); // the pharmacy's own price
    await page.keyboard.press("Escape");
    // the missing ingredient is entered by the pharmacist
    await page.locator("#tab-national").click();
    await page.getByTestId("adopt-TEST-REG-3").click();
    await page.getByTestId("adopt-class").selectOption("OTC"); await expect(page.getByTestId("adopt-submit")).toBeDisabled();
    await page.getByTestId("adopt-ingredient").fill("TEST-GENERIC-Z"); await expect(page.getByTestId("adopt-submit")).toBeEnabled();
  });

  for (const [lang, theme] of [["en", "light"], ["ar", "light"], ["en", "dark"], ["ar", "dark"]] as const) {
    for (const w of [1280, 360]) {
      test(`axe, no overflow, direction: ${lang} ${theme} at ${w} px`, async ({ page }) => {
        await page.setViewportSize({ width: w, height: 900 });
        await page.addInitScript(([th]) => { try { localStorage.setItem("kx-theme", th!); } catch { /* ignore */ } }, [theme]);
        await login(page, demo.owner, lang); await page.goto("/catalogue");
        await expect(page.locator("html")).toHaveAttribute("dir", lang === "ar" ? "rtl" : "ltr");
        await expect(page.getByTestId("ref-row-TEST-REG-2")).toBeVisible();
        expect(await noOverflow(page)).toBe(true); await axe(page, `list-${lang}-${theme}-${w}`);
        await page.getByTestId("adopt-TEST-REG-2").click();
        expect(await noOverflow(page)).toBe(true); await axe(page, `adopt-${lang}-${theme}-${w}`);
        await page.keyboard.press("Escape");
      });
    }
  }
});
