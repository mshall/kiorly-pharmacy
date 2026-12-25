import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createMemoryStorage, createTestVault } from "@kiorly/offline/testing";
import { buildPosQueueExport, formatMinor, signOutDecision, summarizeUnsentPosSales, type UnsentOp } from "./pos-signout-guard";
import { createPosOfflineQueue, enqueuePosSale, type PosSale } from "./pos-offline-core";

/** W424: signing out with unsent POS sales is confirmed first and never wipes the queue. Synthetic fixtures only. */
const op = (key: string, total: string, status = "pending", extra: Partial<UnsentOp> = {}): UnsentOp => ({ status, idempotencyKey: key, body: { total, label: "x", branchId: "b1" }, ...extra });

describe("W424 sign-out guard: summary", () => {
  it("counts every queued sale in any state and sums the totals exactly", () => {
    const s = summarizeUnsentPosSales([op("k1", "20.10"), op("k2", "0.20", "failed", { error: "VALIDATION" }), op("k3", "5.00", "conflict")], [{ idempotencyKey: "l1", total: "1.05" }]);
    assert.equal(s.count, 4); assert.equal(s.total, "26.35"); assert.equal(s.totalMinor, 2635);
    assert.deepEqual([s.pending, s.failed, s.conflict, s.legacy], [1, 1, 1, 1]);
  });
  it("floating point does not leak: 0.1 + 0.2 style sums are exact in minor units", () => {
    assert.equal(summarizeUnsentPosSales([op("a", "0.10"), op("b", "0.20")]).total, "0.30");
    assert.equal(summarizeUnsentPosSales([op("a", "1.15"), op("b", "0.29")]).total, "1.44", "values that are just below their cent in binary floating point");
    assert.equal(formatMinor(5), "0.05"); assert.equal(formatMinor(100000), "1000.00");
  });
  it("a total that cannot be read is flagged, never silently hidden", () => {
    const s = summarizeUnsentPosSales([op("a", "oops"), op("b", "3.00")]);
    assert.equal(s.count, 2); assert.equal(s.unreadableTotals, 1); assert.equal(s.total, "3.00");
  });
  it("empty queue: nothing to confirm", () => { assert.deepEqual(signOutDecision(summarizeUnsentPosSales([])), { kind: "proceed" }); });
  it("any unsent sale (even only a refused or legacy one) blocks behind a confirmation", () => {
    assert.equal(signOutDecision(summarizeUnsentPosSales([op("a", "1.00", "failed")])).kind, "confirm");
    assert.equal(signOutDecision(summarizeUnsentPosSales([], [{ idempotencyKey: "l", total: "1.00" }])).kind, "confirm");
  });
});

describe("W424 sign-out guard: export", () => {
  it("exports every unsent sale with its status and reason, keeps the sale body, and contains no credentials", () => {
    const e = buildPosQueueExport([op("k1", "20.00"), op("k2", "9.00", "failed", { error: "VALIDATION" })], [{ idempotencyKey: "l1", total: "1.00" }], new Date("2026-12-26T10:00:00Z"));
    const d = JSON.parse(e.json);
    assert.equal(e.filename, "kiorly-pos-unsent-2026-12-26.json"); assert.equal(e.mime, "application/json");
    assert.equal(d.count, 3); assert.equal(d.total, "30.00"); assert.deepEqual(d.sales.map((x: { idempotencyKey: string }) => x.idempotencyKey), ["k1", "k2", "l1"]);
    assert.equal(d.sales[1].reason, "VALIDATION"); assert.equal(d.sales[0].sale.total, "20.00");
    assert.doesNotMatch(e.json, /password|token|secret/i);
  });
  it("exporting removes nothing: the durable queue is untouched", async () => {
    const q = createPosOfflineQueue({ storage: createMemoryStorage(), vault: createTestVault() });
    const sale: PosSale = { idempotencyKey: "k-exp-0001", clientCreatedAt: "2026-12-26T10:00:00.000Z", lines: [{ drugId: "d1", quantity: 1 }], payments: [{ method: "CASH", amount: "5.00" }], total: "5.00", label: "x", branchId: "b1" };
    await enqueuePosSale(q, "u1", sale, new Set(["d1"]));
    buildPosQueueExport(q.getQueue(), [], new Date());
    assert.equal(q.getQueue().length, 1);
  });
});

describe("W424 sign-out guard: the queue is never wiped on sign-out", () => {
  const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  it("neither the auth provider, the layout nor the guard calls a queue purge, clearOwner or includeUnsent", () => {
    for (const f of ["../lib/auth.tsx", "../components/Layout.tsx", "../components/SignOutGuard.tsx", "./pos-signout-guard.ts"]) assert.doesNotMatch(src(f), /clearOwner|includeUnsent|purgeAtSignOut|unloadForTests|resetForTests/, f);
  });
  it("the Layout sign-out button goes through the guard, not straight to logout", () => {
    const l = src("../components/Layout.tsx");
    assert.match(l, /useGuardedSignOut/); assert.doesNotMatch(l, /onClick=\{logout\}/);
  });
});
