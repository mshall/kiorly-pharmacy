import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyExpiry, canonicalJson, decideCommit, decideCorrect, decideRelease, decideReserve, decideSetStatus, effectiveStatus, register, remainingOf, reservationDue, totals, DUPLICATE_DISPENSING_DISCLOSURE, type EntitlementState, type ReservationState } from "./entitlement.core";
import { DisabledNationalDuplicateCheck, safeDuplicateCheck } from "./national-duplicate-check.port";

const t0 = new Date("2026-12-12T10:00:00Z");
const DAY = 86_400_000;
const mk = (over: Partial<Parameters<typeof register>[0]> = {}): EntitlementState => {
  const r = register({ ref: "rx-1", validFrom: t0, validUntil: new Date(t0.getTime() + 30 * DAY), refillsAuthorised: 0, refillIntervalDays: null, lines: [{ lineNo: 1, fillSize: 10, authorisedQty: 10 }, { lineNo: 2, fillSize: 4, authorisedQty: 4 }], ...over });
  assert.ok(r.ok); return r.state;
};
const reserve = (s: EntitlementState, lines: Array<{ lineNo: number; quantity: number }>, now = t0) => {
  const d = decideReserve(s, { lines, now, ttlSeconds: 900 });
  assert.ok(d.ok, JSON.stringify(d)); return { s: d.state, r: { id: "r", entitlementRef: s.ref, pharmacyRef: "ph", status: "OPEN", expiresAt: d.expiresAt, lines: d.lines } as ReservationState };
};

describe("entitlement: registration is fail closed", () => {
  it("refuses malformed lines, quantities, dates", () => {
    const ok = { ref: "x", validFrom: t0, validUntil: new Date(t0.getTime() + DAY), refillsAuthorised: 0, refillIntervalDays: null };
    for (const lines of [[], [{ lineNo: 1, fillSize: 0, authorisedQty: 5 }], [{ lineNo: 1, fillSize: 6, authorisedQty: 5 }], [{ lineNo: 1, fillSize: 1, authorisedQty: 1.5 }], [{ lineNo: 1, fillSize: 1, authorisedQty: 1 }, { lineNo: 1, fillSize: 1, authorisedQty: 1 }]])
      assert.equal(register({ ...ok, lines }).ok, false);
    assert.equal(register({ ...ok, validUntil: t0, lines: [{ lineNo: 1, fillSize: 1, authorisedQty: 1 }] }).ok, false);
    assert.equal(register({ ...ok, refillIntervalDays: 0, lines: [{ lineNo: 1, fillSize: 1, authorisedQty: 1 }] }).ok, false);
  });
});

