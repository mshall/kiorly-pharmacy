// Must run BEFORE the app boots: a pool of ONE connection and a short wait (see w256-pool-in-transaction.e2e.test.ts).
process.env.DB_POOL_MAX = "1";
{ const u = new URL(process.env.DATABASE_URL!); u.searchParams.set("connect_timeout", "2"); u.searchParams.set("pool_timeout", "2"); process.env.DATABASE_URL = u.toString(); }

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signKiorlyRequest } from "@kiorly/contracts";
import { auth, bootApp, isoDate, key, openShift, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/**
 * W256 item 4, second sweep: the whole e2e suite run on a pool of ONE connection listed every transaction that queries outside itself. Besides the sale, return and receiving
 * paths fixed earlier these were: the dispensing transaction (VAT rate lookup, and the Kiorly settlement entry written by the dispense hook), and shift close (the Z report).
 * Each stalls until the pool wait when as many requests as pool connections are in flight; a pool of one makes it deterministic.
 */
describe("W256: dispensing completion, the Kiorly settlement hook and shift close need no second connection (pool of one)", () => {
  let t: TestApp, f: Fixture, drugId: string;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); drugId = (await seedDrug(t, f, { price: "20.00" })).id;
    const lot = await t.prisma.stockLot.create({ data: { orgId: f.orgId, branchId: f.branchId, drugId, lotNumber: `LOT-${key().slice(-6)}`, expiryDate: new Date(`${isoDate(365)}T00:00:00Z`), unitCost: "5.00", qtyOnHand: 100, status: "AVAILABLE" } });
    await t.prisma.stockMovement.create({ data: { orgId: f.orgId, branchId: f.branchId, lotId: lot.id, type: "RECEIPT", qtyDelta: 100, performedBy: f.users.owner.id } });
    const r = await t.http.put(`/api/v1/kiorly-orders/settings/${f.branchId}`).set(auth(f.users.owner.token)).send({ optedIn: true, deliveryRadiusKm: "7.5", prepMinutes: 25, slaMinutes: 10 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await openShift(t, f);
  });
  after(async () => { await t.close(); });
  const pharm = () => auth(f.users.pharmacist.token);

  it("a Kiorly order is accepted, signed off and completed: dispensing, its sale and the settlement entry commit on one connection", async () => {
    const orderId = `pool-${randomUUID()}`;
    const raw = JSON.stringify({ orderId, branchId: f.branchId, customer: { name: "Pool Test", phone: "01000000000", address: "1 Test St" }, prepaid: true, delivery: { method: "PICKUP" }, lines: [{ sku: drugId, quantity: 2, unitPrice: "20.00" }] });
    const path = "/marketplace/v1/orders";
    const s = signKiorlyRequest({ clientKey: f.client.key, clientSecret: f.client.secret, method: "POST", path, body: raw });
    const created = await t.http.post(path).set({ ...s.headers, "content-type": "application/json" }).send(raw);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const o = await t.prisma.kiorlyOrder.findFirstOrThrow({ where: { orgId: f.orgId, externalOrderId: orderId } });
    const acc = await t.http.post(`/api/v1/kiorly-orders/${o.id}/accept`).set(pharm()).send({});
    assert.equal(acc.status, 201, JSON.stringify(acc.body));
    const dispId = acc.body.dispensing.id as string;
    assert.equal((await t.http.post(`/api/v1/dispensings/${dispId}/signoff`).set(pharm()).send({ counsellingNotes: "ok" })).status, 201);
    const done = await t.http.post(`/api/v1/dispensings/${dispId}/complete`).set(pharm()).send({ idempotencyKey: key() });
    assert.equal(done.status, 201, JSON.stringify(done.body));
    assert.equal(await t.prisma.settlementEntry.count({ where: { orgId: f.orgId, orderRef: orderId } }), 1);
  });

  it("closing a shift (Z report inside the close transaction) completes on one connection", async () => {
    const cash = await t.http.post("/api/v1/pos/sales").set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), lines: [{ drugId, quantity: 1 }], payments: [{ method: "CASH", amount: "20.00" }] });
    assert.equal(cash.status, 201, JSON.stringify(cash.body));
    const shifts = await t.http.get("/api/v1/pos/shifts").set(auth(f.users.cashier.token));
    const open = (shifts.body as Array<{ id: string; status: string }>).find((x) => x.status === "OPEN")!;
    const close = await t.http.post(`/api/v1/pos/shifts/${open.id}/close`).set(auth(f.users.cashier.token)).send({ countedCash: "20.00" });
    assert.equal(close.status, 201, JSON.stringify(close.body));
  });
});
