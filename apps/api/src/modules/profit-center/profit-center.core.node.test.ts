import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { assessQuote, compareQuotes, skuProfitability, lostSalesEstimate, proposeTransfers, findInvoiceDuplicates, invoiceFingerprint, recoveryActions } from "./profit-center.core";

describe("supplier quotes: effective acquisition cost", () => {
  it("ranks by effective cost, not by advertised price", () => {
    const r = compareQuotes([
      { supplierId: "A", unitPrice: 1000 },
      { supplierId: "B", unitPrice: 1100, discountPct: 15 },
      { supplierId: "C", unitPrice: 900, freight: 20000 },
    ], 100, null);
    assert.deepEqual(r.map((x) => x.supplierId), ["B", "A", "C"]);
    assert.equal(r[0].effectiveUnitCost, 935);
    assert.equal(r[2].effectiveUnitCost, 1100);
  });
  it("counts a rebate only when confirmed and says so", () => {
    const un = assessQuote({ supplierId: "A", unitPrice: 1000, rebatePct: 10 }, 10, null);
    assert.equal(un.effectiveUnitCost, 1000);
    assert.ok(un.notes.some((n) => n.includes("not confirmed")));
    const ok = assessQuote({ supplierId: "A", unitPrice: 1000, rebatePct: 10, rebateConfirmed: true }, 10, null);
    assert.equal(ok.effectiveUnitCost, 900);
  });
  it("never values payment terms without a configured cost of capital", () => {
    const a = assessQuote({ supplierId: "A", unitPrice: 1000, paymentTermsDays: 90 }, 10, null);
    assert.equal(a.effectiveUnitCost, 1000); assert.equal(a.basis, "ACTUAL");
    const b = assessQuote({ supplierId: "A", unitPrice: 1000, paymentTermsDays: 365 }, 10, 20);
    assert.equal(b.effectiveUnitCost, 800); assert.equal(b.basis, "ESTIMATE");
  });
  it("blocked, unavailable and below-minimum suppliers are listed last with a reason, never ranked", () => {
    const r = compareQuotes([{ supplierId: "Z", unitPrice: 1, blocked: true }, { supplierId: "Y", unitPrice: 1, available: false }, { supplierId: "X", unitPrice: 1, minOrderQty: 50 }, { supplierId: "A", unitPrice: 5 }], 10, null);
    assert.equal(r[0].supplierId, "A");
    assert.deepEqual(r.slice(1).map((x) => x.status).sort(), ["BELOW_MIN_ORDER", "BLOCKED", "UNAVAILABLE"]);
  });
  it("rounds up to whole packs and prices the packs", () => {
    const a = assessQuote({ supplierId: "A", unitPrice: 100, packSize: 12 }, 25, null);
    assert.equal(a.qty, 36); assert.equal(a.totalCost, 3600);
  });
});

describe("SKU profitability", () => {
  it("unknown cost is unknown, never a free item", () => {
    const [r] = skuProfitability([{ skuId: "S", units: 10, grossSales: 5000, discounts: 0, returns: 0, cogs: null }]);
    assert.equal(r.grossMargin, null); assert.equal(r.grossMarginPct, null); assert.equal(r.costComplete, false);
  });
  it("net sales subtract discounts and returns; contribution subtracts expiry loss; carrying cost makes it an estimate", () => {
    const [a] = skuProfitability([{ skuId: "S", units: 10, grossSales: 10000, discounts: 500, returns: 500, cogs: 6000, expiryLoss: 400 }]);
    assert.equal(a.netSales, 9000); assert.equal(a.grossMargin, 3000); assert.equal(a.grossMarginPct, 33.3); assert.equal(a.contribution, 2600); assert.equal(a.contributionBasis, "ACTUAL");
    const [b] = skuProfitability([{ skuId: "S", units: 10, grossSales: 10000, discounts: 0, returns: 0, cogs: 6000, carryingCost: 100 }]);
    assert.equal(b.contributionBasis, "ESTIMATE"); assert.equal(b.contribution, 3900);
  });
  it("no net sales gives no percentage", () => {
    const [r] = skuProfitability([{ skuId: "S", units: 1, grossSales: 100, discounts: 100, returns: 0, cogs: 50 }]);
    assert.equal(r.grossMarginPct, null);
  });
});

describe("lost sales estimate", () => {
  it("is an estimate from stocked days only and refuses a thin history", () => {
    assert.deepEqual(lostSalesEstimate({ stockoutDays: 5, daysAvailable: 25, unitsSoldWhileAvailable: 50, unitMargin: 200 }), { estimatedUnits: 10, estimatedMargin: 2000, basis: "ESTIMATE", reason: undefined });
    const thin = lostSalesEstimate({ stockoutDays: 5, daysAvailable: 3, unitsSoldWhileAvailable: 30, unitMargin: 200 });
    assert.equal(thin.estimatedUnits, null);
  });
  it("no stockout days means nothing lost", () => {
    assert.equal(lostSalesEstimate({ stockoutDays: 0, daysAvailable: 30, unitsSoldWhileAvailable: 10, unitMargin: 1 }).estimatedUnits, 0);
  });
});

