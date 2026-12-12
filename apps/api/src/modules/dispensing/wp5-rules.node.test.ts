import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decideSubstitution, type SubstitutionRequest } from "./substitution.core";
import { canApproveDispensing, SIGNOFF_IS_LOCKED } from "./dispense-authority.core";
import { compensationFor, mayDispense, mayHandOver } from "./fulfilment-stages.core";
import { policyFor, wp5Flags } from "../../common/erx-policy.core";
import { ROLE_PERMISSIONS } from "../../auth/permissions";
import { decideDelivery, checkOtp, courierView, newOtp, otpDigest, OTP_MAX_ATTEMPTS } from "../delivery/delivery-gate.core";

const POLICY_JSON = JSON.stringify({ EG: { substitution: { allowed: true, requiresPrescriberConsent: false }, delivery: { allowed: true, classes: ["ORDINARY"] } }, XX: { substitution: { allowed: false, requiresPrescriberConsent: false }, delivery: { allowed: false } } });
const eg = policyFor(POLICY_JSON, "EG");
const good: SubstitutionRequest = { actor: "PHARMACIST", pharmacistId: "u1", linePermission: "ALLOWED", policy: eg, equivalence: { ingredient: true, strength: true, form: true, route: true }, medicationClass: "ORDINARY", patientConsent: true, reason: "out of stock" };

describe("country policy reader fails closed", () => {
  it("unknown market, bad JSON or malformed entries are null", () => {
    assert.equal(policyFor(undefined, "EG"), null); assert.equal(policyFor("{", "EG"), null); assert.equal(policyFor(POLICY_JSON, "SA"), null); assert.equal(policyFor(POLICY_JSON, null), null);
    assert.equal(policyFor(JSON.stringify({ EG: { substitution: { allowed: "yes" }, delivery: { allowed: true } } }), "EG"), null);
    assert.ok(eg);
  });
  it("every WP5 flag is OFF by default", () => { assert.deepEqual(wp5Flags(), { entitlement: false, substitutionPolicy: false, deliveryPolicy: false }); });
});

describe("substitution (scenario 23)", () => {
  it("allowed only when every condition holds", () => { assert.equal(decideSubstitution(good).allow, true); });
  it("each missing condition refuses with its own code", () => {
    const cases: Array<[Partial<SubstitutionRequest>, string]> = [
      [{ actor: "AI" }, "SUBSTITUTION_AI_NOT_PERMITTED"], [{ actor: "OTHER_STAFF" }, "SUBSTITUTION_REQUIRES_PHARMACIST"], [{ pharmacistId: undefined }, "SUBSTITUTION_REQUIRES_PHARMACIST"],
      [{ linePermission: "NOT_ALLOWED" }, "SUBSTITUTION_NOT_PERMITTED_BY_PRESCRIBER"], [{ linePermission: null }, "SUBSTITUTION_PERMISSION_UNKNOWN"], [{ linePermission: "MAYBE" }, "SUBSTITUTION_PERMISSION_UNKNOWN"],
      [{ policy: null }, "SUBSTITUTION_POLICY_UNKNOWN"], [{ policy: policyFor(POLICY_JSON, "XX") }, "SUBSTITUTION_POLICY_DENIED"],
      [{ equivalence: { ingredient: true, strength: null, form: true, route: true } }, "SUBSTITUTION_NOT_EQUIVALENT"], [{ equivalence: { ingredient: true, strength: true, form: false, route: true } }, "SUBSTITUTION_NOT_EQUIVALENT"],
      [{ medicationClass: "CONTROLLED" }, "SUBSTITUTION_EXCLUDED_CLASS"], [{ medicationClass: null }, "SUBSTITUTION_EXCLUDED_CLASS"],
      [{ patientConsent: false }, "SUBSTITUTION_CONSENT_REQUIRED"], [{ reason: " " }, "SUBSTITUTION_REASON_REQUIRED"],
    ];
    for (const [over, code] of cases) assert.deepEqual(decideSubstitution({ ...good, ...over }), { allow: false, code }, code);
  });
  it("prescriber consent policy needs the prescriber's approval", () => {
    const strict = policyFor(JSON.stringify({ EG: { substitution: { allowed: true, requiresPrescriberConsent: true }, delivery: { allowed: false } } }), "EG");
    assert.deepEqual(decideSubstitution({ ...good, policy: strict }), { allow: false, code: "SUBSTITUTION_PRESCRIBER_APPROVAL_REQUIRED" });
    assert.equal(decideSubstitution({ ...good, policy: strict, prescriberApproved: true }).allow, true);
  });
});

