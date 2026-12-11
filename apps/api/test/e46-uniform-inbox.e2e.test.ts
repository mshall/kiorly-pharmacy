// E46 (G-P1-05) uniform inbox, dedupe, dead-letter and scoped audited replay for the eRx webhook, plus the outbound dead-letter replay.
// Failure injection: duplicate delivery (sequential and parallel), out-of-order (cancel before issue), transient failure, poison event, cross-tenant
// replay, cross-tenant branch addressing, cross-tenant event-id reuse.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signWebhook } from "@kiorex/contracts";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";
import { PrescriptionsService } from "../src/modules/prescriptions/prescriptions.service";
import { DomainError } from "../src/common/errors";
import type { FlagSnapshot } from "../src/feature-flags/flag-snapshot";

const snap = (on: boolean): FlagSnapshot => ({ product: "kiorly-pharmacy", version: Date.now(), generatedAt: new Date().toISOString(), flags: [{ key: "pharmacy.inbound_inbox_erx", class: "Integration", launchLocked: true, gateSatisfied: on, scopes: {}, values: { global: on ? "ON" : "OFF" } }] } as never);

describe("E46 uniform inbox for eRx events and outbound dead-letter replay", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });

  const post = (body: { eventId: string; type: string }, fx: Fixture = f, branch?: string) => {
    const raw = JSON.stringify(body);
    const signed = signWebhook({ secret: fx.client.webhookSecret, body: raw, eventType: body.type, eventId: body.eventId, clientKey: fx.client.key });
    return t.http.post("/api/v1/webhooks/kiorex").set({ ...signed.headers, ...(branch ? { "x-kiorex-branch-id": branch } : {}) }).send(raw);
  };
  const envelope = (type: string, id: string, data: Record<string, unknown>, eventId = `ev_${randomUUID()}`) => ({ eventId, type, aggregateType: "Prescription", aggregateId: id, target: "KIOREX", occurredAt: new Date().toISOString(), data: { ...data, aggregateType: "Prescription", aggregateId: id } });
  const issued = (rxRef: string, eventId?: string) => envelope("PrescriptionIssued", rxRef, { prescriptionId: rxRef, encounterId: rxRef, clinicId: "clinic_1", patientRef: "pat_inbox", prescriberId: "clin_1", consentToken: "ct_01JF3ZC111", issuedAt: new Date().toISOString(), prescriber: { id: "clin_1", name: "Dr Inbox", licenceNo: "EG-MD-1", licenceVerified: true }, items: [{ activeIngredient: "amoxicillin", strength: "500 mg", quantity: 10, quantitySource: "PRESCRIBER" }] }, eventId);
  const cancelled = (rxRef: string) => envelope("PrescriptionCancelled", rxRef, { prescriptionId: rxRef, encounterId: rxRef, clinicId: "clinic_1", patientRef: "pat_inbox", version: 1, reasonCode: "ISSUED_IN_ERROR", cancelledAt: new Date().toISOString(), cancelledBy: { id: "clin_1" } });
  const ref = () => `enc_${randomUUID().slice(0, 8)}`;
  const rxCount = (fx: Fixture, r: string) => t.prisma.prescription.count({ where: { orgId: fx.orgId, sourceRxRef: r } });

  it("flag OFF (default): behaviour unchanged, durable dedupe on eventId, no inbox row", async () => {
    t.flags.setSnapshot(null);
    const r = ref(); const e = issued(r);
    const a = await post(e); assert.equal(a.status, 200, JSON.stringify(a.body)); assert.equal(a.body.status, "created");
    const b = await post(e); assert.equal(b.status, 200); assert.equal(b.body.duplicate, true);
    assert.equal(await rxCount(f, r), 1);
    assert.equal(await t.prisma.inboxEvent.count({ where: { orgId: f.orgId, consumer: "kiorex.erx" } }), 0);
  });

  it("any flag state: a branch header naming another organisation's branch is refused and nothing is stored", async () => {
    for (const on of [false, true]) {
      t.flags.setSnapshot(on ? snap(true) : null);
      const r = ref();
      const res = await post(issued(r), f, g.branchId);
      assert.equal(res.status, 404, JSON.stringify(res.body)); assert.equal(res.body.code, "UNKNOWN_BRANCH");
      assert.equal(await rxCount(f, r), 0);
    }
  });

  it("flag ON: applied once under sequential and parallel duplicates; a contract violation (4xx) leaves no trace", async () => {
    t.flags.setSnapshot(snap(true));
    const r = ref(); const e = issued(r);
    const results = await Promise.all(Array.from({ length: 5 }, () => post(e)));
    for (const x of results) assert.ok(x.status === 200 || x.status === 503, `${x.status} ${JSON.stringify(x.body)}`);
    assert.ok(results.some((x) => x.status === 200 && x.body.status === "created"));
    assert.equal((await post(e)).status, 200);
    assert.equal(await rxCount(f, r), 1, "exactly one prescription");
    assert.equal((await t.prisma.inboxEvent.findFirstOrThrow({ where: { orgId: f.orgId, consumer: "kiorex.erx", eventId: `${f.orgId}:${e.eventId}` } })).state, "PROCESSED");
    const bad = { ...issued(ref()), data: { prescriptionId: "x" } };
    const rej = await post(bad); assert.equal(rej.status, 422); assert.equal(rej.body.code, "EVENT_CONTRACT_VIOLATION");
    assert.equal(await t.prisma.inboxEvent.count({ where: { consumer: "kiorex.erx", eventId: `${f.orgId}:${bad.eventId}` } }), 0);
  });

  it("flag ON: out of order (cancel before issue) through the inbox: the prescription is born cancelled", async () => {
    t.flags.setSnapshot(snap(true));
    const r = ref();
    assert.equal((await post(cancelled(r))).body.status, "stored");
    const a = await post(issued(r)); assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal((await t.prisma.prescription.findUniqueOrThrow({ where: { id: a.body.prescriptionId } })).erxState, "CANCELLED");
  });

  it("flag ON: the same event id from another organisation is its own event (org-qualified key), never swallowed as a duplicate", async () => {
    t.flags.setSnapshot(snap(true));
    const shared = `ev_${randomUUID()}`;
    const rf = ref(), rg = ref();
    assert.equal((await post(issued(rf, shared))).body.status, "created");
    const other = await post(issued(rg, shared), g);
    assert.equal(other.status, 200, JSON.stringify(other.body)); assert.equal(other.body.status, "created");
    assert.equal(await rxCount(g, rg), 1);
  });

  it("flag ON: transient failure answers 503 with backoff, dead-letters after max attempts, only an org-scoped audited replay re-applies it", async () => {
    t.flags.setSnapshot(snap(true));
    const svc = t.app.get(PrescriptionsService); const real = svc.intakeEvent.bind(svc); let broken = true;
    (svc as unknown as { intakeEvent: unknown }).intakeEvent = async (...a: Parameters<typeof real>) => { if (broken) throw new DomainError("CONSENT_REGISTRY_UNAVAILABLE", "registry down", 503); return real(...a); };
    try {
      const r = ref(); const e = issued(r); const stored = `${f.orgId}:${e.eventId}`;
      const first = await post(e); assert.equal(first.status, 503, JSON.stringify(first.body)); assert.equal(first.body.code, "INBOX_RETRY_LATER");
      let row = await t.prisma.inboxEvent.findFirstOrThrow({ where: { consumer: "kiorex.erx", eventId: stored } });
      assert.deepEqual([row.state, row.attempts, row.orgId], ["FAILED", 1, f.orgId]);
      assert.equal((await post(e)).status, 503, "not due yet: answered without running the effect");
      for (let i = 2; i <= 5; i++) { await t.prisma.inboxEvent.update({ where: { id: row.id }, data: { nextAttemptAt: new Date(0) } }); await post(e); }
      row = await t.prisma.inboxEvent.findUniqueOrThrow({ where: { id: row.id } });
      assert.equal(row.state, "DEAD");
      broken = false;
      const dead = await post(e); assert.equal(dead.status, 409); assert.equal(dead.body.code, "EVENT_DEAD_LETTERED");
      assert.equal(await rxCount(f, r), 0);
      const foreign = await t.http.post("/api/v1/ops/inbox/replay").set(auth(g.users.owner.token)).send({ consumer: "kiorex.erx", eventIds: [stored] });
      assert.equal(foreign.body.reset, 0, "another organisation cannot replay it");
      assert.equal((await t.http.post("/api/v1/ops/inbox/replay").set(auth(f.users.cashier.token)).send({ consumer: "kiorex.erx", eventIds: [stored] })).status, 403);
      const rep = await t.http.post("/api/v1/ops/inbox/replay").set(auth(f.users.owner.token)).send({ consumer: "kiorex.erx", eventIds: [stored] });
      assert.equal(rep.status, 201, JSON.stringify(rep.body)); assert.deepEqual(rep.body.results, [{ eventId: stored, outcome: "APPLIED" }]);
      assert.equal(await rxCount(f, r), 1, "re-applied exactly once from the stored envelope");
      assert.ok(await t.prisma.auditLog.findFirst({ where: { orgId: f.orgId, action: "inbox.replay", actorId: f.users.owner.id } }));
      assert.equal((await post(e)).body.duplicate ?? (await post(e)).body.status === "duplicate", true);
      assert.equal(await rxCount(f, r), 1);
    } finally { (svc as unknown as { intakeEvent: unknown }).intakeEvent = real; }
  });

  it("outbound dead letter: only FAILED events of the caller's organisation are reset, the replay is audited and delivery resumes", async () => {
    const mk = (fx: Fixture) => t.prisma.outboxEvent.create({ data: { orgId: fx.orgId, type: "OrderRejected", aggregateType: "PharmacyOrder", aggregateId: `o-${randomUUID()}`, payload: { eventId: "x", type: "OrderRejected" }, dedupeKey: `t:${randomUUID()}`, target: "KIOREX", status: "FAILED", attempts: 8, lastError: "Kiorly responded 500" } });
    const mine = await mk(f), theirs = await mk(g);
    for (const who of [f.users.cashier, f.users.pharmacist]) assert.equal((await t.http.get("/api/v1/ops/outbox").set(auth(who.token))).status, 403);
    const list = await t.http.get("/api/v1/ops/outbox").set(auth(f.users.owner.token));
    assert.equal(list.status, 200); assert.ok(list.body.some((x: { id: string }) => x.id === mine.id)); assert.ok(!list.body.some((x: { id: string }) => x.id === theirs.id));
    assert.ok(!("payload" in list.body[0]));
    const rep = await t.http.post("/api/v1/ops/outbox/replay").set(auth(f.users.owner.token)).send({ eventIds: [mine.id, theirs.id] });
    assert.equal(rep.status, 201, JSON.stringify(rep.body)); assert.equal(rep.body.reset, 1);
    assert.equal((await t.prisma.outboxEvent.findUniqueOrThrow({ where: { id: mine.id } })).status, "PENDING");
    assert.equal((await t.prisma.outboxEvent.findUniqueOrThrow({ where: { id: theirs.id } })).status, "FAILED", "another organisation's event is untouched");
    assert.ok(await t.prisma.auditLog.findFirst({ where: { orgId: f.orgId, action: "outbox.replay" } }));
    await t.outbox.deliverDue();
    assert.equal((await t.prisma.outboxEvent.findUniqueOrThrow({ where: { id: mine.id } })).status, "SENT");
    assert.equal((await t.http.post("/api/v1/ops/outbox/replay").set(auth(f.users.owner.token)).send({ eventIds: [mine.id] })).body.reset, 0, "a sent event is not replayed");
  });
});
