import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signWebhook } from "@kiorex/contracts";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/** eRx needs-review queue: list flagged prescriptions with reason, what was dispensed and what is still open; a pharmacist resolves with a note after releasing open reservations. */
describe("eRx needs-review queue and resolve", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); await openShift(t, f); });
  after(async () => { await t.close(); });
  const pharm = () => auth(f.users.pharmacist.token);

  const post = (body: { eventId: string; type: string }) => {
    const raw = JSON.stringify(body);
    const signed = signWebhook({ secret: f.client.webhookSecret, body: raw, eventType: body.type, eventId: body.eventId, clientKey: f.client.key });
    return t.http.post("/api/v1/webhooks/kiorex").set({ ...signed.headers, "x-kiorex-branch-id": f.branchId }).send(raw);
  };
  const envelope = (type: string, id: string, data: Record<string, unknown>) => ({ eventId: `ev_${randomUUID()}`, type, aggregateType: "Prescription", aggregateId: id, target: "KIOREX", occurredAt: new Date().toISOString(), data: { ...data, aggregateType: "Prescription", aggregateId: id } });
  const issued = (rxRef: string) => envelope("PrescriptionIssued", rxRef, { prescriptionId: rxRef, encounterId: rxRef.split(":v")[0], clinicId: "clinic_1", patientRef: "pat_nr", prescriberId: "clin_1", consentToken: "ct_01JF3ZC111", issuedAt: new Date().toISOString(), prescriber: { id: "clin_1", name: "Dr Review", licenceNo: "EG-MD-1", licenceVerified: true }, items: [{ activeIngredient: "cefixime", strength: "400 mg", quantity: 10, quantitySource: "PRESCRIBER" }] });
  const cancelled = (rxRef: string) => envelope("PrescriptionCancelled", rxRef, { prescriptionId: rxRef, encounterId: rxRef.split(":v")[0], clinicId: "clinic_1", patientRef: "pat_nr", version: 1, reasonCode: "SAFETY", cancelledAt: new Date().toISOString(), cancelledBy: { id: "clin_1" } });
  const ref = () => `enc_${randomUUID().slice(0, 8)}`;
  async function receiveRx(r: string) {
    const x = await post(issued(r)); assert.equal(x.status, 200, JSON.stringify(x.body));
    assert.equal((await t.http.post(`/api/v1/prescriptions/${x.body.prescriptionId}/validate`).set(pharm())).body.validated, true);
    return x.body.prescriptionId as string;
  }
  const draft = (rxId: string, drugId: string, quantity: number) => t.http.post("/api/v1/dispensings").set(pharm()).send({ prescriptionId: rxId, items: [{ drugId, quantity }] });
  const signoff = (id: string) => t.http.post(`/api/v1/dispensings/${id}/signoff`).set(pharm()).send({});
  const complete = (id: string) => t.http.post(`/api/v1/dispensings/${id}/complete`).set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "1000.00" }] });
  const queue = async (qs = "") => (await t.http.get(`/api/v1/prescriptions/needs-review${qs}`).set(pharm())).body as { items: Array<Record<string, any>>; total: number };

  it("lists a cancelled-after-dispense Rx with reason, what was dispensed and the state; resolve needs a note and is idempotent", async () => {
    const d = await seedDrug(t, f, { rxOnly: true, price: "10.00", activeIngredient: "cefixime", strength: "400 mg" });
    await receive(t, f, { drugId: d.id, quantity: 100 });
    const r = ref(); const rxId = await receiveRx(r);
    const a = await draft(rxId, d.id, 3); await signoff(a.body.id); assert.equal((await complete(a.body.id)).status, 201);
    assert.equal((await post(cancelled(r))).body.changed, 1);

    const q1 = await queue();
    const row = q1.items.find((i) => i.id === rxId)!;
    assert.ok(row, "flagged Rx is in the queue");
    assert.deepEqual([row.reviewReason, row.erxState, row.erxReasonCode, row.status, row.needsReview], ["ERX_CANCELLED_AFTER_DISPENSE", "CANCELLED", "SAFETY", "PARTIALLY_DISPENSED", true]);
    assert.equal(row.dispensed.length, 1); assert.equal(row.dispensed[0].quantity, 3);
    assert.equal(row.openDispensings.length, 0);
    assert.deepEqual([row.lines[0].quantity, row.lines[0].qtyDispensed], [10, 3]);

    const noNote = await t.http.post(`/api/v1/prescriptions/${rxId}/review/resolve`).set(pharm()).send({ note: "x" });
    assert.equal(noNote.status, 400);
    const cashier = await t.http.post(`/api/v1/prescriptions/${rxId}/review/resolve`).set(auth(f.users.cashier.token)).send({ note: "not allowed" });
    assert.equal(cashier.status, 403, "only pharmacists (rx.validate) can resolve");
    const ok = await t.http.post(`/api/v1/prescriptions/${rxId}/review/resolve`).set(pharm()).send({ note: "Patient informed, medicine returned" });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.deepEqual([ok.body.resolved, ok.body.already], [true, false]);
    const rx = await t.prisma.prescription.findUniqueOrThrow({ where: { id: rxId }, include: { lines: true } });
    assert.deepEqual([rx.needsReview, rx.status, rx.erxState, rx.lines[0]!.qtyDispensed, rx.reviewNote, rx.reviewResolvedBy], [false, "PARTIALLY_DISPENSED", "CANCELLED", 3, "Patient informed, medicine returned", f.users.pharmacist.id], "status, state and quantities are never rewritten");
    assert.equal(await t.prisma.auditLog.count({ where: { orgId: f.orgId, entityId: rxId, action: "rx.review_resolved" } }), 1);
    assert.equal((await queue()).items.some((i) => i.id === rxId), false);
    assert.equal((await queue("?resolved=true")).items.some((i) => i.id === rxId && i.reviewNote === "Patient informed, medicine returned"), true);
    const again = await t.http.post(`/api/v1/prescriptions/${rxId}/review/resolve`).set(pharm()).send({ note: "again" });
    assert.deepEqual([again.status, again.body.already], [201, true]);
    assert.equal(await t.prisma.auditLog.count({ where: { orgId: f.orgId, entityId: rxId, action: "rx.review_resolved" } }), 1);
  });

  it("an open dispensing blocks the resolve until its reservation is released with the existing cancel route", async () => {
    const d = await seedDrug(t, f, { rxOnly: true, price: "10.00", activeIngredient: "cefixime", strength: "400 mg" });
    const lot = await receive(t, f, { drugId: d.id, quantity: 100 });
    const r = ref(); const rxId = await receiveRx(r);
    const open = await draft(rxId, d.id, 2); assert.equal(open.status, 201);
    assert.equal((await signoff(open.body.id)).status, 201);
    await post(cancelled(r));
    const row = (await queue()).items.find((i) => i.id === rxId)!;
    assert.deepEqual([row.reviewReason, row.openDispensings.length, row.openDispensings[0].status, row.openDispensings[0].quantity], ["ERX_OPEN_DISPENSING_BLOCKED", 1, "SIGNED_OFF", 2]);
    const reservedBefore = (await t.prisma.stockLot.findUniqueOrThrow({ where: { id: lot.id } })).qtyReserved;

    const blocked = await t.http.post(`/api/v1/prescriptions/${rxId}/review/resolve`).set(pharm()).send({ note: "try to resolve" });
    assert.equal(blocked.status, 409); assert.equal(blocked.body.code, "REVIEW_OPEN_DISPENSINGS");
    assert.equal((await t.prisma.prescription.findUniqueOrThrow({ where: { id: rxId } })).needsReview, true);

    assert.equal((await t.http.post(`/api/v1/dispensings/${open.body.id}/cancel`).set(pharm()).send({ reason: "Rx cancelled by prescriber" })).status, 201);
    const reservedAfter = (await t.prisma.stockLot.findUniqueOrThrow({ where: { id: lot.id } })).qtyReserved;
    assert.equal(reservedAfter, reservedBefore - 2, "the reservation was released");
    const ok = await t.http.post(`/api/v1/prescriptions/${rxId}/review/resolve`).set(pharm()).send({ note: "Reservation released, nothing left" });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
  });

  it("the queue is tenant-scoped and a Rx that never needed review cannot be resolved into a history row", async () => {
    const d = await seedDrug(t, f, { rxOnly: true, price: "10.00", activeIngredient: "cefixime", strength: "400 mg" });
    await receive(t, f, { drugId: d.id, quantity: 10 });
    const rxId = await receiveRx(ref());
    const r = await t.http.post(`/api/v1/prescriptions/${rxId}/review/resolve`).set(pharm()).send({ note: "nothing to resolve" });
    assert.deepEqual([r.status, r.body.already], [201, true]);
    assert.equal((await t.prisma.prescription.findUniqueOrThrow({ where: { id: rxId } })).reviewResolvedAt, null);
    const f2 = await seedTenant(t);
    const other = await t.http.get("/api/v1/prescriptions/needs-review").set(auth(f2.users.pharmacist.token));
    assert.equal(other.status, 200); assert.equal(other.body.items.length, 0);
    assert.equal((await t.http.post(`/api/v1/prescriptions/${rxId}/review/resolve`).set(auth(f2.users.pharmacist.token)).send({ note: "other tenant" })).status, 404);
  });
});
