import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signKiorlyRequest } from "@kiorly/contracts";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/** E25 (Commerce Order): the order-creating entry points are idempotent under concurrent duplicate delivery. Local Postgres, one process: NOT a real-environment load test. */
describe("E25 idempotency under concurrent duplicates (Kiorly orders, offline POS sync, POS checkout)", () => {
  let t: TestApp, f: Fixture, drugId: string;
  const onHand = async () => (await t.prisma.stockLot.aggregate({ where: { orgId: f.orgId, drugId }, _sum: { qtyOnHand: true, qtyReserved: true } }))._sum;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); await openShift(t, f);
    await t.http.put(`/api/v1/kiorex-orders/settings/${f.branchId}`).set(auth(f.users.owner.token)).send({ optedIn: true, deliveryRadiusKm: "7.5", prepMinutes: 25, slaMinutes: 10 });
    drugId = (await seedDrug(t, f, { price: "10.00" })).id; await receive(t, f, { drugId, quantity: 500 });
  });
  after(async () => { await t.close(); });

  it("25 concurrent deliveries of one Kiorly order create one order, one set of lines, one stock effect", async () => {
    const orderId = `ord-${randomUUID()}`; const body = JSON.stringify({ orderId, branchId: f.branchId, lines: [{ sku: drugId, quantity: 3, unitPrice: "10.00" }] });
    const send = (o: string, bd: string) => { const s2 = signKiorlyRequest({ clientKey: f.client.key, clientSecret: f.client.secret, method: "POST", path: "/marketplace/v1/orders", body: bd }); return t.http.post("/marketplace/v1/orders").set({ ...s2.headers, "content-type": "application/json" }).send(bd).then((r) => ({ ...r, o })); };
    const c0 = await onHand(); await send("ctl", JSON.stringify({ orderId: `ctl-${randomUUID()}`, branchId: f.branchId, lines: [{ sku: drugId, quantity: 3, unitPrice: "10.00" }] }));
    const c1 = await onHand(); const control = { r: (c1.qtyReserved ?? 0) - (c0.qtyReserved ?? 0), h: (c1.qtyOnHand ?? 0) - (c0.qtyOnHand ?? 0) }; // what ONE delivery does to stock
    const before_ = await onHand();
    const rs = await Promise.all(Array.from({ length: 25 }, () => { const s = signKiorlyRequest({ clientKey: f.client.key, clientSecret: f.client.secret, method: "POST", path: "/marketplace/v1/orders", body }); return t.http.post("/marketplace/v1/orders").set({ ...s.headers, "content-type": "application/json" }).send(body); }));
    assert.ok(rs.every((r) => r.status < 500), rs.map((r) => r.status).join(","));
    assert.equal(rs.filter((r) => r.status < 300 && r.body.replayed === false).length, 1, "exactly one creator");
    assert.equal(await t.prisma.kiorexOrder.count({ where: { orgId: f.orgId, externalOrderId: orderId } }), 1);
    const o = await t.prisma.kiorexOrder.findFirstOrThrow({ where: { orgId: f.orgId, externalOrderId: orderId }, include: { lines: true } });
    assert.equal(o.lines.length, 1);
    const after_ = await onHand();
    assert.deepEqual({ r: (after_.qtyReserved ?? 0) - (before_.qtyReserved ?? 0), h: (after_.qtyOnHand ?? 0) - (before_.qtyOnHand ?? 0) }, control, "25 deliveries move stock exactly as one delivery does");
  });

  it("offline sync: the same queued sale delivered 20 times concurrently applies once", async () => {
    const sale = { idempotencyKey: key(), clientCreatedAt: new Date().toISOString(), lines: [{ drugId, quantity: 2 }], payments: [{ method: "CASH", amount: "20.00" }] };
    const b = await onHand();
    const rs = await Promise.all(Array.from({ length: 20 }, () => t.http.post("/api/v1/pos/sync").set(auth(f.users.cashier.token)).send({ sales: [sale] })));
    assert.ok(rs.every((r) => r.status < 500), rs.map((r) => r.status).join(","));
    assert.equal(await t.prisma.sale.count({ where: { orgId: f.orgId, idempotencyKey: sale.idempotencyKey } }), 1);
    assert.equal((b.qtyOnHand ?? 0) - ((await onHand()).qtyOnHand ?? 0), 2);
  });

  it("mixed storm: 30 distinct sales x 3 duplicates each, concurrently: 30 sales, stock exactly 30 x 1 lower, no 5xx", async () => {
    const b = await onHand(); const keys = Array.from({ length: 30 }, () => key());
    const rs = await Promise.all(keys.flatMap((k) => [1, 2, 3].map(() => t.http.post("/api/v1/pos/sales").set(auth(f.users.cashier.token)).send({ idempotencyKey: k, lines: [{ drugId, quantity: 1 }], payments: [{ method: "CASH", amount: "10.00" }] }))));
    assert.ok(rs.every((r) => r.status < 500), [...new Set(rs.map((r) => r.status))].join(","));
    assert.equal(await t.prisma.sale.count({ where: { orgId: f.orgId, idempotencyKey: { in: keys } } }), 30);
    assert.equal((b.qtyOnHand ?? 0) - ((await onHand()).qtyOnHand ?? 0), 30);
  });
});
