// E16 safety P0: controlled medicines are NEVER electronic prescriptions in Pharmacy, with no environment switch involved.
// (1) an inbound PrescriptionIssued that declares a controlled item, or whose ingredient is a scheduled drug in this pharmacy's catalogue, is refused and nothing is stored;
// (2) a non-controlled eRx is accepted as before; (3) with ERX_TRUST_ENFORCE unset (the default) an eRx line that is controlled still cannot be validated or dispensed.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signWebhook } from "@kiorex/contracts";
import { auth, bootApp, openShift, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("E16 controlled medicines are blocked from eRx", () => {
  let t: TestApp, f: Fixture;
  before(async () => { delete process.env.ERX_TRUST_ENFORCE; t = await bootApp(); f = await seedTenant(t); await openShift(t, f); });
  after(async () => { await t.close(); });

  const post = (body: { eventId: string; type: string }) => {
    const raw = JSON.stringify(body);
    const signed = signWebhook({ secret: f.client.webhookSecret, body: raw, eventType: body.type, eventId: body.eventId, clientKey: f.client.key });
    return t.http.post("/api/v1/webhooks/kiorex").set({ ...signed.headers, "x-kiorex-branch-id": f.branchId }).send(raw);
  };
  const issued = (items: Array<Record<string, unknown>>) => {
    const rxRef = `enc_${randomUUID().slice(0, 8)}`;
    return { rxRef, body: { eventId: `ev_${randomUUID()}`, type: "PrescriptionIssued", aggregateType: "Prescription", aggregateId: rxRef, target: "KIOREX", occurredAt: new Date().toISOString(),
      data: { prescriptionId: rxRef, encounterId: rxRef, clinicId: "clinic_1", patientRef: "pat_ctl", prescriberId: "clin_1", consentToken: "ct_01JF3ZC111", issuedAt: new Date().toISOString(), prescriber: { id: "clin_1", name: "Dr C", licenceNo: "EG-MD-1", licenceVerified: true }, items } } };
  };
  const count = (rxRef: string) => t.prisma.prescription.count({ where: { orgId: f.orgId, sourceRxRef: rxRef } });

  it("an item flagged controlled by the issuer is refused and nothing is stored", async () => {
    const e = issued([{ activeIngredient: "anything", strength: "10 mg", quantity: 5, quantitySource: "PRESCRIBER", controlled: true }]);
    const r = await post(e.body);
    assert.ok(r.status >= 400 && r.status < 500, `status ${r.status} ${JSON.stringify(r.body)}`);
    assert.match(JSON.stringify(r.body), /CONTROLLED_NOT_PERMITTED/);
    assert.equal(await count(e.rxRef), 0);
  });

  it("an ingredient that is a scheduled drug in this pharmacy's catalogue is refused even when the issuer did not flag it", async () => {
    const ing = `ctl-${randomUUID().slice(0, 6)}`;
    await seedDrug(t, f, { activeIngredient: ing, strength: "10 mg", rxOnly: true, controlledSchedule: "SCHEDULE_2" });
    const e = issued([{ activeIngredient: ing, strength: "10 mg", quantity: 5, quantitySource: "PRESCRIBER" }]);
    const r = await post(e.body);
    assert.ok(r.status >= 400 && r.status < 500, `status ${r.status} ${JSON.stringify(r.body)}`);
    assert.match(JSON.stringify(r.body), /CONTROLLED_NOT_PERMITTED/);
    assert.equal(await count(e.rxRef), 0);
  });

  it("a non-controlled prescription is still accepted and validated", async () => {
    const ing = `plain-${randomUUID().slice(0, 6)}`;
    await seedDrug(t, f, { activeIngredient: ing, strength: "500 mg", rxOnly: true });
    const e = issued([{ activeIngredient: ing, strength: "500 mg", quantity: 5, quantitySource: "PRESCRIBER", controlled: false }]);
    const r = await post(e.body);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await t.http.post(`/api/v1/prescriptions/${r.body.prescriptionId}/validate`).set(auth(f.users.pharmacist.token))).body.validated, true);
  });

  it("defence in depth: an eRx line that became controlled (catalogue changed after intake) cannot be validated or dispensed, with enforcement unset", async () => {
    const ing = `late-${randomUUID().slice(0, 6)}`;
    const d = await seedDrug(t, f, { activeIngredient: ing, strength: "5 mg", rxOnly: true });
    const e = issued([{ activeIngredient: ing, strength: "5 mg", quantity: 5, quantitySource: "PRESCRIBER" }]);
    const r = await post(e.body);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await t.prisma.drug.update({ where: { id: d.id }, data: { controlledSchedule: "SCHEDULE_3" } });
    const v = await t.http.post(`/api/v1/prescriptions/${r.body.prescriptionId}/validate`).set(auth(f.users.pharmacist.token));
    assert.notEqual(v.body.validated, true, JSON.stringify(v.body));
    assert.match(JSON.stringify(v.body), /CONTROLLED_NOT_PERMITTED/);
  });
});
