// Pharmacy E2E: standalone operation and Kiorly offline (2 Dec 2026 closure). The Pharmacy is a system of record that works without Kiorly:
//  - STANDALONE tenant: walk-in sale, paper prescription dispense and supplier PO to goods receipt all work; Kiorly events and machine calls are refused; no outbox row;
//  - INTEGRATED tenant with Kiorly unreachable (KIORLY_MODE=real against a closed port): a Kiorly order still completes at the counter, its events wait in
//    the outbox with backoff, dead-letter after the retry horizon (F-03, was: the maximum attempts), and when Kiorly is back an audited replay delivers each event exactly once.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { signKiorlyRequest, signWebhook } from "@kiorly/contracts";
import { auth, bootApp, isoDate, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { OUTBOX_ORDER } from "./outbox-order";

describe("E2E: standalone and Kiorly offline", () => {
  let t: TestApp, solo: Fixture, f: Fixture;
  before(async () => {
    t = await bootApp();
    solo = await seedTenant(t, { edition: "CHAIN", settings: { ownerPhone: "+201000000000", mode: "STANDALONE" } });
    f = await seedTenant(t, { settings: { ownerPhone: "+201000000000", mode: "INTEGRATED" } });
    await openShift(t, solo); await openShift(t, f);
    await t.http.put(`/api/v1/kiorly-orders/settings/${f.branchId}`).set(auth(f.users.owner.token)).send({ optedIn: true, deliveryRadiusKm: "7.5", prepMinutes: 25, slaMinutes: 10 });
  });
  after(async () => { delete process.env.KIORLY_MODE; await t.close(); });

  it("STANDALONE: walk-in sale, paper Rx dispense and PO to goods receipt work; Kiorly events and machine calls are refused; nothing is queued for Kiorly", async () => {
    const otc = await seedDrug(t, solo, { price: "15.00" });
    const rxDrug = await seedDrug(t, solo, { price: "40.00", rxOnly: true });
    await receive(t, solo, { drugId: otc.id, quantity: 20 }); await receive(t, solo, { drugId: rxDrug.id, quantity: 20 });
    const sale = await t.http.post("/api/v1/pos/sales").set(auth(solo.users.cashier.token)).send({ idempotencyKey: key(), lines: [{ drugId: otc.id, quantity: 2 }], payments: [{ method: "CASH", amount: "30.00" }] });
    assert.equal(sale.status, 201, JSON.stringify(sale.body));
    const ph = auth(solo.users.pharmacist.token);
    const rx = await t.http.post("/api/v1/prescriptions/paper").set(ph).send({ patient: { displayName: "Walk-in" }, prescriberName: "Dr Local", prescriberLicenceNo: "MD-55", lines: [{ drugId: rxDrug.id, quantity: 2, directions: "twice daily" }] });
    assert.equal(rx.status, 201, JSON.stringify(rx.body));
    assert.equal((await t.http.post(`/api/v1/prescriptions/${rx.body.id}/validate`).set(ph)).body.validated, true);
    const d = await t.http.post("/api/v1/dispensings").set(ph).send({ branchId: solo.branchId, prescriptionId: rx.body.id, items: [{ drugId: rxDrug.id, quantity: 2 }] });
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal((await t.http.post(`/api/v1/dispensings/${d.body.id}/signoff`).set(ph).send({})).status, 201);
    const done = await t.http.post(`/api/v1/dispensings/${d.body.id}/complete`).set(auth(solo.users.cashier.token)).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "80.00" }] });
    assert.equal(done.status, 201, JSON.stringify(done.body));
    // supplier PO -> goods receipt
    const sup = (await t.http.post("/api/v1/suppliers").set(auth(solo.users.owner.token)).send({ name: `Sup-${randomUUID().slice(0, 4)}`, phone: "01000000009", email: "supplier@example.test" })).body;
    const po = await t.http.post("/api/v1/purchase-orders").set(auth(solo.users.owner.token)).send({ branchId: solo.branchId, supplierId: sup.id, lines: [{ drugId: otc.id, qtyOrdered: 10, unitCost: "9.00" }] });
    assert.equal(po.status, 201, JSON.stringify(po.body));
    assert.equal((await t.http.post(`/api/v1/purchase-orders/${po.body.id}/send`).set(auth(solo.users.owner.token)).send({ via: "EMAIL" })).status, 201);
    const gr = await t.http.post("/api/v1/inventory/receipts").set(auth(solo.users.owner.token)).send({ branchId: solo.branchId, purchaseOrderId: po.body.id, supplierId: sup.id, lines: [{ drugId: otc.id, lotNumber: `GR-${randomUUID().slice(0, 4)}`, expiryDate: isoDate(300), quantity: 10, unitCost: "9.00" }] });
    assert.equal(gr.status, 201, JSON.stringify(gr.body));
    assert.equal((await t.prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.body.id } })).status, "RECEIVED");
    // Kiorly is refused
    const ev = { eventId: `ev_${randomUUID()}`, type: "PrescriptionIssued", data: {} }; const raw = JSON.stringify(ev);
    const s = signWebhook({ secret: solo.client.webhookSecret, body: raw, eventType: ev.type, eventId: ev.eventId, clientKey: solo.client.key });
    const w = await t.http.post("/api/v1/webhooks/kiorly").set(s.headers).send(raw);
    assert.equal(w.status, 403); assert.equal(w.body.code, "STANDALONE_MODE");
    const m = signKiorlyRequest({ clientKey: solo.client.key, clientSecret: solo.client.secret, method: "GET", path: "/marketplace/v1/availability", body: "" });
    assert.ok((await t.http.get("/marketplace/v1/availability").set(m.headers)).status >= 400);
    assert.equal(await t.prisma.outboxEvent.count({ where: { orgId: solo.orgId } }), 0);
  });

  it("INTEGRATED, Kiorly offline: the order completes at the counter, events back off, dead-letter, and an audited replay delivers each exactly once when Kiorly is back", async () => {
    // Kiorly is down: a closed port
    await t.prisma.integrationClient.updateMany({ where: { orgId: f.orgId }, data: { kiorlyBaseUrl: "http://127.0.0.1:9" } });
    process.env.KIORLY_MODE = "real";
    const drug = await seedDrug(t, f, { price: "20.00" });
    await receive(t, f, { drugId: drug.id, quantity: 10 });
    const orderId = `off-${randomUUID()}`;
    const body = JSON.stringify({ orderId, branchId: f.branchId, prepaid: true, lines: [{ sku: drug.id, quantity: 2, unitPrice: "20.00" }] });
    const ms = signKiorlyRequest({ clientKey: f.client.key, clientSecret: f.client.secret, method: "POST", path: "/marketplace/v1/orders", body });
    assert.equal((await t.http.post("/marketplace/v1/orders").set({ ...ms.headers, "content-type": "application/json" }).send(body)).status, 201);
    const o = await t.prisma.kiorlyOrder.findFirstOrThrow({ where: { orgId: f.orgId, externalOrderId: orderId } });
    const ph = auth(f.users.pharmacist.token);
    const acc = await t.http.post(`/api/v1/kiorly-orders/${o.id}/accept`).set(ph).send({});
    await t.http.post(`/api/v1/dispensings/${acc.body.dispensing.id}/signoff`).set(ph).send({});
    assert.equal((await t.http.post(`/api/v1/kiorly-orders/${o.id}/ready`).set(ph)).status, 201);
    const done = await t.http.post(`/api/v1/dispensings/${acc.body.dispensing.id}/complete`).set(ph).send({ idempotencyKey: key() });
    assert.equal(done.status, 201, "the counter never waits for Kiorly");
    const mine = () => t.prisma.outboxEvent.findMany({ where: { orgId: f.orgId, aggregateId: orderId }, orderBy: OUTBOX_ORDER });
    process.env.OUTBOX_BREAKER_THRESHOLD = "1000"; // this test is about the retry mechanics and the dead letter: the F-03 breaker has its own test (f03-outbox-long-outage.e2e.test.ts)
    process.env.KIORLY_MP_BREAKER_THRESHOLD = "100"; // same for the marketplace circuit breaker (outbound-breaker.node.test.ts): eight failing sweeps must each spend an attempt
    for (let i = 0; i < 8; i++) {
      await t.prisma.outboxEvent.updateMany({ where: { orgId: f.orgId, aggregateId: orderId, status: "PENDING" }, data: { nextAttemptAt: new Date(0) } });
      await t.outbox.deliverDue(200);
    }
    // F-03: 8 failed attempts no longer dead-letter an event (that was about 4 minutes of outage): the head is parked and still PENDING, its follower waits behind it
    const parked = await mine();
    assert.deepEqual(parked.map((e) => [e.type, e.status, e.attempts]), [["OrderReady", "PENDING", 8], ["DispenseCompleted", "PENDING", 0]]);
    // only the wall-clock horizon (OUTBOX_DEAD_AFTER_MS, default 72 h) dead-letters: here it is shortened to 5 minutes and the events are 2 hours old
    process.env.OUTBOX_DEAD_AFTER_MS = String(5 * 60_000);
    const old = Date.now() - 2 * 3_600_000; // keep their order: OrderReady first
    await t.prisma.outboxEvent.updateMany({ where: { orgId: f.orgId, aggregateId: orderId, type: "OrderReady" }, data: { occurredAt: new Date(old), nextAttemptAt: new Date(0) } });
    await t.prisma.outboxEvent.updateMany({ where: { orgId: f.orgId, aggregateId: orderId, type: "DispenseCompleted" }, data: { occurredAt: new Date(old + 1000), nextAttemptAt: new Date(0) } });
    await t.outbox.deliverDue(200);
    delete process.env.OUTBOX_DEAD_AFTER_MS; delete process.env.OUTBOX_BREAKER_THRESHOLD; delete process.env.KIORLY_MP_BREAKER_THRESHOLD;
    const dead = await mine();
    assert.deepEqual(dead.map((e) => [e.type, e.status]), [["OrderReady", "FAILED"], ["DispenseCompleted", "FAILED"]]);
    assert.ok(dead.every((e) => e.attempts >= 1 && !!e.lastError));
    // Kiorly is back: a local receiver that counts deliveries per event id
    const got = new Map<string, number>();
    const srv: Server = createServer((req, res) => { const id = String(req.headers["x-kiorly-event-id"] ?? ""); got.set(id, (got.get(id) ?? 0) + 1); req.resume(); req.on("end", () => { res.writeHead(200); res.end("{}"); }); });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    try {
      const port = (srv.address() as { port: number }).port;
      await t.prisma.integrationClient.updateMany({ where: { orgId: f.orgId }, data: { kiorlyBaseUrl: `http://127.0.0.1:${port}` } });
      const rep = await t.http.post("/api/v1/ops/outbox/replay").set(auth(f.users.owner.token)).send({ eventIds: dead.map((e) => e.id) });
      assert.equal(rep.body.reset, 2);
      await Promise.all([t.outbox.deliverDue(200), t.outbox.deliverDue(200), t.outbox.deliverDue(200)]);
      assert.deepEqual((await mine()).map((e) => e.status), ["SENT", "SENT"]);
      for (const e of dead) assert.equal(got.get(e.id), 1, `event ${e.type} delivered once`);
    } finally { srv.close(); delete process.env.KIORLY_MODE; }
  });
});
