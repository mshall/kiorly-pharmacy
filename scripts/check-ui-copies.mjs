// "No duplicate of a shared UI file" gate (W283, design directive 25 Dec 2026, Clinic register EXP-027/028/029/032/034).
// Runs the pinned @kiorly/ui-components consumer-check. scripts/ui-copies.allow lists the copies Pharmacy still keeps while their family is migrated
// (docs/MIGRATION.md of the package, order: tokens, logo, digits, deploy banner, page title, card kit, sign-in). The list may only shrink: a migration PR deletes the
// copy and its line in the same change, and a line whose file no longer exists fails this check so a stale entry cannot hide a copy that returns.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const allow = readFileSync(join(root, "scripts/ui-copies.allow"), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
const stale = allow.filter((f) => !existsSync(join(root, f)));
if (stale.length) { console.error(`ui-copies.allow lists files that no longer exist (delete the lines): ${stale.join(", ")}`); process.exit(1); }
const check = join(root, "node_modules/@kiorly/ui-components/scripts/consumer-check.mjs");
if (!existsSync(check)) { console.error("@kiorly/ui-components is not installed (run npm ci)"); process.exit(1); }
try {
  execFileSync("node", [check, root, ...allow.flatMap((f) => ["--allow", f])], { stdio: "inherit" });
} catch { process.exit(1); }
console.log(`ui-copies: no new duplicate; ${allow.length} temporary allowance(s) left`);
