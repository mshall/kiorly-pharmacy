// WP5 (e-Prescription and Digital Trust, spec 21): the durable dispensing entitlement ledger on real Postgres.
// Scenarios 9, 10, 37, 38 plus idempotency, reservation expiry, revocation and the database's own CHECKs.
// N parallel callers for the same remaining quantity: exactly one wins; N parallel callers for k units: exactly k win; the totals never exceed authorised.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { bootApp, type TestApp } from "./helpers";
import { PrismaEntitlementLedger } from "../src/modules/dispensing/entitlement/prisma-entitlement-ledger";
import type { RegisterRequest } from "../src/modules/dispensing/entitlement/entitlement-ledger.port";

describe("WP5 entitlement ledger (real database)", () => {
  let t: TestApp;
  let now = new Date("2026-12-12T10:00:00Z");
  let ledger: PrismaEntitlementLedger;
  before(async () => { t = await bootApp(); ledger = new PrismaEntitlementLedger(t.prisma, () => now); });
  after(async () => { await t.close(); });
  const key = (p: string) => `${p}-${randomUUID()}`;
  const reg = async (over: Partial<RegisterRequest> = {}) => {
    const entitlementRef = over.entitlementRef ?? `rx-${randomUUID()}`;
    const r = await ledger.register({ entitlementRef, idempotencyKey: key("reg"), issuerRef: "clinic-1", country: "EG", validFrom: "2026-12-01T00:00:00Z", validUntil: "2027-01-31T00:00:00Z", refillsAuthorised: 0, refillIntervalDays: null, lines: [{ lineNo: 1, fillSize: 10, authorisedQty: 10 }], ...over });
    assert.equal(r.outcome, "REGISTERED", JSON.stringify(r));
    return entitlementRef;
  };
  const reserve = (ref: string, quantity: number, pharmacyRef: string, extra: { idempotencyKey?: string; ttlSeconds?: number; lineNo?: number } = {}) =>
    ledger.reserve({ entitlementRef: ref, idempotencyKey: extra.idempotencyKey ?? key("res"), pharmacyRef, ttlSeconds: extra.ttlSeconds ?? 900, lines: [{ lineNo: extra.lineNo ?? 1, quantity }] });
  const balance = async (ref: string) => { const g = await ledger.get(ref); assert.equal(g.outcome, "FOUND"); return (g as Extract<typeof g, { outcome: "FOUND" }>).state; };

  it("registration is idempotent; a different payload for the same prescription is refused", async () => {
    const ref = await reg();
    const again = await ledger.register({ entitlementRef: ref, idempotencyKey: key("reg"), issuerRef: "clinic-1", country: "EG", validFrom: "2026-12-01T00:00:00Z", validUntil: "2027-01-31T00:00:00Z", refillsAuthorised: 0, refillIntervalDays: null, lines: [{ lineNo: 1, fillSize: 10, authorisedQty: 10 }] });
    assert.equal(again.outcome === "REGISTERED" && again.replayed, true);
    const other = await ledger.register({ entitlementRef: ref, idempotencyKey: key("reg"), issuerRef: "clinic-1", country: "EG", validFrom: "2026-12-01T00:00:00Z", validUntil: "2027-01-31T00:00:00Z", refillsAuthorised: 0, refillIntervalDays: null, lines: [{ lineNo: 1, fillSize: 20, authorisedQty: 20 }] });
    assert.deepEqual(other, { outcome: "REJECTED", replayed: false, code: "ENTITLEMENT_EXISTS_DIFFERENT" });
    assert.equal(await t.prisma.dispensingEntitlement.count({ where: { ref } }), 1);
  });

  it("scenario 10: 12 pharmacies reserve the last 10 units at once: exactly one wins, nothing is over-reserved", async () => {
    const ref = await reg();
    const res = await Promise.all(Array.from({ length: 12 }, (_, i) => reserve(ref, 10, `pharmacy-${i}`)));
    assert.equal(res.filter((r) => r.outcome === "RESERVED").length, 1, res.map((r) => (r.outcome === "REJECTED" ? r.code : r.outcome)).join(" "));
    assert.equal(res.filter((r) => r.outcome === "REJECTED" && r.code === "EXCEEDS_REMAINING").length, 11);
    const s = await balance(ref); assert.deepEqual(s.totals, { authorisedQty: 10, dispensedQty: 0, reservedQty: 10, remainingQty: 0 });
  });

  it("20 parallel one-unit reservations against 10 units: exactly 10 win", async () => {
    const ref = await reg();
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) => reserve(ref, 1, `pharmacy-${i % 4}`)));
    assert.equal(res.filter((r) => r.outcome === "RESERVED").length, 10);
    assert.equal((await balance(ref)).totals.reservedQty, 10);
  });

  it("scenario 10 through to commit: two pharmacies race for the last quantity, the winner dispenses, the loser can never", async () => {
    const ref = await reg();
    const [a, b] = await Promise.all([reserve(ref, 10, "ph-A"), reserve(ref, 10, "ph-B")]);
    const winner = a.outcome === "RESERVED" ? a : b; assert.ok(winner.outcome === "RESERVED");
    const c = await ledger.commit({ reservationId: winner.reservationId, idempotencyKey: key("com"), dispensingRef: "d1", lines: [{ lineNo: 1, quantity: 10 }] });
    assert.equal(c.outcome, "COMMITTED");
    const late = await reserve(ref, 1, "ph-B"); assert.deepEqual(late.outcome === "REJECTED" && late.code, "EXCEEDS_REMAINING");
    assert.equal((await balance(ref)).status, "EXHAUSTED");
  });

  it("scenarios 8 and 9: partial dispensing at one pharmacy, the remainder at another", async () => {
    const ref = await reg();
    const a = await reserve(ref, 10, "ph-A"); assert.ok(a.outcome === "RESERVED");
    const c = await ledger.commit({ reservationId: a.reservationId, idempotencyKey: key("com"), dispensingRef: "dA", lines: [{ lineNo: 1, quantity: 4 }] });
    assert.ok(c.outcome === "COMMITTED"); assert.deepEqual(c.state.totals, { authorisedQty: 10, dispensedQty: 4, reservedQty: 0, remainingQty: 6 });
    const b = await reserve(ref, 6, "ph-B"); assert.ok(b.outcome === "RESERVED");
    const tooMuch = await reserve(ref, 1, "ph-C"); assert.equal(tooMuch.outcome === "REJECTED" && tooMuch.code, "EXCEEDS_REMAINING");
    const cb = await ledger.commit({ reservationId: b.reservationId, idempotencyKey: key("com"), dispensingRef: "dB", lines: [{ lineNo: 1, quantity: 6 }] });
    assert.ok(cb.outcome === "COMMITTED"); assert.equal(cb.state.status, "EXHAUSTED");
  });

  it("idempotency: one key sent 8 times in parallel reserves once; the same key with another quantity is refused", async () => {
    const ref = await reg();
    const k = key("res");
    const res = await Promise.all(Array.from({ length: 8 }, () => reserve(ref, 3, "ph-A", { idempotencyKey: k })));
    assert.ok(res.every((r) => r.outcome === "RESERVED"));
    assert.equal(new Set(res.map((r) => r.outcome === "RESERVED" && r.reservationId)).size, 1);
    assert.equal(res.filter((r) => r.outcome === "RESERVED" && !r.replayed).length, 1);
    assert.equal((await balance(ref)).totals.reservedQty, 3);
    const reused = await reserve(ref, 4, "ph-A", { idempotencyKey: k }); assert.equal(reused.outcome === "REJECTED" && reused.code, "IDEMPOTENCY_KEY_REUSED");
    assert.equal(await t.prisma.entitlementReservation.count({ where: { entitlement: { ref } } }), 1);
  });

  it("scenario 37: the commit is durable even when the caller never sees the answer; the retry replays it and nothing is counted twice", async () => {
    const ref = await reg();
    const a = await reserve(ref, 10, "ph-A"); assert.ok(a.outcome === "RESERVED");
    const k = key("com");
    const tries = await Promise.all(Array.from({ length: 6 }, () => ledger.commit({ reservationId: a.reservationId, idempotencyKey: k, dispensingRef: "d1", lines: [{ lineNo: 1, quantity: 10 }] })));
    assert.ok(tries.every((r) => r.outcome === "COMMITTED"));
    assert.equal(tries.filter((r) => r.outcome === "COMMITTED" && !r.replayed).length, 1);
    assert.equal((await balance(ref)).totals.dispensedQty, 10);
    // a different key on the settled reservation is refused, not applied
    const other = await ledger.commit({ reservationId: a.reservationId, idempotencyKey: key("com"), dispensingRef: "d1", lines: [{ lineNo: 1, quantity: 10 }] });
    assert.equal(other.outcome === "REJECTED" && other.code, "RESERVATION_NOT_OPEN");
  });

  it("scenario 38: a correction after fulfilment is appended, both entries stay, and the journal cannot be edited", async () => {
    const ref = await reg();
    const a = await reserve(ref, 10, "ph-A"); assert.ok(a.outcome === "RESERVED");
    await ledger.commit({ reservationId: a.reservationId, idempotencyKey: key("com"), dispensingRef: "d1", lines: [{ lineNo: 1, quantity: 10 }] });
    const fix = await ledger.correct({ entitlementRef: ref, idempotencyKey: key("cor"), dispensingRef: "d1", lineNo: 1, deltaDispensedQty: -2, reasonCode: "DISPENSING_ERROR", approvedByRef: "pharmacist-1" });
    assert.ok(fix.outcome === "CORRECTED"); assert.equal(fix.state.totals.remainingQty, 2);
    const noApprover = await ledger.correct({ entitlementRef: ref, idempotencyKey: key("cor"), dispensingRef: "d1", lineNo: 1, deltaDispensedQty: -1, reasonCode: "OTHER", approvedByRef: " " });
    assert.equal(noApprover.outcome === "REJECTED" && noApprover.code, "CORRECTION_INVALID");
    const j = await t.prisma.entitlementJournal.findMany({ where: { entitlement: { ref } }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(j.filter((x) => x.outcome !== "REJECTED").map((x) => x.kind), ["REGISTER", "RESERVE", "COMMIT", "CORRECT"]);
    await assert.rejects(t.prisma.$executeRaw`UPDATE "EntitlementJournal" SET outcome = 'X' WHERE "entitlementId" = ${j[0]!.entitlementId}`, /append-only/);
    await assert.rejects(t.prisma.$executeRaw`DELETE FROM "EntitlementJournal" WHERE "entitlementId" = ${j[0]!.entitlementId}`, /append-only/);
  });

  it("reservations expire: the quantity returns, a late commit is refused, a rival can reserve", async () => {
    const ref = await reg();
    const a = await reserve(ref, 10, "ph-A", { ttlSeconds: 60 }); assert.ok(a.outcome === "RESERVED");
    assert.equal((await reserve(ref, 1, "ph-B")).outcome, "REJECTED");
    const saved = now; now = new Date(now.getTime() + 61_000);
    try {
      const late = await ledger.commit({ reservationId: a.reservationId, idempotencyKey: key("com"), dispensingRef: "d1", lines: [{ lineNo: 1, quantity: 10 }] });
      assert.equal(late.outcome === "REJECTED" && late.code, "RESERVATION_EXPIRED");
      assert.equal((await t.prisma.entitlementReservation.findUniqueOrThrow({ where: { id: a.reservationId } })).status, "EXPIRED");
      assert.equal((await reserve(ref, 10, "ph-B")).outcome, "RESERVED");
    } finally { now = saved; }
  });

  it("the expiry sweep returns every due reservation exactly once", async () => {
    const ref = await reg({ lines: [{ lineNo: 1, fillSize: 9, authorisedQty: 9 }] });
    for (let i = 0; i < 3; i++) await reserve(ref, 3, `ph-${i}`, { ttlSeconds: 60 });
    const saved = now; now = new Date(now.getTime() + 120_000);
    try {
      const a = await ledger.expireDue(now); assert.ok(a.expired >= 3);
      const b = await ledger.expireDue(now); assert.equal(b.expired, 0);
      assert.deepEqual((await balance(ref)).totals, { authorisedQty: 9, dispensedQty: 0, reservedQty: 0, remainingQty: 9 });
      assert.equal(await t.prisma.entitlementJournal.count({ where: { entitlement: { ref }, kind: "EXPIRE" } }), 3);
    } finally { now = saved; }
  });

  it("revocation: no new reservation, an open one cannot commit but can be released", async () => {
    const ref = await reg();
    const a = await reserve(ref, 5, "ph-A"); assert.ok(a.outcome === "RESERVED");
    assert.equal((await ledger.setStatus(ref, "REVOKED", key("rev"))).outcome, "UPDATED");
    assert.equal((await reserve(ref, 1, "ph-B")).outcome === "REJECTED", true);
    const c = await ledger.commit({ reservationId: a.reservationId, idempotencyKey: key("com"), dispensingRef: "d1", lines: [{ lineNo: 1, quantity: 5 }] });
    assert.equal(c.outcome === "REJECTED" && c.code, "ENTITLEMENT_REVOKED");
    const rel = await ledger.release({ reservationId: a.reservationId, idempotencyKey: key("rel"), reasonCode: "OTHER" });
    assert.equal(rel.outcome, "RELEASED");
    assert.equal((await ledger.setStatus(ref, "ACTIVE", key("x"))).outcome, "REJECTED");
  });

  it("multi-line reservation is all or nothing and refill interval is enforced", async () => {
    const ref = await reg({ refillsAuthorised: 1, refillIntervalDays: 28, lines: [{ lineNo: 1, fillSize: 4, authorisedQty: 8 }, { lineNo: 2, fillSize: 2, authorisedQty: 2 }] });
    const bad = await ledger.reserve({ entitlementRef: ref, idempotencyKey: key("res"), pharmacyRef: "ph-A", ttlSeconds: 900, lines: [{ lineNo: 1, quantity: 4 }, { lineNo: 2, quantity: 3 }] });
    assert.equal(bad.outcome === "REJECTED" && bad.code, "EXCEEDS_REMAINING");
    assert.equal((await balance(ref)).totals.reservedQty, 0);
    const ok = await reserve(ref, 4, "ph-A"); assert.ok(ok.outcome === "RESERVED");
    await ledger.commit({ reservationId: ok.reservationId, idempotencyKey: key("com"), dispensingRef: "d1", lines: [{ lineNo: 1, quantity: 4 }] });
    const early = await reserve(ref, 4, "ph-B"); assert.equal(early.outcome === "REJECTED" && early.code, "REFILL_INTERVAL_NOT_ELAPSED");
    const saved = now; now = new Date(now.getTime() + 28 * 86_400_000);
    try { assert.equal((await reserve(ref, 4, "ph-B")).outcome, "RESERVED"); } finally { now = saved; }
  });

  it("the database refuses an impossible balance whatever the application does", async () => {
    const ref = await reg();
    const e = await t.prisma.dispensingEntitlement.findUniqueOrThrow({ where: { ref } });
    await assert.rejects(t.prisma.$executeRaw`UPDATE "DispensingEntitlementLine" SET "reservedQty" = 11 WHERE "entitlementId" = ${e.id}`, /check|constraint/i);
    await assert.rejects(t.prisma.$executeRaw`UPDATE "DispensingEntitlementLine" SET "dispensedQty" = -1 WHERE "entitlementId" = ${e.id}`, /check|constraint/i);
  });

  it("unknown entitlement, reservation or line is a plain refusal", async () => {
    assert.deepEqual(await reserve(`rx-${randomUUID()}`, 1, "ph"), { outcome: "REJECTED", replayed: false, code: "NOT_FOUND" });
    const c = await ledger.commit({ reservationId: "nope", idempotencyKey: key("com"), dispensingRef: "d", lines: [{ lineNo: 1, quantity: 1 }] }); assert.equal(c.outcome === "REJECTED" && c.code, "RESERVATION_NOT_FOUND");
    const ref = await reg(); const l = await reserve(ref, 1, "ph", { lineNo: 9 }); assert.equal(l.outcome === "REJECTED" && l.code, "LINE_UNKNOWN");
  });
  it("reservations and journal rows carry the acting pharmacy tenant (the entitlement itself stays shared)", async () => {
    const ref = await reg();
    const r = await reserve(ref, 2, "org-A:branch-1"); assert.ok(r.outcome === "RESERVED");
    const row = await t.prisma.entitlementReservation.findFirstOrThrow({ where: { id: r.reservationId } });
    assert.equal(row.tenantId, "org-A");
    const j = await t.prisma.entitlementJournal.findFirstOrThrow({ where: { reservationId: r.reservationId, kind: "RESERVE" } });
    assert.equal(j.tenantId, "org-A");
    const sys = await t.prisma.entitlementJournal.findFirstOrThrow({ where: { kind: "REGISTER", entitlement: { ref } } });
    assert.equal(sys.tenantId, null);
  });
});