describe("only a licensed pharmacist approves dispensing (PH-04)", () => {
  it("role matrix over every staff role: only roles with dispense.signoff, and only with a licence number", () => {
    const withSignoff = Object.entries(ROLE_PERMISSIONS).filter(([, p]) => p.has("dispense.signoff")).map(([r]) => r).sort();
    assert.deepEqual(withSignoff, ["OWNER", "PHARMACIST"]);
    for (const role of Object.keys(ROLE_PERMISSIONS) as Array<keyof typeof ROLE_PERMISSIONS>) {
      assert.equal(canApproveDispensing({ kind: "STAFF", role, pharmacistLicenceNo: null }), false, `${role} without licence`);
      assert.equal(canApproveDispensing({ kind: "STAFF", role, pharmacistLicenceNo: "  " }), false);
      assert.equal(canApproveDispensing({ kind: "STAFF", role, pharmacistLicenceNo: "L-1" }), withSignoff.includes(role), `${role} with licence`);
    }
    for (const role of ["CASHIER", "ASSISTANT", "BRANCH_MANAGER", "CHAIN_OPS"] as const) assert.equal(canApproveDispensing({ kind: "STAFF", role, pharmacistLicenceNo: "L-1" }), false, role);
  });
  it("cashier, delivery, marketplace operator, support, service, job, AI and admin principals never approve", () => {
    for (const kind of ["MARKETPLACE_OPERATOR", "SUPPORT", "DELIVERY", "SERVICE", "JOB", "AI", "ADMIN"] as const) assert.equal(canApproveDispensing({ kind }), false, kind);
  });
  it("sign-off is a locked permission: a tenant override cannot grant it", () => { assert.equal(SIGNOFF_IS_LOCKED, true); });
});

describe("payment never authorises dispensing; compensation (PAY-01, scenario 28)", () => {
  it("mayDispense ignores the payment and needs entitlement, inventory and pharmacist", () => {
    assert.deepEqual(mayDispense({ entitlementReserved: false, inventoryReserved: true, pharmacistApproved: true, paymentCaptured: true }), { ok: false, blocks: ["NO_ENTITLEMENT_RESERVATION"] });
    assert.deepEqual(mayDispense({ entitlementReserved: true, inventoryReserved: true, pharmacistApproved: false, paymentCaptured: true }), { ok: false, blocks: ["NO_PHARMACIST_APPROVAL"] });
    assert.deepEqual(mayDispense({ entitlementReserved: false, inventoryReserved: false, pharmacistApproved: false, paymentCaptured: true }).ok, false);
    assert.deepEqual(mayDispense({ entitlementReserved: true, inventoryReserved: true, pharmacistApproved: true, paymentCaptured: false }), { ok: true });
    assert.equal(mayHandOver(false), false);
  });
  it("paid but not dispensable: full refund with a stable idempotency key; partial dispensing refunds the balance", () => {
    assert.deepEqual(compensationFor({ orderRef: "o1", capturedAmount: "120.50", reason: "ENTITLEMENT_EXHAUSTED" }), { action: "REFUND", amount: "120.50", idempotencyKey: "rx-comp:o1", releaseEntitlement: true, releaseInventory: true, notifyPatient: true, reason: "ENTITLEMENT_EXHAUSTED" });
    assert.equal((compensationFor({ orderRef: "o1", capturedAmount: "100", dispensedValue: "40.25", reason: "OUT_OF_STOCK" }) as { amount: string }).amount, "59.75");
    assert.deepEqual(compensationFor({ orderRef: "o1", capturedAmount: "0", reason: "LEDGER_UNAVAILABLE" }), { action: "NONE" });
    assert.equal(compensationFor({ orderRef: "o1", capturedAmount: "10", dispensedValue: "20", reason: "OUT_OF_STOCK" }).action, "MANUAL_REVIEW");
    assert.equal(compensationFor({ orderRef: "o1", capturedAmount: "abc", reason: "OUT_OF_STOCK" }).action, "MANUAL_REVIEW");
  });
});

