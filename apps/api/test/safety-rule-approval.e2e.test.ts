import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { auth, bootApp, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("E22 clinical-safety rule approval (maker-checker, versioned, off by default)", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); await openShift(t, f); });
  after(async () => { await t.close(); });
  const ph = () => auth(f.users.pharmacist.token);
  const owner = () => auth(f.users.owner.token);

  async function dose(ingredient: string) {
    const drug = await seedDrug(t, f, { rxOnly: true, activeIngredient: ingredient, strength: "50 mg", price: "10.00" });
    await receive(t, f, { drugId: drug.id, quantity: 200 });
    const cust = await t.http.post("/api/v1/customers").set(owner()).send({ displayName: `Pt ${randomUUID().slice(0, 5)}`, phone: `010${Math.floor(Math.random() * 1e8)}` });
    const rx = await t.http.post("/api/v1/prescriptions/manual").set(ph()).send({ patientId: cust.body.id, prescriberName: "Dr Z", prescriberLicenceNo: `L-${randomUUID().slice(0, 6)}`, lines: [{ drugId: drug.id, quantity: 10, directions: "1 tablet three times daily" }] });
    assert.equal(rx.status, 201, JSON.stringify(rx.body));
    await t.http.post(`/api/v1/prescriptions/${rx.body.id}/validate`).set(ph());
    const d = await t.http.post("/api/v1/dispensings").set(ph()).send({ prescriptionId: rx.body.id, items: [{ drugId: drug.id, quantity: 10 }] });
    assert.equal(d.status, 201, JSON.stringify(d.body));
    return d.body.safetyChecks.find((c: { kind: string }) => c.kind === "DOSE_RANGE").outcome as string;
  }

  it("policy is OFF by default and routes behave as before: a new tenant rule fires immediately, no versions are created", async () => {
    assert.equal((await t.http.get("/api/v1/clinical/kb/approval-policy").set(ph())).body.approvalRequired, false);
    const ing = `zz-${randomUUID().slice(0, 5)}`;
    const add = await t.http.post("/api/v1/clinical/kb").set(owner()).send({ kind: "DOSE_RANGE", ingredient: ing, maxDailyMg: "100", note: "tenant limit" });
    assert.equal(add.status, 201);
    assert.equal(await dose(ing), "BLOCK", "unchanged behaviour while off");
    assert.equal(await t.prisma.clinicalRuleVersion.count({ where: { orgId: f.orgId } }), 0);
    assert.equal((await t.http.post(`/api/v1/clinical/kb/${add.body.id}/versions`).set(owner()).send({ note: "changed note" })).status, 409, "proposing a version needs the policy on");
    assert.equal((await t.http.put("/api/v1/clinical/kb/approval-policy").set(owner()).send({ approvalRequired: true })).status, 200);
    assert.equal((await t.http.put("/api/v1/clinical/kb/approval-policy").set(owner()).send({ approvalRequired: false })).status, 200);
  });

  it("policy ON: a new rule is silent until a pharmacist who is not the author approves; then it fires; retire silences it", async () => {
    assert.equal((await t.http.put("/api/v1/clinical/kb/approval-policy").set(owner()).send({ approvalRequired: true })).status, 200);
    const ing = `zz-${randomUUID().slice(0, 5)}`;
    const add = await t.http.post("/api/v1/clinical/kb").set(owner()).send({ kind: "DOSE_RANGE", ingredient: ing, maxDailyMg: "100", note: "tenant limit" });
    assert.equal(add.status, 201);
    const v = (await t.http.get(`/api/v1/clinical/kb/versions?ruleId=${add.body.id}`).set(ph())).body[0];
    assert.equal(v.state, "DRAFT"); assert.equal(v.author, f.users.owner.id);
    assert.equal(await dose(ing), "PASS", "an unapproved rule does not fire");

    const own = await t.http.post(`/api/v1/clinical/kb/versions/${v.id}/approve`).set(owner());
    assert.equal(own.status, 403); assert.equal(own.body.code, "AUTHOR_CANNOT_APPROVE");
    for (const who of [f.users.cashier, f.users.manager, f.users.chainOps]) assert.equal((await t.http.post(`/api/v1/clinical/kb/versions/${v.id}/approve`).set(auth(who.token))).status, 403);
    await t.prisma.staffUser.update({ where: { id: f.users.pharmacist.id }, data: { pharmacistLicenceNo: null } });
    const noLicence = await t.http.post(`/api/v1/clinical/kb/versions/${v.id}/approve`).set(ph());
    assert.equal(noLicence.status, 403); assert.equal(noLicence.body.code, "APPROVER_NOT_CLINICAL");
    await t.prisma.staffUser.update({ where: { id: f.users.pharmacist.id }, data: { pharmacistLicenceNo: "PH-RESTORED" } });

    const ok = await t.http.post(`/api/v1/clinical/kb/versions/${v.id}/approve`).set(ph());
    assert.equal(ok.status, 201, JSON.stringify(ok.body)); assert.equal(ok.body.state, "APPROVED"); assert.equal(ok.body.approver, f.users.pharmacist.id);
    assert.equal((await t.http.post(`/api/v1/clinical/kb/versions/${v.id}/approve`).set(ph())).status, 409, "approving twice is refused");
    assert.equal(await dose(ing), "BLOCK", "an approved rule fires");

    // v2: raising the limit is a DRAFT; until approved the approved v1 keeps firing
    const v2 = (await t.http.post(`/api/v1/clinical/kb/${add.body.id}/versions`).set(owner()).send({ maxDailyMg: "1000" })).body;
    assert.equal(v2.version, 2); assert.equal(v2.state, "DRAFT");
    assert.equal(await dose(ing), "BLOCK", "v1 still in force while v2 is a draft");
    assert.equal((await t.http.post(`/api/v1/clinical/kb/versions/${v2.id}/approve`).set(ph())).status, 201);
    assert.equal(await dose(ing), "PASS", "v2 approved (limit 1000): 150 mg/day is fine, v1 is retired");
    assert.equal((await t.prisma.clinicalRuleVersion.findUniqueOrThrow({ where: { id: v.id } })).state, "RETIRED");
    assert.equal((await t.http.post(`/api/v1/clinical/kb/versions/${v2.id}/retire`).set(ph())).status, 201);
    assert.equal(await dose(ing), "PASS", "retired = silent");
    const audits = await t.prisma.auditLog.findMany({ where: { orgId: f.orgId, action: { startsWith: "clinical.rule_version" } } });
    assert.ok(audits.length >= 5, "drafts, approvals and retire are audited");
  });

  it("policy ON never touches built-in or global rules, and other tenants are unaffected", async () => {
    const other = await seedTenant(t); await openShift(t, other);
    const ing = `zz-${randomUUID().slice(0, 5)}`;
    await t.http.post("/api/v1/clinical/kb").set(auth(other.users.owner.token)).send({ kind: "DOSE_RANGE", ingredient: ing, maxDailyMg: "100", note: "other tenant rule" });
    assert.equal((await t.http.get("/api/v1/clinical/kb/approval-policy").set(auth(other.users.pharmacist.token))).body.approvalRequired, false);
    assert.equal((await t.http.get("/api/v1/clinical/kb/versions").set(auth(other.users.pharmacist.token))).body.length, 0, "versions are tenant-scoped");
    const kb = await t.http.get("/api/v1/clinical/kb?kind=DOSE_RANGE").set(ph());
    assert.ok(kb.body.counts.builtIn > 0, "built-in rules are still listed");
  });
});
