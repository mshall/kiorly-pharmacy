import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, isoDate, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { flagsOff } from "./wc-helpers";

describe("S12 staff credentials: expiry alerts and the pharmacist sign-off licence check", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });
  const own = () => auth(f.users.owner.token);
  const ph = () => auth(f.users.pharmacist.token);
  async function readyToSign() {
    const d = await seedDrug(t, f, { rxOnly: true, activeIngredient: `amox-${Math.random().toString(36).slice(2, 7)}` });
    await receive(t, f, { drugId: d.id });
    const rx = await t.http.post("/api/v1/prescriptions/paper").set(ph()).send({ patient: { displayName: "Cred Patient" }, prescriberName: "Dr T", prescriberLicenceNo: "MD-9", lines: [{ drugId: d.id, quantity: 1, directions: "daily" }] });
    await t.http.post(`/api/v1/prescriptions/${rx.body.id}/validate`).set(ph());
    return (await t.http.post("/api/v1/dispensings").set(ph()).send({ prescriptionId: rx.body.id, items: [{ drugId: d.id, quantity: 1 }] })).body.id as string;
  }

  it("WARN (default): sign-off without a verified licence is allowed, audited, and raises one alert", async () => {
    const id = await readyToSign();
    const so = await t.http.post(`/api/v1/dispensings/${id}/signoff`).set(ph()).send({});
    assert.equal(so.status, 201, JSON.stringify(so.body));
    const a = await t.prisma.auditLog.findFirstOrThrow({ where: { orgId: f.orgId, action: "dispense.signoff", entityId: id } });
    assert.ok((a.meta as { credentialWarning?: string[] }).credentialWarning?.length);
    assert.equal(await t.prisma.alert.count({ where: { orgId: f.orgId, kind: "CREDENTIAL_MISSING", refId: f.users.pharmacist.id } }), 1);
  });

  it("verification by someone else only; the holder cannot verify their own licence", async () => {
    const c = await t.http.post("/api/v1/credentials").set(own()).send({ staffId: f.users.owner.id, kind: "PROFESSIONAL_LICENCE", issuer: "Egyptian Pharmacists Syndicate", number: "OWN-1", expiresOn: isoDate(400) });
    assert.equal(c.status, 201);
    const self = await t.http.post(`/api/v1/credentials/${c.body.id}/verify`).set(own());
    assert.deepEqual([self.status, self.body.code], [409, "CREDENTIAL_VERIFY_REFUSED"]);
  });

  it("ENFORCE: refused without a valid licence; allowed once a verified, in-date licence exists; an expired one refuses again", async () => {
    assert.equal((await t.http.patch("/api/v1/settings").set(own()).send({ credentialEnforcement: "ENFORCE" })).status < 300, true);
    const id = await readyToSign();
    const refused = await t.http.post(`/api/v1/dispensings/${id}/signoff`).set(ph()).send({});
    assert.deepEqual([refused.status, refused.body.code], [403, "CREDENTIAL_NOT_VALID"]);
    const c = await t.http.post("/api/v1/credentials").set(own()).send({ staffId: f.users.pharmacist.id, kind: "PROFESSIONAL_LICENCE", issuer: "Egyptian Pharmacists Syndicate", number: "PH-77", expiresOn: isoDate(20) });
    assert.equal((await t.http.post(`/api/v1/dispensings/${id}/signoff`).set(ph()).send({})).body.code, "CREDENTIAL_NOT_VALID", "unverified does not grant");
    assert.equal((await t.http.post(`/api/v1/credentials/${c.body.id}/verify`).set(own())).body.status, "VERIFIED");
    assert.equal((await t.http.post(`/api/v1/dispensings/${id}/signoff`).set(ph()).send({})).status, 201);
    await t.prisma.staffCredential.update({ where: { id: c.body.id }, data: { expiresOn: new Date(`${isoDate(-1)}T00:00:00Z`) } });
    const id2 = await readyToSign();
    assert.equal((await t.http.post(`/api/v1/dispensings/${id2}/signoff`).set(ph()).send({})).body.code, "CREDENTIAL_NOT_VALID");
    await t.http.patch("/api/v1/settings").set(own()).send({ credentialEnforcement: "WARN" });
  });

  it("expiry alerts are raised once per threshold; the list shows the effective status; flag OFF stops alerts only", async () => {
    const c = await t.http.post("/api/v1/credentials").set(own()).send({ staffId: f.users.manager.id, kind: "CPR_BLS", issuer: "Red Crescent", number: "BLS-1", expiresOn: isoDate(25) });
    await t.http.post(`/api/v1/credentials/${c.body.id}/verify`).set(own());
    const s1 = await t.http.post("/api/v1/credentials/scan").set(own());
    const s2 = await t.http.post("/api/v1/credentials/scan").set(own());
    assert.ok(s1.body.raised >= 1); assert.equal(s2.body.raised, 0);
    const l = await t.http.get("/api/v1/credentials").set(own());
    const ph1 = l.body.staff.find((s: { id: string }) => s.id === f.users.pharmacist.id);
    assert.equal(ph1.credentials[0].effectiveStatus, "EXPIRED");
    assert.equal(ph1.signoff.allowed, false);
    flagsOff(t, "pharmacy.credential_alerts");
    try {
      assert.equal((await t.http.post("/api/v1/credentials/scan").set(own())).body.code, "FEATURE_DISABLED");
      assert.equal((await t.http.get("/api/v1/credentials").set(own())).status, 200, "records stay available");
    } finally { t.flags.setSnapshot(null); }
    assert.equal((await t.http.get("/api/v1/credentials").set(auth(f.users.cashier.token))).status, 403);
  });
});
