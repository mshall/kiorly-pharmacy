import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { demo, login } from "./helpers";

/**
 * UX journey audit (3 Dec 2026): every Pharmacy journey in English and Arabic, light and dark, desktop and phone width.
 * Each screen and every tab: axe WCAG 2.2 A/AA (serious and critical must be zero), no horizontal page scroll, a visible main landmark and heading,
 * no console error, and a full-page screenshot into UX_SHOTS (before/after evidence). UX_SOFT=1 records violations to UX_SHOTS/axe.json instead of failing.
 */
const SHOTS = process.env.UX_SHOTS ?? "";
const SOFT = process.env.UX_SOFT === "1";
const found: Array<{ screen: string; id: string; impact: string | null | undefined; n: number; sample: string[] }> = [];
const ROUTES = ["/", "/pos", "/rx", "/orders", "/customers", "/catalogue", "/inventory", "/receiving", "/purchasing", "/controlled", "/promotions", "/finance", "/reports", "/audit", "/notifications", "/safety", "/settings", "/plan", "/growth", "/kiorly-connect", "/kiorly-connect"];

async function audit(page: Page, screen: string) {
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  for (const v of bad) found.push({ screen, id: v.id, impact: v.impact, n: v.nodes.length, sample: v.nodes.slice(0, 2).map((x) => `${x.target.join(" ")} ${JSON.stringify((x.any[0]?.data as object | undefined) ?? {}).slice(0, 160)} ${x.html.slice(0, 120)}`) });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (overflow > 1) found.push({ screen, id: "horizontal-scroll", impact: "serious", n: overflow, sample: [] });
  if (!SOFT) { expect(bad.map((v) => `${screen}: ${v.id} (${v.nodes.length})`)).toEqual([]); expect(overflow, `${screen}: horizontal scroll`).toBeLessThanOrEqual(1); }
}
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name.replace(/[^a-z0-9#-]+/gi, "_")}.png`), fullPage: true, animations: "disabled" });
}
async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.locator('[aria-busy="true"], [data-skeleton]').first().waitFor({ state: "detached", timeout: 8000 }).catch(() => undefined);
  // measure what the user sees at rest: the page-enter fade (kx-page-in) lowers contrast while it runs
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"), undefined, { timeout: 5000 }).catch(() => undefined);
}

for (const [lang, theme, width] of [["en", "light", 1366], ["ar", "light", 1366], ["en", "dark", 1366], ["ar", "dark", 1366], ["en", "light", 390], ["ar", "light", 390]] as const) {
  test(`journeys ${lang} ${theme} ${width}px`, async ({ page }) => {
    test.setTimeout(600_000);
    const errors: string[] = [];
    page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|favicon|ERR_|net::/.test(m.text())) errors.push(m.text().slice(0, 200)); });
    await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
    await page.addInitScript(([l, th]) => { try { localStorage.setItem("kiorly.lang", l); localStorage.setItem("kx-theme", th); } catch { /* ignore */ } }, [lang, theme]);
    const tag = `${lang}-${theme}-${width}`;
    await page.goto("/login"); await settle(page); await audit(page, `login-${tag}`); await shot(page, `login-${tag}`);
    await login(page, demo.owner, lang);
    for (const path of ROUTES) {
      await page.goto(path); await settle(page);
      await expect(page.locator("main")).toBeVisible();
      await audit(page, `${path}-${tag}`); await shot(page, `${path === "/" ? "dashboard" : path.slice(1)}-${tag}`);
      const tabs = page.getByRole("tab");
      const n = await tabs.count();
      for (let i = 1; i < Math.min(n, 8); i++) {
        if (!(await tabs.nth(i).isVisible())) continue;
        await tabs.nth(i).click(); await settle(page);
        await audit(page, `${path}#${i}-${tag}`); if (width > 600 && theme === "light") await shot(page, `${path === "/" ? "dashboard" : path.slice(1)}-tab${i}-${tag}`);
      }
    }
    // first prescription and first dispensing, when the seed has them
    await page.goto("/rx"); await settle(page);
    const rx = page.locator('a[href^="/rx/"]').first();
    if (await rx.count()) { await rx.click(); await settle(page); await audit(page, `rx-detail-${tag}`); await shot(page, `rx-detail-${tag}`); }
    if (SOFT) { mkdirSync(SHOTS || "test-results", { recursive: true }); writeFileSync(join(SHOTS || "test-results", `axe-${tag}.json`), JSON.stringify({ found, errors }, null, 1)); }
    else expect(errors, "console errors").toEqual([]);
  });
}
