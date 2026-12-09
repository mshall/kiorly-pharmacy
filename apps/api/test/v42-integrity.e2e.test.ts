// V4.2 integrity on a real database: one open till session per branch, final cash counts, one posting per supplier invoice,
// no overselling or expired sales under parallel requests, and a named customer record.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { auth, bootApp, isoDate, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("V4.2 integrity under concurrency", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); });
  after(async () => { await t.close(); });
  const owner = () => auth(f.users.owner.token), cashier = () => auth(f.users.cashier.token);
  const sell = (drugId: string, quantity: number, total: string, idempotencyKey = key()) => t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey, lines: [{ drugId, quantity }], payments: [{ method: "CASH", amount: total }] });
  const closeOpenShift = async () => { await t.prisma.shift.updateMany({ where: { branchId: f.branchId, status: "OPEN" }, data: { status: "CLOSED" } }); };

  it("five parallel opens leave exactly one open shift", async () => {
    const res = await Promise.all(Array.from({ length: 5 }, () => t.http.post("/api/v1/pos/shifts/open").set(cashier()).send({ openingFloat: "100.00" })));
    assert.equal(res.filter((r) => r.status === 201).length, 1, res.map((r) => r.status).join(","));
    assert.ok(res.filter((r) => r.status !== 201).every((r) => r.status === 409 && r.body.code === "SHIFT_ALREADY_OPEN"));
    assert.equal(await t.prisma.shift.count({ where: { branchId: f.branchId, status: "OPEN" } }), 1);
  });

  it("a shift is counted once, and no sale can attach to it afterwards, even straight to the database", async () => {
    await closeOpenShift();
    const shift = await openShift(t, f);
    const res = await Promise.all([1, 2, 3].map(() => t.http.post(`/api/v1/pos/shifts/${shift.id}/close`).set(cashier()).send({ countedCash: "100.00" })));
    assert.equal(res.filter((r) => r.status === 201).length, 1, res.map((r) => r.status).join(","));
    assert.equal(await t.prisma.auditLog.count({ where: { orgId: f.orgId, action: "shift.close", entityId: shift.id } }), 1);
    await assert.rejects(t.prisma.sale.create({ data: { orgId: f.orgId, branchId: f.branchId, shiftId: shift.id, channel: "POS", status: "COMPLETED", idempotencyKey: key(), receiptNo: `X-${randomUUID()}`, subtotal: "1", discountTotal: "0", vatTotal: "0", total: "1", soldBy: f.users.cashier.id } }), /SHIFT_CLOSED/);
  });

  it("a sale racing the close is either in the count or refused", async () => {
    await closeOpenShift();
    const drug = await seedDrug(t, f, { price: "10.00" });
    await receive(t, f, { drugId: drug.id, quantity: 20 });
    const shift = await openShift(t, f);
    const [close, ...sales] = await Promise.all([t.http.post(`/api/v1/pos/shifts/${shift.id}/close`).set(cashier()).send({ countedCash: "100.00" }), ...Array.from({ length: 4 }, () => sell(drug.id, 1, "10.00"))]);
    assert.equal(close!.status, 201, JSON.stringify(close!.body));
    const attached = await t.prisma.sale.count({ where: { shiftId: shift.id } });
    assert.equal(Number(close!.body.zReport.salesCount), attached, "every sale on the shift is in its count");
    assert.ok(sales.every((s) => s.status === 201 || s.status === 409), sales.map((s) => s.status).join(","));
  });

  it("parallel sales of the last units never oversell", async () => {
    await closeOpenShift();
    await openShift(t, f);
    const drug = await seedDrug(t, f, { price: "10.00" });
    const lot = await receive(t, f, { drugId: drug.id, quantity: 3 });
    const res = await Promise.all(Array.from({ length: 8 }, () => sell(drug.id, 1, "10.00")));
    assert.equal(res.filter((r) => r.status === 201).length, 3, res.map((r) => r.status).join(","));
    assert.equal((await t.prisma.stockLot.findUniqueOrThrow({ where: { id: lot.id } })).qtyOnHand, 0);
  });

  it("an expired lot cannot be sold, chosen or posted", async () => {
    const drug = await seedDrug(t, f, { price: "10.00" });
    const lot = await receive(t, f, { drugId: drug.id, quantity: 5 });
    await t.prisma.stockLot.update({ where: { id: lot.id }, data: { expiryDate: new Date(`${isoDate(-1)}T00:00:00.000Z`) } });
    assert.equal((await sell(drug.id, 1, "10.00")).status, 409);
    const chosen = await t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey: key(), lines: [{ drugId: drug.id, quantity: 1, lotId: lot.id }], payments: [{ method: "CASH", amount: "10.00" }] });
    assert.equal(chosen.body.code, "LOT_BLOCKED");
    await assert.rejects(t.prisma.stockMovement.create({ data: { orgId: f.orgId, branchId: f.branchId, lotId: lot.id, type: "SALE", qtyDelta: -1, performedBy: f.users.cashier.id } }));
  });

  it("one supplier invoice is posted to payables once, also in parallel and in another case", async () => {
    const sup = (await t.http.post("/api/v1/suppliers").set(owner()).send({ name: `S-${randomUUID().slice(0, 5)}`, phone: "01000000009" })).body;
    const drug = await seedDrug(t, f);
    const body = (invoiceNo: string, extra: object = {}) => ({ branchId: f.branchId, supplierId: sup.id, invoiceNo, invoiceTotal: "100.00", lines: [{ drugId: drug.id, lotNumber: `L-${randomUUID().slice(0, 5)}`, expiryDate: isoDate(300), quantity: 10, unitCost: "10.00" }], ...extra });
    const no = `INV-${randomUUID().slice(0, 6)}`;
    const res = await Promise.all([no, no.toLowerCase(), ` ${no} `, no].map((n) => t.http.post("/api/v1/inventory/receipts").set(owner()).send(body(n))));
    assert.equal(res.filter((r) => r.status === 201).length, 1, res.map((r) => `${r.status} ${r.body.code}`).join(","));
    assert.ok(res.filter((r) => r.status !== 201).every((r) => r.body.code === "DUPLICATE_SUPPLIER_INVOICE"));
    assert.equal(Number((await t.prisma.supplier.findUniqueOrThrow({ where: { id: sup.id } })).balance), 100);
    // a split delivery needs a reason and someone allowed to approve purchases
    const denied = await t.http.post("/api/v1/inventory/receipts").set(auth(f.users.pharmacist.token)).send(body(no, { splitDeliveryReason: "second box arrived later" }));
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    const split = await t.http.post("/api/v1/inventory/receipts").set(owner()).send(body(no, { splitDeliveryReason: "second box arrived later" }));
    assert.equal(split.status, 201, JSON.stringify(split.body));
    assert.equal(await t.prisma.auditLog.count({ where: { orgId: f.orgId, action: "inventory.invoice_split_delivery" } }), 1);
  });

  it("a customer record needs a name; blank names are refused on create and update", async () => {
    const blank = await t.http.post("/api/v1/customers").set(owner()).send({ displayName: "   " });
    assert.equal(blank.status, 400, JSON.stringify(blank.body));
    const ok = await t.http.post("/api/v1/customers").set(owner()).send({ displayName: "Test Person" });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const upd = await t.http.patch(`/api/v1/customers/${ok.body.id}`).set(owner()).send({ displayName: "  " });
    assert.equal(upd.status, 400, JSON.stringify(upd.body));
  });
});
