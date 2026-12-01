import { test } from "node:test";
import assert from "node:assert/strict";
import { threeWayMatch } from "./three-way-match";

const po = [{ drugId: "d1", qtyOrdered: 100, unitCost: "10.00" }, { drugId: "d2", qtyOrdered: 50, unitCost: "4.00" }];
const kinds = (r: ReturnType<typeof threeWayMatch>) => r.problems.map((p) => p.kind).sort();

test("a clean receipt and invoice match", () => {
  const r = threeWayMatch(po, [{ invoiceNo: "I1", invoiceTotal: "1200.00", lines: [{ drugId: "d1", quantity: 100, unitCost: "10.00" }, { drugId: "d2", quantity: 50, unitCost: "4.00" }] }]);
  assert.equal(r.ok, true); assert.equal(r.orderedValue, "1200.00"); assert.equal(r.receivedValue, "1200.00"); assert.equal(r.invoicedValue, "1200.00");
});
test("over-received, unknown item, higher cost and an inflated invoice are each reported", () => {
  const r = threeWayMatch(po, [{ invoiceTotal: "2000.00", lines: [{ drugId: "d1", quantity: 120, unitCost: "11.00" }, { drugId: "d9", quantity: 1, unitCost: "1.00" }, { drugId: "d2", quantity: 50, unitCost: "4.00" }] }]);
  assert.deepEqual(kinds(r), ["COST_ABOVE_PO", "INVOICE_ABOVE_RECEIVED_VALUE", "NOT_ON_PO", "OVER_RECEIVED"]);
});
test("partial receipt is flagged, several receipts add up, a missing invoice is flagged", () => {
  const two = threeWayMatch(po, [{ invoiceTotal: "600.00", lines: [{ drugId: "d1", quantity: 50, unitCost: "10.00" }, { drugId: "d2", quantity: 25, unitCost: "4.00" }] }, { invoiceTotal: "600.00", lines: [{ drugId: "d1", quantity: 50, unitCost: "10.00" }, { drugId: "d2", quantity: 25, unitCost: "4.00" }] }]);
  assert.equal(two.ok, true);
  const part = threeWayMatch(po, [{ invoiceTotal: "500.00", lines: [{ drugId: "d1", quantity: 50, unitCost: "10.00" }] }]);
  assert.deepEqual(kinds(part), ["NOT_FULLY_RECEIVED", "NOT_FULLY_RECEIVED"]);
  assert.deepEqual(kinds(threeWayMatch(po, [{ lines: [{ drugId: "d1", quantity: 100, unitCost: "10.00" }, { drugId: "d2", quantity: 50, unitCost: "4.00" }] }])), ["NO_INVOICE"]);
});
test("nothing received yet is not a problem, a one-cent difference is within tolerance, money stays exact", () => {
  assert.equal(threeWayMatch(po, []).ok, true);
  const r = threeWayMatch(po, [{ invoiceTotal: "1200.01", lines: [{ drugId: "d1", quantity: 100, unitCost: "10.00" }, { drugId: "d2", quantity: 50, unitCost: "4.00" }] }]);
  assert.equal(r.ok, true);
  const f = threeWayMatch([{ drugId: "x", qtyOrdered: 3, unitCost: "0.10" }], [{ invoiceTotal: "0.30", lines: [{ drugId: "x", quantity: 3, unitCost: "0.10" }] }]);
  assert.equal(f.ok, true); assert.equal(f.receivedValue, "0.30"); // 3 x 0.10 is exactly 0.30, not 0.30000000000000004
});
