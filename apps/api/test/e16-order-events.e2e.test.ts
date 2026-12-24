// E16/E46 Kiorly order events (2 Dec 2026 closure): DispenseCompleted, OrderReady, OrderRejected and OrderOutForDelivery are written through the
// transactional outbox only when their state change commits, once each, with no PHI; and the races around them never leave two truths:
//  - Kiorly cancels while the pharmacist marks the order ready: CANCELLED stays CANCELLED and no OrderReady follows a cancel;
//  - the counter cancels a dispensing while another till completes it: exactly one wins, reservations never go negative, stock moves once at most.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signKiorlyRequest, validateEvent } from "@kiorly/contracts";
import { auth, bootApp, key, ledgerOnHand, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { OUTBOX_ORDER } from "./outbox-order";

describe("E16/E46 Kiorly order events: outbox, races, no PHI", () => {
  let t: TestApp, f: Fixture;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); await openShift(t, f);
    const r = await t.http.put(`/api/v1/kiorly-orders/settings/${f.branchId}`).set(auth(f.users.owner.token)).send({ optedIn: true, deliveryRadiusKm: "7.5", prepMinutes: 25, slaMinutes: 10 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });
  after(async () => { await t.close(); });
  const pharm = () => auth(f.users.pharmacist.token);
  const machine = (path: string, body: object) => {
    const raw = JSON.stringify(body);
    const s = signKiorlyRequest({ clientKey: f.client.key, clientSecret: f.client.secret, method: "POST", path, body: raw });
    return t.http.post(path).set({ ...s.headers, "content-type": "application/json" }).send(raw);
  };
  const PHI = { name: "Mona Abdelrahman", phone: "01098765432", address: "12 Road 9, Maadi", nid: "29001011234567" };

  async function acceptedOrder(drugId: string, method: "DELIVERY" | "PICKUP" = "DELIVERY", quantity = 2) {
    const orderId = `ev-${randomUUID()}`;
    const r = await machine("/marketplace/v1/orders", { orderId, branchId: f.branchId, customer: { name: PHI.name, phone: PHI.phone, address: PHI.address }, prepaid: true, delivery: { method }, lines: [{ sku: drugId, quantity, unitPrice: "20.00" }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const o = await t.prisma.kiorlyOrder.findFirstOrThrow({ where: { orgId: f.orgId, externalOrderId: orderId } });
    const acc = await t.http.post(`/api/v1/kiorly-orders/${o.id}/accept`).set(pharm()).send({});
    assert.equal(acc.status, 201, JSON.stringify(acc.body));
    return { o, orderId, dispId: acc.body.dispensing.id as string };
  }

  it("each event is enqueued once, validates against the contract, and carries no PHI (names, phone, address, ID, brand name, notes)", async () => {
    const drug = await seedDrug(t, f, { price: "20.00", brandName: `Brandol-${randomUUID().slice(0, 4)}` });
    await receive(t, f, { drugId: drug.id, quantity: 20 });
    const a = await acceptedOrder(drug.id, "DELIVERY");
    await t.http.post(`/api/v1/dispensings/${a.dispId}/signoff`).set(pharm()).send({ counsellingNotes: "Take with food; patient pregnant" });
    for (let i = 0; i < 3; i++) await t.http.post(`/api/v1/kiorly-orders/${a.o.id}/ready`).set(pharm());
    await Promise.all([1, 2, 3].map(() => t.http.post(`/api/v1/kiorly-orders/${a.o.id}/out-for-delivery`).set(pharm()).send({})));
    await Promise.all([1, 2, 3].map(() => t.http.post(`/api/v1/dispensings/${a.dispId}/complete`).set(pharm()).send({ idempotencyKey: key() })));
    const b = await acceptedOrder(drug.id, "PICKUP");
    await t.http.post(`/api/v1/kiorly-orders/${b.o.id}/reject`).set(pharm()).send({ reason: "Out of stock", reasonCode: "OUT_OF_STOCK" });
    await t.http.post(`/api/v1/kiorly-orders/${b.o.id}/reject`).set(pharm()).send({ reason: "Out of stock", reasonCode: "OUT_OF_STOCK" });

    const evA = await t.prisma.outboxEvent.findMany({ where: { orgId: f.orgId, aggregateId: a.orderId }, orderBy: OUTBOX_ORDER });
    assert.deepEqual(evA.map((e) => e.type), ["OrderReady", "OrderOutForDelivery", "DispenseCompleted"]);
    const evB = await t.prisma.outboxEvent.findMany({ where: { orgId: f.orgId, aggregateId: b.orderId } });
    assert.deepEqual(evB.map((e) => e.type), ["OrderRejected"]);
    for (const e of [...evA, ...evB]) {
      assert.equal(validateEvent(e.type, e.payload).valid, true, e.type);
      const body = JSON.stringify(e.payload);
      for (const v of [PHI.name, "Mona", PHI.phone, PHI.address, "Maadi", PHI.nid, drug.brandName, "pregnant", "food"]) assert.equal(body.includes(v), false, `${e.type} leaks "${v}"`);
      assert.equal(/patientRef|patientId|nationalId|displayName|customerPhone|allerg/i.test(body), false, `${e.type} carries a patient field`);
    }
  });

  it("Kiorly cancel racing 'ready': the order never goes back from CANCELLED and no OrderReady is enqueued after a cancel", async () => {
    const drug = await seedDrug(t, f, { price: "20.00" });
    const lot = await receive(t, f, { drugId: drug.id, quantity: 50 });
    for (let i = 0; i < 6; i++) {
      const a = await acceptedOrder(drug.id, "PICKUP");
      assert.equal((await t.http.post(`/api/v1/dispensings/${a.dispId}/signoff`).set(pharm()).send({})).status, 201);
      const [ready, cancel] = await Promise.all([
        t.http.post(`/api/v1/kiorly-orders/${a.o.id}/ready`).set(pharm()),
        machine(`/marketplace/v1/orders/${a.orderId}/cancel`, {}),
      ]);
      const o = await t.prisma.kiorlyOrder.findUniqueOrThrow({ where: { id: a.o.id } });
      const readyEvents = await t.prisma.outboxEvent.count({ where: { orgId: f.orgId, aggregateId: a.orderId, type: "OrderReady" } });
      if (cancel.status < 300 && cancel.body.status === "CANCELLED") {
        assert.equal(o.status, "CANCELLED", `ready=${ready.status} ${JSON.stringify(ready.body.code)}`);
        if (ready.status >= 300) assert.equal(readyEvents, 0, "a refused ready leaves no event");
        assert.equal((await t.prisma.dispensing.findUniqueOrThrow({ where: { id: a.dispId } })).status, "CANCELLED");
      } else {
        assert.equal(o.status, "READY"); assert.equal(readyEvents, 1);
      }
    }
    assert.equal((await t.prisma.stockLot.findUniqueOrThrow({ where: { id: lot.id } })).qtyReserved >= 0, true);
  });

  it("counter cancel racing completion of the same dispensing: exactly one wins, reservations never negative, stock moves at most once", async () => {
    const drug = await seedDrug(t, f, { price: "20.00" });
    const lot = await receive(t, f, { drugId: drug.id, quantity: 100 });
    let dispensed = 0;
    for (let i = 0; i < 6; i++) {
      const d = await t.http.post("/api/v1/dispensings").set(pharm()).send({ branchId: f.branchId, items: [{ drugId: drug.id, quantity: 1 }] });
      assert.equal(d.status, 201, JSON.stringify(d.body));
      assert.equal((await t.http.post(`/api/v1/dispensings/${d.body.id}/signoff`).set(pharm()).send({})).status, 201);
      const [c, x] = await Promise.all([
        t.http.post(`/api/v1/dispensings/${d.body.id}/complete`).set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "100.00" }] }),
        t.http.post(`/api/v1/dispensings/${d.body.id}/cancel`).set(pharm()).send({ reason: "Customer left the counter" }),
      ]);
      const row = await t.prisma.dispensing.findUniqueOrThrow({ where: { id: d.body.id } });
      assert.ok((c.status === 201) !== (x.status === 201), `exactly one wins: complete ${c.status} ${c.body.code}, cancel ${x.status} ${x.body.code}`);
      assert.equal(row.status, c.status === 201 ? "DISPENSED" : "CANCELLED");
      const releases = await t.prisma.stockMovement.count({ where: { refId: d.body.id, type: "RELEASE_RESERVATION" } });
      assert.equal(releases, 1, "the reservation is released exactly once");
      if (c.status === 201) dispensed++;
      assert.equal(await t.prisma.sale.count({ where: { dispensingId: d.body.id } }), c.status === 201 ? 1 : 0);
    }
    const l = await t.prisma.stockLot.findUniqueOrThrow({ where: { id: lot.id } });
    assert.equal(l.qtyReserved, 0);
    assert.equal(await ledgerOnHand(t.prisma, lot.id), 100 - dispensed);
  });
});

