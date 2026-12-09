// V4.1 Phase B3/B4: the shared registration policy is enforced SERVER-SIDE at dispensing, not only reported by the identity-match endpoint.
//  - an Rx-only or controlled dispensing without a patient record is refused (retail_otc / Mode G is OTC only), nothing is stored;
//  - a named patient is accepted; a pure OTC counter order stays patient-optional.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("B4 dispensing registration policy (server-side)", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); await openShift(t, f); });
  after(async () => { await t.close(); });
  const pharm = () => auth(f.users.pharmacist.token);
  const draft = (drugId: string, extra: Record<string, unknown> = {}) => t.http.post("/api/v1/dispensings").set(pharm()).send({ branchId: f.branchId, items: [{ drugId, quantity: 1 }], ...extra });

  it("Rx-only item with no prescription and no patient is refused with 409 and stores nothing (never an anonymous retail path)", async () => {
    const rxDrug = await seedDrug(t, f, { rxOnly: true }); await receive(t, f, { drugId: rxDrug.id });
    const before = await t.prisma.dispensing.count({ where: { orgId: f.orgId } });
    const r = await draft(rxDrug.id);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.ok(["RX_REQUIRED", "PATIENT_REQUIRED_FOR_DISPENSING"].includes(r.body.code), r.body.code);
    assert.equal(await t.prisma.dispensing.count({ where: { orgId: f.orgId } }), before);
  });
  it("a pure OTC dispensing without a patient still works (retail_otc is the only patientless workflow)", async () => {
    const otc = await seedDrug(t, f, { rxOnly: false }); await receive(t, f, { drugId: otc.id });
    const r = await draft(otc.id);
    assert.equal(r.status, 201, JSON.stringify(r.body));
  });
  it("a validated prescription for a named patient is dispensed (policy satisfied by the patient record)", async () => {
    const rxDrug = await seedDrug(t, f, { rxOnly: true, price: "10.00" }); await receive(t, f, { drugId: rxDrug.id, quantity: 50 });
    const pt = await t.http.post("/api/v1/customers").set(auth(f.users.owner.token)).send({ displayName: "Mona Ali Hassan" });
    assert.equal(pt.status, 201, JSON.stringify(pt.body));
    const rx = await t.http.post("/api/v1/prescriptions/manual").set(pharm()).send({ patientId: pt.body.id, prescriberName: "Dr Z", prescriberLicenceNo: `L-${Math.random().toString(36).slice(2, 8)}`, lines: [{ drugId: rxDrug.id, quantity: 2, directions: "1 tablet twice daily" }] });
    assert.equal(rx.status, 201, JSON.stringify(rx.body));
    assert.equal((await t.http.post(`/api/v1/prescriptions/${rx.body.id}/validate`).set(pharm())).body.validated, true);
    const r = await t.http.post("/api/v1/dispensings").set(pharm()).send({ prescriptionId: rx.body.id, items: [{ drugId: rxDrug.id, quantity: 2 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  });
});
