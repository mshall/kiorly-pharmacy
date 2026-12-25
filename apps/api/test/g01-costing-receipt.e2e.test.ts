// W317 (G01 S06 R022 bonus, R023 rebate, R025 consignment, R032 landed cost, R033 weighted average): the costing core wired into goods receipt.
// Real Postgres, the real Nest app. Runs on a pool of ONE connection (W256 rule): any read of tenant settings, flags or lots through the shared pool while the receiving
// transaction holds the only connection would stall and fail here. Synthetic data only.
process.env.DB_POOL_MAX = "1";
{ const u = new URL(process.env.DATABASE_URL!); u.searchParams.set("connect_timeout", "4"); u.searchParams.set("pool_timeout", "4"); process.env.DATABASE_URL = u.toString(); }

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, isoDate, key, ledgerOnHand, openShift, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import type { FlagSnapshot } from "../src/feature-flags/flag-snapshot";

const FLAG = "pharmacy.receiving_costing";
const off = (): FlagSnapshot => ({ product: "kiorly-pharmacy", version: Date.now(), generatedAt: new Date().toISOString(), flags: [{ key: FLAG, class: "Module", launchLocked: false, gateSatisfied: false, scopes: ["global"], dependsOn: ["pharmacy.module"], values: { global: "OFF" } }] } as never);

