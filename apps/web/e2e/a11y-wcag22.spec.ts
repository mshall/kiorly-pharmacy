import { writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { clippedText, focusWalk, overflowX, runAxe, textSpacingLoss, type PageReport } from "./a11y-wcag22-lib";
import { DEMO_PASSWORD, demo, showPasswordForm } from "./helpers";

/**
 * WCAG 2.2 AA audit of the signed-in staff screens (W283, design directive 25 Dec 2026): axe with contrast and target size, horizontal overflow and clipped text in
 * each language, keyboard focus walk. Modes `lang:theme:width` from A11Y_MODES. A11Y_OUT writes the full report as JSON (for before/after measurements).
 * A11Y_ENFORCE=1 fails on any axe finding (the CI step sets it once the baseline is clean).
 */
const SCREENS = (process.env.A11Y_SCREENS ?? "/,/pos,/catalogue,/inventory,/rx,/orders,/receiving,/purchasing,/reports,/settings,/controlled,/safety,/finance,/customers,/dispensing,/analytics,/audit,/care,/delivery,/insurance,/notifications,/plan,/privacy,/promotions,/reconciliation,/serials,/storefront,/credentials,/command-center,/growth,/forms,/feedback,/kiorly-connect,/rx/workstation").split(",");
const MODES = (process.env.A11Y_MODES ?? "en:light:1280,ar:dark:1280").split(",").map((m) => { const [lang, theme, width] = m.split(":"); return { lang: lang as "en" | "ar" | "fr" | "es", theme: theme as "light" | "dark", width: Number(width) }; });
const WALK = process.env.A11Y_WALK !== "0";

const all: Record<string, PageReport[]> = {};

async function measure(page: import("@playwright/test").Page, screen: string): Promise<PageReport> {
  const { findings, incomplete } = await runAxe(page);
  const overflow = await overflowX(page);
  const clipped = await clippedText(page);
  const textSpacing = await textSpacingLoss(page);
  const walk = WALK ? await focusWalk(page) : { stops: 0, noIndicator: [], trapped: false, obscured: [], weakFocus: [] };
  return { screen, axe: findings, incomplete, overflowX: overflow, clipped, textSpacing, obscured: walk.obscured, weakFocus: walk.weakFocus, focus: { stops: walk.stops, noIndicator: walk.noIndicator, trapped: walk.trapped } };
}

for (const m of MODES) {
  test(`wcag22 ${m.lang} ${m.theme} ${m.width}px`, async ({ page }) => {
    const key = `${m.lang}-${m.theme}-${m.width}`;
    const reports: PageReport[] = (all[key] = []);
    // fr and es are launch-locked (org flags OFF): turn them on in the session only, so their layout can be measured. Wording is untouched.
    await page.route("**/api/v1/auth/me", async (route) => {
      const res = await route.fetch();
      const j = await res.json();
      const branches = process.env.A11Y_SINGLE_BRANCH === "1" ? (j.branches ?? []).slice(0, 1) : j.branches; // a one-branch pharmacy shows the branch as a label, not a select
      await route.fulfill({ response: res, json: { ...j, branches, flags: { ...(j.flags ?? {}), "pharmacy.i18n_fr": true, "pharmacy.i18n_es": true } } });
    });
    // reduced motion: entrance animations (opacity) otherwise make axe report colour contrast as "needs review"; motion itself is not under test here
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: m.width, height: m.width < 600 ? 800 : 900 });
    await page.addInitScript(([th]) => { try { localStorage.setItem("kx-theme", th!); } catch { /* ignore */ } }, [m.theme]);
    // sign-in screen first (signed out)
    await page.addInitScript(([l]) => { try { localStorage.setItem("kiorly.lang", l!); } catch { /* ignore */ } }, [m.lang]);
    await page.goto("/login");
    await expect(page.locator("html")).toHaveAttribute("dir", m.lang === "ar" ? "rtl" : "ltr");
    await showPasswordForm(page);
    reports.push(await measure(page, "/login"));
    // sign in here (not through helpers.login, which pins the language on every navigation)
    await page.getByTestId("signin-email").fill(demo.owner);
    await page.getByTestId("signin-password").fill(DEMO_PASSWORD);
    await page.getByTestId("signin-submit").click();
    await expect(page.getByRole("navigation")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", m.lang);
    for (const path of SCREENS) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      reports.push(await measure(page, path));
    }
    if (process.env.A11Y_OUT) writeFileSync(process.env.A11Y_OUT, JSON.stringify(all, null, 1));
    if (process.env.A11Y_ENFORCE === "1") {
      // zero tolerance: any axe finding, page-level horizontal scroll, missing or weak focus indicator, covered focus, keyboard trap or text lost under WCAG 1.4.12 spacing
      const bad = reports.flatMap((r) => [
        ...r.axe.map((a) => `axe ${a.rule} (${a.nodes}) ${a.target}`),
        ...(r.overflowX ? ["horizontal scroll (1.4.10 reflow)"] : []),
        ...r.focus.noIndicator.map((x) => `no focus indicator: ${x}`),
        ...(r.focus.trapped ? ["keyboard trap"] : []),
        ...r.obscured.map((x) => `focus obscured (2.4.11): ${x}`),
        ...r.weakFocus.map((x) => `focus indicator under 3:1 (1.4.11): ${x}`),
        ...r.textSpacing.map((x) => `text lost under 1.4.12 spacing: ${x}`),
      ].map((x) => `${key} ${r.screen}: ${x}`));
      expect(bad).toEqual([]);
    }
  });
}
