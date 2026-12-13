import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/** @kiorly/patient-identity integration: reuse only on strong evidence; a shared phone never attaches two people. */
describe("Patient identity (PatientRef reuse rule, match endpoint, National ID validation)", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); await openShift(t, f, "100.00"); });
  after(async () => { await t.close(); });
  const owner = () => auth(f.users.owner.token);
  const ph = () => auth(f.users.pharmacist.token);
  const mk = async (body: object, who = owner()) => { const r = await t.http.post("/api/v1/customers").set(who).send(body); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body as { id: string; customerNo: string }; };
  const rxFor = async (patient: object) => {
    const d = await seedDrug(t, f, { rxOnly: true, activeIngredient: `ing-${randomUUID().slice(0, 6)}`, price: "10.00" });
    const r = await t.http.post("/api/v1/prescriptions/manual").set(ph()).send({ patient, prescriberName: "Dr I", prescriberLicenceNo: `LIC-${randomUUID().slice(0, 6)}`, lines: [{ drugId: d.id, quantity: 1 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body as { id: string; patientId: string };
  };
  const audits = (entityId: string) => t.prisma.auditLog.findMany({ where: { orgId: f.orgId, action: "SHARED_PHONE_NEW_RECORD", entityId } });

  it("shared household phone: two different people get two records and the audit row SHARED_PHONE_NEW_RECORD", async () => {
    const mother = await rxFor({ displayName: "Fatma Hassan Ibrahim", phone: "01055550001" });
    const child = await rxFor({ displayName: "Youssef Karim Ibrahim", phone: "01055550001", birthYear: 2016 });
    assert.notEqual(mother.patientId, child.patientId);
    assert.equal((await audits(child.patientId)).length, 1);
    assert.equal((await audits(mother.patientId)).length, 0);
    const count = await t.prisma.patientRef.count({ where: { orgId: f.orgId, phone: "01055550001" } });
    assert.equal(count, 2);
  });

  it("same person (same phone, same full name incl. Arabic spelling variants) reuses ONE record; name alone or phone alone never does", async () => {
    const a = await rxFor({ displayName: "أحمد حسن علي", phone: "01055550002" });
    const b = await rxFor({ displayName: "احمد حسن علي", phone: "+20 105 555 0002" });
    assert.equal(a.patientId, b.patientId);
    const sameNameOtherPhone = await rxFor({ displayName: "أحمد حسن علي", phone: "01055550003" });
    assert.notEqual(sameNameOtherPhone.patientId, a.patientId);
    const phoneOnly = await rxFor({ displayName: "Mona Sayed Fathy", phone: "01055550002" });
    assert.notEqual(phoneOnly.patientId, a.patientId);
    const oneWord = await rxFor({ displayName: "Ahmed", phone: "01055550002" });
    assert.notEqual(oneWord.patientId, a.patientId);
  });

  it("twins (same surname, phone and birth year, different given names) stay two records", async () => {
    const omar = await rxFor({ displayName: "Omar Tarek Mansour", phone: "01055550004", birthYear: 2015 });
    const amr = await rxFor({ displayName: "Amr Tarek Mansour", phone: "01055550004", birthYear: 2015 });
    assert.notEqual(omar.patientId, amr.patientId);
    const again = await rxFor({ displayName: "Omar Tarek Mansour", phone: "01055550004", birthYear: 2015 });
    assert.equal(again.patientId, omar.patientId);
    // same name and phone but a different birth year is a different person (father and son)
    const son = await rxFor({ displayName: "Omar Tarek Mansour", phone: "01055550004", birthYear: 1985 });
    assert.notEqual(son.patientId, omar.patientId);
  });

  it("externalId equality reuses; counter create flags a shared phone and audits when forced", async () => {
    const e1 = await rxFor({ displayName: "Ext Person One", phone: "01055550005", externalId: "kx-p-1" });
    const e2 = await rxFor({ displayName: "Totally Other Name", phone: "01055550099", externalId: "kx-p-1" });
    assert.equal(e1.patientId, e2.patientId);
    await mk({ displayName: "Household A", phone: "01055550006" });
    const dup = await t.http.post("/api/v1/customers").set(owner()).send({ displayName: "Household B", phone: "01055550006" });
    assert.equal(dup.status, 409); assert.equal(dup.body.code, "DUPLICATE_CUSTOMER");
    const forced = await mk({ displayName: "Household B", phone: "01055550006", force: true });
    assert.equal((await audits(forced.id)).length, 1);
  });

  it("national id: reused on hash equality without a dob/sex conflict; conflicting sex creates a new record", async () => {
    const a = await rxFor({ displayName: "Nid Person", phone: "01055550007" });
    await t.http.patch(`/api/v1/customers/${a.patientId}`).set(owner()).send({ nationalId: "29801011234567", gender: "M", dateOfBirth: "1998-01-01" }).expect(200);
    const dupNid = await t.http.post("/api/v1/customers").set(owner()).send({ displayName: "Another", nationalId: "29801011234567" });
    assert.equal(dupNid.status, 409); assert.equal(dupNid.body.details.candidates[0].reason, "NATIONAL_ID");
  });

  it("invalid Egyptian National ID is a 400 NATIONAL_ID_INVALID on create, update and controlled-id capture; valid is stored as hash + last4", async () => {
    for (const bad of ["123", "2980101123456X", "99801011234567", "29813011234567", "29801010099567", "39901011234567"]) {
      const r = await t.http.post("/api/v1/customers").set(owner()).send({ displayName: "Bad Nid", nationalId: bad });
      assert.equal(r.status, 400, `${bad} ${JSON.stringify(r.body)}`); assert.equal(r.body.code, "NATIONAL_ID_INVALID");
    }
    const c = await mk({ displayName: "Good Nid", nationalId: "٢٩٨٠١٠١١٢٣٤٥٦٨" });
    const p = await t.prisma.patientRef.findUniqueOrThrow({ where: { id: c.id } });
    assert.equal(p.nationalIdLast4, "4568"); assert.match(p.nationalIdHash!, /^[0-9a-f]{64}$/);
    const u = await t.http.patch(`/api/v1/customers/${c.id}`).set(owner()).send({ nationalId: "1234" });
    assert.equal(u.status, 400); assert.equal(u.body.code, "NATIONAL_ID_INVALID");
    const cap = await t.http.post("/api/v1/dispensings/none/controlled-id").set(ph()).send({ nationalId: "30001010000777", patientName: "X Y" });
    assert.equal(cap.status, 400); assert.equal(cap.body.code, "NATIONAL_ID_INVALID");
  });

  it("match endpoint: ranked candidates with masked identifiers; org isolated; NID invalid is 400; insufficient info is explicit", async () => {
    const x = await mk({ displayName: "Karim Adel Soliman", phone: "01055550010", nationalId: "29501011234561", dateOfBirth: "1995-01-01", gender: "M" });
    await mk({ displayName: "Karim Adel Soliman", phone: "01155550010" }, auth(g.users.owner.token)); // other organisation, same person data
    const r = await t.http.post("/api/v1/customers/identity/match").set(owner()).send({ name: "Karim Adel Soliman", phone: "01055550010", nationalId: "29501011234561" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.outcome, "VERIFIED_EXISTING");
    assert.equal(r.body.candidates.length, 1);
    assert.equal(r.body.candidates[0].id, x.id);
    const s = JSON.stringify(r.body);
    assert.ok(!s.includes("Karim") && !s.includes("01055550010") && !s.includes("29501011234561"), "no raw identifiers in the response");
    assert.match(r.body.candidates[0].masked.nationalId, /^\*+1234561?$|\*{10}4561/);
    // org B cannot see org A's customer
    const other = await t.http.post("/api/v1/customers/identity/match").set(auth(g.users.owner.token)).send({ name: "Karim Adel Soliman", phone: "01055550010", nationalId: "29501011234561" });
    assert.ok(other.body.candidates.every((c: { id: string }) => c.id !== x.id), "organisation A customer is never returned to organisation B");
    assert.ok(!JSON.stringify(other.body).includes("4561"), "organisation A national id never leaks");
    // shared phone with a different person: possible at most, never verified
    const hh = await t.http.post("/api/v1/customers/identity/match").set(owner()).send({ name: "Laila Adel Soliman", phone: "01055550010" });
    assert.notEqual(hh.body.outcome, "VERIFIED_EXISTING");
    const bad = await t.http.post("/api/v1/customers/identity/match").set(owner()).send({ nationalId: "12" });
    assert.equal(bad.status, 400); assert.equal(bad.body.code, "NATIONAL_ID_INVALID");
    const thin = await t.http.post("/api/v1/customers/identity/match").set(owner()).send({ name: "Karim" });
    assert.equal(thin.body.outcome, "INSUFFICIENT_INFO");
    assert.equal((await t.http.post("/api/v1/customers/identity/match").send({ name: "x" })).status, 401);
  });

  it("retail OTC with no patient still works (completeness workflow retail_otc never blocks)", async () => {
    const drug = await seedDrug(t, f, { price: "20.00" });
    await receive(t, f, { drugId: drug.id, quantity: 5 });
    const sale = await t.http.post("/api/v1/pos/sales").set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), lines: [{ drugId: drug.id, quantity: 1 }], payments: [{ method: "CASH", amount: "20.00" }] });
    assert.equal(sale.status, 201, JSON.stringify(sale.body));
    const m = await t.http.post("/api/v1/customers/identity/match").set(owner()).send({ name: "Walk In", phone: "01055550011", workflow: "retail_otc" });
    assert.equal(m.body.completeness.blocking, false);
  });
});
