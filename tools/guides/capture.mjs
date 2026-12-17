// Local capture for the visual guides: drives the Pharmacy web app against a private synthetic stack with Playwright.
// Usage: KFB_DEMO_PASSWORD=<the local demo password from DEMO_DATA.md> node tools/guides/capture.mjs <webBase> <apiBase> <playwright-module-path>
// Needs the seeded demo tenant (apps/api `npm run seed` and `seed:demo`). Synthetic data only; the password is never stored in this repo's tools.
import { writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
const [WEB, API, PW] = process.argv.slice(2); const PASS = process.env.KFB_DEMO_PASSWORD; if (!PASS) throw new Error("KFB_DEMO_PASSWORD is required");
const { chromium } = await import(PW);
const OUT = resolve(import.meta.dirname, "../../Docs/guides/pharmacy/capture"); mkdirSync(OUT, { recursive: true });
const SHOTS = [
  { id: "p-pos-en", task: "p-pos-sale", who: "cashier", lang: "en", path: "/pos" },
  { id: "p-pos-ar", task: "p-pos-sale", who: "cashier", lang: "ar", path: "/pos" },
  { id: "p-rx-en", task: "p-rx-intake", who: "pharmacist", lang: "en", path: "/rx" },
  { id: "p-rx-ar", task: "p-rx-intake", who: "pharmacist", lang: "ar", path: "/rx" },
  { id: "p-shift-close-en", task: "p-shift-close", who: "cashier", lang: "en", path: "/pos", clickText: /^(Close shift|Close the shift)$/i },
  { id: "p-shift-close-ar", task: "p-shift-close", who: "cashier", lang: "ar", path: "/pos", clickText: /^إغلاق الوردية$/ },
];
const browser = await chromium.launch(); const report = [];
for (const s of SHOTS) {
  const r = await fetch(`${API}/api/v1/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `${s.who}@demo.kiorly.local`, password: PASS }) });
  const j = await r.json(); const tok = j.accessToken ?? j.token ?? j.access_token;
  if (!tok) { report.push({ ...s, result: "BLOCKED_LOGIN_FAILED", detail: `status ${r.status}` }); continue; }
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: s.lang });
  await ctx.addInitScript(([t, l]) => { try { localStorage.setItem("kiorly.token", t); localStorage.setItem("kiorly.lang", l); } catch {} }, [tok, s.lang]);
  const page = await ctx.newPage(); const errs = []; page.on("pageerror", (e) => errs.push(String(e).slice(0, 120)));
  await page.goto(`${WEB}${s.path}`); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1200);
  let clicked = null;
  if (s.clickText) { const b = page.getByRole("button", { name: s.clickText }).first(); if (await b.count()) { await b.click(); clicked = true; await page.waitForTimeout(800); } else clicked = false; }
  await page.screenshot({ path: join(OUT, `${s.id}.png`) });
  const marks = await page.evaluate(() => [...document.querySelectorAll("main button, main a[href], [role=dialog] button")].filter((e) => e.offsetParent && e.getBoundingClientRect().width > 0).slice(0, 8).map((e, i) => { const r = e.getBoundingClientRect(); return { n: i + 1, label: (e.textContent || "").trim().slice(0, 40), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }));
  await page.evaluate((m) => { for (const c of m) { const d = document.createElement("div"); d.textContent = c.n; Object.assign(d.style, { position: "fixed", left: `${c.x - 8}px`, top: `${c.y - 8}px`, width: "20px", height: "20px", borderRadius: "50%", background: "#d6336c", color: "#fff", font: "bold 12px sans-serif", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 99999 }); document.body.append(d); } }, marks);
  await page.screenshot({ path: join(OUT, `${s.id}.annotated.png`) });
  report.push({ ...s, file: `${s.id}.png`, annotated: `${s.id}.annotated.png`, viewport: "1360x900", url: page.url().replace(WEB, ""), requestedButtonFound: clicked, callouts: marks, pageErrors: errs, result: s.clickText && !clicked ? "CAPTURED_BUTTON_NOT_FOUND" : errs.length ? "CAPTURED_WITH_PAGE_ERRORS" : "CAPTURED" });
  await ctx.close();
}
await browser.close();
writeFileSync(join(OUT, "captures.json"), JSON.stringify(report, null, 1));
console.log(report.map((r) => `${r.id} ${r.result} ${r.url ?? ""} callouts=${r.callouts?.length ?? 0}`).join("\n"));
