import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, key, ledgerOnHand, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/** G01 S06 scenario rows: synthetic data only, one private tenant per test. */
describe("G01 pharmacy scenarios: reprint, cashier change, interrupted transfer, returns to exact batches", () => {
  let t: TestApp;
  before(async () => { t = await bootApp(); });
  after(async () => { await t.close(); });

  const sell = (f: Fixture, token: string, drugId: string, qty: number, amount: string) =>
    t.http.post("/api/v1/pos/sales").set(auth(token)).send({ idempotencyKey: key(), lines: [{ drugId, quantity: qty }], payments: [{ method: "CASH", amount }] });
  const counts = async (f: Fixture, saleId: string) => ({
    payments: await t.prisma.salePayment.count({ where: { saleId } }),
    sales: await t.prisma.sale.count({ where: { orgId: f.orgId } }),
    movements: await t.prisma.stockMovement.count({ where: { orgId: f.orgId } }),
    returns: await t.prisma.saleReturn.count({ where: { saleId } }),
    completed: await t.prisma.auditLog.count({ where: { orgId: f.orgId, action: "sale.complete" } }),
  });

  it("S06-R051 reprinting a receipt (any language or format, any number of times) charges nobody and moves no stock", async () => {
    const f = await seedTenant(t); await openShift(t, f, "100.00");
    const drug = await seedDrug(t, f, { price: "40.00" }); const lot = await receive(t, f, { drugId: drug.id, quantity: 10 });
    const sale = (await sell(f, f.users.cashier.token, drug.id, 2, "100.00")).body.sale;
    const before = await counts(f, sale.id);
    const first = await t.http.get(`/api/v1/pos/sales/${sale.id}/receipt.html?lang=en`).set(auth(f.users.cashier.token));
    const reprints: string[] = [];
    for (const q of ["lang=en", "lang=en", "lang=ar", "lang=en&format=a4", "lang=ar&format=a4"]) {
      const r = await t.http.get(`/api/v1/pos/sales/${sale.id}/receipt.html?${q}`).set(auth(f.users.cashier.token));
      assert.equal(r.status, 200, q); reprints.push(r.text);
    }
    await t.http.get(`/api/v1/pos/sales/${sale.id}/receipt`).set(auth(f.users.cashier.token));
    assert.equal(reprints[0], first.text, "the same receipt prints byte for byte the same");
    assert.deepEqual(await counts(f, sale.id), before, "no payment, sale, stock movement, return or completion event was added by reprinting");
    assert.equal(await ledgerOnHand(t.prisma, lot.id), 8);
    const x = await t.http.get(`/api/v1/pos/shifts/${sale.shiftId}/x-report`).set(auth(f.users.cashier.token));
    assert.equal(x.status, 200, JSON.stringify(x.body));
    assert.equal(x.body.salesCount, 1); assert.equal(x.body.grossSales, "80.00"); assert.equal(x.body.expectedCash, "180.00", "float 100 + one cash sale of 80, whatever the number of reprints");
  });

  it("S06-R050 cashier change: the outgoing cashier's shift is counted and closed, the incoming one opens a new shift; no sale belongs to two shifts", async () => {
    const f = await seedTenant(t);
    const drug = await seedDrug(t, f, { price: "10.00" }); await receive(t, f, { drugId: drug.id, quantity: 50 });
    const a = await openShift(t, f, "100.00", f.users.cashier.token);
    const s1 = (await sell(f, f.users.cashier.token, drug.id, 3, "30.00")).body.sale;
    const secondOpen = await t.http.post("/api/v1/pos/shifts/open").set(auth(f.users.manager.token)).send({ openingFloat: "130.00" });
    assert.equal(secondOpen.body.code, "SHIFT_ALREADY_OPEN", "the incoming cashier cannot open while the first shift is open");
    const closeA = await t.http.post(`/api/v1/pos/shifts/${a.id}/close`).set(auth(f.users.cashier.token)).send({ countedCash: "125.00" });
    assert.equal(closeA.status, 201, JSON.stringify(closeA.body));
    assert.equal(closeA.body.zReport.expectedCash, "130.00");
    assert.equal(closeA.body.shift.variance, "-5.00", "the outgoing cashier's variance is recorded against the outgoing shift");
    const late = await sell(f, f.users.cashier.token, drug.id, 1, "10.00");
    assert.equal(late.body.code, "SHIFT_REQUIRED", "nobody can sell between the two shifts");
    const b = await openShift(t, f, "125.00", f.users.manager.token);
    const s2 = (await sell(f, f.users.manager.token, drug.id, 2, "20.00")).body.sale;
    assert.equal(s1.shiftId, a.id); assert.equal(s2.shiftId, b.id); assert.notEqual(s1.shiftId, s2.shiftId);
    assert.equal(s1.soldBy, f.users.cashier.id); assert.equal(s2.soldBy, f.users.manager.id);
    const closeB = await t.http.post(`/api/v1/pos/shifts/${b.id}/close`).set(auth(f.users.manager.token)).send({ countedCash: "145.00" });
    assert.equal(closeB.body.zReport.expectedCash, "145.00");
    assert.equal(closeB.body.zReport.salesCount, 1, "the incoming shift counts only its own sale");
    assert.equal(closeB.body.shift.variance, "0.00");
    assert.equal((await t.prisma.shift.findUniqueOrThrow({ where: { id: a.id } })).openedBy, f.users.cashier.id);
    assert.equal((await t.prisma.shift.findUniqueOrThrow({ where: { id: b.id } })).openedBy, f.users.manager.id);
  });

  it("S06-R049 interrupted transfer: stock is conserved at every step; a dispatch cannot be cancelled or repeated; a retried receive lands once", async () => {
    const chain = await seedTenant(t, { edition: "CHAIN" }); const o = auth(chain.users.owner.token);
    const drug = await seedDrug(t, chain);
    const lot = await receive(t, chain, { drugId: drug.id, quantity: 30, lotNumber: "G01-TRF" });
    const orgTotal = async () => (await t.prisma.stockLot.aggregate({ where: { orgId: chain.orgId, drugId: drug.id }, _sum: { qtyOnHand: true } }))._sum.qtyOnHand ?? 0;
    const ledgerTotal = async () => (await t.prisma.stockMovement.aggregate({ where: { orgId: chain.orgId, type: { notIn: ["RESERVE", "RELEASE_RESERVATION"] } }, _sum: { qtyDelta: true } }))._sum.qtyDelta ?? 0;
    const tr = (await t.http.post("/api/v1/inventory/transfers").set(o).send({ fromBranchId: chain.branchId, toBranchId: chain.branch2Id, lines: [{ lotId: lot.id, quantity: 12 }] })).body;
    assert.equal(await orgTotal(), 30, "a request alone moves nothing");
    const disp = await t.http.post(`/api/v1/inventory/transfers/${tr.id}/dispatch`).set(o);
    assert.equal(disp.status, 201, JSON.stringify(disp.body));
    assert.equal(await orgTotal(), 18, "12 units are in transit: out of the source, not yet in the destination");
    const again = await t.http.post(`/api/v1/inventory/transfers/${tr.id}/dispatch`).set(o);
    assert.equal(again.body.code, "BAD_STATE", "a repeated dispatch (retry after an interruption) does not take stock twice");
    const cancel = await t.http.post(`/api/v1/inventory/transfers/${tr.id}/cancel`).set(o).send({});
    assert.equal(cancel.body.code, "BAD_STATE", "an in-transit transfer cannot be cancelled to silently restore stock");
    assert.equal(await orgTotal(), 18);
    // the lot is recalled while in transit: the destination copy stays blocked
    await t.prisma.stockLot.update({ where: { id: lot.id }, data: { status: "RECALLED" } });
    assert.equal((await t.http.post(`/api/v1/inventory/transfers/${tr.id}/receive`).set(o).send({})).status, 201);
    const retry = await t.http.post(`/api/v1/inventory/transfers/${tr.id}/receive`).set(o).send({});
    assert.equal(retry.body.code, "BAD_STATE", "a retried receive does not add the stock a second time");
    const dest = await t.prisma.stockLot.findFirstOrThrow({ where: { branchId: chain.branch2Id, drugId: drug.id, lotNumber: "G01-TRF" } });
    assert.equal(dest.qtyOnHand, 12); assert.equal(dest.status, "RECALLED", "recall status travels with the units");
    assert.equal(await orgTotal(), 30, "all units accounted for after the receive");
    assert.equal(await ledgerTotal(), 30, "the movement ledger agrees with the lot projection");
  });

  it("S06-R045 a return puts the units back into the exact lots they came from, keeps each lot's original cost and refunds the original price", async () => {
    const f = await seedTenant(t); await openShift(t, f, "500.00");
    const drug = await seedDrug(t, f, { price: "20.00" });
    const early = await receive(t, f, { drugId: drug.id, quantity: 3, lotNumber: "EARLY", expiryDays: 60, unitCost: "10.00" });
    const late = await receive(t, f, { drugId: drug.id, quantity: 10, lotNumber: "LATE", expiryDays: 400, unitCost: "30.00" });
    const sale = (await sell(f, f.users.cashier.token, drug.id, 5, "100.00")).body.sale;
    assert.deepEqual(sale.lines.map((l: { lotId: string; quantity: number }) => [l.lotId, l.quantity]), [[early.id, 3], [late.id, 2]]);
    // the price list changes after the sale: refunds follow the sold price, not today's price
    await t.http.patch(`/api/v1/catalogue/drugs/${drug.id}`).set(auth(f.users.owner.token)).send({ price: "35.00" });
    const approval = { email: f.users.manager.email, password: "Passw0rd!x" };
    const retEarly = await t.http.post(`/api/v1/pos/sales/${sale.id}/returns`).set(auth(f.users.cashier.token)).send({ lines: [{ saleLineId: sale.lines[0].id, quantity: 2 }], reason: "damaged box", refundMethod: "CASH", approval });
    const retLate = await t.http.post(`/api/v1/pos/sales/${sale.id}/returns`).set(auth(f.users.cashier.token)).send({ lines: [{ saleLineId: sale.lines[1].id, quantity: 1 }], reason: "changed mind", refundMethod: "CASH", approval });
    assert.equal(retEarly.status, 201, JSON.stringify(retEarly.body)); assert.equal(retLate.status, 201, JSON.stringify(retLate.body));
    assert.equal(retEarly.body.refund, "40.00"); assert.equal(retLate.body.refund, "20.00");
    assert.equal(await ledgerOnHand(t.prisma, early.id), 2, "3 sold, 2 returned: back in the EARLY lot");
    assert.equal(await ledgerOnHand(t.prisma, late.id), 9, "10 - 2 sold + 1 returned: back in the LATE lot");
    assert.equal((await t.prisma.stockLot.findUniqueOrThrow({ where: { id: early.id } })).unitCost.toString(), "10");
    assert.equal((await t.prisma.stockLot.findUniqueOrThrow({ where: { id: late.id } })).unitCost.toString(), "30");
    const rows = await t.prisma.saleReturn.findMany({ where: { saleId: sale.id }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(rows.map((r) => [r.lotId, r.quantity]), [[early.id, 2], [late.id, 1]], "each return row names the exact lot");
    const moves = await t.prisma.stockMovement.findMany({ where: { orgId: f.orgId, type: "RETURN_FROM_CUSTOMER" } });
    assert.equal(moves.length, 2); assert.deepEqual(new Set(moves.map((m) => m.lotId)), new Set([early.id, late.id]));
  });
});
