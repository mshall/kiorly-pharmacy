import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decideRecheck, needsRecheck } from "./kiorly-rx-recheck.core";

describe("eRx P3-2 re-check rules", () => {
  it("only a clean ACTIVE answer allows the step", () => {
    assert.deepEqual(decideRecheck({ valid: true, status: "ACTIVE" }), { allow: true });
    assert.deepEqual(decideRecheck({ valid: true }), { allow: true });
  });
  it("REVOKED is a withdrawal (409 RX_CANCELLED, recorded); EXPIRED and UNKNOWN stop the step without recording one", () => {
    assert.deepEqual(decideRecheck({ valid: false, status: "REVOKED" }), { allow: false, code: "RX_CANCELLED", message: decideRecheck({ valid: false, status: "REVOKED" }).allow ? "" : (decideRecheck({ valid: false, status: "REVOKED" }) as { message: string }).message, httpStatus: 409, recordStatus: "REVOKED", withdrawn: true });
    const e = decideRecheck({ valid: false, status: "EXPIRED" }); assert.ok(!e.allow && e.code === "RX_EXPIRED_AT_KIOREX" && !e.withdrawn && e.httpStatus === 409);
    const u = decideRecheck({ valid: false, status: "UNKNOWN" }); assert.ok(!u.allow && u.code === "RX_NOT_RECOGNISED" && !u.withdrawn);
    const x = decideRecheck({ valid: false }); assert.ok(!x.allow && x.code === "RX_NOT_RECOGNISED");
  });
  it("fail closed: no answer is 503 RX_RECHECK_UNAVAILABLE and records nothing; valid:true with a non-ACTIVE status is not an allow", () => {
    const d = decideRecheck(null); assert.ok(!d.allow && d.code === "RX_RECHECK_UNAVAILABLE" && d.httpStatus === 503 && !d.withdrawn);
    assert.equal(decideRecheck({ valid: true, status: "REVOKED" }).allow, false);
  });
  it("only a marketplace Rx that still has its token is re-checked", () => {
    assert.equal(needsRecheck({ source: "KIOREX_UPLOAD" }, true), true);
    assert.equal(needsRecheck({ source: "KIOREX_UPLOAD" }, false), false);
    assert.equal(needsRecheck({ source: "KIORLY_E_RX" }, true), false);
  });
  it("D-1 trust level: off by default; when enforced it fails closed on a missing or low level, passes L2 and above", () => {
    assert.deepEqual(decideRecheck({ valid: true, status: "ACTIVE" }, { enforced: false }), { allow: true });
    const enforced = { enforced: true, market: "EG" };
    for (const v of [{ valid: true }, { valid: true, trustLevel: "L1" }, { valid: true, trustLevel: "bogus" }]) {
      const d = decideRecheck(v, enforced); assert.ok(!d.allow && d.code === "RX_TRUST_LEVEL_TOO_LOW" && d.httpStatus === 409 && !d.withdrawn);
    }
    assert.equal(decideRecheck({ valid: true, trustLevel: "L2" }, enforced).allow, true);
    assert.equal(decideRecheck({ valid: true, trustLevel: "L3" }, { ...enforced, policy: { markets: { EG: { STANDARD: "L3" } } } }).allow, true);
    assert.equal(decideRecheck({ valid: true, trustLevel: "L2" }, { ...enforced, policy: { markets: { EG: { STANDARD: "L3" } } } }).allow, false);
    assert.equal(decideRecheck({ valid: true, trustLevel: "L4" }, { ...enforced, drugClass: "CONTROLLED" }).allow, false);
  });
  it("a revoked or unreachable answer is decided before trust is looked at", () => {
    const d = decideRecheck({ valid: false, status: "REVOKED", trustLevel: "L4" }, { enforced: true }); assert.ok(!d.allow && d.code === "RX_CANCELLED");
  });
});
