import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildVerdictPanel, overallOf, referenceFromScan, VERDICT_KEYS, type PanelInput } from "./rx-verdict-panel.core";

const now = new Date("2026-12-12T10:00:00Z");
const base: PanelInput = { source: "KIORLY_E_RX", consentVerified: true, sigStatus: "VERIFIED", trustLevel: "L2", status: "VALIDATED", erxState: null, validUntil: new Date(now.getTime() + 86_400_000), now, controlled: false, policyKnown: true, entitlement: { status: "ACTIVE", remainingQty: 5 }, localRemainingQty: 5 };

describe("verdict panel (QR-04: never an unconditional green)", () => {
  it("has exactly eight independent verdicts", () => { assert.equal(VERDICT_KEYS.length, 8); assert.deepEqual(Object.keys(buildVerdictPanel(base).verdicts).sort(), [...VERDICT_KEYS].sort()); });
  it("is never GREEN today: certificate validity and timestamp evidence cannot be established, so the best case is AMBER", () => {
    const p = buildVerdictPanel(base);
    assert.equal(p.overall, "AMBER"); assert.equal(p.blocked, false);
    assert.equal(p.verdicts.certificateValidityAtSigning.verdict, "UNKNOWN"); assert.equal(p.verdicts.timestampEvidence.verdict, "UNKNOWN");
  });
  it("GREEN only when every verdict passes (the lattice itself, for when evidence exists)", () => {
    const pass = Object.fromEntries(VERDICT_KEYS.map((k) => [k, { verdict: "PASS" as const, reason: "x" }])) as Parameters<typeof overallOf>[0];
    assert.equal(overallOf(pass), "GREEN");
    for (const k of VERDICT_KEYS) {
      assert.equal(overallOf({ ...pass, [k]: { verdict: "UNKNOWN", reason: "x" } }), "AMBER", k);
      assert.equal(overallOf({ ...pass, [k]: { verdict: "FAIL", reason: "x" } }), "RED", k);
    }
    assert.equal(overallOf({ ...pass, timestampEvidence: undefined as never }), "AMBER");
  });
  it("a bad signature, a withdrawn or expired prescription, a controlled line, an inactive entitlement or nothing remaining each turn it RED", () => {
    const red = (over: Partial<PanelInput>) => buildVerdictPanel({ ...base, ...over });
    assert.equal(red({ sigStatus: "INVALID" }).overall, "RED");
    assert.equal(red({ erxState: "CANCELLED" }).verdicts.lifecycleStatus.reason, "WITHDRAWN");
    assert.equal(red({ erxState: "SUPERSEDED" }).verdicts.lifecycleStatus.reason, "REPLACED");
    assert.equal(red({ validUntil: new Date(now.getTime() - 1) }).verdicts.lifecycleStatus.reason, "EXPIRED");
    assert.equal(red({ controlled: true }).overall, "RED");
    assert.equal(red({ entitlement: { status: "REVOKED", remainingQty: 5 } }).overall, "RED");
    assert.equal(red({ entitlement: { status: "ACTIVE", remainingQty: 0 } }).verdicts.remainingQuantity.verdict, "FAIL");
    assert.equal(red({ consentVerified: false }).verdicts.documentAuthenticity.verdict, "FAIL");
    for (const o of [red({ sigStatus: "INVALID" }), red({ controlled: true })]) assert.equal(o.blocked, true);
  });
  it("unknown is never pass: no ledger answer, no policy, no signature check", () => {
    const p = buildVerdictPanel({ ...base, entitlement: null, policyKnown: false, sigStatus: null });
    assert.equal(p.verdicts.dispensingEligibility.verdict, "UNKNOWN");
    assert.equal(p.verdicts.remainingQuantity.verdict, "UNKNOWN"); assert.equal(p.verdicts.remainingQuantity.reason, "LOCAL_COPY_ONLY");
    assert.equal(p.verdicts.regulatoryEligibility.verdict, "UNKNOWN");
    assert.equal(p.verdicts.cryptographicIntegrity.verdict, "UNKNOWN");
    assert.equal(p.overall, "AMBER");
  });
  it("a paper prescription's authenticity is not established by this panel", () => { assert.equal(buildVerdictPanel({ ...base, source: "PAPER" }).verdicts.documentAuthenticity.verdict, "UNKNOWN"); });
});

describe("QR scan input", () => {
  it("takes a bare reference or the reference out of a verification link", () => {
    assert.equal(referenceFromScan("rx_8f3a9c21"), "rx_8f3a9c21");
    assert.equal(referenceFromScan("https://verify.kiorly.com/rx/abc12345XYZ"), "abc12345XYZ");
    assert.equal(referenceFromScan("https://verify.kiorly.com/v?ref=abc12345XYZ&x=1"), "abc12345XYZ");
    assert.equal(referenceFromScan("  rx-123456  "), "rx-123456");
  });
  it("refuses empty, short, oversized or junk input", () => {
    for (const v of ["", "  ", "abc", "a b c d e f g", "x".repeat(700), "https://x.test/"]) assert.equal(referenceFromScan(v), null, v.slice(0, 20));
  });
});
