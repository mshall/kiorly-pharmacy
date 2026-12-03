import assert from "node:assert/strict";
import { test } from "node:test";
import { lineRefund, restockable } from "./return-rules";

test("refund per line matches the API: unit price less the per-unit discount, to cents", () => {
  assert.equal(lineRefund({ unitPrice: "20.00", discount: "0.00", quantity: 3 }, 2), 40);
  assert.equal(lineRefund({ unitPrice: "10.00", discount: "3.00", quantity: 3 }, 1), 9);
  assert.equal(lineRefund({ unitPrice: "9.99", discount: "1.00", quantity: 3 }, 2), 19.31);
});
test("only plain stock can go back to the shelf", () => {
  assert.equal(restockable({ rxOnly: false, controlledSchedule: "NONE", coldChain: false }), true);
  assert.equal(restockable({ rxOnly: true }), false);
  assert.equal(restockable({ controlledSchedule: "SCHEDULE_4" }), false);
  assert.equal(restockable({ coldChain: true }), false);
});
