// E16 eRx dispense closure (2 Dec 2026). Gaps the earlier eRx suites did not pin down, each written red first:
//  - identity: the dispensing patient is the prescription's patient (a different patientId on the request is refused, nothing stored);
//  - expiry: an eRx that expires between sign-off and completion cannot complete (nothing moves);
//  - controlled: a controlled eRx line at dispensing answers 422 CONTROLLED_NOT_PERMITTED and stores no dispensing row;
//  - single idempotent dispense: parallel completions with different idempotency keys produce one sale, one DISPENSE per lot and one quantity increment;
//  - cancel and supersede racing a completion: either the dispense lands first (status kept, flagged for review) or the withdrawal wins (nothing moves), never both;
//  - partial fulfilment only per the organisation policy (settings.erxPartialFill: ALLOW (default, unchanged), REASON_REQUIRED, DENY);
//  - cross-tenant access to another organisation's dispensing is a 404 and changes nothing.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signWebhook } from "@kiorly/contracts";
import { auth, bootApp, key, ledgerOnHand, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("E16 eRx dispense closure", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  before(async () => { delete process.env.ERX_TRUST_ENFORCE; t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); await openShift(t, f); });
  after(async () => { await t.close(); });
  const pharm = () => auth(f.users.pharmacist.token);

  const post = (body: { eventId: string; type: string }, fx: Fixture = f) => {
    const raw = JSON.stringify(body);
    const signed = signWebhook({ secret: fx.client.webhookSecret, body: raw, eventType: body.type, eventId: body.eventId, clientKey: fx.client.key });
    return t.http.post("/api/v1/webhooks/kiorex").set({ ...signed.headers, "x-kiorly-branch-id": fx.branchId }).send(raw);
  };
  const envelope = (type: string, id: string, data: Record<string, unknown>) => ({ eventId: `ev_${randomUUID()}`, type, aggregateType: "Prescription", aggregateId: id, target: "KIOREX", occurredAt: new Date().toISOString(), data: { ...data, aggregateType: "Prescription", aggregateId: id } });
  const issued = (rxRef: string, ing: string, quantity = 10, o: Record<string, unknown> = {}) => envelope("PrescriptionIssued", rxRef, { prescriptionId: rxRef, encounterId: rxRef, clinicId: "clinic_1", patientRef: `pat_${rxRef}`, prescriberId: "clin_1", consentToken: "ct_01JF3ZC111", issuedAt: new Date().toISOString(), prescriber: { id: "clin_1", name: "Dr Closure", licenceNo: "EG-MD-1", licenceVerified: true }, items: [{ activeIngredient: ing, strength: "400 mg", quantity, quantitySource: "PRESCRIBER" }], ...o });
  const cancelled = (rxRef: string) => envelope("PrescriptionCancelled", rxRef, { prescriptionId: rxRef, encounterId: rxRef, clinicId: "clinic_1", patientRef: `pat_${rxRef}`, version: 1, reasonCode: "ISSUED_IN_ERROR", cancelledAt: new Date().toISOString(), cancelledBy: { id: "clin_1" } });
  const superseded = (rxRef: string) => envelope("PrescriptionSuperseded", rxRef, { prescriptionId: rxRef, supersededBy: `${rxRef}:v2`, encounterId: rxRef, clinicId: "clinic_1", patientRef: `pat_${rxRef}`, version: 1, supersededByVersion: 2, reasonCode: "AMENDED", supersededAt: new Date().toISOString() });
  const ref = () => `enc_${randomUUID().slice(0, 8)}`;

  async function stockedDrug(quantity = 100) {
    const ing = `ing-${randomUUID().slice(0, 6)}`;
    const d = await seedDrug(t, f, { rxOnly: true, price: "10.00", activeIngredient: ing, strength: "400 mg" });
    const lot = await receive(t, f, { drugId: d.id, quantity });
    return { d, lot, ing };
  }
  async function rxFor(ing: string, quantity = 10, r = ref()) {
    const res = await post(issued(r, ing, quantity));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const v = await t.http.post(`/api/v1/prescriptions/${res.body.prescriptionId}/validate`).set(pharm());
    assert.equal(v.body.validated, true, JSON.stringify(v.body));
    return { rxId: res.body.prescriptionId as string, ref: r };
  }
  const draft = (rxId: string, drugId: string, quantity: number, extra: Record<string, unknown> = {}) => t.http.post("/api/v1/dispensings").set(pharm()).send({ branchId: f.branchId, prescriptionId: rxId, items: [{ drugId, quantity }], ...extra });
  const signoff = (id: string) => t.http.post(`/api/v1/dispensings/${id}/signoff`).set(pharm()).send({});
  const complete = (id: string, k = key()) => t.http.post(`/api/v1/dispensings/${id}/complete`).set(auth(f.users.cashier.token)).send({ idempotencyKey: k, payments: [{ method: "CASH", amount: "1000.00" }] });
  async function signedOff(rxId: string, drugId: string, quantity: number) {
    const d = await draft(rxId, drugId, quantity); assert.equal(d.status, 201, JSON.stringify(d.body));
    const s = await signoff(d.body.id); assert.equal(s.status, 201, JSON.stringify(s.body));
    return d.body.id as string;
  }

  it("relay -> validate -> dispense: one completion, all events valid (sanity path)", async () => {
    const { d, lot, ing } = await stockedDrug();
    const { rxId } = await rxFor(ing, 4);
    const id = await signedOff(rxId, d.id, 4);
    const c = await complete(id);
    assert.equal(c.status, 201, JSON.stringify(c.body));
    assert.equal(await ledgerOnHand(t.prisma, lot.id), 96);
    assert.equal((await t.prisma.prescription.findUniqueOrThrow({ where: { id: rxId } })).status, "DISPENSED");
  });

  it("identity: a request naming another patient than the prescription's is refused and nothing is stored", async () => {
    const { d, ing } = await stockedDrug();
    const { rxId } = await rxFor(ing, 2);
    const other = await t.prisma.patientRef.create({ data: { orgId: f.orgId, displayName: "Someone else" } });
    const before = await t.prisma.dispensing.count({ where: { orgId: f.orgId, prescriptionId: rxId } });
    const r = await draft(rxId, d.id, 2, { patientId: other.id });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.code, "PATIENT_MISMATCH");
    assert.equal(await t.prisma.dispensing.count({ where: { orgId: f.orgId, prescriptionId: rxId } }), before);
  });

  it("expiry: an eRx that expires after sign-off cannot complete, nothing moves", async () => {
    const { d, lot, ing } = await stockedDrug();
    const { rxId } = await rxFor(ing, 3);
    const id = await signedOff(rxId, d.id, 3);
    await t.prisma.prescription.update({ where: { id: rxId }, data: { validUntil: new Date(Date.now() - 60_000) } });
    const before = await ledgerOnHand(t.prisma, lot.id);
    const c = await complete(id);
    assert.equal(c.status, 409, JSON.stringify(c.body));
    assert.equal(c.body.code, "RX_EXPIRED");
    assert.equal(await ledgerOnHand(t.prisma, lot.id), before);
    assert.equal((await t.prisma.dispensing.findUniqueOrThrow({ where: { id } })).status, "SIGNED_OFF");
    assert.equal(await t.prisma.sale.count({ where: { dispensingId: id } }), 0);
  });

  it("expiry: an eRx already past validUntil gets a hard PRESCRIBER block at the draft and cannot be signed off", async () => {
    const { d, ing } = await stockedDrug();
    const { rxId } = await rxFor(ing, 3);
    await t.prisma.prescription.update({ where: { id: rxId }, data: { validUntil: new Date(Date.now() - 60_000) } });
    const r = await draft(rxId, d.id, 3);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const block = r.body.safetyChecks.find((c: { kind: string }) => c.kind === "PRESCRIBER");
    assert.deepEqual([block.outcome, block.overridable], ["BLOCK", false]);
    const s = await signoff(r.body.id);
    assert.equal(s.status, 409); assert.equal(s.body.code, "RX_EXPIRED");
  });

  it("controlled: a controlled eRx line at dispensing is 422 CONTROLLED_NOT_PERMITTED and no dispensing row is stored", async () => {
    const { d, ing } = await stockedDrug();
    const { rxId } = await rxFor(ing, 2);
    await t.prisma.drug.update({ where: { id: d.id }, data: { controlledSchedule: "SCHEDULE_2" } });
    const r = await draft(rxId, d.id, 2);
    assert.equal(r.status, 422, JSON.stringify(r.body));
    assert.equal(r.body.code, "CONTROLLED_NOT_PERMITTED");
    assert.equal(await t.prisma.dispensing.count({ where: { prescriptionId: rxId } }), 0);
  });

  it("single dispense: 6 parallel completions with different keys -> one sale, one DISPENSE per lot, one quantity increment", async () => {
    const { d, lot, ing } = await stockedDrug();
    const { rxId } = await rxFor(ing, 5);
    const id = await signedOff(rxId, d.id, 5);
    const results = await Promise.all(Array.from({ length: 6 }, () => complete(id)));
    const ok = results.filter((r) => r.status === 201);
    assert.ok(ok.length >= 1, JSON.stringify(results.map((r) => [r.status, r.body.code])));
    for (const r of results) assert.ok(r.status === 201 || r.status === 409, `${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(await t.prisma.sale.count({ where: { dispensingId: id } }), 1);
    assert.equal(await t.prisma.stockMovement.count({ where: { refId: id, type: "DISPENSE" } }), 1);
    assert.equal(await ledgerOnHand(t.prisma, lot.id), 95);
    assert.equal((await t.prisma.prescriptionLine.findFirstOrThrow({ where: { prescriptionId: rxId } })).qtyDispensed, 5);
    // a later retry with a new key is a replay, not a second dispense
    const again = await complete(id);
    assert.equal(again.status, 201); assert.equal(again.body.replayed, true);
  });

  for (const kind of ["cancel", "supersede"] as const) {
    it(`${kind} racing a completion: either the dispense landed first (status kept, flagged) or the withdrawal won (nothing moved); never both`, async () => {
      for (let i = 0; i < 4; i++) {
        const { d, lot, ing } = await stockedDrug();
        const { rxId, ref: r } = await rxFor(ing, 2);
        const id = await signedOff(rxId, d.id, 2);
        const [c, w] = await Promise.all([complete(id), post(kind === "cancel" ? cancelled(r) : superseded(r))]);
        assert.equal(w.status, 200, JSON.stringify(w.body));
        const rx = await t.prisma.prescription.findUniqueOrThrow({ where: { id: rxId }, include: { lines: true } });
        const disp = await t.prisma.dispensing.findUniqueOrThrow({ where: { id } });
        if (c.status === 201) {
          assert.equal(disp.status, "DISPENSED");
          assert.equal(rx.status, "DISPENSED", "a completed dispense is never rewritten");
          assert.equal(rx.needsReview, true, "the late withdrawal is flagged for a pharmacist");
          assert.equal(await ledgerOnHand(t.prisma, lot.id), 98);
        } else {
          assert.equal(c.status, 409, JSON.stringify(c.body));
          assert.match(c.body.code, /RX_(CANCELLED|SUPERSEDED)/);
          assert.equal(disp.status, "SIGNED_OFF");
          assert.equal(rx.lines[0]!.qtyDispensed, 0);
          assert.equal(await ledgerOnHand(t.prisma, lot.id), 100, "nothing left the shop");
          assert.equal(await t.prisma.sale.count({ where: { dispensingId: id } }), 0);
        }
      }
    });
  }

  it("partial fulfilment follows the organisation policy: ALLOW by default, REASON_REQUIRED needs a reason, DENY refuses", async () => {
    const { d, ing } = await stockedDrug();
    const a = await rxFor(ing, 10);
    assert.equal((await draft(a.rxId, d.id, 4)).status, 201, "default ALLOW: unchanged behaviour");

    await t.prisma.tenant.update({ where: { id: f.orgId }, data: { settings: { ownerPhone: "+201000000000", erxPartialFill: "REASON_REQUIRED" } } });
    const b = await rxFor(ing, 10);
    const noReason = await draft(b.rxId, d.id, 4);
    assert.equal(noReason.status, 409, JSON.stringify(noReason.body)); assert.equal(noReason.body.code, "PARTIAL_REASON_REQUIRED");
    assert.equal((await draft(b.rxId, d.id, 4, { partialReason: "Short supply" })).status, 201);
    assert.equal((await draft(b.rxId, d.id, 6)).status, 201, "the remaining balance is not a partial fill");

    await t.prisma.tenant.update({ where: { id: f.orgId }, data: { settings: { ownerPhone: "+201000000000", erxPartialFill: "DENY" } } });
    const c = await rxFor(ing, 10);
    const denied = await draft(c.rxId, d.id, 4, { partialReason: "Short supply" });
    assert.equal(denied.status, 409, JSON.stringify(denied.body)); assert.equal(denied.body.code, "PARTIAL_NOT_PERMITTED");
    assert.equal(await t.prisma.dispensing.count({ where: { prescriptionId: c.rxId } }), 0);
    assert.equal((await draft(c.rxId, d.id, 10)).status, 201, "a full fill is allowed");
    await t.prisma.tenant.update({ where: { id: f.orgId }, data: { settings: { ownerPhone: "+201000000000" } } });
  });

  it("cross-tenant: another organisation cannot read, sign off, complete or cancel this dispensing", async () => {
    const { d, ing } = await stockedDrug();
    const { rxId } = await rxFor(ing, 2);
    const id = await signedOff(rxId, d.id, 2);
    const other = auth(g.users.owner.token);
    assert.equal((await t.http.get(`/api/v1/dispensings/${id}`).set(other)).status, 404);
    assert.equal((await t.http.post(`/api/v1/dispensings/${id}/signoff`).set(auth(g.users.pharmacist.token)).send({})).status, 404);
    assert.equal((await t.http.post(`/api/v1/dispensings/${id}/complete`).set(other).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "100.00" }] })).status, 404);
    assert.equal((await t.http.post(`/api/v1/dispensings/${id}/cancel`).set(other).send({ reason: "cross-tenant attempt" })).status, 404);
    assert.equal((await t.prisma.dispensing.findUniqueOrThrow({ where: { id } })).status, "SIGNED_OFF");
    // and an eRx event signed with the other tenant's key cannot touch this tenant's prescription
    const res = await post(cancelled((await t.prisma.prescription.findUniqueOrThrow({ where: { id: rxId } })).sourceRxRef!), g);
    assert.equal(res.status, 200);
    assert.equal((await t.prisma.prescription.findUniqueOrThrow({ where: { id: rxId } })).erxState === "CANCELLED", false);
  });
});
