// Depth Master T09 (prescription changed) on the Pharmacy side, plus the 06.06 clarification round trip. Real Postgres (private database, see scripts/run-e2e.mjs).
//  - partial pickup: dispense part of an eRx, the lot ledger, the lot projection, the dispensing rows and the audit trail agree line for line;
//  - the clinic cancels the prescription after a partial pickup: nothing more can be dispensed, what was already dispensed stays on record and the books stay balanced;
//  - clarification: OFF sends nothing; ON sends the closed event (ids and a closed reason, never the note) in the same transaction; the Clinic's answer closes it once.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signWebhook } from "@kiorex/contracts";
import { auth, bootApp, key, ledgerOnHand, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { lockedFlagOn, flagsOff } from "./wc-helpers";

describe("T09 pharmacy reconciliation and 06.06 clarification", () => {
  let t: TestApp, f: Fixture;
  before(async () => { delete process.env.ERX_TRUST_ENFORCE; delete process.env.ERX_ENTITLEMENT_LEDGER; t = await bootApp(); f = await seedTenant(t); await openShift(t, f); });
  after(async () => { await t.close(); });
  const pharm = () => auth(f.users.pharmacist.token);
  const cash = () => auth(f.users.cashier.token);
  const post = (body: { eventId: string; type: string }) => {
    const raw = JSON.stringify(body);
    const signed = signWebhook({ secret: f.client.webhookSecret, body: raw, eventType: body.type, eventId: body.eventId, clientKey: f.client.key });
    return t.http.post("/api/v1/webhooks/kiorex").set({ ...signed.headers, "x-kiorex-branch-id": f.branchId }).send(raw);
  };
  const envelope = (type: string, id: string, data: Record<string, unknown>) => ({ eventId: `ev_${randomUUID()}`, type, aggregateType: "Prescription", aggregateId: id, target: "KIOREX", occurredAt: new Date().toISOString(), data });
  const issued = (rxRef: string, ing: string, quantity: number) => envelope("PrescriptionIssued", rxRef, { prescriptionId: rxRef, encounterId: rxRef, clinicId: "clinic_1", patientRef: `pat_${rxRef}`, prescriberId: "doc_1", consentToken: `rsc_${randomUUID()}`, issuedAt: new Date().toISOString(), items: [{ drugName: "Test drug", activeIngredient: ing, strength: "400 mg", quantity, directions: "1 daily" }], aggregateType: "Prescription", aggregateId: rxRef });
  const cancelled = (rxRef: string) => envelope("PrescriptionCancelled", rxRef, { prescriptionId: rxRef, encounterId: rxRef, clinicId: "clinic_1", patientRef: `pat_${rxRef}`, version: 1, reasonCode: "CLINICAL_CHANGE", cancelledAt: new Date().toISOString(), cancelledBy: { id: "doc_1" }, aggregateType: "Prescription", aggregateId: rxRef });
  const ref = () => `enc_${randomUUID().slice(0, 8)}`;

  async function stocked(qty = 100) {
    const ing = `ing-${randomUUID().slice(0, 6)}`;
    const d = await seedDrug(t, f, { rxOnly: true, price: "10.00", activeIngredient: ing, strength: "400 mg" });
    const lot = await receive(t, f, { drugId: d.id, quantity: qty });
    return { d, lot, ing };
  }
  async function rxFor(ing: string, qty: number, r = ref()) {
    const res = await post(issued(r, ing, qty)); assert.equal(res.status, 200, JSON.stringify(res.body));
    const id = res.body.prescriptionId as string;
    assert.equal((await t.http.post(`/api/v1/prescriptions/${id}/validate`).set(pharm())).body.validated, true);
    return { id, ref: r };
  }
  async function dispense(rxId: string, drugId: string, qty: number, partialReason?: string) {
    const d = await t.http.post("/api/v1/dispensings").set(pharm()).send({ prescriptionId: rxId, partialReason, items: [{ drugId, quantity: qty }] });
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal((await t.http.post(`/api/v1/dispensings/${d.body.id}/signoff`).set(pharm()).send({})).status, 201);
    const done = await t.http.post(`/api/v1/dispensings/${d.body.id}/complete`).set(cash()).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "1000.00" }] });
    assert.equal(done.status, 201, JSON.stringify(done.body));
    return d.body.id as string;
  }
  /** The books: ledger = projection = received - dispensed, and one DISPENSE movement per completed dispensing line. */
  async function assertBooks(lotId: string, received: number, dispensedIds: string[], dispensedQty: number) {
    const lot = await t.prisma.stockLot.findUniqueOrThrow({ where: { id: lotId } });
    assert.equal(await ledgerOnHand(t.prisma, lotId), received - dispensedQty, "ledger on hand");
    assert.equal(lot.qtyOnHand, received - dispensedQty, "lot projection equals the ledger");
    const moves = await t.prisma.stockMovement.findMany({ where: { lotId, type: "DISPENSE" } });
    assert.equal(-moves.reduce((a, m) => a + m.qtyDelta, 0), dispensedQty, "DISPENSE movements add up to what was handed over");
    assert.deepEqual(moves.map((m) => m.refId).sort(), [...dispensedIds].sort(), "one movement per completed dispensing");
    for (const id of dispensedIds) {
      assert.ok(await t.prisma.auditLog.count({ where: { orgId: f.orgId, entityType: "Dispensing", entityId: id, action: "dispense.signoff" } }) >= 1, `sign-off audited for ${id}`);
      assert.ok(await t.prisma.auditLog.count({ where: { orgId: f.orgId, entityType: "Dispensing", entityId: id, action: "dispense.create" } }) >= 1, `creation audited for ${id}`);
    }
  }

  it("partial pickup: stock ledger, lot projection, dispensing rows and audit trail reconcile at every step", async () => {
    const { d, lot, ing } = await stocked(100);
    const rx = await rxFor(ing, 10);
    const first = await dispense(rx.id, d.id, 4, "Patient took part today");
    await assertBooks(lot.id, 100, [first], 4);
    const bal1 = (await t.http.get(`/api/v1/prescriptions/${rx.id}/balance`).set(pharm())).body;
    assert.equal(bal1.owed, 6); assert.equal(bal1.status, "PARTIALLY_DISPENSED");
    const second = await dispense(rx.id, d.id, 6);
    await assertBooks(lot.id, 100, [first, second], 10);
    const bal2 = (await t.http.get(`/api/v1/prescriptions/${rx.id}/balance`).set(pharm())).body;
    assert.equal(bal2.complete, true); assert.equal(bal2.owed, 0);
    const lines = await t.prisma.dispensingLine.findMany({ where: { dispensingId: { in: [first, second] } } });
    assert.equal(lines.reduce((a, l) => a + l.quantity, 0), 10, "dispensing lines add up to the prescribed quantity");
    const over = await t.http.post("/api/v1/dispensings").set(pharm()).send({ prescriptionId: rx.id, items: [{ drugId: d.id, quantity: 1 }] });
    assert.ok(over.status >= 400, "nothing more can be dispensed once the prescription is complete");
    await assertBooks(lot.id, 100, [first, second], 10); // the refused attempt moved nothing
  });

  it("the Clinic cancels after a partial pickup: no further dispensing, the first pickup stays on record, the books stay balanced and the cancellation is flagged for review", async () => {
    const { d, lot, ing } = await stocked(50);
    const rx = await rxFor(ing, 10);
    const first = await dispense(rx.id, d.id, 3, "Patient took part today");
    const c = await post(cancelled(rx.ref)); assert.equal(c.status, 200, JSON.stringify(c.body));
    const row = await t.prisma.prescription.findUniqueOrThrow({ where: { id: rx.id } });
    assert.equal(row.erxState, "CANCELLED");
    assert.equal(row.needsReview, true, "something was already dispensed: a pharmacist is asked to look");
    assert.equal(row.status, "PARTIALLY_DISPENSED", "history is not rewritten");
    const more = await t.http.post("/api/v1/dispensings").set(pharm()).send({ prescriptionId: rx.id, items: [{ drugId: d.id, quantity: 2 }] });
    assert.ok(more.status >= 400 && more.status < 500, `refused after cancellation, got ${more.status}`);
    await assertBooks(lot.id, 50, [first], 3);
    const replay = await post({ ...cancelled(rx.ref), eventId: `ev_${randomUUID()}` }); // a second cancellation changes nothing
    assert.equal(replay.status, 200);
    await assertBooks(lot.id, 50, [first], 3);
  });

  describe("06.06 clarification (pharmacy.rx_clarification, launch-locked, OFF by default)", () => {
    const ask = (rxId: string, body: object) => t.http.post(`/api/v1/erx-workstation/${rxId}/clarifications`).set(pharm()).send(body);
    const sent = () => t.prisma.outboxEvent.findMany({ where: { orgId: f.orgId, type: "PrescriptionClarificationRequested" } });
    it("OFF: the request is stored as before and nothing is sent", async () => {
      flagsOff(t, "pharmacy.rx_clarification");
      const { ing } = await stocked(20); const rx = await rxFor(ing, 5);
      const before = (await sent()).length;
      assert.equal((await ask(rx.id, { reasonCode: "UNCLEAR_DOSE", note: "frequency missing" })).status, 201);
      assert.equal((await sent()).length, before);
    });
    it("ON: the closed event is sent once with ids and a mapped reason only, and the Clinic's answer closes it once", async () => {
      lockedFlagOn(t, "pharmacy.rx_clarification");
      try {
        const { ing } = await stocked(20); const rx = await rxFor(ing, 5);
        const c = await ask(rx.id, { reasonCode: "ALLERGY_CONCERN", note: "patient mentioned penicillin" });
        assert.equal(c.status, 201, JSON.stringify(c.body));
        const ev = (await sent()).filter((e) => (e.payload as { aggregateId?: string }).aggregateId === rx.ref || JSON.stringify(e.payload).includes(c.body.id));
        assert.equal(ev.length, 1);
        const p = ev[0]!.payload as Record<string, any>;
        const data = p.data ?? p;
        assert.equal(data.clarificationId, c.body.id); assert.equal(data.reasonCode, "INTERACTION_OR_SAFETY_QUERY"); assert.equal(data.clinicId, "clinic_1"); assert.equal(data.prescriptionId, rx.ref);
        assert.ok(!JSON.stringify(p).includes("penicillin"), "the pharmacist's note never leaves the pharmacy");
        const answer = (outcome: string) => post(envelope("PrescriptionClarificationAnswered", rx.ref, { clarificationId: c.body.id, prescriptionId: rx.ref, clinicId: "clinic_1", pharmacyRef: "reg_1", outcome, answeredAt: new Date().toISOString(), aggregateType: "Prescription", aggregateId: rx.ref }));
        const a1 = await answer("CONFIRMED_AS_WRITTEN"); assert.equal(a1.status, 200, JSON.stringify(a1.body)); assert.equal(a1.body.applied, true);
        const a2 = await answer("CANCELLED"); assert.equal(a2.body.duplicate, true);
        const closed = await t.prisma.rxClarification.findUniqueOrThrow({ where: { id: c.body.id } });
        assert.equal(closed.status, "ANSWERED"); assert.equal(closed.resolutionNote, "CONFIRMED_AS_WRITTEN");
        assert.equal((await post(envelope("PrescriptionClarificationAnswered", rx.ref, { clarificationId: "nope", outcome: "CONFIRMED_AS_WRITTEN" }))).body.applied, false);
        // a paper prescription has no Clinic to ask: stored, never sent
        const paper = await t.http.post("/api/v1/prescriptions/manual").set(pharm()).send({ patient: { displayName: "Walk In", phone: "01012340001" }, prescriberName: "Dr. Samir", prescriberLicenceNo: `LIC-${randomUUID().slice(0, 6)}`, lines: [{ drugId: (await stocked(5)).d.id, quantity: 1, directions: "1 daily" }] });
        const before = (await sent()).length;
        assert.equal((await ask(paper.body.id, { reasonCode: "LEGIBILITY" })).status, 201);
        assert.equal((await sent()).length, before);
      } finally { flagsOff(t, "pharmacy.rx_clarification"); }
    });
  });
});
