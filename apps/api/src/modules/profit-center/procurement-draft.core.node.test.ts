import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { draftLine, type DraftInput } from "./procurement-draft.core";

const base: DraftInput = { drugId: "d1", name: "Paracetamol", onHand: 5, onOrder: 0, avgDailyDemand: 4, leadDays: 3, minQty: 20, maxQty: 100, shortDatedQty: 0, currency: "EGP", today: "2026-12-12", supplierCosts: [{ supplierId: "s1", unitMinor: 1000, active: true, leadDays: 2 }, { supplierId: "s2", unitMinor: 900, active: false, leadDays: 2 }], duplicateOfOpenOrder: false, approvalsRequiredByTier: 1 };

describe("draft-only procurement", () => {
  it("recommends a reorder and picks the cheapest approved supplier, never an inactive one", () => {
    const l = draftLine(base);
    assert.equal(l.status, "REORDER"); assert.equal(l.supplierId, "s1"); assert.ok(l.qty > 0);
    assert.equal(l.totalMinor, l.qty * 1000); assert.equal(l.priceBasis, "LAST_RECEIVED_COST");
  });
  it("can never reach AUTO_SUBMIT", () => {
    assert.notEqual(draftLine(base).authority, "AUTO_SUBMIT");
    assert.notEqual(draftLine({ ...base, approvalsRequiredByTier: 0 }).authority, "AUTO_SUBMIT");
  });
  it("blocks when no approved supplier has a known cost", () => {
    const l = draftLine({ ...base, supplierCosts: [{ supplierId: "s2", unitMinor: 900, active: false, leadDays: 2 }] });
    assert.equal(l.authority, "BLOCKED"); assert.equal(l.supplierId, null); assert.equal(l.totalMinor, null);
  });
  it("makes no order when stock is sufficient", () => {
    const l = draftLine({ ...base, onHand: 500 });
    assert.equal(l.qty, 0);
  });
  it("a duplicate of an open order is not drafted for submission", () => {
    assert.notEqual(draftLine({ ...base, duplicateOfOpenOrder: true }).authority, "AUTO_SUBMIT");
  });
});
