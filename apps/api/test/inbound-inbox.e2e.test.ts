import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signKiorlyRequest } from "@kiorex/contracts";
import { auth, bootApp, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { MarketplaceService } from "../src/modules/marketplace/marketplace.service";
import type { FlagSnapshot } from "../src/feature-flags/flag-snapshot";

const snap = (on: boolean): FlagSnapshot => ({ product: "kiorly-pharmacy", version: Date.now(), generatedAt: new Date().toISOString(), flags: [{ key: "pharmacy.inbound_inbox", class: "Integration", launchLocked: true, gateSatisfied: on, scopes: {}, values: { global: on ? "ON" : "OFF" } }] } as never);

describe("E46 inbound inbox for Kiorly orders (retry, dead-letter, org-scoped replay), off by default", () => {
  let t: TestApp, f: Fixture, g: Fixture, drugId: string;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t);
    await t.http.put(`/api/v1/kiorex-orders/settings/${f.branchId}`).set(auth(f.users.owner.token)).send({ optedIn: true, deliveryRadiusKm: "7.5", prepMinutes: 25, slaMinutes: 10 });
    drugId = (await seedDrug(t, f, { price: "10.00" })).id; await receive(t, f, { drugId, quantity: 50 });
  });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });
  const post = (fx: Fixture, body: object) => {
    const raw = JSON.stringify(body); const s = signKiorlyRequest({ clientKey: fx.client.key, clientSecret: fx.client.secret, method: "POST", path: "/marketplace/v1/orders", body: raw });
    return t.http.post("/marketplace/v1/orders").set({ ...s.headers, "content-type": "application/json" }).send(raw);
  };
  const order = () => ({ orderId: `ord-${randomUUID()}`, branchId: f.branchId, lines: [{ sku: drugId, quantity: 1, unitPrice: "10.00" }] });

  it("flag OFF (default): behaviour unchanged and no inbox row is written", async () => {
    t.flags.setSnapshot(null);
    const o = order(); const r = await post(f, o);
    assert.ok(r.status < 300, JSON.stringify(r.body)); assert.equal(r.body.replayed, false);
    assert.equal((await post(f, o)).body.replayed, true, "natural-key idempotency as before");
    assert.equal(await t.prisma.inboxEvent.count({ where: { orgId: f.orgId } }), 0);
  });

  it("flag ON: success is recorded; a replayed delivery returns the original; a business rejection (4xx) leaves no trace and is re-evaluated next time", async () => {
    t.flags.setSnapshot(snap(true));
    const o = order(); const r = await post(f, o);
    assert.ok(r.status < 300, JSON.stringify(r.body));
    assert.equal((await t.prisma.inboxEvent.findFirstOrThrow({ where: { orgId: f.orgId, eventId: o.orderId } })).state, "PROCESSED");
    const again = await post(f, o); assert.ok(again.status < 300); assert.equal(again.body.replayed, true);
    assert.equal(await t.prisma.kiorexOrder.count({ where: { orgId: f.orgId, externalOrderId: o.orderId } }), 1);
    const bad = { ...order(), lines: [{ sku: drugId, quantity: 1, unitPrice: "99.00" }] };
    const rej = await post(f, bad); assert.equal(rej.status, 409); assert.equal(rej.body.code, "PRICE_CHANGED");
    assert.equal(await t.prisma.inboxEvent.count({ where: { orgId: f.orgId, eventId: bad.orderId } }), 0, "a deterministic rejection is not a failed event");
  });

  it("flag ON: transient failures answer 503 with backoff, dead-letter after max attempts, and only an org-scoped, permissioned, audited replay revives them", async () => {
    t.flags.setSnapshot(snap(true));
    const svc = t.app.get(MarketplaceService); const real = svc.ingest.bind(svc); let broken = true;
    (svc as unknown as { ingest: unknown }).ingest = async (org: string, d: never) => { if (broken) throw new Error("database blip"); return real(org, d); };
    try {
      const o = order();
      const first = await post(f, o);
      assert.equal(first.status, 503); assert.equal(first.body.code, "INBOX_RETRY_LATER");
      let row = await t.prisma.inboxEvent.findFirstOrThrow({ where: { orgId: f.orgId, eventId: o.orderId } });
      assert.equal(row.state, "FAILED"); assert.equal(row.attempts, 1);
      for (let i = 2; i <= 5; i++) { await t.prisma.inboxEvent.update({ where: { id: row.id }, data: { nextAttemptAt: new Date(0) } }); await post(f, o); }
      row = await t.prisma.inboxEvent.findUniqueOrThrow({ where: { id: row.id } });
      assert.equal(row.state, "DEAD"); assert.equal(row.attempts, 5);
      const dead = await post(f, o); assert.equal(dead.status, 409); assert.equal(dead.body.code, "EVENT_DEAD_LETTERED");
      broken = false;
      assert.equal((await post(f, o)).status, 409, "still dead after the cause is fixed: only a replay revives it");
      assert.equal(await t.prisma.kiorexOrder.count({ where: { orgId: f.orgId, externalOrderId: o.orderId } }), 0);

      // permission and tenancy
      for (const who of [f.users.cashier, f.users.pharmacist, f.users.manager, f.users.chainOps]) assert.equal((await t.http.get("/api/v1/ops/inbox").set(auth(who.token))).status, 403);
      const listed = await t.http.get("/api/v1/ops/inbox?state=DEAD").set(auth(f.users.owner.token));
      assert.equal(listed.status, 200); assert.ok(listed.body.some((r: { eventId: string }) => r.eventId === o.orderId)); assert.ok(!("payload" in listed.body[0]), "payload (patient data) is not listed");
      assert.equal((await t.http.get("/api/v1/ops/inbox?state=DEAD").set(auth(g.users.owner.token))).body.length, 0, "another org sees nothing");
      const foreign = await t.http.post("/api/v1/ops/inbox/replay").set(auth(g.users.owner.token)).send({ consumer: "kiorex.order", eventIds: [o.orderId] });
      assert.equal(foreign.status, 201); assert.equal(foreign.body.reset, 0, "another org cannot replay it");
      assert.equal((await t.prisma.inboxEvent.findUniqueOrThrow({ where: { id: row.id } })).state, "DEAD");

      const rep = await t.http.post("/api/v1/ops/inbox/replay").set(auth(f.users.owner.token)).send({ consumer: "kiorex.order", eventIds: [o.orderId, "does-not-exist"] });
      assert.equal(rep.status, 201, JSON.stringify(rep.body)); assert.equal(rep.body.reset, 1); assert.deepEqual(rep.body.results, [{ eventId: o.orderId, outcome: "APPLIED" }]);
      assert.equal(await t.prisma.kiorexOrder.count({ where: { orgId: f.orgId, externalOrderId: o.orderId } }), 1, "the order exists exactly once");
      assert.equal((await t.prisma.inboxEvent.findUniqueOrThrow({ where: { id: row.id } })).state, "PROCESSED");
      const audit = await t.prisma.auditLog.findFirst({ where: { orgId: f.orgId, action: "inbox.replay" } });
      assert.ok(audit && audit.actorId === f.users.owner.id, "replay is audited with the operator");
      const again = await t.http.post("/api/v1/ops/inbox/replay").set(auth(f.users.owner.token)).send({ consumer: "kiorex.order", eventIds: [o.orderId] });
      assert.equal(again.body.reset, 0, "a processed event is not replayed twice");
    } finally { (svc as unknown as { ingest: unknown }).ingest = real; }
  });

  const cancel = (fx: Fixture, orderId: string) => {
    const path = `/marketplace/v1/orders/${orderId}/cancel`; const raw = JSON.stringify({ reason: "PATIENT_REQUEST" });
    const s = signKiorlyRequest({ clientKey: fx.client.key, clientSecret: fx.client.secret, method: "POST", path, body: raw });
    return t.http.post(path).set({ ...s.headers, "content-type": "application/json" }).send(raw);
  };

  it("G-P1-05 order cancel, flag OFF: unchanged (idempotent on the order state) and no inbox row", async () => {
    t.flags.setSnapshot(null);
    const o = order(); assert.ok((await post(f, o)).status < 300);
    assert.equal((await cancel(f, o.orderId)).body.status, "CANCELLED");
    assert.equal((await cancel(f, o.orderId)).body.status, "CANCELLED");
    assert.equal(await t.prisma.inboxEvent.count({ where: { orgId: f.orgId, consumer: "kiorex.order.cancel" } }), 0);
  });

  it("G-P1-05 order cancel, flag ON: duplicate answered from the inbox; transient failure dead-letters; only the org's audited replay re-applies it; a 4xx passes through", async () => {
    t.flags.setSnapshot(snap(true));
    const o = order(); assert.ok((await post(f, o)).status < 300);
    const first = await cancel(f, o.orderId); assert.equal(first.body.status, "CANCELLED", JSON.stringify(first.body));
    const dup = await cancel(f, o.orderId); assert.equal(dup.status, 201); assert.equal(dup.body.replayed, true);
    assert.equal((await t.prisma.inboxEvent.findFirstOrThrow({ where: { consumer: "kiorex.order.cancel", eventId: `${f.orgId}:${o.orderId}` } })).state, "PROCESSED");
    const unknown = await cancel(f, `ord-${randomUUID()}`); assert.equal(unknown.status, 404, "a business answer passes through");
    assert.equal(await t.prisma.inboxEvent.count({ where: { consumer: "kiorex.order.cancel", orgId: f.orgId, state: { not: "PROCESSED" } } }), 0, "a deterministic rejection is not a failed event");

    const svc = t.app.get(MarketplaceService); const real = svc.cancelByKiorex.bind(svc); let broken = true;
    (svc as unknown as { cancelByKiorex: unknown }).cancelByKiorex = async (...a: Parameters<typeof real>) => { if (broken) throw new Error("database briefly unavailable"); return real(...a); };
    try {
      const o2 = order(); assert.ok((await post(f, o2)).status < 300); const key = `${f.orgId}:${o2.orderId}`;
      assert.equal((await cancel(f, o2.orderId)).status, 503);
      let row = await t.prisma.inboxEvent.findFirstOrThrow({ where: { consumer: "kiorex.order.cancel", eventId: key } });
      for (let i = 2; i <= 5; i++) { await t.prisma.inboxEvent.update({ where: { id: row.id }, data: { nextAttemptAt: new Date(0) } }); await cancel(f, o2.orderId); }
      row = await t.prisma.inboxEvent.findUniqueOrThrow({ where: { id: row.id } }); assert.equal(row.state, "DEAD");
      broken = false;
      const dead = await cancel(f, o2.orderId); assert.equal(dead.status, 409); assert.equal(dead.body.code, "EVENT_DEAD_LETTERED");
      assert.notEqual((await t.prisma.kiorexOrder.findFirstOrThrow({ where: { orgId: f.orgId, externalOrderId: o2.orderId } })).status, "CANCELLED");
      assert.equal((await t.http.post("/api/v1/ops/inbox/replay").set(auth(g.users.owner.token)).send({ consumer: "kiorex.order.cancel", eventIds: [key] })).body.reset, 0, "another organisation cannot replay it");
      const rep = await t.http.post("/api/v1/ops/inbox/replay").set(auth(f.users.owner.token)).send({ consumer: "kiorex.order.cancel", eventIds: [key] });
      assert.deepEqual(rep.body.results, [{ eventId: key, outcome: "APPLIED" }], JSON.stringify(rep.body));
      assert.equal((await t.prisma.kiorexOrder.findFirstOrThrow({ where: { orgId: f.orgId, externalOrderId: o2.orderId } })).status, "CANCELLED");
      assert.ok(await t.prisma.auditLog.findFirst({ where: { orgId: f.orgId, action: "inbox.replay", entityId: "kiorex.order.cancel" } }));
    } finally { (svc as unknown as { cancelByKiorex: unknown }).cancelByKiorex = real; t.flags.setSnapshot(null); }
  });
});