describe("entitlement: reserve", () => {
  it("tracks prescription- and line-level quantities and never lets remaining go negative", () => {
    const { s } = reserve(mk(), [{ lineNo: 1, quantity: 6 }]);
    assert.deepEqual(totals(s), { authorisedQty: 14, dispensedQty: 0, reservedQty: 6, remainingQty: 8 });
    assert.equal(remainingOf(s.lines[0]!), 4);
    const over = decideReserve(s, { lines: [{ lineNo: 1, quantity: 5 }], now: t0, ttlSeconds: 900 });
    assert.deepEqual(over, { ok: false, code: "EXCEEDS_REMAINING" });
    assert.equal(s.version, 2);
  });
  it("is all or nothing across lines", () => {
    const d = decideReserve(mk(), { lines: [{ lineNo: 1, quantity: 3 }, { lineNo: 2, quantity: 5 }], now: t0, ttlSeconds: 900 });
    assert.deepEqual(d, { ok: false, code: "EXCEEDS_REMAINING" });
  });
  it("rejects bad input and unknown lines", () => {
    const s = mk();
    for (const q of [0, -1, 1.5, NaN]) assert.equal(decideReserve(s, { lines: [{ lineNo: 1, quantity: q }], now: t0, ttlSeconds: 900 }).ok, false);
    assert.deepEqual(decideReserve(s, { lines: [{ lineNo: 9, quantity: 1 }], now: t0, ttlSeconds: 900 }), { ok: false, code: "LINE_UNKNOWN" });
    assert.equal(decideReserve(s, { lines: [{ lineNo: 1, quantity: 1 }, { lineNo: 1, quantity: 1 }], now: t0, ttlSeconds: 900 }).ok, false);
    assert.equal(decideReserve(s, { lines: [{ lineNo: 1, quantity: 1 }], now: t0, ttlSeconds: 5 }).ok, false);
  });
  it("refuses outside validity, when revoked or suspended", () => {
    const s = mk();
    assert.deepEqual(decideReserve(s, { lines: [{ lineNo: 1, quantity: 1 }], now: new Date(t0.getTime() - 1), ttlSeconds: 900 }), { ok: false, code: "NOT_YET_VALID" });
    assert.deepEqual(decideReserve(s, { lines: [{ lineNo: 1, quantity: 1 }], now: new Date(t0.getTime() + 31 * DAY), ttlSeconds: 900 }), { ok: false, code: "ENTITLEMENT_EXPIRED" });
    for (const [to, code] of [["REVOKED", "ENTITLEMENT_REVOKED"], ["SUSPENDED", "ENTITLEMENT_SUSPENDED"]] as const) {
      const d = decideSetStatus(s, to); assert.ok(d.ok);
      assert.deepEqual(decideReserve(d.state, { lines: [{ lineNo: 1, quantity: 1 }], now: t0, ttlSeconds: 900 }), { ok: false, code });
    }
  });
});

describe("entitlement: commit, release, expiry", () => {
  it("commit moves reserved to dispensed; the unused part returns (partial dispensing)", () => {
    const { s, r } = reserve(mk(), [{ lineNo: 1, quantity: 10 }]);
    const c = decideCommit(s, r, { lines: [{ lineNo: 1, quantity: 4 }], now: t0 }); assert.ok(c.ok);
    assert.equal(c.state.lines[0]!.dispensedQty, 4); assert.equal(c.state.lines[0]!.reservedQty, 0); assert.equal(remainingOf(c.state.lines[0]!), 6);
    assert.equal(c.reservation.status, "COMMITTED");
    // another pharmacy takes the remaining 6 (scenario 9)
    const again = decideReserve(c.state, { lines: [{ lineNo: 1, quantity: 6 }], now: t0, ttlSeconds: 900 }); assert.ok(again.ok);
    assert.equal(remainingOf(again.state.lines[0]!), 0);
  });
  it("cannot commit more than reserved, on an unknown line, twice, or after release", () => {
    const { s, r } = reserve(mk(), [{ lineNo: 1, quantity: 3 }]);
    assert.deepEqual(decideCommit(s, r, { lines: [{ lineNo: 1, quantity: 4 }], now: t0 }), { ok: false, code: "COMMIT_EXCEEDS_RESERVED" });
    assert.deepEqual(decideCommit(s, r, { lines: [{ lineNo: 2, quantity: 1 }], now: t0 }), { ok: false, code: "LINE_UNKNOWN" });
    const done = decideCommit(s, r, { lines: [{ lineNo: 1, quantity: 3 }], now: t0 }); assert.ok(done.ok);
    assert.deepEqual(decideCommit(done.state, done.reservation, { lines: [{ lineNo: 1, quantity: 3 }], now: t0 }), { ok: false, code: "RESERVATION_NOT_OPEN" });
    const rel = decideRelease(s, r, t0); assert.ok(rel.ok); assert.equal(rel.state.lines[0]!.reservedQty, 0);
    assert.deepEqual(decideRelease(rel.state, rel.reservation, t0), { ok: false, code: "RESERVATION_NOT_OPEN" });
  });
  it("an expired reservation cannot commit and its quantity returns on expiry", () => {
    const { s, r } = reserve(mk(), [{ lineNo: 1, quantity: 10 }]);
    const later = new Date(r.expiresAt.getTime() + 1);
    assert.equal(reservationDue(r, later), true);
    assert.deepEqual(decideCommit(s, r, { lines: [{ lineNo: 1, quantity: 1 }], now: later }), { ok: false, code: "RESERVATION_EXPIRED" });
    const e = applyExpiry(s, r, later); assert.equal(e.state.lines[0]!.reservedQty, 0); assert.equal(e.reservation.status, "EXPIRED");
  });
  it("cannot commit after revoke or after the Rx validity ended", () => {
    const { s, r } = reserve(mk(), [{ lineNo: 1, quantity: 2 }]);
    const rv = decideSetStatus(s, "REVOKED"); assert.ok(rv.ok);
    assert.deepEqual(decideCommit(rv.state, r, { lines: [{ lineNo: 1, quantity: 2 }], now: t0 }), { ok: false, code: "ENTITLEMENT_REVOKED" });
    const s2 = { ...s, validUntil: new Date(t0.getTime() + 60_000) };
    assert.deepEqual(decideCommit(s2, { ...r, expiresAt: new Date(t0.getTime() + 7_200_000) }, { lines: [{ lineNo: 1, quantity: 2 }], now: new Date(t0.getTime() + 120_000) }), { ok: false, code: "ENTITLEMENT_EXPIRED" });
  });
  it("a fully dispensed prescription is EXHAUSTED and revoke is final", () => {
    let s = mk({ lines: [{ lineNo: 1, fillSize: 2, authorisedQty: 2 }] });
    const x = reserve(s, [{ lineNo: 1, quantity: 2 }]); const c = decideCommit(x.s, x.r, { lines: [{ lineNo: 1, quantity: 2 }], now: t0 }); assert.ok(c.ok); s = c.state;
    assert.equal(effectiveStatus(s, t0), "EXHAUSTED");
    assert.equal(decideReserve(s, { lines: [{ lineNo: 1, quantity: 1 }], now: t0, ttlSeconds: 900 }).ok, false);
    const rv = decideSetStatus(mk(), "REVOKED"); assert.ok(rv.ok);
    assert.deepEqual(decideSetStatus(rv.state, "ACTIVE"), { ok: false, code: "ENTITLEMENT_REVOKED" });
  });
});

