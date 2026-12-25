import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parkedPosSales, type PosOp } from "./pos-offline-core";
import { signOutDecision, summarizeUnsentPosSales, type UnsentOp } from "./pos-signout-guard";

/** G01 S06 R015 (W442): the till always tells the cashier which sales have not reached the server. Pure, synthetic, no DOM. */
const op = (key: string, total: string, status: string, extra: Partial<UnsentOp> = {}): UnsentOp => ({ status, idempotencyKey: key, body: { total, label: `sale ${key}`, branchId: "b1" }, ...extra });

describe("R015 W442: unsynced sales are never hidden", () => {
  it("sales that are merely waiting (pending) block sign-out behind a confirmation, with the right count and amount", () => {
    const s = summarizeUnsentPosSales([op("a", "12.50", "pending"), op("b", "7.50", "pending")]);
    assert.equal(s.count, 2); assert.equal(s.total, "20.00"); assert.equal(s.pending, 2);
    const d = signOutDecision(s);
    assert.equal(d.kind, "confirm");
  });
  it("an empty queue is the only case that lets sign-out proceed without a confirmation", () => {
    assert.equal(signOutDecision(summarizeUnsentPosSales([])).kind, "proceed");
    for (const st of ["pending", "failed", "conflict"]) assert.equal(signOutDecision(summarizeUnsentPosSales([op("x", "1.00", st)])).kind, "confirm", st);
  });
  it("only parked (refused or conflicting) sales are listed as needing a decision; waiting sales are counted but not listed as problems; each shows total, reason and whether a manager decided", () => {
    const ops = [
      { id: "1", status: "pending", body: { label: "w", total: "1.00", clientCreatedAt: "2026-12-25T10:00:00Z" } },
      { id: "2", status: "conflict", body: { label: "c", total: "2.00", clientCreatedAt: "2026-12-25T10:01:00Z" }, serverState: { reason: "INSUFFICIENT_STOCK: lot blocked", conflictId: "c-2" } },
      { id: "3", status: "failed", body: { label: "f", total: "3.00", clientCreatedAt: "2026-12-25T10:02:00Z" }, error: "VALIDATION" },
      { id: "4", status: "conflict", body: { label: "d", total: "4.00", clientCreatedAt: "2026-12-25T10:03:00Z" }, serverState: { reason: "DISCARDED: a manager discarded this sale", resolved: true } },
    ] as unknown as PosOp[];
    const p = parkedPosSales(ops);
    assert.deepEqual(p.map((x) => [x.id, x.status, x.total, x.reason, x.final]), [["2", "conflict", "2.00", "INSUFFICIENT_STOCK: lot blocked", false], ["3", "failed", "3.00", "VALIDATION", false], ["4", "conflict", "4.00", "DISCARDED: a manager discarded this sale", true]]);
    assert.equal(p[0]!.conflictId, "c-2");
  });
  it("a parked sale with no reason from the server still shows a reason (never blank)", () => {
    const p = parkedPosSales([{ id: "9", status: "conflict", body: { label: "z", total: "1.00", clientCreatedAt: "x" } }] as unknown as PosOp[]);
    assert.equal(p.length, 1); assert.ok(p[0]!.reason.length > 0);
  });
});