describe("G01 S06: costing core wired into goods receipt", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); await openShift(t, f, "100.00"); });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });
  const owner = (fx: Fixture = f) => auth(fx.users.owner.token);
  const supplier = async (fx: Fixture = f, terms: Record<string, unknown> = {}) => {
    const s = await t.http.post("/api/v1/suppliers").set(owner(fx)).send({ name: `Sup ${key()}` });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    if (Object.keys(terms).length) assert.equal((await t.http.patch(`/api/v1/suppliers/${s.body.id}`).set(owner(fx)).send(terms)).status, 200);
    return s.body.id as string;
  };
  const balance = async (id: string) => (await t.prisma.supplier.findUniqueOrThrow({ where: { id } })).balance.toString();
  const receipt = (body: Record<string, unknown>, fx: Fixture = f) => t.http.post("/api/v1/inventory/receipts").set(owner(fx)).send({ branchId: fx.branchId, ...body });
  const lot = (id: string) => t.prisma.stockLot.findUniqueOrThrow({ where: { id } });
  const line = (drugId: string, o: Record<string, unknown> = {}) => ({ drugId, lotNumber: `L-${key().slice(-6)}`, expiryDate: isoDate(365), quantity: 10, unitCost: "12.00", ...o });
  const cost = (x: { unitCost: { toString(): string } }) => x.unitCost.toString();

  it("R022 bonus: 10 paid + 2 free at 12.00 = 12 units at 10.00 each; payable is what was paid (120), the movement and lot carry 12", async () => {
    const drug = await seedDrug(t, f); const sup = await supplier();
    const r = await receipt({ supplierId: sup, invoiceNo: `INV-${key()}`, lines: [line(drug.id, { bonusQty: 2 })] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const l = await lot(r.body.lines[0].lotId);
    assert.deepEqual([l.qtyOnHand, cost(l)], [12, "10"]);
    assert.equal(await ledgerOnHand(t.prisma, l.id), 12);
    assert.equal(await balance(sup), "120", "bonus units are free: the supplier is owed 10 x 12.00");
    const gl = await t.prisma.goodsReceiptLine.findFirstOrThrow({ where: { receiptId: r.body.id } });
    assert.deepEqual([gl.quantity, gl.paidQty, gl.bonusQty, gl.capitalisedCost!.toString()], [12, 10, 2, "120"]);
  });

  it("R033 weighted average: a second receipt of the same lot at another cost blends the lot cost; a different lot is valued by the weighted average across lots", async () => {
    const drug = await seedDrug(t, f); const lotNumber = `WA-${key().slice(-5)}`;
    const a = await receipt({ lines: [line(drug.id, { lotNumber, quantity: 10, bonusQty: 2 })] });
    assert.equal(cost(await lot(a.body.lines[0].lotId)), "10");
    const b = await receipt({ lines: [line(drug.id, { lotNumber, quantity: 12, unitCost: "14.00" })] });
    assert.equal(b.status, 201, JSON.stringify(b.body));
    const l = await lot(b.body.lines[0].lotId);
    assert.deepEqual([l.qtyOnHand, cost(l)], [24, "12"], "(12 x 10.00 + 12 x 14.00) / 24");
    const c = await receipt({ lines: [line(drug.id, { quantity: 8, unitCost: "20.00" })] });
    assert.equal(c.status, 201);
    const v = await t.http.get(`/api/v1/inventory/valuation?drugId=${drug.id}`).set(owner());
    assert.equal(v.status, 200, JSON.stringify(v.body));
    assert.deepEqual([v.body.ownedQty, v.body.ownedValue, v.body.weightedAverage], [32, "448.00", "14.00"], "(24 x 12.00 + 8 x 20.00) / 32");
  });

  it("R023 rebate: when the supplier terms say so the rebate lowers the lot cost, the invoice stays whole; terms off = no effect", async () => {
    const drug = await seedDrug(t, f);
    const withTerms = await supplier(f, { rebatePct: "5", rebateInLotCost: true });
    const r = await receipt({ supplierId: withTerms, invoiceNo: `INV-${key()}`, lines: [line(drug.id, { quantity: 100, unitCost: "10.00" })] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(cost(await lot(r.body.lines[0].lotId)), "9.5", "1000.00 less 5% = 950.00 over 100 units");
    assert.equal(await balance(withTerms), "1000", "the supplier invoice is paid in full; the rebate is not a discount on the invoice");
    const gl = await t.prisma.goodsReceiptLine.findFirstOrThrow({ where: { receiptId: r.body.id } });
    assert.deepEqual([gl.rebateAmount.toString(), gl.capitalisedCost!.toString()], ["50", "950"]);
    const noTerms = await supplier(f, { rebatePct: "5", rebateInLotCost: false });
    const r2 = await receipt({ supplierId: noTerms, lines: [line(drug.id, { quantity: 100, unitCost: "10.00" })] });
    assert.equal(cost(await lot(r2.body.lines[0].lotId)), "10");
  });

  it("R032 landed cost: freight by value and handling by quantity are added to the lots exactly; the carrier charges are not on the supplier invoice", async () => {
    const d1 = await seedDrug(t, f), d2 = await seedDrug(t, f); const sup = await supplier();
    const r = await receipt({ supplierId: sup, invoiceNo: `INV-${key()}`, landedCharges: [{ name: "freight", amount: "40.00", basis: "VALUE" }, { name: "handling", amount: "5.00", basis: "QUANTITY" }],
      lines: [line(d1.id, { quantity: 10, unitCost: "10.00" }), line(d2.id, { quantity: 40, unitCost: "7.50" })] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual([cost(await lot(r.body.lines[0].lotId)), cost(await lot(r.body.lines[1].lotId))], ["11.1", "8.35"]);
    assert.equal(await balance(sup), "400", "goods only: 100 + 300");
    const rc = await t.prisma.goodsReceipt.findUniqueOrThrow({ where: { id: r.body.id }, include: { lines: { orderBy: [{ lineNo: "asc" }, { id: "asc" }] } } });
    assert.deepEqual([rc.landedTotal.toString(), rc.costingApplied, rc.lines.map((x) => x.landedExtra.toString())], ["45", true, ["11", "34"]], "the parts add up to the charges");
  });

  it("R032 landed cost by weight follows the line weights; a missing weight is refused before anything is written", async () => {
    const d1 = await seedDrug(t, f), d2 = await seedDrug(t, f);
    const before = await t.prisma.goodsReceipt.count({ where: { orgId: f.orgId } });
    const bad = await receipt({ landedCharges: [{ name: "air freight", amount: "60.00", basis: "WEIGHT" }], lines: [line(d1.id, { weightKg: "1.5" }), line(d2.id)] });
    assert.deepEqual([bad.status, bad.body.code], [400, "LANDED_BASIS_INVALID"]);
    assert.equal(await t.prisma.goodsReceipt.count({ where: { orgId: f.orgId } }), before, "no half receipt");
    const ok = await receipt({ landedCharges: [{ name: "air freight", amount: "60.00", basis: "WEIGHT" }], lines: [line(d1.id, { quantity: 10, unitCost: "10.00", weightKg: "1.5" }), line(d2.id, { quantity: 10, unitCost: "10.00", weightKg: "4.5" })] });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.deepEqual([cost(await lot(ok.body.lines[0].lotId)), cost(await lot(ok.body.lines[1].lotId))], ["11.5", "14.5"], "15.00 and 45.00 over 10 units each");
  });

  it("R025 consignment: received stock is on the shelf and FEFO-pickable but owns nothing; the supplier is owed only when units are sold; unsold units go back for no credit", async () => {
    const drug = await seedDrug(t, f, { price: "80.00" }); const sup = await supplier();
    const r = await receipt({ supplierId: sup, invoiceNo: `CONS-${key()}`, lines: [line(drug.id, { quantity: 20, unitCost: "50.00", ownership: "CONSIGNED" })] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const l = await lot(r.body.lines[0].lotId);
    assert.deepEqual([l.ownership, l.qtyOnHand, l.status, cost(l), l.settleUnitCost!.toString()], ["CONSIGNED", 20, "AVAILABLE", "50", "50"]);
    assert.equal(await balance(sup), "0", "no payable on receipt");
    assert.equal(await t.prisma.supplierLedgerEntry.count({ where: { orgId: f.orgId, supplierId: sup } }), 0);
    const val = (await t.http.get(`/api/v1/inventory/valuation?drugId=${drug.id}`).set(owner())).body;
    assert.deepEqual([val.ownedQty, val.ownedValue, val.consignedQty, val.consignedValue], [0, "0.00", 20, "1000.00"], "held for the supplier, not an asset");
    const rep = await t.http.get("/api/v1/reports/stock-valuation").set(owner());
    assert.ok(!(JSON.stringify(rep.body).includes(drug.brandName)), "the stock valuation report leaves consigned stock out");
    const sale = await t.http.post("/api/v1/pos/sales").set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), lines: [{ drugId: drug.id, quantity: 3 }], payments: [{ method: "CASH", amount: "240.00" }] });
    assert.equal(sale.status, 201, JSON.stringify(sale.body));
    assert.equal(await balance(sup), "150", "3 sold x 50.00");
    const mv = await t.prisma.stockMovement.findFirstOrThrow({ where: { lotId: l.id, type: "SALE" } });
    const entries = await t.prisma.supplierLedgerEntry.findMany({ where: { orgId: f.orgId, supplierId: sup } });
    assert.deepEqual(entries.map((e) => [e.type, e.amount.toString(), e.refType, e.refId]), [["INVOICE", "150", "StockMovement", mv.id]]);
    const back = await t.http.post("/api/v1/inventory/returns-to-supplier").set(owner()).send({ lotId: l.id, quantity: 17, reason: "return unsold consignment" });
    assert.equal(back.status, 201, JSON.stringify(back.body));
    assert.equal(await balance(sup), "150", "unsold consigned units owe and credit nothing");
    assert.equal(Number(back.body.creditAmount), 0);
    assert.equal(await ledgerOnHand(t.prisma, l.id), 0);
  });

  it("R025 a mixed receipt invoices only the owned lines; an owned and a consigned receipt cannot share one lot; consignment needs a supplier", async () => {
    const d1 = await seedDrug(t, f), d2 = await seedDrug(t, f); const sup = await supplier();
    const lotNumber = `MIX-${key().slice(-5)}`;
    const r = await receipt({ supplierId: sup, invoiceNo: `INV-${key()}`, lines: [line(d1.id, { quantity: 10, unitCost: "10.00" }), line(d2.id, { quantity: 5, unitCost: "100.00", ownership: "CONSIGNED", lotNumber })] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(await balance(sup), "100", "owned goods only");
    const clash = await receipt({ supplierId: sup, lines: [line(d2.id, { quantity: 1, lotNumber, expiryDate: isoDate(365) })] });
    assert.equal(clash.body.code, "LOT_OWNERSHIP_MISMATCH");
    const none = await receipt({ lines: [line(d1.id, { ownership: "CONSIGNED" })] });
    assert.equal(none.body.code, "CONSIGNMENT_NEEDS_SUPPLIER");
  });

  it("a consigned sale books one supplier entry per stock movement (replay safe)", async () => {
    const drug = await seedDrug(t, f, { price: "10.00" }); const sup = await supplier();
    const r = await receipt({ supplierId: sup, lines: [line(drug.id, { quantity: 10, unitCost: "6.00", ownership: "CONSIGNED" })] });
    const sale = await t.http.post("/api/v1/pos/sales").set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), lines: [{ drugId: drug.id, quantity: 2 }], payments: [{ method: "CASH", amount: "20.00" }] });
    assert.equal(sale.status, 201, JSON.stringify(sale.body));
    assert.equal(await balance(sup), "12");
    const l = await lot(r.body.lines[0].lotId);
    const mvs = await t.prisma.stockMovement.findMany({ where: { lotId: l.id, type: "SALE" } });
    assert.equal(mvs.length, 1);
    const entries = await t.prisma.supplierLedgerEntry.count({ where: { orgId: f.orgId, supplierId: sup, idempotencyKey: `consign:${mvs[0]!.id}` } });
    assert.equal(entries, 1, "one entry per movement, keyed by the movement");
  });

  it("idempotent replays: the same key sent 5 times in parallel books one receipt, one lot quantity, one payable", async () => {
    const drug = await seedDrug(t, f); const sup = await supplier(f, { rebatePct: "10", rebateInLotCost: true }); const idem = key();
    const body = { supplierId: sup, invoiceNo: `INV-${key()}`, idempotencyKey: idem, landedCharges: [{ name: "freight", amount: "10.00", basis: "QUANTITY" }], lines: [line(drug.id, { lotNumber: "IDEM-1", quantity: 10, unitCost: "10.00", bonusQty: 5 })] };
    const res = await Promise.all(Array.from({ length: 5 }, () => receipt(body)));
    assert.ok(res.every((x) => x.status === 201 || x.status === 200), res.map((x) => `${x.status}:${x.body?.code ?? ""}`).join(" "));
    assert.equal(new Set(res.map((x) => x.body.id)).size, 1);
    const l = await t.prisma.stockLot.findFirstOrThrow({ where: { orgId: f.orgId, drugId: drug.id, lotNumber: "IDEM-1" } });
    assert.deepEqual([l.qtyOnHand, cost(l)], [15, "6.67"], "(100 - 10 rebate + 10 freight) / 15");
    assert.equal(await ledgerOnHand(t.prisma, l.id), 15);
    assert.equal(await balance(sup), "100");
    assert.equal(await t.prisma.auditLog.count({ where: { orgId: f.orgId, action: "inventory.costing", entityId: res[0]!.body.id } }), 1);
  });

  it("tenant isolation: another organisation can neither use this supplier, nor see these lots in its valuation", async () => {
    const drug = await seedDrug(t, f); const sup = await supplier();
    await receipt({ supplierId: sup, lines: [line(drug.id, { quantity: 7, unitCost: "9.00" })] });
    const other = await receipt({ supplierId: sup, lines: [line(drug.id)] }, g);
    assert.equal(other.status, 404, JSON.stringify(other.body));
    const v = (await t.http.get(`/api/v1/inventory/valuation?drugId=${drug.id}`).set(owner(g))).body;
    assert.deepEqual([v.ownedQty, v.consignedQty, v.weightedAverage], [0, 0, null]);
    const cannot = await t.http.patch(`/api/v1/suppliers/${sup}`).set(owner(g)).send({ rebatePct: "50", rebateInLotCost: true });
    assert.equal(cannot.status, 404);
  });

  it("audit: a costed receipt writes one inventory.costing entry with the totals (no cost in the entry for a plain receipt)", async () => {
    const drug = await seedDrug(t, f); const sup = await supplier(f, { rebatePct: "10", rebateInLotCost: true });
    const r = await receipt({ supplierId: sup, landedCharges: [{ name: "freight", amount: "20.00", basis: "VALUE" }], lines: [line(drug.id, { quantity: 10, unitCost: "10.00", bonusQty: 2 })] });
    const a = await t.prisma.auditLog.findFirstOrThrow({ where: { orgId: f.orgId, action: "inventory.costing", entityId: r.body.id } });
    assert.deepEqual(a.meta, { lines: 1, bonusUnits: 2, rebate: "10.00", landed: "20.00", consignedLines: 0, capitalised: "110.00" });
    const plain = await receipt({ lines: [line(drug.id)] });
    assert.equal(await t.prisma.auditLog.count({ where: { orgId: f.orgId, action: "inventory.costing", entityId: plain.body.id } }), 0);
    assert.equal((await t.prisma.goodsReceipt.findUniqueOrThrow({ where: { id: plain.body.id } })).costingApplied, false);
  });

  it("FEFO is unaffected: the earlier expiry is still picked first whatever the cost, bonus or ownership", async () => {
    const drug = await seedDrug(t, f); const sup = await supplier();
    const late = await receipt({ lines: [line(drug.id, { lotNumber: "LATE", expiryDate: isoDate(400), quantity: 5, unitCost: "1.00" })] });
    const early = await receipt({ supplierId: sup, lines: [line(drug.id, { lotNumber: "EARLY", expiryDate: isoDate(60), quantity: 5, unitCost: "99.00", bonusQty: 5, ownership: "CONSIGNED" })] });
    const plan = await t.http.get(`/api/v1/inventory/fefo?drugId=${drug.id}&qty=7&branchId=${f.branchId}`).set(owner());
    assert.equal(plan.status, 200, JSON.stringify(plan.body));
    assert.deepEqual(plan.body.picks.map((p: { lotNumber: string; quantity: number }) => [p.lotNumber, p.quantity]), [["EARLY", 7]]);
    assert.equal((await lot(early.body.lines[0].lotId)).expiryDate.toISOString().slice(0, 10), isoDate(60));
    assert.ok(late.body.lines[0].lotId);
  });

  it("flag OFF: costing inputs are refused with FEATURE_DISABLED (never a silent wrong valuation); a plain receipt works as before and a repeat receipt keeps the first lot cost", async () => {
    const drug = await seedDrug(t, f); const lotNumber = `OFF-${key().slice(-5)}`;
    t.flags.setSnapshot(off());
    try {
      const refused = await receipt({ lines: [line(drug.id, { bonusQty: 1 })] });
      assert.deepEqual([refused.status, refused.body.code], [403, "FEATURE_DISABLED"]);
      const refusedLanded = await receipt({ landedCharges: [{ name: "freight", amount: "1.00", basis: "VALUE" }], lines: [line(drug.id)] });
      assert.equal(refusedLanded.body.code, "FEATURE_DISABLED");
      const a = await receipt({ lines: [line(drug.id, { lotNumber, quantity: 10, unitCost: "10.00" })] });
      const b = await receipt({ lines: [line(drug.id, { lotNumber, quantity: 10, unitCost: "20.00" })] });
      assert.equal(b.status, 201, JSON.stringify(b.body));
      assert.deepEqual([(await lot(a.body.lines[0].lotId)).qtyOnHand, cost(await lot(a.body.lines[0].lotId))], [20, "10"], "legacy behaviour: first cost kept");
    } finally { t.flags.setSnapshot(null); }
  });

  it("a pack-unit line with a bonus: boxes in, base units out, the cost per base unit carries the bonus", async () => {
    const drug = await seedDrug(t, f);
    assert.equal((await t.http.post(`/api/v1/inventory/uoms/${drug.id}`).set(owner()).send({ name: "Box", factor: 10 })).status, 201);
    const r = await receipt({ lines: [line(drug.id, { quantity: 4, bonusQty: 1, unitCost: "100.00", uom: "box" })] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const l = await lot(r.body.lines[0].lotId);
    assert.deepEqual([l.qtyOnHand, cost(l)], [50, "8"], "4 boxes paid at 100.00 = 400.00 over 5 boxes = 50 units");
  });
});