describe("entitlement: refill interval and fill boundary", () => {
  const refillable = () => mk({ refillsAuthorised: 2, refillIntervalDays: 28, lines: [{ lineNo: 1, fillSize: 10, authorisedQty: 30 }] });
  it("one reservation cannot span two fills", () => {
    assert.deepEqual(decideReserve(refillable(), { lines: [{ lineNo: 1, quantity: 11 }], now: t0, ttlSeconds: 900 }), { ok: false, code: "FILL_BOUNDARY_CROSSED" });
  });
  it("the next fill waits for the previous one to be dispensed and for the interval", () => {
    const a = reserve(refillable(), [{ lineNo: 1, quantity: 10 }]);
    assert.deepEqual(decideReserve(a.s, { lines: [{ lineNo: 1, quantity: 1 }], now: t0, ttlSeconds: 900 }), { ok: false, code: "REFILL_INTERVAL_NOT_ELAPSED" }); // previous fill still reserved
    const c = decideCommit(a.s, a.r, { lines: [{ lineNo: 1, quantity: 10 }], now: t0 }); assert.ok(c.ok);
    assert.deepEqual(c.state.lines[0]!.lastFillCompletedAt, t0);
    assert.deepEqual(decideReserve(c.state, { lines: [{ lineNo: 1, quantity: 10 }], now: new Date(t0.getTime() + 27 * DAY), ttlSeconds: 900 }), { ok: false, code: "REFILL_INTERVAL_NOT_ELAPSED" });
    assert.equal(decideReserve(c.state, { lines: [{ lineNo: 1, quantity: 10 }], now: new Date(t0.getTime() + 28 * DAY), ttlSeconds: 900 }).ok, true);
  });
  it("a partial first fill finished by another pharmacy is still the same fill (no interval)", () => {
    const a = reserve(refillable(), [{ lineNo: 1, quantity: 4 }]);
    const c = decideCommit(a.s, a.r, { lines: [{ lineNo: 1, quantity: 4 }], now: t0 }); assert.ok(c.ok);
    assert.equal(decideReserve(c.state, { lines: [{ lineNo: 1, quantity: 6 }], now: t0, ttlSeconds: 900 }).ok, true);
  });
  it("without an interval quantity alone governs", () => {
    assert.equal(decideReserve(mk({ refillsAuthorised: 1, lines: [{ lineNo: 1, fillSize: 5, authorisedQty: 10 }] }), { lines: [{ lineNo: 1, quantity: 10 }], now: t0, ttlSeconds: 900 }).ok, true);
  });
});

