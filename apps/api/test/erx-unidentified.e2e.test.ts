import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signWebhook } from "@kiorly/contracts";
import { auth, bootApp, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/** eRx follow-up: a free-text drug from the Clinic arrives with an EMPTY ingredient; it is never guessed, a licensed pharmacist identifies it. */
describe("eRx line with no ingredient needs a pharmacist to identify the medicine", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); await openShift(t, f); });
  after(async () => { await t.close(); });
  const pharm = () => auth(f.users.pharmacist.token);
  const post = (body: { eventId: string; type: string }) => {
    const raw = JSON.stringify(body);
    const signed = signWebhook({ secret: f.client.webhookSecret, body: raw, eventType: body.type, eventId: body.eventId, clientKey: f.client.key });
    return t.http.post("/api/v1/webhooks/kiorex").set({ ...signed.headers, "x-kiorly-branch-id": f.branchId }).send(raw);
  };
  const issued = (rxRef: string, items: Record<string, unknown>[]) => ({ eventId: `ev_${randomUUID()}`, type: "PrescriptionIssued", aggregateType: "Prescription", aggregateId: rxRef, target: "KIOREX", occurredAt: new Date().toISOString(), data: { aggregateType: "Prescription", aggregateId: rxRef, prescriptionId: rxRef, encounterId: rxRef, clinicId: "clinic_1", patientRef: "pat_ni", prescriberId: "clin_1", consentToken: "ct_01JF3ZC111", issuedAt: new Date().toISOString(), prescriber: { id: "clin_1", name: "Dr Free", licenceNo: "EG-MD-9", licenceVerified: true }, items } });

  it("intake keeps the text, does not guess an ingredient, flags the line; validate and dispensing refuse until identified; only a licensed pharmacist identifies; controlled refused; audited", async () => {
    const d = await seedDrug(t, f, { rxOnly: true, price: "10.00", activeIngredient: "amoxicillin", strength: "500 mg" });
    await receive(t, f, { drugId: d.id, quantity: 100 });
    const ctl = await seedDrug(t, f, { rxOnly: true, price: "10.00", activeIngredient: "morphine", strength: "10 mg", controlledSchedule: "SCHEDULE_2" } as never);
    const ref = `enc_${randomUUID().slice(0, 8)}`;
    // the free text deliberately names the stocked product: it must STILL not be matched
    const r = await post(issued(ref, [{ activeIngredient: "", drugName: "amoxicillin", strength: "500 mg", quantity: 10, quantitySource: "PRESCRIBER" }]));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const rxId = r.body.prescriptionId as string;
    const line = await t.prisma.prescriptionLine.findFirstOrThrow({ where: { prescriptionId: rxId } });
    assert.deepEqual([line.activeIngredient, line.needsIdentification, line.drugId, line.drugName], [null, true, null, "amoxicillin"]);
    const get = await t.http.get(`/api/v1/prescriptions/${rxId}`).set(pharm());
    assert.equal(get.body.lines[0].needsIdentification, true);

    const v1 = await t.http.post(`/api/v1/prescriptions/${rxId}/validate`).set(pharm());
    assert.equal(v1.body.validated, false);
    assert.ok(v1.body.issues.some((i: { code: string }) => i.code === "MEDICINE_NOT_IDENTIFIED"));
    const dis = await t.http.post("/api/v1/dispensings").set(pharm()).send({ prescriptionId: rxId, items: [{ drugId: d.id, quantity: 1, prescriptionLineId: line.id }] });
    assert.equal(dis.status, 409, JSON.stringify(dis.body));

    const cashier = await t.http.put(`/api/v1/prescriptions/${rxId}/lines/${line.id}/drug`).set(auth(f.users.cashier.token)).send({ drugId: d.id });
    assert.equal(cashier.status, 403);
    const ctlTry = await t.http.put(`/api/v1/prescriptions/${rxId}/lines/${line.id}/drug`).set(pharm()).send({ drugId: ctl.id });
    assert.equal(ctlTry.status, 409);
    assert.equal((await t.prisma.prescriptionLine.findUniqueOrThrow({ where: { id: line.id } })).drugId, null);

    const ok = await t.http.put(`/api/v1/prescriptions/${rxId}/lines/${line.id}/drug`).set(pharm()).send({ drugId: d.id });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const after = await t.prisma.prescriptionLine.findUniqueOrThrow({ where: { id: line.id } });
    assert.deepEqual([after.drugId, after.identifiedBy, !!after.identifiedAt], [d.id, f.users.pharmacist.id, true]);
    assert.equal(await t.prisma.auditLog.count({ where: { orgId: f.orgId, entityId: rxId, action: "rx.line_identified" } }), 1);
    assert.equal((await t.http.post(`/api/v1/prescriptions/${rxId}/validate`).set(pharm())).body.validated, true);
    const ok2 = await t.http.post("/api/v1/dispensings").set(pharm()).send({ prescriptionId: rxId, items: [{ drugId: d.id, quantity: 2, prescriptionLineId: line.id }] });
    assert.equal(ok2.status, 201, JSON.stringify(ok2.body));
  });

  it("a line WITH an ingredient is unchanged (matched, not flagged); a whitespace ingredient is treated as empty", async () => {
    const ref = `enc_${randomUUID().slice(0, 8)}`;
    const r = await post(issued(ref, [{ activeIngredient: "cefixime", drugName: "Suprax", quantity: 5, quantitySource: "PRESCRIBER" }, { activeIngredient: "   ", drugName: "Dr mix", quantity: 5, quantitySource: "PRESCRIBER" }]));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const lines = await t.prisma.prescriptionLine.findMany({ where: { prescriptionId: r.body.prescriptionId }, orderBy: { id: "asc" } });
    const by = Object.fromEntries(lines.map((l) => [l.drugName, [l.activeIngredient, l.needsIdentification]]));
    assert.deepEqual(by["Suprax"], ["cefixime", false]);
    assert.deepEqual(by["Dr mix"], [null, true]);
  });
});
