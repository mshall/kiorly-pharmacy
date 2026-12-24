// Fails the build when the KFB guide articles did not make it into dist (an empty import.meta.glob is silent, so the Help page would just be empty).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const articles = path.resolve(here, "../../../Docs/guides/pharmacy/articles/en");
const assets = path.resolve(here, "../dist/assets");
if (!existsSync(articles)) { console.error(`[guides] articles folder missing: ${articles}`); process.exit(1); }
const ids = readdirSync(articles).filter((f) => f.endsWith(".md")).map((f) => f.replace(/\.md$/, ""));
if (!ids.length) { console.error("[guides] no guide articles found"); process.exit(1); }
const js = readdirSync(assets).filter((f) => f.endsWith(".js")).map((f) => readFileSync(path.join(assets, f), "utf8")).join("\n");
const missing = ids.filter((id) => !js.includes(`guideId: ${id}`));
if (missing.length) { console.error(`[guides] not bundled into dist: ${missing.join(", ")}`); process.exit(1); }
console.log(`[guides] ${ids.length} guide(s) bundled into dist (x4 locales)`);
