import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signWebhook } from "@kiorex/contracts";
import { auth, bootApp, isoDate, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { flagsOff } from "./wc-helpers";

describe("P03 medication sync, S07 follow-up reminders, P04 refill requests", () => {
  let t: TestApp, f: Fixture, other: Fixture, patientId: string, planId: string;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); other = await seedTenant(t);
    patientId = (await t.prisma.patientRef.create({ data: { orgId: f.orgId, displayName: "Chronic Customer", phone: "+201000000321", consentMarketing: true, kiorexPassportRef: `pp_${randomUUID().slice(0, 8)}` } })).id;
  });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });
  const ph = () => auth(f.users.pharmacist.token);

  it("a sync plan aligns every medicine to one date (short fill today); controlled medicines are refused; one plan per customer", async () => {
    const a = await seedDrug(t, f, { activeIngredient: `metformin-${Date.now()}` }), b = await seedDrug(t, f, { activeIngredient: `amlodipine-${Date.now()}` }), c = await seedDrug(t, f, { controlledSchedule: "SCHEDULE_3", rxOnly: true });
    assert.equal((await t.http.post("/api/v1/med-sync/plans").set(ph()).send({ patientId, firstSyncOn: isoDate(10), items: [{ drugId: c.id, dailyUnits: 1 }] })).body.code, "MEDSYNC_CONTROLLED");
    const p = await t.http.post("/api/v1/med-sync/plans").set(ph()).send({ patientId, firstSyncOn: isoDate(10), items: [{ drugId: a.id, dailyUnits: 2 }, { drugId: b.id, dailyUnits: 1 }] });
    assert.equal(p.status, 201, JSON.stringify(p.body));
    planId = p.body.id;
    assert.deepEqual(p.body.items.map((i: { alignUnits: number; cycleUnits: number }) => [i.alignUnits, i.cycleUnits]), [[20, 60], [10, 30]]);
    assert.equal(p.body.items[0].pdc, null, "no fills yet: no data, not 0%");
    assert.equal((await t.http.post("/api/v1/med-sync/plans").set(ph()).send({ patientId, firstSyncOn: isoDate(10), items: [{ drugId: a.id, dailyUnits: 1 }] })).body.code, "MEDSYNC_EXISTS");
    assert.equal((await t.http.post("/api/v1/med-sync/plans").set(ph()).send({ patientId, firstSyncOn: isoDate(-1), items: [{ drugId: a.id, dailyUnits: 1 }] })).body.code, "SYNC_DATE_PAST");
  });

  it("reminders: due within the lead days, sent once per day even when run twice, only with consent; collection closes the item as booked", async () => {
    await t.prisma.medSyncPlan.update({ where: { id: planId }, data: { nextSyncOn: new Date(`${isoDate(2)}T00:00:00Z`) } });
    const due = await t.http.get("/api/v1/followups/due").set(ph());
    assert.equal(due.body.find((d: { subjectRef: string }) => d.subjectRef === patientId)?.status, "UPCOMING");
    const [r1, r2] = await Promise.all([t.http.post("/api/v1/followups/run").set(ph()), t.http.post("/api/v1/followups/run").set(ph())]);
    assert.equal(r1.body.sent + r2.body.sent, 1, JSON.stringify([r1.body, r2.body]));
    assert.equal(await t.prisma.notification.count({ where: { orgId: f.orgId, template: "followup.medsync" } }), 1);
    const c = await t.http.post(`/api/v1/med-sync/plans/${planId}/collected`).set(ph());
    assert.equal(c.body.nextSyncOn, isoDate(32));
    const stats = await t.http.get("/api/v1/followups/stats").set(auth(f.users.owner.token));
    assert.deepEqual([stats.body["pharmacy-medsync"].reminded, stats.body["pharmacy-medsync"].booked], [1, 1]);
    // no consent: skipped with the reason
    await t.prisma.patientRef.update({ where: { id: patientId }, data: { consentMarketing: false } });
    await t.prisma.medSyncPlan.update({ where: { id: planId }, data: { nextSyncOn: new Date(`${isoDate(1)}T00:00:00Z`) } });
    const r3 = await t.http.post("/api/v1/followups/run").set(ph());
    assert.equal(r3.body.sent, 0);
    assert.ok(r3.body.skipped.some((s: { reason: string }) => s.reason === "NO_CONSENT"));
    await t.prisma.patientRef.update({ where: { id: patientId }, data: { consentMarketing: true } });
  });

  it("refill requests: staff queue, signed patient-app and WhatsApp-reply ingress (reply words only, idempotent, unknown patients ignored)", async () => {
    assert.equal((await t.http.post("/api/v1/refill-requests").set(auth(f.users.cashier.token)).send({ patientId, source: "PHONE" })).status, 201);
    const send = (body: object) => { const raw = JSON.stringify(body); const s = signWebhook({ secret: f.client.webhookSecret, body: raw, clientKey: f.client.key }); return t.http.post("/api/v1/integration/v1/refill-requests").set({ ...s.headers, "content-type": "application/json" }).send(raw); };
    const pp = (await t.prisma.patientRef.findUniqueOrThrow({ where: { id: patientId } })).kiorexPassportRef!;
    const ev = `ev_${randomUUID()}`;
    const a = await send({ eventId: ev, source: "PATIENT_APP", passportRef: pp });
    assert.deepEqual([a.status, a.body.queued], [202, true]);
    assert.equal((await send({ eventId: ev, source: "PATIENT_APP", passportRef: pp })).body.replayed, true);
    assert.equal((await send({ eventId: `ev_${randomUUID()}`, source: "WHATSAPP_REPLY", phone: "+201000000321", text: "شكرا" })).body.reason, "NOT_A_REFILL");
    assert.equal((await send({ eventId: `ev_${randomUUID()}`, source: "WHATSAPP_REPLY", phone: "+201000000321", text: "تجديد من فضلك" })).body.queued, true);
    assert.equal((await send({ eventId: `ev_${randomUUID()}`, source: "WHATSAPP_REPLY", phone: "+209999999999", text: "refill" })).body.reason, "UNKNOWN_PATIENT");
    const bad = await t.http.post("/api/v1/integration/v1/refill-requests").set({ "x-kiorly-client-key": f.client.key, "content-type": "application/json" }).send({ eventId: "x", source: "PATIENT_APP" });
    assert.equal(bad.status, 401);
    const q = await t.http.get("/api/v1/refill-requests").set(ph());
    assert.equal(q.body.length, 3);
    const id = q.body[0].id;
    assert.equal((await t.http.post(`/api/v1/refill-requests/${id}/move`).set(ph()).send({ to: "COLLECTED" })).body.code, "BAD_TRANSITION");
    for (const to of ["PREPARING", "READY", "COLLECTED"]) assert.equal((await t.http.post(`/api/v1/refill-requests/${id}/move`).set(ph()).send({ to })).body.status, to);
    assert.deepEqual((await t.http.get("/api/v1/refill-requests").set(auth(other.users.pharmacist.token))).body, []);
  });

  it("flags OFF answer 403 and keep data", async () => {
    flagsOff(t, "pharmacy.med_sync", "pharmacy.followup_reminders", "pharmacy.refill_requests");
    try {
      for (const p of ["/api/v1/med-sync/plans", "/api/v1/followups/due", "/api/v1/refill-requests"]) assert.equal((await t.http.get(p).set(ph())).body.code, "FEATURE_DISABLED", p);
    } finally { t.flags.setSnapshot(null); }
    assert.equal(await t.prisma.medSyncPlan.count({ where: { orgId: f.orgId } }), 1);
  });
});

