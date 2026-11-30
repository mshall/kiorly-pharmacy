import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

/**
 * Retention floor (founder default 29 Nov 2026: 10 years, no hard delete inside it). The pharmacy keeps every prescription, its lines, its lifecycle events and its signature columns:
 * no application code deletes them. This guard fails the build if a delete is introduced; a retention job would need its own reviewed policy (10 year floor) and an explicit exemption here.
 */
const ROOT = join(process.cwd(), "src");
const FORBIDDEN = /\b(?:prescription|prescriptionLine|erxLifecycleEvent|kiorexRxToken|inboundEvent)\s*\.\s*(?:delete|deleteMany)\s*\(|DELETE\s+FROM\s+"?(?:Prescription|PrescriptionLine|ErxLifecycleEvent)"?/i;
function files(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) { if (n !== "generated" && n !== "node_modules") files(p, out); }
    else if (/\.ts$/.test(n) && !/\.(node\.)?test\.ts$/.test(n)) out.push(p);
  }
  return out;
}
describe("eRx retention floor (no hard delete of prescriptions)", () => {
  it("no source file deletes prescriptions, lines, lifecycle events or Kiorex tokens", () => {
    const hits = files(ROOT).filter((f) => FORBIDDEN.test(readFileSync(f, "utf8")));
    assert.deepEqual(hits.map((h) => h.replace(ROOT, "src")), []);
  });
  it("the guard itself catches a violation", () => {
    assert.equal(FORBIDDEN.test("await tx.prescription.deleteMany({ where: {} })"), true);
    assert.equal(FORBIDDEN.test("await prisma.prescriptionLine.delete({ where: { id } })"), true);
    assert.equal(FORBIDDEN.test("await tx.prescription.update({ where: { id } })"), false);
  });
});
