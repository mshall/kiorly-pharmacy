import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, isoDate, openShift, receive, seedDrug, seedTenant, key, type Fixture, type TestApp } from "./helpers";

/**
 * OB-26: a lapsed pharmacist licence restricts only THAT pharmacist's clinical acts (sign-off, safety override, substitution decision, counselling),
 * under ENFORCE. Another pharmacist with a verified, in-date licence keeps every act, and the lapsed pharmacist keeps non-clinical work (the till).
 */
describe("OB-26 lapsed licence: only that pharmacist's dispensing and sign-off acts are restricted", () => {
  let t: TestApp, f: Fixture;
  const own = () => auth(f.users.owner.token);
  const lapsed = () => auth(f.users.pharmacist.token);
  before(async () => {
    t = await bootApp(); f = await seedTenant(t);
    // the owner (a licensed pharmacist) holds a verified, in-date licence; the pharmacist's licence was verified and has expired
    const ok = await t.http.post("/api/v1/credentials").set(own()).send({ staffId: f.users.owner.id, kind: "PROFESSIONAL_LICENCE", issuer: "Egyptian Pharmacists Syndicate", number: "OWN-OK", expiresOn: isoDate(300) });
    await t.prisma.staffCredential.update({ where: { id: ok.body.id }, data: { status: "VERIFIED", verifiedBy: f.users.manager.id, verifiedAt: new Date() } });
    const ex = await t.http.post("/api/v1/credentials").set(own()).send({ staffId: f.users.pharmacist.id, kind: "PROFESSIONAL_LICENCE", issuer: "Egyptian Pharmacists Syndicate", number: "PH-LAPSED", expiresOn: isoDate(30) });
    await t.http.post(`/api/v1/credentials/${ex.body.id}/verify`).set(own());
    await t.prisma.staffCredential.update({ where: { id: ex.body.id }, data: { expiresOn: new Date(`${isoDate(-1)}T00:00:00Z`) } });
    assert.ok((await t.http.patch("/api/v1/settings").set(own()).send({ credentialEnforcement: "ENFORCE" })).status < 300);
  });
  after(async () => { await t.close(); });

  async function rx(drugIds: string[]) {
    const r = await t.http.post("/api/v1/prescriptions/paper").set(own()).send({ branchId: f.branchId, patient: { displayName: "Scope Patient" }, prescriberName: "Dr T", prescriberLicenceNo: "MD-9", lines: drugIds.map((id) => ({ drugId: id, quantity: 1, directions: "daily" })) });
    await t.http.post(`/api/v1/prescriptions/${r.body.id}/validate`).set(own());
    return r.body.id as string;
  }

  it("safety override: refused for the lapsed pharmacist, allowed for the licensed one", async () => {
    const w = await seedDrug(t, f, { activeIngredient: "warfarin", strength: "5 mg", rxOnly: true });
    const i = await seedDrug(t, f, { activeIngredient: "ibuprofen", strength: "400 mg", rxOnly: true });
    await receive(t, f, { drugId: w.id }); await receive(t, f, { drugId: i.id });
    const d = await t.http.post("/api/v1/dispensings").set(own()).send({ branchId: f.branchId, prescriptionId: await rx([w.id, i.id]), items: [{ drugId: w.id, quantity: 1 }, { drugId: i.id, quantity: 1 }] });
    const chk = d.body.safetyChecks.find((c: { kind: string; outcome: string }) => c.kind === "INTERACTION" && c.outcome === "BLOCK");
    const no = await t.http.post(`/api/v1/dispensings/${d.body.id}/override/${chk.id}`).set(lapsed()).send({ reason: "Prescriber confirmed, INR monitored" });
    assert.deepEqual([no.status, no.body.code], [403, "CREDENTIAL_NOT_VALID"]);
    const yes = await t.http.post(`/api/v1/dispensings/${d.body.id}/override/${chk.id}`).set(own()).send({ reason: "Prescriber confirmed, INR monitored" });
    assert.ok(yes.status < 300, JSON.stringify(yes.body));
  });

  it("substitution decision: refused for the lapsed pharmacist, allowed for the licensed one", async () => {
    const a = await seedDrug(t, f, { brandName: "ScopeA", activeIngredient: "cefuroxime", strength: "250 mg", dosageForm: "tablet", rxOnly: true });
    const g = await seedDrug(t, f, { brandName: "ScopeG", activeIngredient: "Cefuroxime", strength: "250mg", dosageForm: "Tablets", rxOnly: true });
    for (const x of [a, g]) await receive(t, f, { drugId: x.id });
    const body = async () => ({ branchId: f.branchId, prescriptionId: await rx([a.id]), items: [{ drugId: g.id, quantity: 1, substitution: { fromDrugId: a.id, consent: true } }] });
    const no = await t.http.post("/api/v1/dispensings").set(lapsed()).send(await body());
    assert.deepEqual([no.status, no.body.code], [403, "CREDENTIAL_NOT_VALID"]);
    const yes = await t.http.post("/api/v1/dispensings").set(own()).send(await body());
    assert.equal(yes.status, 201, JSON.stringify(yes.body));
  });

  it("counselling and sign-off: refused for the lapsed pharmacist, allowed for the licensed one", async () => {
    const dr = await seedDrug(t, f, { rxOnly: true, activeIngredient: `scope-${Math.random().toString(36).slice(2, 7)}` });
    await receive(t, f, { drugId: dr.id });
    const d = await t.http.post("/api/v1/dispensings").set(own()).send({ branchId: f.branchId, prescriptionId: await rx([dr.id]), items: [{ drugId: dr.id, quantity: 1 }] });
    const c1 = await t.http.put(`/api/v1/dispensings/${d.body.id}/counselling`).set(lapsed()).send({ notes: "Take with food" });
    assert.deepEqual([c1.status, c1.body.code], [403, "CREDENTIAL_NOT_VALID"]);
    const s1 = await t.http.post(`/api/v1/dispensings/${d.body.id}/signoff`).set(lapsed()).send({});
    assert.deepEqual([s1.status, s1.body.code], [403, "CREDENTIAL_NOT_VALID"]);
    assert.ok((await t.http.put(`/api/v1/dispensings/${d.body.id}/counselling`).set(own()).send({ notes: "Take with food" })).status < 300);
    assert.equal((await t.http.post(`/api/v1/dispensings/${d.body.id}/signoff`).set(own()).send({})).status, 201);
  });

  it("the lapsed pharmacist keeps non-clinical work: an OTC sale at the till", async () => {
    const otc = await seedDrug(t, f, { activeIngredient: `otc-${Math.random().toString(36).slice(2, 7)}`, price: "10.00" });
    await receive(t, f, { drugId: otc.id });
    await openShift(t, f, "100.00", f.users.pharmacist.token);
    const s = await t.http.post("/api/v1/pos/sales").set(lapsed()).send({ idempotencyKey: key(), lines: [{ drugId: otc.id, quantity: 1 }], payments: [{ method: "CASH", amount: "10.00" }] });
    assert.equal(s.status, 201, JSON.stringify(s.body));
  });
});
