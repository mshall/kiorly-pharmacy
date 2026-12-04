import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { adjudicationState, allocate, formularyFor, quote, type FormularyRow } from "./insurance.core";

const row = (o: Partial<FormularyRow>): FormularyRow => ({ drugId: "d1", planId: null, status: "COVERED", contractedPrice: "40.00", validFrom: "2027-01-01", validTo: null, ...o });
const plan = { planRef: "p1", coverageBps: 8000, copayMinor: 1000 };
const base = { payerRef: "pay", on: "2027-06-01", preauthCovered: () => false, eligibilityUsable: true };

describe("P07 formulary and insured quote", () => {
  it("a plan row beats the payer-wide row; rows outside their dates are ignored", () => {
    const rows = [row({ contractedPrice: "40.00" }), row({ planId: "p1", contractedPrice: "35.00" }), row({ planId: "p1", contractedPrice: "30.00", validFrom: "2027-07-01" })];
    assert.equal(formularyFor(rows, "d1", "p1", "2027-06-01")?.contractedPrice, "35.00");
    assert.equal(formularyFor(rows, "d1", "p2", "2027-06-01")?.contractedPrice, "40.00");
    assert.equal(formularyFor(rows, "d1", "p1", "2027-07-02")?.contractedPrice, "30.00");
  });
  it("payer share on the contracted price with the copay once; payer + patient = sale total exactly; the patient pays the price difference", () => {
    // 2 x shelf 50.00 = 100.00 sold, contracted 40.00 -> billable 80.00; payer = (80 - 10 copay) x 80% = 56.00
    const q = quote({ ...base, lines: [{ drugId: "d1", quantity: 2, soldMinor: 10000 }], formulary: [row({})], plan });
    assert.deepEqual([q.payerMinor, q.patientMinor, q.totalMinor], [5600, 4400, 10000]);
    assert.deepEqual(q.lines[0]!.problems, ["PATIENT_PAYS_PRICE_DIFFERENCE"]);
  });
  it("excluded, unlisted and pre-authorisation medicines without an approval are not covered; eligibility not usable covers nothing", () => {
    const lines = [{ drugId: "ex", quantity: 1, soldMinor: 2000 }, { drugId: "nl", quantity: 1, soldMinor: 2000 }, { drugId: "pa", quantity: 1, soldMinor: 2000 }];
    const f = [row({ drugId: "ex", status: "EXCLUDED", contractedPrice: null }), row({ drugId: "pa", status: "PREAUTH", contractedPrice: "20.00" })];
    const q = quote({ ...base, lines, formulary: f, plan });
    assert.deepEqual(q.lines.map((l) => [l.covered, l.problems]), [[false, ["SERVICE_EXCLUDED"]], [false, ["NOT_ON_FORMULARY"]], [false, ["PREAUTH_MISSING"]]]);
    assert.equal(q.payerMinor, 0);
    const withPa = quote({ ...base, lines, formulary: f, plan, preauthCovered: (d) => d === "pa" });
    assert.equal(withPa.payerMinor, Math.floor((2000 - 1000) * 0.8));
    assert.equal(quote({ ...base, eligibilityUsable: false, lines, formulary: f, plan, preauthCovered: () => true }).payerMinor, 0);
  });
  it("no contracted price is flagged and the sold amount is billed (never zero); the annual limit caps the payer", () => {
    const q = quote({ ...base, lines: [{ drugId: "d1", quantity: 1, soldMinor: 5000 }], formulary: [row({ contractedPrice: null })], plan: { ...plan, remainingLimitMinor: 1500 } });
    assert.deepEqual(q.lines[0]!.problems, ["NO_CONTRACTED_PRICE"]);
    assert.deepEqual([q.payerMinor, q.limitedBy], [1500, "ANNUAL_LIMIT"]);
  });
  it("allocation of the payer share over covered lines sums exactly", () => {
    const a = allocate(1001, [{ drugId: "a", quantity: 1, billableMinor: 333, covered: true }, { drugId: "b", quantity: 1, billableMinor: 333, covered: true }, { drugId: "c", quantity: 1, billableMinor: 999, covered: false }, { drugId: "d", quantity: 1, billableMinor: 334, covered: true }]);
    assert.equal(a.reduce((x, y) => x + y.amountMinor, 0), 1001);
    assert.deepEqual(a.map((x) => x.drugId), ["a", "b", "d"]);
  });
  it("adjudication state: all approved, part approved, none approved; approvals capped at the claimed amount", () => {
    const items = [{ amountMinor: 1000 }, { amountMinor: 500 }];
    assert.equal(adjudicationState(items, [1000, 500]).status, "APPROVED");
    assert.deepEqual(adjudicationState(items, [1200, 100]), { status: "PARTIALLY_APPROVED", approvedMinor: [1000, 100], total: 1100 });
    assert.equal(adjudicationState(items, [0, 0]).status, "REJECTED");
    assert.throws(() => adjudicationState(items, [1]), /One approved amount per item/);
  });
});
