// Lighthouse budget for the Pharmacy web (UX pass, 3 Dec 2026). Usage: build, start `vite preview` (and the API for /login), then
//   CHROME_PATH=<chrome> node scripts/lighthouse-budget.mjs http://127.0.0.1:4197
// Runs Lighthouse 12.6.1 (npx) per page in mobile and desktop mode and fails when a metric is over budget (lighthouse-budget.json).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = (process.argv[2] ?? "http://127.0.0.1:4197").replace(/\/+$/, "");
const budget = JSON.parse(readFileSync(new URL("../lighthouse-budget.json", import.meta.url), "utf8"));
const dir = mkdtempSync(join(tmpdir(), "kx-lh-"));
let failed = 0;
for (const page of budget.pages) for (const mode of ["mobile", "desktop"]) {
  const out = join(dir, `${mode}-${page.replace(/\W+/g, "_").slice(0, 40)}.json`);
  execFileSync("npx", ["--yes", "lighthouse@12.6.1", `${base}${page}`, ...(mode === "desktop" ? ["--preset=desktop"] : []), "--quiet", "--chrome-flags=--headless=new --no-sandbox", "--only-categories=performance,accessibility", "--output=json", `--output-path=${out}`], { stdio: "ignore" });
  const r = JSON.parse(readFileSync(out, "utf8")); const a = r.audits; const b = budget[mode];
  const items = a["resource-summary"]?.details?.items ?? [];
  const kib = (type) => Math.round((items.find((i) => i.resourceType === type)?.transferSize ?? 0) / 1024);
  const got = { performance: Math.round(r.categories.performance.score * 100), accessibility: Math.round(r.categories.accessibility.score * 100), lcpMs: Math.round(a["largest-contentful-paint"].numericValue), cls: +a["cumulative-layout-shift"].numericValue.toFixed(3), tbtMs: Math.round(a["total-blocking-time"].numericValue), scriptKiB: kib("script"), totalKiB: kib("total") };
  const over = Object.entries(b).filter(([k, v]) => (k === "performance" || k === "accessibility" ? got[k] < v : got[k] > v)).map(([k, v]) => `${k} ${got[k]} (budget ${v})`);
  console.log(`${over.length ? "FAIL" : "ok  "} ${mode.padEnd(7)} ${page.slice(0, 28).padEnd(28)} ${JSON.stringify(got)}${over.length ? `  over: ${over.join(", ")}` : ""}`);
  failed += over.length ? 1 : 0;
}
process.exit(failed ? 1 : 0);
