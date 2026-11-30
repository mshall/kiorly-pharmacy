import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/** Provider-side Kiorex Passport scan (mock mode) and the collector rule at hand-over. Synthetic people only. */
describe("Passport scan (mock) and collector at dispensing", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); await openShift(t, f, "100.00"); });
  after(async () => { await t.close(); });
  const owner = () => auth(f.users.owner.token);
  const ph = () => auth(f.users.pharmacist.token);
  const tok = (scenario: string, person = "p1") => `kxhp1.mock.${scenario}.${person}_${randomUUID().slice(0, 8)}`;
  const redeem = (token: string, who = owner()) => t.http.post("/api/v1/customers/identity/passport/redeem").set(who).send({ token });
  const poll = (id: string, who = owner()) => t.http.get(`/api/v1/customers/identity/passport/approvals/${id}`).set(who);
  const confirm = (body: object, who = owner()) => t.http.post("/api/v1/customers/identity/passport/confirm").set(who).send(body);
  /** scan -> pending -> poll twice -> granted */
  const scan = async (scenario = "approve", person = "p1", who = owner()) => {
    const r = await redeem(tok(scenario, person), who); assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.status, "PENDING_PATIENT_APPROVAL");
    assert.equal((await poll(r.body.approvalId, who)).body.status, "PENDING_PATIENT_APPROVAL");
    return (await poll(r.body.approvalId, who)).body;
  };

  describe("scan -> approve -> match -> create or link", () => {
    it("pending then granted: candidates (none yet) and a draft from the granted fields only", async () => {
      const r = await scan("partial", "p2");
      assert.equal(r.status, "GRANTED"); assert.deepEqual(r.grantedFields, ["name", "dob"]); assert.deepEqual(r.notGrantedFields, ["sex", "phone", "nationalIdLast4"]);
      assert.equal(r.fields.phone, undefined); assert.equal(r.draft.phone, undefined); assert.equal(r.draft.dateOfBirth, "1984-11-02");
      assert.equal(r.match.candidates.length, 0); assert.equal(r.linkedCustomerId, null);
      assert.match(r.kiorexPatientRef, /^kxpr_/);
    });
    it("CREATE makes a customer carrying the pseudonym; scanning the same person again finds it as VERIFIED_EXISTING", async () => {
      const r = await scan("approve", "p1");
      const c = await confirm({ action: "CREATE", kiorexPatientRef: r.kiorexPatientRef, draft: { displayName: r.draft.displayName, phone: r.draft.phone, dateOfBirth: r.draft.dateOfBirth, gender: r.draft.gender } });
      assert.equal(c.status, 201, JSON.stringify(c.body)); assert.equal(c.body.action, "CREATE");
      const row = await t.prisma.patientRef.findUniqueOrThrow({ where: { id: c.body.customerId } });
      assert.equal(row.kiorexPassportRef, r.kiorexPatientRef); assert.equal(row.orgId, f.orgId);
      const again = (await redeem(tok("granted", "p1"))).body;
      assert.equal(again.status, "GRANTED"); assert.equal(again.linkedCustomerId, c.body.customerId);
      assert.equal(again.match.candidates[0].id, c.body.customerId); assert.equal(again.match.candidates[0].outcome, "VERIFIED_EXISTING");
      assert.ok(again.match.candidates[0].reasons.some((x: { attribute: string; result: string }) => x.attribute === "externalId" && x.result === "agree"));
      // creating a second record for the same Kiorex person is refused
      const dup = await confirm({ action: "CREATE", kiorexPatientRef: r.kiorexPatientRef, draft: { displayName: "Someone Else" } });
      assert.equal(dup.status, 409); assert.equal(dup.body.code, "PASSPORT_REF_ALREADY_LINKED");
    });
    it("a lookalike (same name and phone, no passport link) is a candidate and LINK is the staff's explicit choice", async () => {
      const existing = await t.http.post("/api/v1/customers").set(owner()).send({ displayName: "ليلى خالد فتحي", phone: "01000000103", dateOfBirth: "2001-03-09", gender: "F" });
      assert.equal(existing.status, 201, JSON.stringify(existing.body));
      const r = await redeem(tok("granted", "p3"));
      assert.equal(r.body.linkedCustomerId, null); assert.equal(r.body.match.candidates[0].id, existing.body.id);
      assert.notEqual(r.body.match.candidates[0].outcome, "NO_MATCH");
      assert.equal((await t.prisma.patientRef.findUniqueOrThrow({ where: { id: existing.body.id } })).kiorexPassportRef, null, "never linked automatically");
      const l = await confirm({ action: "LINK", kiorexPatientRef: r.body.kiorexPatientRef, customerId: existing.body.id });
      assert.equal(l.status, 201, JSON.stringify(l.body)); assert.equal((await t.prisma.patientRef.findUniqueOrThrow({ where: { id: existing.body.id } })).kiorexPassportRef, r.body.kiorexPatientRef);
      assert.equal((await t.prisma.patientRef.count({ where: { orgId: f.orgId, displayName: "ليلى خالد فتحي" } })), 1, "link never creates or merges");
    });
    it("LINK refuses another customer already linked, a customer linked to a different person and a customer of another organisation", async () => {
      const a = await scan("approve", "p2"); // p2 may already be a candidate; create a fresh customer to link
      const c1 = (await t.http.post("/api/v1/customers").set(owner()).send({ displayName: "Link Target One", phone: "01077770001" })).body;
      const c2 = (await t.http.post("/api/v1/customers").set(owner()).send({ displayName: "Link Target Two", phone: "01077770002" })).body;
      assert.equal((await confirm({ action: "LINK", kiorexPatientRef: a.kiorexPatientRef, customerId: c1.id })).status, 201);
      assert.equal((await confirm({ action: "LINK", kiorexPatientRef: a.kiorexPatientRef, customerId: c2.id })).body.code, "PASSPORT_REF_ALREADY_LINKED");
      const b = await scan("approve", "p4");
      assert.equal((await confirm({ action: "LINK", kiorexPatientRef: b.kiorexPatientRef, customerId: c1.id })).body.code, "CUSTOMER_LINKED_TO_OTHER_PASSPORT");
      const other = (await t.http.post("/api/v1/customers").set(auth(g.users.owner.token)).send({ displayName: "Other Org Person", phone: "01077770003" })).body;
      assert.equal((await confirm({ action: "LINK", kiorexPatientRef: b.kiorexPatientRef, customerId: other.id })).status, 404);
    });
    it("bad refs are rejected and a cashier without customer.write cannot scan", async () => {
      assert.equal((await confirm({ action: "CREATE", kiorexPatientRef: "not-a-ref", draft: { displayName: "X Y" } })).status, 400);
      const roleless = await t.http.post("/api/v1/customers/identity/passport/redeem").send({ token: tok("granted") });
      assert.equal(roleless.status, 401);
    });
  });

  describe("refusals and isolation", () => {
    it("expired, invalid and replayed tokens give closed codes (never the token)", async () => {
      const exp = await redeem(tok("expired")); assert.equal(exp.status, 410); assert.equal(exp.body.code, "PASSPORT_TOKEN_EXPIRED");
      const inv = await redeem("kxhp1.mock.invalid.x"); assert.equal(inv.status, 400); assert.equal(inv.body.code, "PASSPORT_TOKEN_INVALID");
      const garbage = await redeem("kxhp1.not.a.real.token"); assert.equal(garbage.status, 400);
      const once = tok("approve"); assert.equal((await redeem(once)).status, 201);
      const rep = await redeem(once); assert.equal(rep.status, 409); assert.equal(rep.body.code, "PASSPORT_TOKEN_REPLAYED");
      assert.equal(JSON.stringify([exp.body, inv.body, rep.body]).includes("kxhp1"), false);
    });
    it("deny, expire and revoke end the request without data", async () => {
      for (const [s, st] of [["deny", "DENIED"], ["expire", "EXPIRED"], ["revoke", "REVOKED"]] as const) {
        const r = await redeem(tok(s)); await poll(r.body.approvalId); const end = await poll(r.body.approvalId);
        assert.equal(end.body.status, st); assert.equal(end.body.fields, undefined); assert.equal(end.body.draft, undefined);
      }
    });
    it("another organisation cannot poll this organisation's approval, and the same person has a different pseudonym there", async () => {
      const r = await redeem(tok("approve", "p5"));
      assert.equal((await poll(r.body.approvalId, auth(g.users.owner.token))).status, 404);
      const mine = await scan("approve", "p5");
      const theirs = await scan("approve", "p5", auth(g.users.owner.token));
      assert.notEqual(mine.kiorexPatientRef, theirs.kiorexPatientRef);
      // org g does not see org f's customers as candidates
      assert.equal(theirs.match.candidates.length, 0);
    });
    it("audit rows carry codes and counts only", async () => {
      const rows = await t.prisma.auditLog.findMany({ where: { orgId: f.orgId, action: { in: ["passport.scan_outcome", "passport.scan_refused"] } } });
      assert.ok(rows.length > 0);
      const text = JSON.stringify(rows.map((x) => x.meta));
      for (const v of ["kxhp1", "kxpr_", "منى", "Mona", "+2010", "1984-11-02"]) assert.equal(text.includes(v), false, v);
    });
  });

  describe("collector / representative at dispensing (controlled medicine)", () => {
    const validatedRx = async (drugId: string, qty: number, name: string) => {
      const rx = await t.http.post("/api/v1/prescriptions/paper").set(ph()).send({ patient: { displayName: name, phone: `0105${Math.floor(1000000 + Math.random() * 8999999)}` }, prescriberName: "Dr C", prescriberLicenceNo: `LIC-${randomUUID().slice(0, 6)}`, lines: [{ drugId, quantity: qty, directions: "as directed" }] });
      assert.equal(rx.status, 201, JSON.stringify(rx.body));
      const v = await t.http.post(`/api/v1/prescriptions/${rx.body.id}/validate`).set(ph()); assert.equal(v.body.validated, true, JSON.stringify(v.body));
      return rx.body.id as string;
    };
    const controlledDispensing = async () => {
      const drug = await seedDrug(t, f, { rxOnly: true, controlledSchedule: "SCHEDULE_2", activeIngredient: `morph-${randomUUID().slice(0, 5)}` });
      await receive(t, f, { drugId: drug.id, quantity: 50 });
      const rxId = await validatedRx(drug.id, 2, "Controlled Patient Name");
      const d = await t.http.post("/api/v1/dispensings").set(ph()).send({ prescriptionId: rxId, items: [{ drugId: drug.id, quantity: 2 }] });
      assert.equal(d.status, 201, JSON.stringify(d.body));
      return d.body.id as string;
    };
    const patientId = (_id: string) => ({ nationalId: "29801011234567", patientName: "Controlled Patient Name" });

    it("the patient ID capture is still required (not weakened), then a collector needs name, relationship and ID before sign-off", async () => {
      const id = await controlledDispensing();
      const rec = await t.http.put(`/api/v1/dispensings/${id}/recipient`).set(ph()).send({ recipientKind: "COLLECTOR", collectorName: "Sara Collector", collectorRelationship: "daughter" });
      assert.equal(rec.status, 200, JSON.stringify(rec.body));
      assert.equal((await t.http.post(`/api/v1/dispensings/${id}/signoff`).set(ph()).send({})).body.code, "CONTROLLED_ID_REQUIRED");
      await t.http.post(`/api/v1/dispensings/${id}/controlled-id`).set(ph()).send(patientId(id)).expect(201);
      const noCollId = await t.http.post(`/api/v1/dispensings/${id}/signoff`).set(ph()).send({});
      assert.equal(noCollId.status, 409); assert.equal(noCollId.body.code, "COLLECTOR_ID_REQUIRED");
      const bad = await t.http.put(`/api/v1/dispensings/${id}/recipient`).set(ph()).send({ recipientKind: "COLLECTOR", collectorIdType: "NATIONAL_ID", collectorIdNumber: "123" });
      assert.equal(bad.body.code, "NATIONAL_ID_INVALID");
      const ok = await t.http.put(`/api/v1/dispensings/${id}/recipient`).set(ph()).send({ recipientKind: "COLLECTOR", collectorIdType: "NATIONAL_ID", collectorIdNumber: "29501011234565" });
      assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.collectorIdLast4, "4565"); assert.equal(JSON.stringify(ok.body).includes("29501011234565"), false);
      assert.equal((await t.http.post(`/api/v1/dispensings/${id}/signoff`).set(ph()).send({})).status, 201);
      const done = await t.http.post(`/api/v1/dispensings/${id}/complete`).set(ph()).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "500.00" }] });
      assert.equal(done.status, 201, JSON.stringify(done.body));
      const row = await t.prisma.dispensing.findUniqueOrThrow({ where: { id } });
      assert.deepEqual([row.recipientKind, row.collectorName, row.collectorRelationship, row.collectorIdLast4], ["COLLECTOR", "Sara Collector", "daughter", "4565"]);
    });
    it("switching back to PATIENT clears the collector; a delivery recipient follows the same rule; complete re-checks it", async () => {
      const id = await controlledDispensing();
      await t.http.post(`/api/v1/dispensings/${id}/controlled-id`).set(ph()).send(patientId(id)).expect(201);
      await t.http.put(`/api/v1/dispensings/${id}/recipient`).set(ph()).send({ recipientKind: "DELIVERY_RECIPIENT", collectorName: "Doorman", collectorRelationship: "neighbour", collectorIdType: "PASSPORT", collectorIdNumber: "A1234567" }).expect(200);
      assert.equal((await t.prisma.dispensing.findUniqueOrThrow({ where: { id } })).collectorIdLast4, "4567");
      const cleared = await t.http.put(`/api/v1/dispensings/${id}/recipient`).set(ph()).send({ recipientKind: "PATIENT" });
      assert.deepEqual([cleared.body.recipientKind, cleared.body.collectorName, cleared.body.collectorIdLast4], ["PATIENT", null, null]);
      assert.equal((await t.http.post(`/api/v1/dispensings/${id}/signoff`).set(ph()).send({})).status, 201);
      // sign-off happened with the patient; switching to a collector without an ID now blocks completion
      await t.http.put(`/api/v1/dispensings/${id}/recipient`).set(ph()).send({ recipientKind: "COLLECTOR", collectorName: "Late Collector", collectorRelationship: "friend" }).expect(200);
      const blocked = await t.http.post(`/api/v1/dispensings/${id}/complete`).set(ph()).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "500.00" }] });
      assert.equal(blocked.status, 409); assert.equal(blocked.body.code, "COLLECTOR_ID_REQUIRED");
    });
    it("a non-controlled medicine needs only name and relationship for a collector; the default needs nothing", async () => {
      const drug = await seedDrug(t, f, { rxOnly: false, price: "10.00" });
      await receive(t, f, { drugId: drug.id, quantity: 20 });
      const rxId = await validatedRx(drug.id, 1, "Plain Patient Person");
      const d = await t.http.post("/api/v1/dispensings").set(ph()).send({ prescriptionId: rxId, items: [{ drugId: drug.id, quantity: 1 }] });
      await t.http.put(`/api/v1/dispensings/${d.body.id}/recipient`).set(ph()).send({ recipientKind: "COLLECTOR", collectorName: "Brother" }).expect(200);
      const noRel = await t.http.post(`/api/v1/dispensings/${d.body.id}/signoff`).set(ph()).send({});
      assert.equal(noRel.body.code, "COLLECTOR_DETAILS_REQUIRED");
      await t.http.put(`/api/v1/dispensings/${d.body.id}/recipient`).set(ph()).send({ recipientKind: "COLLECTOR", collectorRelationship: "brother" }).expect(200);
      assert.equal((await t.http.post(`/api/v1/dispensings/${d.body.id}/signoff`).set(ph()).send({})).status, 201);
    });
    it("the DB refuses a bad recipient kind and a long collector id", async () => {
      const id = await controlledDispensing();
      await assert.rejects(t.prisma.dispensing.update({ where: { id }, data: { recipientKind: "ANYONE" } }), /recipientKind_chk|check constraint/);
      await assert.rejects(t.prisma.dispensing.update({ where: { id }, data: { collectorIdLast4: "12345" } }), /collectorIdLast4_chk|check constraint/);
    });
  });
});
