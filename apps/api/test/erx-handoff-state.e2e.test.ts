import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signKiorlyRequest, signWebhook } from "@kiorly/contracts";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/** eRx: Kiorex asks (read only, signed machine API) whether anything of a handed-off prescription was dispensed before it lets the patient change pharmacy. */
describe("eRx hand-off state for Kiorly", () => {
  let t: TestApp, f: Fixture;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); await openShift(t, f);
    assert.equal((await t.http.put(`/api/v1/kiorex-orders/settings/${f.branchId}`).set(auth(f.users.owner.token)).send({ optedIn: true, deliveryRadiusKm: "7.5", prepMinutes: 25, slaMinutes: 10 })).status, 200);
  });
  after(async () => { await t.close(); });
  const pharm = () => auth(f.users.pharmacist.token);
  const state = (ids: string[], over: { secret?: string } = {}) => {
    const path = "/marketplace/v1/erx/handoff-state"; const raw = JSON.stringify({ prescriptionIds: ids });
    const s = signKiorlyRequest({ clientKey: f.client.key, clientSecret: over.secret ?? f.client.secret, method: "POST", path, body: raw });
    return t.http.post(path).set({ ...s.headers, "content-type": "application/json" }).send(raw);
  };
  const issue = async (ref: string) => {
    const body = { eventId: `ev_${randomUUID()}`, type: "PrescriptionIssued", aggregateType: "Prescription", aggregateId: ref, target: "KIOREX", occurredAt: new Date().toISOString(), data: { aggregateType: "Prescription", aggregateId: ref, prescriptionId: ref, encounterId: ref, clinicId: "clinic_1", patientRef: "pat_hs", prescriberId: "clin_1", consentToken: "ct_01JF3ZC111", issuedAt: new Date().toISOString(), prescriber: { id: "clin_1", name: "Dr H", licenceNo: "EG-MD-5", licenceVerified: true }, items: [{ activeIngredient: "cefixime", strength: "400 mg", quantity: 10, quantitySource: "PRESCRIBER" }] } };
    const raw = JSON.stringify(body);
    const signed = signWebhook({ secret: f.client.webhookSecret, body: raw, eventType: body.type, eventId: body.eventId, clientKey: f.client.key });
    const r = await t.http.post("/api/v1/webhooks/kiorex").set({ ...signed.headers, "x-kiorex-branch-id": f.branchId }).send(raw);
    assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.prescriptionId as string;
  };

  it("unknown id: not found; held: not dispensed; reserved: in progress; completed: dispensed; bad signature refused", async () => {
    assert.equal((await state(["enc_x"], { secret: "wrong" })).status, 401);
    assert.deepEqual((await state(["enc_nobody"])).body.items, [{ prescriptionId: "enc_nobody", found: false, dispensed: false, inProgress: false }]);
    const d = await seedDrug(t, f, { rxOnly: true, price: "10.00", activeIngredient: "cefixime", strength: "400 mg" });
    await receive(t, f, { drugId: d.id, quantity: 100 });
    const ref = `enc_${randomUUID().slice(0, 8)}`; const rxId = await issue(ref);
    assert.equal((await t.http.post(`/api/v1/prescriptions/${rxId}/validate`).set(pharm())).body.validated, true);
    const held = (await state([ref])).body.items[0];
    assert.deepEqual([held.found, held.dispensed, held.inProgress], [true, false, false]);
    const dr = await t.http.post("/api/v1/dispensings").set(pharm()).send({ prescriptionId: rxId, items: [{ drugId: d.id, quantity: 2 }] });
    assert.equal(dr.status, 201, JSON.stringify(dr.body));
    const prog = (await state([ref])).body.items[0];
    assert.deepEqual([prog.dispensed, prog.inProgress], [false, true]);
    assert.equal((await t.http.post(`/api/v1/dispensings/${dr.body.id}/signoff`).set(pharm()).send({})).status, 201);
    const done = await t.http.post(`/api/v1/dispensings/${dr.body.id}/complete`).set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "1000.00" }] });
    assert.equal(done.status, 201, JSON.stringify(done.body));
    const fin = (await state([ref])).body.items[0];
    assert.deepEqual([fin.dispensed, fin.inProgress], [true, false]);
    assert.equal(JSON.stringify(fin).includes("cefixime"), false, "flags only, no medicine or patient data");
  });
});
