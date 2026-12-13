import { test } from "node:test";
import assert from "node:assert/strict";
import { fiDetectors } from "@kiorly/engines";

/**
 * Known problems injected among normal records (V4.3 100), judged by the shared detectors. Every record is synthetic and labelled up front:
 * "problem" must be found, "normal" must not. This qualifies the rules on fixtures; it says nothing about how often real data holds these problems.
 */
const ref = (id: string) => ({ ref: { sourceType: "fixture", sourceId: id } });
const PROBLEMS = new Set<string>();
const NORMAL = new Set<string>();
const bad = <T>(id: string, rest: T) => (PROBLEMS.add(id), { ...ref(id), ...rest });
const ok = <T>(id: string, rest: T) => (NORMAL.add(id), { ...ref(id), ...rest });

const input = {
  performedServices: [bad("svc-unbilled", { serviceCode: "S1", performedOn: "2027-01-05" }), ok("svc-billed", { serviceCode: "S1", performedOn: "2027-01-05", invoiceRef: "i1" }), ok("svc-free", { serviceCode: "S1", performedOn: "2027-01-05", nonBillableReason: "follow-up" }), ok("svc-future", { serviceCode: "S1", performedOn: "2027-03-01" })],
  billedLines: [bad("line-under", { serviceCode: "S1", billedMinor: 900, listPriceMinor: 1000 }), ok("line-list", { serviceCode: "S1", billedMinor: 1000, listPriceMinor: 1000 }), ok("line-override", { serviceCode: "S1", billedMinor: 800, listPriceMinor: 1000, approvedOverride: true })],
  discounts: [bad("disc-over", { discountBps: 2000, limitBps: 1000, amountMinor: 200, approved: false }), ok("disc-limit", { discountBps: 1000, limitBps: 1000, amountMinor: 100, approved: false }), ok("disc-approved", { discountBps: 3000, limitBps: 1000, amountMinor: 300, approved: true })],
  payments: [bad("pay-open", { amountMinor: 5000, allocatedMinor: 4000, receivedOn: "2027-01-02" }), ok("pay-full", { amountMinor: 5000, allocatedMinor: 5000, receivedOn: "2027-01-02" })],
  refunds: [bad("ref-dup-a", { paymentId: "p1", amountMinor: 100, paymentAmountMinor: 500 }), bad("ref-dup-b", { paymentId: "p1", amountMinor: 100, paymentAmountMinor: 500 }), ok("ref-single", { paymentId: "p2", amountMinor: 100, paymentAmountMinor: 500 }), ok("ref-part-a", { paymentId: "p3", amountMinor: 100, paymentAmountMinor: 500 }), ok("ref-part-b", { paymentId: "p3", amountMinor: 150, paymentAmountMinor: 500 })],
  claims: [bad("claim-late-draft", { amountMinor: 700, state: "DRAFT" as const, submitBy: "2027-01-01" }), bad("claim-late-paid", { amountMinor: 700, state: "SUBMITTED" as const, expectedPaymentBy: "2027-01-01" }), ok("claim-due-later", { amountMinor: 700, state: "SUBMITTED" as const, expectedPaymentBy: "2027-06-01" }), ok("claim-paid", { amountMinor: 700, state: "PAID" as const, expectedPaymentBy: "2027-01-01" })],
  supplierPrices: [bad("price-up", { itemRef: "d1", priorUnitMinor: 100, unitMinor: 130 }), ok("price-small", { itemRef: "d2", priorUnitMinor: 100, unitMinor: 105 }), ok("price-down", { itemRef: "d3", priorUnitMinor: 100, unitMinor: 80 })],
  inventoryAdjustments: [bad("stock-expired", { itemRef: "d1", quantity: -5, reason: "EXPIRED", unitCostMinor: 100 }), bad("stock-count", { itemRef: "d2", quantity: -2, reason: "COUNT_LOSS", unitCostMinor: null }), ok("stock-sold", { itemRef: "d1", quantity: -5, reason: "SALE", unitCostMinor: 100 }), ok("stock-gain", { itemRef: "d1", quantity: 5, reason: "COUNT_LOSS", unitCostMinor: 100 })],
  serviceEconomics: [bad("econ-loss", { serviceCode: "S2", priceMinor: 100, directCostMinor: 150, volume: 3 }), ok("econ-profit", { serviceCode: "S3", priceMinor: 200, directCostMinor: 150, volume: 3 }), ok("econ-unknown", { serviceCode: "S4", priceMinor: 100, directCostMinor: null, volume: 3 })],
  resources: [bad("res-idle", { resourceRef: "r1", availableMinutes: 1000, usedMinutes: 100 }), ok("res-busy", { resourceRef: "r2", availableMinutes: 1000, usedMinutes: 800 }), ok("res-unknown", { resourceRef: "r3", availableMinutes: 0, usedMinutes: 0 })],
};

test("injected problems: every one is found and no normal record is flagged", () => {
  const result = fiDetectors.runDetectors({ orgRef: "o", currency: "EGP", asOf: "2027-02-01" }, input);
  const flagged = new Set(result.findings.flatMap((f) => f.evidence.map((e) => e.sourceId)));
  const truePositive = [...flagged].filter((id) => PROBLEMS.has(id));
  const recall = truePositive.length / PROBLEMS.size, precision = truePositive.length / flagged.size;
  assert.deepEqual({ missed: [...PROBLEMS].filter((id) => !flagged.has(id)), falseAlarms: [...flagged].filter((id) => NORMAL.has(id)) }, { missed: [], falseAlarms: [] });
  assert.deepEqual([precision, recall], [1, 1]);
  assert.equal(new Set(result.findings.map((f) => f.ruleId)).size, 10, "all ten rules took part");
  assert.deepEqual(result.notChecked, []);
});

test("no source supplied is reported as not checked, not as nothing found", () => {
  const result = fiDetectors.runDetectors({ orgRef: "o", currency: "EGP", asOf: "2027-02-01" }, {});
  assert.equal(result.findings.length, 0);
  assert.equal(result.notChecked.length, 10);
});