describe("delivery gate, OTP and courier view (DEL-01, scenario 29)", () => {
  it("denied by default and when anything is unknown", () => {
    assert.deepEqual(decideDelivery(null, ["ORDINARY"]), { allow: false, code: "DELIVERY_POLICY_UNKNOWN" });
    assert.deepEqual(decideDelivery(policyFor(POLICY_JSON, "XX"), ["ORDINARY"]), { allow: false, code: "DELIVERY_NOT_PERMITTED" });
    assert.deepEqual(decideDelivery(eg, [null]), { allow: false, code: "DELIVERY_CLASS_UNKNOWN" });
    assert.deepEqual(decideDelivery(eg, ["COLD_CHAIN"]), { allow: false, code: "DELIVERY_CLASS_NOT_LISTED" });
    assert.deepEqual(decideDelivery(eg, ["ORDINARY", "COLD_CHAIN"]), { allow: false, code: "DELIVERY_CLASS_NOT_LISTED" });
    assert.deepEqual(decideDelivery(eg, ["ORDINARY"]), { allow: true });
  });
  it("controlled and restricted classes are never delivered even when a policy lists them", () => {
    const all = policyFor(JSON.stringify({ EG: { substitution: { allowed: true, requiresPrescriberConsent: false }, delivery: { allowed: true, classes: ["ORDINARY", "CONTROLLED", "RESTRICTED"] } } }), "EG");
    for (const c of ["CONTROLLED", "RESTRICTED", "NARCOTIC", "PSYCHOTROPIC", "SPECIAL_FORM"]) assert.deepEqual(decideDelivery(all, [c]), { allow: false, code: "DELIVERY_RESTRICTED_CLASS" }, c);
  });
  it("OTP: six digits, expiry, attempt limit, wrong order or salt fails", () => {
    const otp = newOtp(); assert.match(otp, /^\d{6}$/);
    const base = { orderId: "o1", otp, salt: "s", digest: otpDigest("o1", otp, "s"), expiresAt: new Date(Date.now() + 1000), attempts: 0, now: new Date() };
    assert.equal(checkOtp(base), "OK");
    assert.equal(checkOtp({ ...base, otp: otp === "000000" ? "000001" : "000000" }), "WRONG");
    assert.equal(checkOtp({ ...base, orderId: "o2" }), "WRONG");
    assert.equal(checkOtp({ ...base, salt: "z" }), "WRONG");
    assert.equal(checkOtp({ ...base, otp: "12" }), "WRONG");
    assert.equal(checkOtp({ ...base, now: new Date(Date.now() + 5000) }), "EXPIRED");
    assert.equal(checkOtp({ ...base, attempts: OTP_MAX_ATTEMPTS }), "LOCKED");
  });
  it("courier view carries no clinical content", () => {
    const v = courierView({ number: "DLV-1", recipientName: "Mona Hassan Ali", phone: "+201000000000", address: "1 Nile St", area: "Dokki", windowFrom: 600, windowTo: 720 }, 2, false);
    assert.equal(v.recipientFirstName, "Mona");
    assert.deepEqual(Object.keys(v).sort(), ["address", "area", "coldChain", "orderNumber", "packageCount", "phone", "recipientFirstName", "requiresOtp", "windowFrom", "windowTo"]);
    assert.doesNotMatch(JSON.stringify(v), /drug|diagnos|prescri|national|Hassan/i);
  });
});