describe("P05 clinical service records (pharmacy.clinical_services)", () => {
  let t: TestApp, f: Fixture, patientId: string;
  before(async () => { t = await bootApp(); f = await seedTenant(t); patientId = (await t.prisma.patientRef.create({ data: { orgId: f.orgId, displayName: "Service Customer" } })).id; });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });
  it("a pharmacist records a medication review and a blood pressure reading; implausible values and non-pharmacists are refused; flag OFF 403", async () => {
    const ph = auth(f.users.pharmacist.token);
    const mr = await t.http.post("/api/v1/services").set(ph).send({ patientId, kind: "MEDICATION_REVIEW", values: { medicinesReviewed: 9, issues: ["two NSAIDs"], actions: ["asked the prescriber"], prescriberContacted: true }, followUpOn: isoDate(30) });
    assert.equal(mr.status, 201, JSON.stringify(mr.body));
    assert.equal((await t.http.post("/api/v1/services").set(ph).send({ patientId, kind: "BLOOD_PRESSURE", values: { systolic: 80, diastolic: 120 } })).body.code, "SERVICE_VALUES_INVALID");
    assert.equal((await t.http.post("/api/v1/services").set(ph).send({ patientId, kind: "BLOOD_PRESSURE", values: { systolic: 135, diastolic: 88, pulse: 70 } })).status, 201);
    assert.equal((await t.http.post("/api/v1/services").set(auth(f.users.cashier.token)).send({ patientId, kind: "COUNSELLING", values: { topics: ["inhaler"] } })).status, 403);
    const list = await t.http.get("/api/v1/services").set(ph).query({ patientId });
    assert.equal(list.body.length, 2);
    flagsOff(t, "pharmacy.clinical_services");
    try { assert.equal((await t.http.get("/api/v1/services").set(ph)).body.code, "FEATURE_DISABLED"); } finally { t.flags.setSnapshot(null); }
  });
});
