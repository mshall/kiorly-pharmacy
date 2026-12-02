// E26 Inventory closure (2 Dec 2026): batches, expiry and reservations under concurrency. The lot projection (qtyOnHand, qtyReserved) must always
// equal the ledger; reservations never exceed sellable stock; an expired or recalled lot is never reserved; parallel receipts of one lot number
// merge into one row; a transfer racing a sale never drives a lot negative; parallel accepts of one Kiorex order reserve once.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signKiorlyRequest } from "@kiorex/contracts";
import type { PrismaClient } from "../src/generated/prisma/client";
import { auth, bootApp, isoDate, key, ledgerOnHand, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

async function ledgerReserved(prisma: PrismaClient, lotId: string) {
  const rows = await prisma.stockMovement.groupBy({ by: ["type"], where: { lotId, type: { in: ["RESERVE", "RELEASE_RESERVATION"] } }, _sum: { qtyDelta: true } });
  const by = new Map(rows.map((r) => [r.type, Math.abs(r._sum.qtyDelta ?? 0)]));
  return (by.get("RESERVE") ?? 0) - (by.get("RELEASE_RESERVATION") ?? 0);
}

describe("E26 inventory closure: reservations, expiry, batches under concurrency", () => {
  let t: TestApp, f: Fixture, chain: Fixture;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); chain = await seedTenant(t, { edition: "CHAIN" });
    await openShift(t, f); await openShift(t, chain);
    await t.http.put(`/api/v1/kiorex-orders/settings/${f.branchId}`).set(auth(f.users.owner.token)).send({ optedIn: true, deliveryRadiusKm: "7.5", prepMinutes: 25, slaMinutes: 10 });
  });
  after(async () => { await t.close(); });
  const pharm = (fx: Fixture = f) => auth(fx.users.pharmacist.token);
  const draft = (drugId: string, quantity: number, fx: Fixture = f) => t.http.post("/api/v1/dispensings").set(pharm(fx)).send({ branchId: fx.branchId, items: [{ drugId, quantity }] });
  const projection = (lotId: string) => t.prisma.stockLot.findUniqueOrThrow({ where: { id: lotId } });

  it("8 parallel reservations of 1 against a lot of 5: exactly 5 reserve, 3 are refused, qtyReserved equals the ledger", async () => {
    const drug = await seedDrug(t, f, { price: "10.00" });
    const lot = await receive(t, f, { drugId: drug.id, quantity: 5 });
    const res = await Promise.all(Array.from({ length: 8 }, () => draft(drug.id, 1)));
    const ok = res.filter((r) => r.status === 201).length;
    assert.deepEqual([ok, res.filter((r) => r.body?.code === "INSUFFICIENT_STOCK").length], [5, 3], res.map((r) => `${r.status}:${r.body?.code ?? ""}`).join(" "));
    const p = await projection(lot.id);
    assert.equal(p.qtyReserved, 5); assert.equal(await ledgerReserved(t.prisma, lot.id), 5); assert.equal(p.qtyOnHand, 5);
    assert.equal(await t.prisma.dispensing.count({ where: { orgId: f.orgId, lines: { some: { lotId: lot.id } } } }), 5, "a refused reservation leaves no dispensing");
  });

  it("reservations and sales compete for the same units: sellable = onHand - reserved is never exceeded", async () => {
    const drug = await seedDrug(t, f, { price: "10.00" });
    const lot = await receive(t, f, { drugId: drug.id, quantity: 6 });
    const sell = () => t.http.post("/api/v1/pos/sales").set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), lines: [{ drugId: drug.id, quantity: 1 }], payments: [{ method: "CASH", amount: "10.00" }] });
    const res = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? sell() : draft(drug.id, 1))));
    const ok = res.filter((r) => r.status === 201).length;
    assert.equal(ok, 6, res.map((r) => `${r.status}:${r.body?.code ?? ""}`).join(" "));
    const p = await projection(lot.id);
    assert.ok(p.qtyOnHand - p.qtyReserved >= 0);
    assert.equal(p.qtyOnHand, await ledgerOnHand(t.prisma, lot.id)); assert.equal(p.qtyReserved, await ledgerReserved(t.prisma, lot.id));
  });

  it("an expired lot and a recalled lot are never reserved; FEFO takes the earliest sellable lot", async () => {
    const drug = await seedDrug(t, f, { price: "10.00" });
    const expired = await receive(t, f, { drugId: drug.id, quantity: 10, expiryDays: 200, lotNumber: `EXP-${randomUUID().slice(0, 4)}` });
    await t.prisma.stockLot.update({ where: { id: expired.id }, data: { expiryDate: new Date(isoDate(-1)) } }); // the lot expired while on the shelf
    const recalledNo = `RCL-${randomUUID().slice(0, 4)}`;
    const recalled = await receive(t, f, { drugId: drug.id, quantity: 10, expiryDays: 30, lotNumber: recalledNo });
    assert.equal((await t.http.post("/api/v1/recalls").set(pharm()).send({ drugId: drug.id, lotNumbers: [recalledNo], reason: "EDA notice", source: "EDA" })).status, 201);
    const early = await receive(t, f, { drugId: drug.id, quantity: 3, expiryDays: 60 });
    const late = await receive(t, f, { drugId: drug.id, quantity: 10, expiryDays: 300 });
    const d = await draft(drug.id, 5);
    assert.equal(d.status, 201, JSON.stringify(d.body));
    const picks = Object.fromEntries((d.body.lines as Array<{ lotId: string; quantity: number }>).map((l) => [l.lotId, l.quantity]));
    assert.deepEqual(picks, { [early.id]: 3, [late.id]: 2 });
    for (const blocked of [expired, recalled]) assert.equal((await projection(blocked.id)).qtyReserved, 0);
  });

  it("a recall after reservation blocks sign-off; re-pick moves the reservation and the books stay equal", async () => {
    const drug = await seedDrug(t, f, { price: "10.00" });
    const no = `RP-${randomUUID().slice(0, 4)}`;
    const a = await receive(t, f, { drugId: drug.id, quantity: 4, expiryDays: 40, lotNumber: no });
    const b = await receive(t, f, { drugId: drug.id, quantity: 10, expiryDays: 300 });
    const d = await draft(drug.id, 3);
    assert.equal((await projection(a.id)).qtyReserved, 3);
    await t.http.post("/api/v1/recalls").set(pharm()).send({ drugId: drug.id, lotNumbers: [no], reason: "EDA notice", source: "EDA" });
    const s = await t.http.post(`/api/v1/dispensings/${d.body.id}/signoff`).set(pharm()).send({});
    assert.equal(s.status, 409); assert.equal(s.body.code, "LOT_BLOCKED");
    const rp = await t.http.post(`/api/v1/dispensings/${d.body.id}/repick`).set(pharm()).send({});
    assert.equal(rp.status, 201, JSON.stringify(rp.body));
    for (const l of [a, b]) assert.equal((await projection(l.id)).qtyReserved, await ledgerReserved(t.prisma, l.id));
    assert.deepEqual([(await projection(a.id)).qtyReserved, (await projection(b.id)).qtyReserved], [0, 3]);
  });

  it("4 parallel receipts of the same lot number merge into one row whose quantity is the sum", async () => {
    const drug = await seedDrug(t, f, { price: "10.00" });
    const lotNumber = `PAR-${randomUUID().slice(0, 5)}`;
    const res = await Promise.all(Array.from({ length: 4 }, () => t.http.post("/api/v1/inventory/receipts").set(auth(f.users.owner.token)).send({ branchId: f.branchId, invoiceNo: `INV-${randomUUID().slice(0, 5)}`, lines: [{ drugId: drug.id, lotNumber, expiryDate: isoDate(365), quantity: 5, unitCost: "3.00" }] })));
    assert.ok(res.every((r) => r.status === 201), res.map((r) => `${r.status}:${r.body?.code ?? ""}`).join(" "));
    const lots = await t.prisma.stockLot.findMany({ where: { orgId: f.orgId, branchId: f.branchId, drugId: drug.id, lotNumber } });
    assert.equal(lots.length, 1);
    assert.equal(lots[0]!.qtyOnHand, 20); assert.equal(await ledgerOnHand(t.prisma, lots[0]!.id), 20);
  });

  it("a transfer dispatch racing sales on the same lot never drives it negative and conserves the organisation's stock", async () => {
    const drug = await seedDrug(t, chain, { price: "10.00" });
    const lot = await receive(t, chain, { drugId: drug.id, quantity: 6 });
    const tr = await t.http.post("/api/v1/inventory/transfers").set(auth(chain.users.owner.token)).send({ fromBranchId: chain.branchId, toBranchId: chain.branch2Id, lines: [{ lotId: lot.id, quantity: 4 }] });
    assert.equal(tr.status, 201, JSON.stringify(tr.body));
    const sell = () => t.http.post("/api/v1/pos/sales").set(auth(chain.users.cashier.token)).send({ idempotencyKey: key(), lines: [{ drugId: drug.id, quantity: 1 }], payments: [{ method: "CASH", amount: "10.00" }] });
    const [disp, ...sales] = await Promise.all([t.http.post(`/api/v1/inventory/transfers/${tr.body.id}/dispatch`).set(auth(chain.users.owner.token)), sell(), sell(), sell(), sell()]);
    const sold = sales.filter((s) => s.status === 201).length;
    const p = await projection(lot.id);
    assert.ok(p.qtyOnHand >= 0, `onHand ${p.qtyOnHand}`);
    assert.equal(p.qtyOnHand, await ledgerOnHand(t.prisma, lot.id));
    const dispatched = disp.status < 300 ? 4 : 0;
    assert.equal(p.qtyOnHand, 6 - sold - dispatched, `dispatch ${disp.status} ${disp.body?.code ?? ""}, sold ${sold}`);
  });

  it("4 parallel accepts of one Kiorex order create one dispensing and reserve once", async () => {
    const drug = await seedDrug(t, f, { price: "20.00" });
    const lot = await receive(t, f, { drugId: drug.id, quantity: 10 });
    const orderId = `inv-${randomUUID()}`;
    const raw = JSON.stringify({ orderId, branchId: f.branchId, prepaid: true, lines: [{ sku: drug.id, quantity: 3, unitPrice: "20.00" }] });
    const s = signKiorlyRequest({ clientKey: f.client.key, clientSecret: f.client.secret, method: "POST", path: "/marketplace/v1/orders", body: raw });
    assert.equal((await t.http.post("/marketplace/v1/orders").set({ ...s.headers, "content-type": "application/json" }).send(raw)).status, 201);
    const o = await t.prisma.kiorexOrder.findFirstOrThrow({ where: { orgId: f.orgId, externalOrderId: orderId } });
    const res = await Promise.all(Array.from({ length: 4 }, () => t.http.post(`/api/v1/kiorex-orders/${o.id}/accept`).set(pharm()).send({})));
    assert.ok(res.some((r) => r.status === 201), res.map((r) => `${r.status}:${r.body?.code ?? ""}`).join(" "));
    const live = await t.prisma.dispensing.count({ where: { orgId: f.orgId, kiorexOrderRef: o.id, status: { not: "CANCELLED" } } });
    assert.equal(live, 1);
    assert.equal((await projection(lot.id)).qtyReserved, 3); assert.equal(await ledgerReserved(t.prisma, lot.id), 3);
  });
});