describe("branch redistribution proposals", () => {
  const opts = { targetCoverDays: 14, transitDays: 1, minShelfDaysAfterTransit: 30, sameLegalEntity: true };
  it("moves units at expiry risk to a branch that will run short, never beyond the need", () => {
    const t = proposeTransfers([
      { branchId: "A", sellable: 100, dailyDemand: 1, atExpiryRisk: 60, shelfDaysLeft: 70 },
      { branchId: "B", sellable: 2, dailyDemand: 3, atExpiryRisk: 0, shelfDaysLeft: 200 },
    ], opts);
    assert.deepEqual(t, [{ fromBranchId: "A", toBranchId: "B", qty: 40, reason: "EXPIRY_RISK", requiresApproval: true, basis: "ESTIMATE" }]);
  });
  it("does not move stock that would arrive with too little shelf life", () => {
    assert.deepEqual(proposeTransfers([
      { branchId: "A", sellable: 100, dailyDemand: 1, atExpiryRisk: 60, shelfDaysLeft: 20 },
      { branchId: "B", sellable: 0, dailyDemand: 3, atExpiryRisk: 0, shelfDaysLeft: 0 },
    ], opts), []);
  });
  it("proposes nothing across legal entities", () => {
    assert.deepEqual(proposeTransfers([{ branchId: "A", sellable: 100, dailyDemand: 1, atExpiryRisk: 60, shelfDaysLeft: 70 }, { branchId: "B", sellable: 0, dailyDemand: 3, atExpiryRisk: 0, shelfDaysLeft: 0 }], { ...opts, sameLegalEntity: false }), []);
  });
  it("a branch is never both donor and receiver of the same proposal", () => {
    const t = proposeTransfers([{ branchId: "A", sellable: 0, dailyDemand: 2, atExpiryRisk: 0, shelfDaysLeft: 100 }], opts);
    assert.deepEqual(t, []);
  });
});

describe("duplicate supplier invoices", () => {
  const ex = [{ supplierId: "S1", invoiceNo: "INV-001", total: 50000, date: "2026-12-01" }];
  it("same supplier and number is a duplicate even when typed differently or with another total", () => {
    assert.equal(findInvoiceDuplicates(ex, { supplierId: "S1", invoiceNo: " inv 001 ", total: 51000, date: "2026-12-02" }).kind, "DUPLICATE");
  });
  it("same supplier, total and date under a new number is only a suspect", () => {
    assert.equal(findInvoiceDuplicates(ex, { supplierId: "S1", invoiceNo: "INV-002", total: 50000, date: "2026-12-01" }).kind, "SUSPECT");
  });
  it("another supplier with the same number is not a duplicate", () => {
    assert.equal(findInvoiceDuplicates(ex, { supplierId: "S2", invoiceNo: "INV-001", total: 50000, date: "2026-12-01" }).kind, "NONE");
  });
  it("fingerprint ignores spacing and case", () => {
    assert.equal(invoiceFingerprint({ supplierId: "S", invoiceNo: "a-1", total: 1, date: "2026-01-01T10:00" }), invoiceFingerprint({ supplierId: "S", invoiceNo: " A 1", total: 1, date: "2026-01-01" }));
  });
});

describe("expiry and dead-stock recovery actions", () => {
  const base = { rxOnly: false, controlled: false, otc: true, daysToExpiry: 60, quarantinedOrRecalled: false, supplierReturnWindowDaysLeft: null, otherBranchHasDemand: false, sameLegalEntityBranches: true };
  it("never promotes prescription or controlled medicines", () => {
    assert.ok(!recoveryActions({ ...base, rxOnly: true, otc: false }).includes("PROMOTION"));
    assert.ok(!recoveryActions({ ...base, controlled: true }).includes("PROMOTION"));
    assert.deepEqual(recoveryActions({ ...base, rxOnly: true, otc: false }), ["INVESTIGATE"]);
  });
  it("an unknown return window is not a return recommendation", () => {
    assert.ok(!recoveryActions(base).includes("SUPPLIER_RETURN"));
    assert.equal(recoveryActions({ ...base, supplierReturnWindowDaysLeft: 10 })[0], "SUPPLIER_RETURN");
  });
  it("expired, quarantined or recalled stock is blocked from sale and transfer", () => {
    for (const x of [{ daysToExpiry: -1 }, { quarantinedOrRecalled: true }]) {
      const a = recoveryActions({ ...base, ...x, otherBranchHasDemand: true });
      assert.equal(a[0], "BLOCK_SALE"); assert.ok(!a.includes("BRANCH_TRANSFER") && !a.includes("PROMOTION"));
    }
  });
  it("transfer only inside one legal entity and only where another branch has demand", () => {
    assert.ok(recoveryActions({ ...base, otherBranchHasDemand: true }).includes("BRANCH_TRANSFER"));
    assert.ok(!recoveryActions({ ...base, otherBranchHasDemand: true, sameLegalEntityBranches: false }).includes("BRANCH_TRANSFER"));
  });
});