describe("E16 deterministic race windows (paused between read and write)", () => {
  let t: TestApp, f: Fixture;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); await openShift(t, f);
    await t.http.put(`/api/v1/kiorly-orders/settings/${f.branchId}`).set(auth(f.users.owner.token)).send({ optedIn: true, deliveryRadiusKm: "7.5", prepMinutes: 25, slaMinutes: 10 });
  });
  after(async () => { await t.close(); });
  const pharm = () => auth(f.users.pharmacist.token);
  const machine = (path: string, body: object) => {
    const raw = JSON.stringify(body);
    const s = signKiorlyRequest({ clientKey: f.client.key, clientSecret: f.client.secret, method: "POST", path, body: raw });
    return t.http.post(path).set({ ...s.headers, "content-type": "application/json" }).send(raw);
  };

  it("ready read the order before Kiorly cancelled it: the cancel wins, no OrderReady, the order stays CANCELLED", async () => {
    const drug = await seedDrug(t, f, { price: "20.00" });
    await receive(t, f, { drugId: drug.id, quantity: 10 });
    const orderId = `det-${randomUUID()}`;
    assert.equal((await machine("/marketplace/v1/orders", { orderId, branchId: f.branchId, prepaid: true, lines: [{ sku: drug.id, quantity: 1, unitPrice: "20.00" }] })).status, 201);
    const o = await t.prisma.kiorlyOrder.findFirstOrThrow({ where: { orgId: f.orgId, externalOrderId: orderId } });
    const acc = await t.http.post(`/api/v1/kiorly-orders/${o.id}/accept`).set(pharm()).send({});
    await t.http.post(`/api/v1/dispensings/${acc.body.dispensing.id}/signoff`).set(pharm()).send({});
    // pause markReady right after it has read the signed-off dispensing, and let Kiorly cancel in that window
    const delegate = t.prisma.dispensing as unknown as { findUniqueOrThrow: (...a: unknown[]) => Promise<unknown> };
    const orig = delegate.findUniqueOrThrow.bind(delegate);
    let fired = false;
    delegate.findUniqueOrThrow = async (...a: unknown[]) => {
      const r = await orig(...a);
      if (!fired && (r as { id?: string }).id === acc.body.dispensing.id) { fired = true; const c = await machine(`/marketplace/v1/orders/${orderId}/cancel`, {}); assert.equal(c.body.status, "CANCELLED", JSON.stringify(c.body)); }
      return r;
    };
    let ready;
    try { ready = await t.http.post(`/api/v1/kiorly-orders/${o.id}/ready`).set(pharm()); } finally { delegate.findUniqueOrThrow = orig; }
    assert.equal(fired, true, "the window was exercised");
    assert.equal(ready.status, 409, JSON.stringify(ready.body));
    assert.equal((await t.prisma.kiorlyOrder.findUniqueOrThrow({ where: { id: o.id } })).status, "CANCELLED");
    assert.equal(await t.prisma.outboxEvent.count({ where: { orgId: f.orgId, aggregateId: orderId, type: "OrderReady" } }), 0);
  });

  it("complete read SIGNED_OFF before the counter cancelled it: one wins with a clean 409 for the other, never a 500", async () => {
    const drug = await seedDrug(t, f, { price: "20.00" });
    const lot = await receive(t, f, { drugId: drug.id, quantity: 10 });
    const d = await t.http.post("/api/v1/dispensings").set(pharm()).send({ branchId: f.branchId, items: [{ drugId: drug.id, quantity: 1 }] });
    await t.http.post(`/api/v1/dispensings/${d.body.id}/signoff`).set(pharm()).send({});
    const delegate = t.prisma.shift as unknown as { findFirst: (...a: unknown[]) => Promise<unknown> };
    const orig = delegate.findFirst.bind(delegate);
    let cancel: { status: number; body: { code?: string } } | undefined;
    delegate.findFirst = async (...a: unknown[]) => { if (!cancel) cancel = await t.http.post(`/api/v1/dispensings/${d.body.id}/cancel`).set(pharm()).send({ reason: "Customer left the counter" }); return orig(...a); };
    let c;
    try { c = await t.http.post(`/api/v1/dispensings/${d.body.id}/complete`).set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "100.00" }] }); } finally { delegate.findFirst = orig; }
    assert.ok(cancel, "the window was exercised");
    assert.equal(cancel!.status, 201, JSON.stringify(cancel!.body));
    assert.equal(c.status, 409, JSON.stringify(c.body));
    assert.equal(c.body.code, "BAD_STATE");
    assert.equal((await t.prisma.dispensing.findUniqueOrThrow({ where: { id: d.body.id } })).status, "CANCELLED");
    assert.equal(await t.prisma.stockMovement.count({ where: { refId: d.body.id, type: "RELEASE_RESERVATION" } }), 1);
    assert.equal(await ledgerOnHand(t.prisma, lot.id), 10);
    assert.equal(await t.prisma.sale.count({ where: { dispensingId: d.body.id } }), 0);
  });
});