describe("entitlement: corrections (scenario 38)", () => {
  it("a negative correction reopens quantity, never below zero or above authorised", () => {
    const x = reserve(mk(), [{ lineNo: 1, quantity: 10 }]); const c = decideCommit(x.s, x.r, { lines: [{ lineNo: 1, quantity: 10 }], now: t0 }); assert.ok(c.ok);
    const fix = decideCorrect(c.state, { lineNo: 1, deltaDispensedQty: -3 }); assert.ok(fix.ok); assert.equal(remainingOf(fix.state.lines[0]!), 3);
    assert.deepEqual(decideCorrect(c.state, { lineNo: 1, deltaDispensedQty: -11 }), { ok: false, code: "CORRECTION_INVALID" });
    assert.deepEqual(decideCorrect(c.state, { lineNo: 1, deltaDispensedQty: 1 }), { ok: false, code: "CORRECTION_INVALID" });
    assert.deepEqual(decideCorrect(c.state, { lineNo: 1, deltaDispensedQty: 0 }), { ok: false, code: "CORRECTION_INVALID" });
    assert.deepEqual(decideCorrect(c.state, { lineNo: 7, deltaDispensedQty: -1 }), { ok: false, code: "LINE_UNKNOWN" });
  });
});

describe("entitlement: idempotency helper and disclosure", () => {
  it("canonicalJson ignores key order and undefined", () => {
    assert.equal(canonicalJson({ b: 1, a: [{ y: 2, x: undefined, z: 1 }] }), canonicalJson({ a: [{ z: 1, y: 2 }], b: 1 }));
    assert.notEqual(canonicalJson({ a: 1 }), canonicalJson({ a: 2 }));
  });
  it("never claims duplicate prevention outside the network; the registry port says UNAVAILABLE, not CLEAR", async () => {
    for (const lang of ["en", "ar"] as const) assert.ok(DUPLICATE_DISPENSING_DISCLOSURE[lang].length > 40);
    assert.match(DUPLICATE_DISPENSING_DISCLOSURE.en, /outside the network/);
    assert.doesNotMatch(DUPLICATE_DISPENSING_DISCLOSURE.en, /prevent(s|ed)? (all )?duplicate/i);
    assert.deepEqual(await new DisabledNationalDuplicateCheck().check(), { status: "UNAVAILABLE", reason: "NO_REGISTRY_CONFIGURED" });
    assert.deepEqual(await safeDuplicateCheck({ check: async () => { throw new Error("down"); } }, "x", "EG"), { status: "UNAVAILABLE", reason: "REGISTRY_ERROR" });
    assert.deepEqual(await safeDuplicateCheck({ check: async () => ({ status: "CLEAR", source: "" }) }, "x", "EG"), { status: "UNAVAILABLE", reason: "REGISTRY_ERROR" }); // a CLEAR without a named source is not believed
    assert.equal((await safeDuplicateCheck({ check: async () => ({ status: "CLEAR", source: "NATIONAL_REGISTRY" }) }, "x", "EG")).status, "CLEAR");
  });
});
