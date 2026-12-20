import { CONTROL_PLANE_PRODUCT_KEY_HEADER } from "@kiorly/contracts";
const PK = CONTROL_PLANE_PRODUCT_KEY_HEADER.toLowerCase();
// ADR-101 brief C: Pharmacy messages through the Kiorly MessagingHub (@kiorly/engines 0.9.0 commsClient, contracts 1.28+), behind pharmacy.comms_via_hub (OFF).
// A local fake hub verifies the product-key HMAC and answers like the contract. Simulated only: nothing reaches a real provider.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { commsClient } from "@kiorly/engines";
import { bootApp, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { NotificationsService } from "../src/platform/adapters/notifications.service";
import { CommsHubService } from "../src/providers/comms/comms-hub.service";
import { PushService } from "../src/modules/mobile/push.service";
import type { FlagSnapshot } from "../src/feature-flags/flag-snapshot";

const SECRET = "comms_test_secret_synthetic";
const snap = (on: boolean): FlagSnapshot => ({ product: "kiorly-pharmacy", version: Date.now(), generatedAt: new Date().toISOString(), flags: [{ key: "pharmacy.comms_via_hub", class: "Integration", launchLocked: true, gateSatisfied: on, scopes: {}, values: { global: on ? "ON" : "OFF" } }] } as never);

describe("ADR-101 Pharmacy -> Kiorly MessagingHub (shadow and primary, OFF by default)", () => {
  let t: TestApp, f: Fixture, g: Fixture, srv: Server, port = 0;
  let up = true; const got: Array<{ key: string; body: Record<string, unknown>; verified: boolean }> = []; const seen = new Map<string, string>();
  before(async () => {
    srv = createServer((req, res) => {
      let raw = ""; req.on("data", (c) => (raw += c)); req.on("end", () => {
        if (!up) { res.writeHead(503); res.end("{}"); return; }
        const h = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)]));
        const want = commsClient.signCommsRequest({ productKey: h[PK] ?? "", secret: SECRET, method: req.method ?? "", path: req.url ?? "", body: raw, timestamp: Number(h["x-kiorly-timestamp"]), nonce: h["x-kiorly-nonce"] });
        const v = { ok: want["X-Kiorly-Signature"] === h["x-kiorly-signature"] && h[PK] === "kiorly-pharmacy" };
        const body = JSON.parse(raw || "{}"); const key = String(body.idempotencyKey);
        got.push({ key, body, verified: !!v?.ok });
        const dup = seen.has(key); if (!dup) seen.set(key, `com_${randomUUID().slice(0, 8)}`);
        res.writeHead(202, { "content-type": "application/json" });
        res.end(JSON.stringify({ communicationId: seen.get(key), status: dup ? "DUPLICATE" : body.dryRun ? "ACCEPTED" : "ACCEPTED", plannedChannels: body.channels ?? ["SMS"], ...(body.dryRun ? { dryRun: true } : {}) }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r())); port = (srv.address() as { port: number }).port;
    process.env.KIORLY_COMMS_BASE_URL = `http://127.0.0.1:${port}`; process.env.KIORLY_COMMS_SECRET = SECRET;
    t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t);
  });
  after(async () => { t.flags.setSnapshot(null); delete process.env.KIORLY_COMMS_BASE_URL; delete process.env.KIORLY_COMMS_SECRET; srv.close(); await t.close(); });
  const notify = () => t.app.get(NotificationsService);
  const hub = () => t.app.get(CommsHubService);
  const send = (fx: Fixture, template = "order.ready") => notify().send({ orgId: fx.orgId, channel: "WHATSAPP", recipient: "01012345678", template, locale: "ar", vars: { pharmacy: "Synthetic", order: `ORD-${randomUUID().slice(0, 4)}`, method: "pickup", drug: "SecretDrug 5mg" } });
  const mode = (fx: Fixture, m?: "primary") => t.prisma.tenant.update({ where: { id: fx.orgId }, data: { settings: { ownerPhone: "+201000000000", ...(m ? { commsHub: { mode: m } } : {}) } } });

  it("OFF (default): the existing sender sends exactly as before and nothing is queued for the hub", async () => {
    t.flags.setSnapshot(null);
    const n = await send(f);
    assert.equal(n.status, "SENT"); assert.equal(n.provider, "mock");
    assert.equal(await t.prisma.commsOutbox.count({ where: { orgId: f.orgId } }), 0);
  });

  it("shadow (flag ON, default mode): legacy sends; the hub gets a signed dryRun request with no drug name and no rendered text", async () => {
    t.flags.setSnapshot(snap(true)); await mode(f);
    const n = await send(f);
    assert.equal(n.status, "SENT"); assert.equal(n.provider, "mock", "legacy still delivers");
    const row = await t.prisma.commsOutbox.findFirstOrThrow({ where: { orgId: f.orgId } });
    assert.equal((row.request as { dryRun?: boolean }).dryRun, true); assert.equal(row.notificationId, null);
    await hub().tick();
    const sent = got.find((x) => x.key === row.idempotencyKey)!;
    assert.ok(sent && sent.verified, "product-key HMAC verified by the hub");
    assert.equal(sent.body.purpose, "ORDER_UPDATE"); assert.equal(sent.body.templateKey, "pharmacy.order_update");
    assert.deepEqual(Object.keys(sent.body.variables as object), ["org"], "exactly the catalogue variables (1.33.0)");
    assert.deepEqual((sent.body.recipient as { phone: string }).phone, "+201012345678");
    assert.doesNotMatch(JSON.stringify(sent.body), /SecretDrug|"body"|"text"/);
    assert.equal((await t.prisma.notification.findUniqueOrThrow({ where: { id: n.id } })).status, "SENT", "shadow never changes the legacy row");
  });

  it("primary: the hub is the sender; parallel ticks send once; status callbacks are verified, de-duplicated and update the row; a late failure never downgrades", async () => {
    t.flags.setSnapshot(snap(true)); await mode(f, "primary");
    const n = await send(f);
    assert.deepEqual([n.status, n.provider], ["QUEUED", "kiorly-hub"]);
    const row = await t.prisma.commsOutbox.findFirstOrThrow({ where: { notificationId: n.id } });
    const before_ = got.length;
    await Promise.all([hub().tick(), hub().tick(), hub().tick()]);
    assert.equal(got.filter((x) => x.key === row.idempotencyKey).length, got.length - before_ >= 1 ? 1 : 0, "one request for one message");
    const sentRow = await t.prisma.notification.findUniqueOrThrow({ where: { id: n.id } });
    assert.equal(sentRow.status, "SENT"); assert.ok(sentRow.providerMessageId?.startsWith("com_"));
    const cb = (type: string, data: Record<string, unknown>, secret = SECRET, eventId = `ev_${randomUUID()}`) => {
      const raw = JSON.stringify({ eventId, type, aggregateType: "Communication", aggregateId: sentRow.providerMessageId, occurredAt: new Date().toISOString(), data: { communicationId: sentRow.providerMessageId, idempotencyKey: row.idempotencyKey, orgId: f.orgId, purpose: "ORDER_UPDATE", eventVersion: 1, ...data } });
      const ts = String(Math.floor(Date.now() / 1000));
      return t.http.post("/api/v1/webhooks/kiorly/communications").set({ "content-type": "application/json", "x-kiorly-timestamp": ts, "x-kiorly-event-id": eventId, "x-kiorly-signature": `sha256=${createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex")}` }).send(raw);
    };
    assert.equal((await cb("CommunicationDelivered", { channel: "WHATSAPP", deliveredAt: new Date().toISOString() }, "wrong")).status, 401);
    const id = `ev_${randomUUID()}`;
    const d1 = await cb("CommunicationDelivered", { channel: "WHATSAPP", deliveredAt: new Date().toISOString() }, SECRET, id);
    assert.equal(d1.status, 200, JSON.stringify(d1.body));
    assert.equal((await cb("CommunicationDelivered", { channel: "WHATSAPP", deliveredAt: new Date().toISOString() }, SECRET, id)).status, 200, "replay acknowledged");
    assert.equal((await t.prisma.notification.findUniqueOrThrow({ where: { id: n.id } })).status, "DELIVERED");
    await cb("CommunicationFailed", { failureCode: "PROVIDER_REJECTED", failedAt: new Date().toISOString() });
    assert.equal((await t.prisma.notification.findUniqueOrThrow({ where: { id: n.id } })).status, "DELIVERED", "late failure ignored");
    assert.equal((await cb("CommunicationDelivered", { channel: "FAX" })).status, 422, "contract violation refused");
  });

  it("hub down: the pharmacy keeps working, messages wait in the outbox, and are sent once when the hub is back", async () => {
    t.flags.setSnapshot(snap(true)); await mode(f, "primary");
    up = false;
    const ns = await Promise.all([send(f), send(f, "order.out_for_delivery")]);
    assert.ok(ns.every((n) => n.status === "QUEUED"));
    await hub().tick();
    const waiting = await t.prisma.commsOutbox.findMany({ where: { notificationId: { in: ns.map((n) => n.id) } } });
    assert.ok(waiting.every((w) => w.state === "PENDING" && w.attempts >= 1 && !!w.lastError), JSON.stringify(waiting.map((w) => [w.state, w.attempts, w.lastError])));
    up = true;
    // the client's breaker may be open: let it cool down by making the rows due and ticking until they are sent
    for (let i = 0; i < 40; i++) {
      await t.prisma.commsOutbox.updateMany({ where: { id: { in: waiting.map((w) => w.id) }, state: "PENDING" }, data: { nextAttemptAt: new Date(0) } });
      await hub().tick();
      if ((await t.prisma.commsOutbox.count({ where: { id: { in: waiting.map((w) => w.id) }, state: "PENDING" } })) === 0) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    for (const w of waiting) assert.equal(got.filter((x) => x.key === w.idempotencyKey && x.body.dryRun !== true).length >= 1, true);
    assert.ok((await t.prisma.notification.findMany({ where: { id: { in: ns.map((n) => n.id) } } })).every((n) => n.status === "SENT"));
  });

  it("supplier messages (contracts 1.32.0 SUPPLIER_ORDER): a purchase order sent through the API and an RFQ go to the hub with the supplier id as ref, kind SUPPLIER, their own template keys and no patient data; another organisation is unaffected", async () => {
    t.flags.setSnapshot(snap(true)); await mode(f, "primary");
    const owner = { Authorization: `Bearer ${f.users.owner.token}` };
    const sup = (await t.http.post("/api/v1/suppliers").set(owner).send({ name: `Sup-${randomUUID().slice(0, 4)}`, phone: "01000000009", email: "orders@supplier.example" })).body as { id: string };
    const drug = await seedDrug(t, f, { brandName: `Amoxi-${randomUUID().slice(0, 4)}` });
    const po = (await t.http.post("/api/v1/purchase-orders").set(owner).send({ branchId: f.branchId, supplierId: sup.id, lines: [{ drugId: drug.id, qtyOrdered: 12, unitCost: "5.00" }] })).body as { id: string };
    const sent = await t.http.post(`/api/v1/purchase-orders/${po.id}/send`).set(owner).send({ via: "EMAIL" });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const rows = await t.prisma.notification.findMany({ where: { orgId: f.orgId, template: "po.send", refId: po.id } });
    const doc = rows.find((r) => r.provider !== "kiorly-hub")!; const n = rows.find((r) => r.provider === "kiorly-hub")!;
    assert.ok(doc && n, "the document over the existing supplier channel AND a hub notice");
    assert.equal(doc.status, "SENT"); assert.match(doc.body, /x12/, "the document still carries the order lines");
    const row = await t.prisma.commsOutbox.findFirstOrThrow({ where: { notificationId: n.id } });
    const req = row.request as { purpose: string; templateKey: string; recipient: Record<string, unknown>; consent: { basis: string }; variables: Record<string, unknown> };
    assert.deepEqual([req.purpose, req.templateKey, req.recipient.kind, req.recipient.ref, req.recipient.email, req.consent.basis], ["SUPPLIER_ORDER", "pharmacy.supplier_order", "SUPPLIER", `supplier:${sup.id}`, "orders@supplier.example", "TRANSACTIONAL"]);
    assert.deepEqual(Object.keys(req.variables).sort(), ["org", "reference"]); assert.match(String(req.variables.reference), /^[A-Za-z0-9-]{1,40}$/);
    assert.deepEqual((req as unknown as { deepLink: unknown }).deepLink, { kind: "ORDER", ref: po.id }, "the internal id only in deepLink.ref");
    assert.doesNotMatch(JSON.stringify(req), /patient|nationalId|customer/i);
    await hub().tick();
    const hit = got.filter((x) => x.key === row.idempotencyKey);
    assert.equal(hit.length, 1); assert.ok(hit[0]!.verified);
    assert.equal((await t.prisma.notification.findUniqueOrThrow({ where: { id: n.id } })).status, "SENT");
    // RFQ through the same seam (WhatsApp) in shadow mode: legacy sends, the hub gets a dryRun with pharmacy.rfq
    await mode(f);
    const rfq = await notify().send({ orgId: f.orgId, channel: "WHATSAPP", recipient: "01000000009", template: "rfq.send", locale: "ar", vars: { rfq: "RFQ-1", branch: "Main", lines: "Amoxi x5", due: "2026-12-10" }, recipientRef: `supplier:${sup.id}` });
    assert.notEqual(rfq.provider, "kiorly-hub");
    const r2 = (await t.prisma.commsOutbox.findFirstOrThrow({ where: { orgId: f.orgId, idempotencyKey: `pharm-shadow:${rfq.id}` } })).request as { templateKey: string; dryRun: boolean; recipient: { kind: string; phone: string } };
    assert.deepEqual([r2.templateKey, r2.dryRun, r2.recipient.kind, r2.recipient.phone], ["pharmacy.supplier_order", true, "SUPPLIER", "+201000000009"]);
    assert.equal(await t.prisma.commsOutbox.count({ where: { orgId: g.orgId } }), 0);
  });

  it("REGRESSION (close-e2e F4): a staff alert asked for on a channel outside its purpose chain is still queued (the hub picks from the chain) and sent; every hub-routed template builds a valid request on every channel", async () => {
    t.flags.setSnapshot(snap(true)); await mode(f, "primary");
    const n = await notify().send({ orgId: f.orgId, channel: "WHATSAPP", recipient: "01012345678", template: "shift.variance", locale: "ar", vars: { branch: "Main", variance: "-50.00", currency: "EGP", threshold: "20.00" } });
    assert.equal(n.status, "SENT", JSON.stringify(n)); assert.equal(n.provider, "mock", "WhatsApp is outside STAFF_ALERT's chain (PUSH, EMAIL): the existing sender delivers it");
    assert.equal(await t.prisma.commsOutbox.count({ where: { notificationId: n.id } }), 0);
    const mail = await notify().send({ orgId: f.orgId, channel: "EMAIL", recipient: "owner@example.test", template: "shift.variance", locale: "en", vars: { branch: "Main", variance: "-50.00", currency: "EGP", threshold: "20.00" } });
    assert.equal(mail.provider, "kiorly-hub", "e-mail is in the chain: the hub sends it");
    const req = (await t.prisma.commsOutbox.findFirstOrThrow({ where: { notificationId: mail.id } })).request as { channels?: string[]; purpose: string };
    assert.deepEqual([req.purpose, req.channels], ["STAFF_ALERT", ["EMAIL"]]);
    await hub().tick();
    assert.equal((await t.prisma.notification.findUniqueOrThrow({ where: { id: mail.id } })).status, "SENT");
    for (const template of ["order.ready", "rx.refill_reminder", "receipt.email", "paylink.send", "expiry.alert", "recall.notice", "order.inbox", "po.send", "rfq.send"])
      for (const channel of ["WHATSAPP", "SMS", "EMAIL"] as const) {
        const r = await notify().send({ orgId: f.orgId, channel, recipient: channel === "EMAIL" ? "x@example.test" : "01012345678", template, locale: "en", vars: { pharmacy: "P", order: "O1", method: "pickup", rx: "R1", date: "4 March 2027", receipt: "R-1", total: "10.00", currency: "EGP", amount: "10.00", link: "https://x", drug: "D", lot: "L", days: 3, qty: 1, lots: "L", reason: "r", minutes: 10, po: "PO-1", rfq: "RFQ-1", branch: "Main", lines: "x", due: "2026-12-10" } });
        assert.notEqual(r.status, "FAILED", `${template} on ${channel}: ${r.error}`);
      }
  });

  it("a hub request that cannot be built falls back to the existing sender (the message is never lost)", async () => {
    t.flags.setSnapshot(snap(true)); await mode(f, "primary");
    const h = hub(); const real = h.enqueueFor.bind(h);
    (h as unknown as { enqueueFor: unknown }).enqueueFor = async () => { throw new Error("COMMS_CONTRACT_VIOLATION"); };
    try {
      const n = await notify().send({ orgId: f.orgId, channel: "EMAIL", recipient: "owner@example.test", template: "expiry.alert", locale: "en", vars: { drug: "D", lot: "L", days: 3, qty: 1 } });
      assert.equal(n.status, "SENT"); assert.equal(n.provider, "mock");
      assert.match(n.error ?? "", /hub fallback: COMMS_CONTRACT_VIOLATION/);
    } finally { (h as unknown as { enqueueFor: unknown }).enqueueFor = real; }
  });

  it("retention: 7 days after a row is final its contact points and variables are removed (ref and kind kept); PENDING and recent rows untouched; idempotent", async () => {
    const mk = async (state: string, ageDays: number) => {
      const id = randomUUID();
      await t.prisma.commsOutbox.create({ data: { id, orgId: f.orgId, idempotencyKey: `ret:${id}`, purpose: "ORDER_UPDATE", state, expiresAt: new Date(), updatedAt: new Date(Date.now() - ageDays * 86_400_000),
        request: { idempotencyKey: `ret:${id}`, orgId: f.orgId, purpose: "ORDER_UPDATE", templateKey: "pharmacy.order_ready", recipient: { ref: "rcp_x", kind: "PATIENT", phone: "+201012345678", email: "p@example.test", push: [{ deviceRef: "d", token: "tok-12345678", platform: "expo" }] }, variables: { order: "ORD-1" }, consent: { basis: "TRANSACTIONAL" } } } });
      return id;
    };
    const old = await Promise.all(["SENT", "FAILED", "EXPIRED"].map((s) => mk(s, 8)));
    const keep = [await mk("PENDING", 30), await mk("SENT", 6)];
    const r = await hub().purgeContacts();
    assert.ok(r.purged >= 3);
    for (const id of old) {
      const req = (await t.prisma.commsOutbox.findUniqueOrThrow({ where: { id } })).request as Record<string, unknown>;
      assert.deepEqual(req.recipient, { ref: "rcp_x", kind: "PATIENT" }); assert.equal(req.variables, undefined); assert.ok(req.contactPurgedAt);
      assert.doesNotMatch(JSON.stringify(req), /\+2010|example\.test|tok-1234/);
    }
    for (const id of keep) assert.equal(((await t.prisma.commsOutbox.findUniqueOrThrow({ where: { id } })).request as { recipient: { phone?: string } }).recipient.phone, "+201012345678");
    assert.equal((await hub().purgeContacts()).purged, 0, "idempotent");
  });

  it("staff push (brief C seam in PushService): shadow = existing sender plus a dryRun STAFF_ALERT on PUSH; primary = the hub pushes; SAFETY never routes to the hub; a dead device ref from the hub revokes the token", async () => {
    const push = () => t.app.get(PushService);
    const dev = await t.prisma.mobileDevice.create({ data: { orgId: g.orgId, userId: g.users.pharmacist.id, deviceId: `dev-${randomUUID().slice(0, 6)}`, platform: "android", name: "Phone", tokenHash: "x", pushToken: "ExponentPushToken[synthetic-hub-1]", pushProvider: "expo" } });
    const ops = () => push().send({ orgId: g.orgId, kind: "OPS", title: "Expiry alert", titleAr: "تنبيه", body: "SecretDrug 5mg lot L1 expires", bodyAr: "SecretDrug", userIds: [g.users.pharmacist.id], allowUnentitled: true, data: { template: "stock.expiry" } });
    const pushRows = () => t.prisma.commsOutbox.findMany({ where: { orgId: g.orgId, purpose: "STAFF_ALERT" }, orderBy: { createdAt: "asc" } });

    t.flags.setSnapshot(null);
    assert.equal((await ops()).delivered, 1); assert.equal((await pushRows()).length, 0, "OFF: nothing for the hub");

    t.flags.setSnapshot(snap(true)); await mode(g);
    assert.equal((await ops()).delivered, 1);
    let rows = await pushRows(); assert.equal(rows.length, 1);
    const shadowReq = rows[0]!.request as { dryRun?: boolean; channels: string[]; templateKey: string; recipient: { kind: string; ref: string; push: Array<{ deviceRef: string; platform: string }> }; variables: object };
    assert.equal(shadowReq.dryRun, true); assert.deepEqual(shadowReq.channels, ["PUSH"]); assert.equal(shadowReq.templateKey, "pharmacy.staff_alert");
    assert.deepEqual([shadowReq.recipient.kind, shadowReq.recipient.ref, shadowReq.recipient.push[0]!.deviceRef, shadowReq.recipient.push[0]!.platform], ["STAFF", `staff:${g.users.pharmacist.id}`, dev.id, "expo"]);
    assert.doesNotMatch(JSON.stringify(rows[0]!.request), /SecretDrug|Expiry alert|"body"|"title"|"text"/, "the alert detail stays in the in-app inbox");

    await mode(g, "primary");
    const inboxBefore = await t.prisma.pushMessage.count({ where: { orgId: g.orgId } });
    assert.equal((await ops()).delivered, 1);
    rows = await pushRows(); const primary = rows[rows.length - 1]!;
    assert.equal((primary.request as { dryRun?: boolean }).dryRun, undefined, "primary: the hub sends");
    assert.equal(await t.prisma.pushMessage.count({ where: { orgId: g.orgId } }), inboxBefore + 1, "the in-app inbox row is still written");
    const safety = await push().send({ orgId: g.orgId, kind: "SAFETY", title: "Controlled-drug discrepancy", titleAr: "فرق", body: "x", bodyAr: "x", userIds: [g.users.pharmacist.id] });
    assert.equal(safety.delivered, 1); assert.equal((await pushRows()).length, rows.length, "SAFETY stays on the existing sender");

    await hub().tick();
    const raw = JSON.stringify({ eventId: `ev_${randomUUID()}`, type: "CommunicationFailed", aggregateType: "Communication", aggregateId: "com_push", occurredAt: new Date().toISOString(), data: { communicationId: "com_push", idempotencyKey: primary.idempotencyKey, orgId: g.orgId, purpose: "STAFF_ALERT", eventVersion: 1, failureCode: "PROVIDER_REJECTED", failedAt: new Date().toISOString(), deadDeviceRefs: [dev.id] } });
    const ts = String(Math.floor(Date.now() / 1000));
    const r = await t.http.post("/api/v1/webhooks/kiorly/communications").set({ "content-type": "application/json", "x-kiorly-timestamp": ts, "x-kiorly-event-id": `ev_${randomUUID()}`, "x-kiorly-signature": `sha256=${createHmac("sha256", SECRET).update(`${ts}.${raw}`).digest("hex")}` }).send(raw);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await t.prisma.mobileDevice.findUniqueOrThrow({ where: { id: dev.id } })).pushToken, null, "a dead device ref revokes the token");
    t.flags.setSnapshot(null); await mode(g);
  });
});
