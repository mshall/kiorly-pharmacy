import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** The ledger tables are shared across pharmacies by design (WP5), so only the entitlement service may touch them. */
const MODELS = /\.(dispensingEntitlement|dispensingEntitlementLine|entitlementReservation|entitlementJournal)\b/;
const root = join(__dirname, "..", "..", "..");
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === "generated" ? [] : walk(p)) : /\.ts$/.test(n) ? [p] : []; });

test("no module outside dispensing/entitlement reads or writes the shared ledger tables", () => {
  const offenders = walk(root).filter((f) => {
    const rel = relative(root, f).split(sep).join("/");
    if (rel.startsWith("modules/dispensing/entitlement/") || rel.endsWith(".test.ts")) return false;
    return MODELS.test(readFileSync(f, "utf8"));
  }).map((f) => relative(root, f));
  assert.deepEqual(offenders, []);
});

test("the ledger service attributes reservations and journal rows to the acting tenant", () => {
  const src = readFileSync(join(__dirname, "prisma-entitlement-ledger.ts"), "utf8");
  assert.match(src, /entitlementReservation\.create\(\{ data: \{[^\n]*tenantId: this\.tenantOf/);
  assert.match(src, /entitlementJournal\.create\(\{ data: \{[^\n]*tenantId: this\.tenantOf/);
});
