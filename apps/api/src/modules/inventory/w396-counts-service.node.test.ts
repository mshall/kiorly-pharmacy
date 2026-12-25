import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CountsService } from "./counts.service";
import { DomainError } from "../../common/errors";
import type { AuthUser } from "../../auth/auth-user";

/** KUXF-05b POLICY-02 at the service boundary, with an in-memory fake store. Synthetic ids only. */
type Line = { stockCountId: string; lotId: string; qtyExpected: number; qtyCounted: number | null; id: string };
function fixture(lines: Array<[string, number | null]>, status = "OPEN") {
  const rows: Line[] = lines.map(([lotId, qtyCounted], i) => ({ id: `l${i}`, stockCountId: "c1", lotId, qtyExpected: 10, qtyCounted }));
  const audit: Array<{ action: string; meta?: unknown }> = [];
  let writesBeforeFail = 0;
  const tx = {
    stockCountLine: {
      findMany: async ({ where }: { where: { lotId: { in: string[] } } }) => rows.filter((r) => where.lotId.in.includes(r.lotId)).map((r) => ({ lotId: r.lotId, qtyCounted: r.qtyCounted })),
      updateMany: async ({ where, data }: { where: { lotId: string; qtyCounted: number | null }; data: { qtyCounted: number } }) => {
        const r = rows.find((x) => x.lotId === where.lotId && x.qtyCounted === where.qtyCounted);
        if (!r) return { count: 0 };
        r.qtyCounted = data.qtyCounted; writesBeforeFail++; return { count: 1 };
      },
    },
  };
  const prisma = {
    stockCount: { findFirst: async () => ({ id: "c1", orgId: "o1", status, type: "FULL", lines: rows }) },
    stockLot: { findMany: async () => [] },
    auditLog: { create: async ({ data }: { data: { action: string; meta?: unknown } }) => { audit.push(data); } },
    $transaction: async <T>(fn: (t: typeof tx) => Promise<T>): Promise<T> => {
      const snapshot = rows.map((r) => ({ ...r }));
      try { return await fn(tx); } catch (e) { rows.splice(0, rows.length, ...snapshot); throw e; }
    },
  };
  const svc = new CountsService(prisma as never, {} as never);
  const user = { orgId: "o1", userId: "u1", role: "PHARMACIST" } as unknown as AuthUser;
  return { svc, user, rows, audit, writes: () => writesBeforeFail };
}

describe("W396 CountsService.record is compare-and-set", () => {
  it("a stale writer gets 409 STOCK_COUNT_CONFLICT with the current value and the counted value is NOT overwritten", async () => {
    const f = fixture([["a", 9]]);
    await assert.rejects(() => f.svc.record(f.user, "c1", [{ lotId: "a", qtyCounted: 7, baseQtyCounted: 5 }]), (e: unknown) => {
      assert.ok(e instanceof DomainError); assert.equal(e.getStatus(), 409); assert.equal(e.code, "STOCK_COUNT_CONFLICT");
      assert.deepEqual((e.details as { conflicts: unknown[] }).conflicts, [{ lotId: "a", base: 5, current: 9, mine: 7 }]); return true;
    });
    assert.equal(f.rows[0]!.qtyCounted, 9);
    assert.deepEqual(f.audit.map((a) => a.action), ["count.line_conflict"]);
  });
  it("a request is all-or-nothing: one stale line leaves the fresh lines of the same request unwritten", async () => {
    const f = fixture([["a", null], ["b", 4]]);
    await assert.rejects(() => f.svc.record(f.user, "c1", [{ lotId: "a", qtyCounted: 3, baseQtyCounted: null }, { lotId: "b", qtyCounted: 8, baseQtyCounted: 1 }]));
    assert.deepEqual(f.rows.map((r) => r.qtyCounted), [null, 4]); assert.equal(f.writes(), 0);
  });
  it("legacy writer without a base can count an uncounted lot but cannot overwrite a counted one", async () => {
    const f = fixture([["a", null], ["b", 4]]);
    await f.svc.record(f.user, "c1", [{ lotId: "a", qtyCounted: 3 }]);
    assert.equal(f.rows[0]!.qtyCounted, 3);
    await assert.rejects(() => f.svc.record(f.user, "c1", [{ lotId: "b", qtyCounted: 9 }]), (e: unknown) => e instanceof DomainError && e.code === "STOCK_COUNT_CONFLICT");
    assert.equal(f.rows[1]!.qtyCounted, 4);
  });
  it("replaying an applied write (lost response) succeeds without a second write", async () => {
    const f = fixture([["a", null]]);
    await f.svc.record(f.user, "c1", [{ lotId: "a", qtyCounted: 6, baseQtyCounted: null }]);
    await f.svc.record(f.user, "c1", [{ lotId: "a", qtyCounted: 6, baseQtyCounted: null }]);
    assert.equal(f.rows[0]!.qtyCounted, 6); assert.equal(f.writes(), 1);
  });
  it("a count that is no longer open refuses the write", async () => {
    const f = fixture([["a", null]], "PENDING_APPROVAL");
    await assert.rejects(() => f.svc.record(f.user, "c1", [{ lotId: "a", qtyCounted: 1, baseQtyCounted: null }]), (e: unknown) => e instanceof DomainError && e.code === "COUNT_NOT_OPEN");
  });
  it("a lot outside the count is refused, nothing created", async () => {
    const f = fixture([["a", null]]);
    await assert.rejects(() => f.svc.record(f.user, "c1", [{ lotId: "zz", qtyCounted: 1, baseQtyCounted: null }]), (e: unknown) => e instanceof DomainError && e.code === "LOT_NOT_IN_COUNT");
  });
});
