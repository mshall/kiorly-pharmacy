import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { allocateLanded, apportion, bonusLineCost, consignmentPayable, valuation, weightedAverageCost } from "./costing.core";

const s = (x: unknown) => String(x);

describe("S06-R022 bonus quantities lower the unit cost, never the paid total", () => {
  it("10 paid + 2 free at 12.00 each: paid 120.00, 12 units arrive, unit cost 10.00", () => {
    const r = bonusLineCost({ paidQty: 10, bonusQty: 2, unitPrice: "12.00" });
    assert.equal(s(r.paid), "120"); assert.equal(r.receivedQty, 12); assert.equal(r.effectiveUnitCost.toFixed(2), "10.00");
  });
  it("a discount applies to the paid units only; no bonus = plain discounted price", () => {
    assert.equal(bonusLineCost({ paidQty: 10, bonusQty: 0, unitPrice: "10.00", discountPct: "10" }).effectiveUnitCost.toFixed(2), "9.00");
    assert.equal(bonusLineCost({ paidQty: 10, bonusQty: 5, unitPrice: "10.00", discountPct: "10" }).effectiveUnitCost.toFixed(2), "6.00");
  });
  it("rejects nonsense quantities and discounts", () => {
    assert.throws(() => bonusLineCost({ paidQty: 0, bonusQty: 1, unitPrice: 1 }), RangeError);
    assert.throws(() => bonusLineCost({ paidQty: 1, bonusQty: -1, unitPrice: 1 }), RangeError);
    assert.throws(() => bonusLineCost({ paidQty: 1, bonusQty: 1, unitPrice: 1, discountPct: 101 }), RangeError);
  });
});

describe("S06-R032 landed cost: charges are spread so the parts add up to the whole", () => {
  it("apportion never creates or loses a cent", () => {
    const parts = apportion("100.00", [1, 1, 1]);
    assert.deepEqual(parts.map((p) => p.toFixed(2)), ["33.34", "33.33", "33.33"]);
    assert.equal(parts.reduce((a, b) => a.plus(b)).toFixed(2), "100.00");
    assert.throws(() => apportion("10", [0, 0]), RangeError);
  });
  it("freight by value and handling by quantity are added to each line; the unit cost carries them", () => {
    const r = allocateLanded([{ id: "a", qty: 10, value: "100.00" }, { id: "b", qty: 40, value: "300.00" }], [{ name: "freight", amount: "40.00", basis: "VALUE" }, { name: "handling", amount: "5.00", basis: "QUANTITY" }]);
    assert.deepEqual(r.map((x) => [x.id, x.extra.toFixed(2), x.landedTotal.toFixed(2), x.landedUnitCost.toFixed(2)]), [["a", "11.00", "111.00", "11.10"], ["b", "34.00", "334.00", "8.35"]]);
    assert.equal(r[0]!.extra.plus(r[1]!.extra).toFixed(2), "45.00", "extras add up to the charges");
  });
  it("S06-R032 a charge split by weight follows the weights, parts add up, and a missing weight is refused", () => {
    const r = allocateLanded([{ id: "a", qty: 10, value: "100.00", weight: "1.5" }, { id: "b", qty: 10, value: "100.00", weight: "4.5" }], [{ name: "air freight", amount: "60.00", basis: "WEIGHT" }]);
    assert.deepEqual(r.map((x) => x.extra.toFixed(2)), ["15.00", "45.00"]);
    assert.throws(() => allocateLanded([{ id: "a", qty: 1, value: 1, weight: 1 }, { id: "b", qty: 1, value: 1 }], [{ name: "f", amount: 1, basis: "WEIGHT" }]), RangeError);
  });
  it("rejects an empty delivery, a negative charge and a zero quantity", () => {
    assert.throws(() => allocateLanded([], []), RangeError);
    assert.throws(() => allocateLanded([{ id: "a", qty: 1, value: 1 }], [{ name: "x", amount: -1, basis: "VALUE" }]), RangeError);
    assert.throws(() => allocateLanded([{ id: "a", qty: 0, value: 1 }], []), RangeError);
  });
});

describe("S06-R033 weighted average cost, S06-R034 valuation", () => {
  it("weights each lot by its quantity; empty or zero stock has no cost instead of dividing by zero", () => {
    assert.equal(weightedAverageCost([{ id: "1", qty: 3, unitCost: "10.00" }, { id: "2", qty: 7, unitCost: "20.00" }])!.toFixed(2), "17.00");
    assert.equal(weightedAverageCost([]), null);
    assert.equal(weightedAverageCost([{ id: "1", qty: 0, unitCost: "10.00" }]), null);
  });
  it("a negative on-hand lot (approved negative stock) does not drag the average", () => {
    assert.equal(weightedAverageCost([{ id: "1", qty: -5, unitCost: "99.00" }, { id: "2", qty: 4, unitCost: "10.00" }])!.toFixed(2), "10.00");
  });
  it("valuation separates owned stock from consigned stock held for a supplier", () => {
    const v = valuation([{ id: "1", qty: 10, unitCost: "5.00" }, { id: "2", qty: 4, unitCost: "50.00", ownership: "CONSIGNED" }]);
    assert.deepEqual([v.ownedValue.toFixed(2), v.consignedValue.toFixed(2), v.ownedQty, v.consignedQty], ["50.00", "200.00", 10, 4]);
    assert.equal(v.weightedAverage!.toFixed(2), "17.86");
  });
});

describe("S06-R025 consignment ownership: pay for what sold, return what did not", () => {
  it("the supplier is owed only for consigned units sold; owned lots never create a payable; unsold consigned units are returnable", () => {
    const r = consignmentPayable([
      { id: "c1", qty: 6, soldQty: 4, unitCost: "25.00", ownership: "CONSIGNED" },
      { id: "c2", qty: 0, soldQty: 10, unitCost: "2.50", ownership: "CONSIGNED" },
      { id: "o1", qty: 9, soldQty: 100, unitCost: "9.00" },
    ]);
    assert.equal(r.payable.toFixed(2), "125.00");
    assert.deepEqual(r.returnable, [{ id: "c1", qty: 6 }]);
    assert.throws(() => consignmentPayable([{ id: "x", qty: 1, soldQty: -1, unitCost: 1, ownership: "CONSIGNED" }]), RangeError);
  });
});
