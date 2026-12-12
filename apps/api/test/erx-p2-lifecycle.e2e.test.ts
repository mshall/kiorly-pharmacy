import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signWebhook } from "@kiorly/contracts";
import { auth, bootApp, key, ledgerOnHand, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/**
 * eRx P3-1 (contracts 1.16.0): PrescriptionCancelled and PrescriptionSuperseded from the issuing clinic block further dispensing, are idempotent and
 * duplicate-safe, never rewrite a completed dispense, and survive out-of-order delivery and a race with a completion.
 */
describe("eRx P3-1: cancelled and superseded prescriptions cannot be dispensed", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); await openShift(t, f); });
  after(async () => { await t.close(); });
  const pharm = () => auth(f.users.pharmacist.token);

  const post = (body: { eventId: string; type: string }, o: { client?: Fixture["client"]; badSig?: boolean; branchId?: string } = {}) => {
    const raw = JSON.stringify(body);
    const c = o.client ?? f.client;
    const signed = signWebhook({ secret: o.badSig ? "wrong-secret" : c.webhookSecret, body: raw, eventType: body.type, eventId: body.eventId, clientKey: c.key });
    return t.http.post("/api/v1/webhooks/kiorex").set({ ...signed.headers, "x-kiorly-branch-id": o.branchId ?? f.branchId }).send(raw);
  };
  const envelope = (type: string, id: string, data: Record<string, unknown>, eventId = `ev_${randomUUID()}`) => ({ eventId, type, aggregateType: "Prescription", aggregateId: id, target: "KIOREX", occurredAt: new Date().toISOString(), data: { ...data, aggregateType: "Prescription", aggregateId: id } });
  const issued = (rxRef: string, o: Record<string, unknown> = {}) => envelope("PrescriptionIssued", rxRef, { prescriptionId: rxRef, encounterId: rxRef.split(":v")[0], clinicId: "clinic_1", patientRef: "pat_lc", prescriberId: "clin_1", consentToken: "ct_01JF3ZC111", issuedAt: new Date().toISOString(), prescriber: { id: "clin_1", name: "Dr Lifecycle", licenceNo: "EG-MD-1", licenceVerified: true }, items: [{ activeIngredient: "cefixime", strength: "400 mg", quantity: 10, quantitySource: "PRESCRIBER" }], ...o });
  const cancelled = (rxRef: string, o: Record<string, unknown> = {}, eventId?: string) => envelope("PrescriptionCancelled", rxRef, { prescriptionId: rxRef, encounterId: rxRef.split(":v")[0], clinicId: "clinic_1", patientRef: "pat_lc", version: 1, reasonCode: "ISSUED_IN_ERROR", cancelledAt: new Date().toISOString(), cancelledBy: { id: "clin_1" }, ...o }, eventId);
  const superseded = (rxRef: string, by: string, o: Record<string, unknown> = {}, eventId?: string) => envelope("PrescriptionSuperseded", rxRef, { prescriptionId: rxRef, supersededBy: by, encounterId: rxRef.split(":v")[0], clinicId: "clinic_1", patientRef: "pat_lc", version: 1, supersededByVersion: 2, reasonCode: "AMENDED", supersededAt: new Date().toISOString(), ...o }, eventId);

  async function drug() {
    const d = await seedDrug(t, f, { rxOnly: true, price: "10.00", activeIngredient: "cefixime", strength: "400 mg" });
    const lot = await receive(t, f, { drugId: d.id, quantity: 100 });
    return { d, lot };
  }
  async function receiveRx(ref: string, validate = true) {
    const r = await post(issued(ref));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    if (validate) assert.equal((await t.http.post(`/api/v1/prescriptions/${r.body.prescriptionId}/validate`).set(pharm())).body.validated, true);
    return r.body.prescriptionId as string;
  }
  const draft = (rxId: string, drugId: string, quantity: number) => t.http.post("/api/v1/dispensings").set(pharm()).send({ prescriptionId: rxId, items: [{ drugId, quantity }] });
  const signoff = (id: string) => t.http.post(`/api/v1/dispensings/${id}/signoff`).set(pharm()).send({});
  const complete = (id: string) => t.http.post(`/api/v1/dispensings/${id}/complete`).set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "1000.00" }] });
  const rxRow = (id: string) => t.prisma.prescription.findUniqueOrThrow({ where: { id }, include: { lines: true } });
  const ref = () => `enc_${randomUUID().slice(0, 8)}`;

  it("cancel before anything is dispensed: Rx CANCELLED, no new draft, no validation, an open dispensing cannot be signed off or completed, stock untouched", async () => {
    const { d, lot } = await drug();
    const r = ref(); const rxId = await receiveRx(r);
    const open = await draft(rxId, d.id, 2); assert.equal(open.status, 201);
    const open2 = await draft(rxId, d.id, 1); assert.equal(open2.status, 201);
    assert.equal((await signoff(open2.body.id)).status, 201, "one is signed off and waiting");
    const onHandBefore = await ledgerOnHand(t.prisma, lot.id);

    const res = await post(cancelled(r));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual([res.body.status, res.body.matched, res.body.changed], ["applied", 1, 1]);
    const rx = await rxRow(rxId);
    assert.deepEqual([rx.status, rx.erxState, rx.erxReasonCode, rx.needsReview, rx.reviewReason], ["CANCELLED", "CANCELLED", "ISSUED_IN_ERROR", true, "ERX_OPEN_DISPENSING_BLOCKED"]);

    const again = await draft(rxId, d.id, 1);
    assert.equal(again.status, 409); assert.equal(again.body.code, "RX_CANCELLED");
    assert.equal((await t.http.post(`/api/v1/prescriptions/${rxId}/validate`).set(pharm())).body.code, "RX_CANCELLED");
    const s = await signoff(open.body.id); assert.equal(s.status, 409); assert.equal(s.body.code, "RX_CANCELLED");
    const c = await complete(open2.body.id); assert.equal(c.status, 409); assert.equal(c.body.code, "RX_CANCELLED", "signed off before the cancel, still cannot leave the shop");
    assert.equal((await t.prisma.dispensing.findUniqueOrThrow({ where: { id: open2.body.id } })).status, "SIGNED_OFF");
    assert.equal(await ledgerOnHand(t.prisma, lot.id), onHandBefore, "no stock moved");
    // the pharmacist can still release the reservations the normal way
    assert.equal((await t.http.post(`/api/v1/dispensings/${open2.body.id}/cancel`).set(pharm()).send({ reason: "Rx cancelled by prescriber" })).status, 201);
  });

  it("supersede (amend and re-sign): the old version is blocked and points to the new one; the new version validates and dispenses", async () => {
    const { d } = await drug();
    const r = ref(); const oldId = await receiveRx(r);
    const res = await post(superseded(r, `${r}:v2`));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const old = await rxRow(oldId);
    assert.deepEqual([old.status, old.erxState, old.supersededByRef], ["SUPERSEDED", "SUPERSEDED", `${r}:v2`]);
    const blocked = await draft(oldId, d.id, 1);
    assert.equal(blocked.status, 409); assert.equal(blocked.body.code, "RX_SUPERSEDED");
    assert.equal(blocked.body.details.supersededByRef, `${r}:v2`);

    const newId = await receiveRx(`${r}:v2`);
    const ok = await draft(newId, d.id, 4);
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal((await signoff(ok.body.id)).status, 201);
    assert.equal((await complete(ok.body.id)).status, 201);
    assert.equal((await rxRow(newId)).lines[0]!.qtyDispensed, 4);
    assert.equal((await rxRow(oldId)).lines[0]!.qtyDispensed, 0, "the old version never dispensed");
  });

  it("a dispense that already completed is never rewritten: partial and full Rx keep status and quantities, are flagged for pharmacist review, and cannot dispense more", async () => {
    const { d } = await drug();
    const r1 = ref(); const partial = await receiveRx(r1);
    const a = await draft(partial, d.id, 3); await signoff(a.body.id); assert.equal((await complete(a.body.id)).status, 201);
    const before = await rxRow(partial); assert.equal(before.status, "PARTIALLY_DISPENSED");
    const dispBefore = await t.prisma.dispensing.findUniqueOrThrow({ where: { id: a.body.id } });
    await post(cancelled(r1));
    const after = await rxRow(partial);
    assert.deepEqual([after.status, after.lines[0]!.qtyDispensed, after.erxState, after.needsReview, after.reviewReason], ["PARTIALLY_DISPENSED", 3, "CANCELLED", true, "ERX_CANCELLED_AFTER_DISPENSE"]);
    const dispAfter = await t.prisma.dispensing.findUniqueOrThrow({ where: { id: a.body.id } });
    assert.deepEqual([dispAfter.status, dispAfter.saleId, dispAfter.dispensedAt?.toISOString()], [dispBefore.status, dispBefore.saleId, dispBefore.dispensedAt?.toISOString()]);
    const more = await draft(partial, d.id, 1); assert.equal(more.status, 409); assert.equal(more.body.code, "RX_CANCELLED");

    const r2 = ref(); const full = await receiveRx(r2);
    const b = await draft(full, d.id, 10); await signoff(b.body.id); assert.equal((await complete(b.body.id)).status, 201);
    assert.equal((await rxRow(full)).status, "DISPENSED");
    await post(superseded(r2, `${r2}:v2`));
    const fa = await rxRow(full);
    assert.deepEqual([fa.status, fa.lines[0]!.qtyDispensed, fa.erxState, fa.needsReview, fa.reviewReason], ["DISPENSED", 10, "SUPERSEDED", true, "ERX_SUPERSEDED_AFTER_DISPENSE"]);
    assert.equal((await draft(full, d.id, 1)).body.code, "RX_SUPERSEDED");
  });

  it("duplicate protection and idempotency: the same event id twice, a second cancel with a new id, and a supersede after a cancel change nothing", async () => {
    await drug();
    const r = ref(); const rxId = await receiveRx(r);
    const ev = cancelled(r);
    const first = await post(ev); assert.equal(first.body.status, "applied");
    const dup = await post(ev); assert.equal(dup.status, 200); assert.equal(dup.body.duplicate, true);
    const stamp1 = (await rxRow(rxId)).erxStateEventId;
    const second = await post(cancelled(r, { reasonCode: "SAFETY" })); assert.equal(second.status, 200); assert.equal(second.body.changed, 0);
    const late = await post(superseded(r, `${r}:v2`)); assert.equal(late.body.changed, 0);
    const rx = await rxRow(rxId);
    assert.deepEqual([rx.status, rx.erxState, rx.erxStateEventId, rx.erxReasonCode], ["CANCELLED", "CANCELLED", stamp1, "ISSUED_IN_ERROR"], "first cancel stands");
    assert.equal(await t.prisma.auditLog.count({ where: { orgId: f.orgId, entityId: rxId, action: "rx.erx_cancelled" } }), 1);
    assert.equal(await t.prisma.erxLifecycleEvent.count({ where: { orgId: f.orgId, sourceRxRef: r } }), 3, "every distinct event is recorded once");
    // the same event delivered in parallel: exactly one wins
    const r2 = ref(); await receiveRx(r2);
    const same = cancelled(r2);
    const par = await Promise.all([post(same), post(same), post(same), post(same)]);
    assert.ok(par.every((x) => x.status === 200), JSON.stringify(par.map((x) => x.body)));
    assert.equal(par.filter((x) => x.body.duplicate).length, 3);
    assert.equal(await t.prisma.erxLifecycleEvent.count({ where: { orgId: f.orgId, sourceRxRef: r2 } }), 1);
  });

  it("out of order: a cancellation that arrives before the prescription is remembered, and the prescription is born cancelled", async () => {
    const { d } = await drug();
    const r = ref();
    const early = await post(cancelled(r));
    assert.equal(early.status, 200); assert.equal(early.body.status, "stored"); assert.equal(early.body.matched, 0);
    const born = await post(issued(r));
    assert.equal(born.status, 200, JSON.stringify(born.body));
    const rx = await rxRow(born.body.prescriptionId);
    assert.deepEqual([rx.status, rx.erxState], ["CANCELLED", "CANCELLED"]);
    assert.equal((await t.http.post(`/api/v1/prescriptions/${rx.id}/validate`).set(pharm())).body.code, "RX_CANCELLED");
    assert.equal((await draft(rx.id, d.id, 1)).status, 409);
    // supersede first, cancel later: the cancel wins
    const r2 = ref();
    await post(superseded(r2, `${r2}:v2`)); await post(cancelled(r2));
    assert.equal((await rxRow((await post(issued(r2))).body.prescriptionId)).erxState, "CANCELLED");
  });

  it("race: a completion and a cancellation at the same time end consistently (completed + flagged, or refused), never an unflagged dispense after the cancel", async () => {
    const { d, lot } = await drug();
    for (let i = 0; i < 6; i++) {
      const r = ref(); const rxId = await receiveRx(r);
      const dsp = await draft(rxId, d.id, 2); await signoff(dsp.body.id);
      const before = await ledgerOnHand(t.prisma, lot.id);
      const [c, x] = await Promise.all([complete(dsp.body.id), post(cancelled(r))]);
      assert.equal(x.status, 200);
      const rx = await rxRow(rxId);
      assert.equal(rx.erxState, "CANCELLED");
      if (c.status === 201) {
        assert.equal(rx.lines[0]!.qtyDispensed, 2, "the sale happened first");
        assert.equal(rx.needsReview, true, "and the pharmacist is asked to review it");
        assert.equal(rx.reviewReason, "ERX_CANCELLED_AFTER_DISPENSE");
        assert.equal(await ledgerOnHand(t.prisma, lot.id), before - 2);
      } else {
        assert.equal(c.status, 409); assert.equal(c.body.code, "RX_CANCELLED");
        assert.equal(rx.lines[0]!.qtyDispensed, 0);
        assert.equal(await ledgerOnHand(t.prisma, lot.id), before);
      }
    }
  });

  it("security and scope: a bad signature is refused, a malformed event is a 422, another pharmacy's Rx with the same reference is untouched", async () => {
    await drug();
    const r = ref(); const rxId = await receiveRx(r);
    assert.equal((await post(cancelled(r), { badSig: true })).status, 401);
    assert.equal((await rxRow(rxId)).erxState, null);
    const bad = await post({ ...cancelled(r), data: { prescriptionId: r } } as never);
    assert.equal(bad.status, 422);
    const other = await seedTenant(t);
    // their own branch: a branch header naming another organisation's branch is refused (404 UNKNOWN_BRANCH, e46-uniform-inbox)
    const theirs = await post(issued(r), { client: other.client, branchId: other.branchId });
    assert.equal(theirs.status, 200, JSON.stringify(theirs.body));
    await post(cancelled(r)); // our pharmacy
    assert.equal((await rxRow(theirs.body.prescriptionId)).erxState, null, "tenant isolation");
    assert.equal((await rxRow(rxId)).erxState, "CANCELLED");
  });

  it("Rx the pharmacy typed in or scanned (no issuing clinic) is never touched by an event with the same reference", async () => {
    const { d } = await drug();
    const paper = await t.http.post("/api/v1/prescriptions/paper").set(pharm()).send({ patient: { displayName: "Paper P" }, prescriberName: "Dr P", prescriberLicenceNo: "MD-1", lines: [{ drugId: d.id, quantity: 2, directions: "daily" }] });
    assert.equal(paper.status, 201);
    await t.prisma.prescription.update({ where: { id: paper.body.id }, data: { sourceRxRef: "enc_paper_ref" } });
    await post(cancelled("enc_paper_ref"));
    assert.equal((await rxRow(paper.body.id)).erxState, null);
  });
});
