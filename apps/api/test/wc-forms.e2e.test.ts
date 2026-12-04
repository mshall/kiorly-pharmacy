import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";
import { flagsOff } from "./wc-helpers";

const L = (en: string, ar: string) => ({ en, ar });
const intake = { templateRef: "med-history", kind: "MEDICAL_HISTORY", title: L("Medicine history", "التاريخ الدوائي"), fields: [
  { id: "allergies", kind: "YES_NO", label: L("Any allergies?", "هل لديك حساسية؟"), required: true },
  { id: "allergy_list", kind: "TEXT", label: L("Which ones", "ما هي"), required: false },
  { id: "conditions", kind: "MULTI_CHOICE", label: L("Conditions", "الأمراض"), options: [{ value: "dm", en: "Diabetes", ar: "السكري" }, { value: "htn", en: "High blood pressure", ar: "الضغط" }] },
] };
const consent = { templateRef: "bp-check-consent", kind: "CONSENT", requiresSignature: true, title: L("Blood pressure check consent", "موافقة قياس الضغط"), fields: [{ id: "agree", kind: "YES_NO", label: L("I agree", "أوافق"), required: true }] };

describe("S03 digital forms on KVF forms (pharmacy.digital_forms)", () => {
  let t: TestApp, f: Fixture, other: Fixture, patientId: string;
  before(async () => { t = await bootApp(); f = await seedTenant(t); other = await seedTenant(t); patientId = (await t.prisma.patientRef.create({ data: { orgId: f.orgId, displayName: "Form Customer" } })).id; });
  after(async () => { t.flags.setSnapshot(null); delete process.env.KX_EMIT_VERTICAL_EVENTS; await t.close(); });
  const own = () => auth(f.users.owner.token);
  const desk = () => auth(f.users.cashier.token);

  it("a draft cannot be filled; publishing makes it fillable; answers are checked against the fields", async () => {
    const d = await t.http.post("/api/v1/forms/templates").set(own()).send(intake);
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal((await t.http.post("/api/v1/forms/submissions").set(desk()).send({ templateId: d.body.id, patientId, channel: "STAFF", answers: { allergies: false } })).body.code, "TEMPLATE_NOT_PUBLISHED");
    assert.equal((await t.http.post(`/api/v1/forms/templates/${d.body.id}/publish`).set(desk()).send({})).status, 403, "only settings.write publishes");
    assert.equal((await t.http.post(`/api/v1/forms/templates/${d.body.id}/publish`).set(own()).send({})).body.status, "PUBLISHED");
    assert.equal((await t.http.post("/api/v1/forms/submissions").set(desk()).send({ templateId: d.body.id, patientId, channel: "KIOSK", answers: {} })).body.code, "ANSWER_REQUIRED");
    assert.equal((await t.http.post("/api/v1/forms/submissions").set(desk()).send({ templateId: d.body.id, patientId, channel: "KIOSK", answers: { allergies: true, conditions: ["xx"] } })).body.code, "FORM_INVALID");
    const s1 = await t.http.post("/api/v1/forms/submissions").set(desk()).send({ templateId: d.body.id, patientId, channel: "KIOSK", answers: { allergies: false, conditions: ["dm"] } });
    assert.equal(s1.status, 201, JSON.stringify(s1.body));
    const s2 = await t.http.post("/api/v1/forms/submissions").set(desk()).send({ templateId: d.body.id, patientId, channel: "STAFF", answers: { allergies: true, allergy_list: "penicillin", conditions: ["dm", "htn"] } });
    assert.equal(s2.body.supersedes, s1.body.id);
    assert.deepEqual(s2.body.changed.map((c: { field: string }) => c.field), ["allergies", "allergy_list", "conditions"]);
    const list = await t.http.get("/api/v1/forms/submissions").set(desk()).query({ patientId, unreviewed: "true" });
    assert.equal(list.body.length, 2);
    assert.equal((await t.http.post(`/api/v1/forms/submissions/${s2.body.id}/review`).set(desk())).status, 200);
    assert.equal((await t.http.get("/api/v1/forms/submissions").set(desk()).query({ patientId, unreviewed: "true" })).body.length, 1);
  });

  it("a signed consent is published only with the legal-review reference (human gate); the signature is a digest bound to the wording", async () => {
    const d = await t.http.post("/api/v1/forms/templates").set(own()).send(consent);
    assert.equal((await t.http.post(`/api/v1/forms/templates/${d.body.id}/publish`).set(own()).send({})).body.code, "LEGAL_REVIEW_REQUIRED");
    assert.equal((await t.http.post(`/api/v1/forms/templates/${d.body.id}/publish`).set(own()).send({ legalReviewRef: "COUNSEL-2027-14" })).body.legalReviewRef, "COUNSEL-2027-14");
    assert.equal((await t.http.post("/api/v1/forms/submissions").set(desk()).send({ templateId: d.body.id, patientId, channel: "KIOSK", answers: { agree: true } })).body.code, "SIGNATURE_REQUIRED");
    assert.equal((await t.http.post("/api/v1/forms/submissions").set(desk()).send({ templateId: d.body.id, patientId, channel: "KIOSK", patientIsMinor: true, answers: { agree: true }, signature: { by: "PATIENT", signerName: "Kid", data: "data:image/png;base64,AAAA" } })).body.code, "GUARDIAN_REQUIRED");
    process.env.KX_EMIT_VERTICAL_EVENTS = "true";
    try {
      const s = await t.http.post("/api/v1/forms/submissions").set(desk()).send({ templateId: d.body.id, patientId, channel: "KIOSK", answers: { agree: true }, signature: { by: "PATIENT", signerName: "Form Customer", data: "data:image/png;base64,AAAA" } });
      assert.equal(s.status, 201, JSON.stringify(s.body));
      assert.match(s.body.signature.sha256, /^[0-9a-f]{64}$/);
      assert.ok(!JSON.stringify(s.body.signature).includes("base64"), "the drawing is never stored");
      const ev = await t.prisma.outboxEvent.findFirstOrThrow({ where: { orgId: f.orgId, type: "FormSubmitted", aggregateId: s.body.id } });
      assert.ok(!JSON.stringify(ev.payload).includes("agree"), "answers never leave in the event");
    } finally { delete process.env.KX_EMIT_VERTICAL_EVENTS; }
  });

  it("a new version is a draft; publishing it retires the earlier version; only one draft at a time", async () => {
    const v1 = (await t.http.get("/api/v1/forms/templates").set(own()).query({ status: "PUBLISHED" })).body.find((x: { templateRef: string }) => x.templateRef === "med-history");
    const v2 = await t.http.post(`/api/v1/forms/templates/${v1.id}/versions`).set(own()).send({ title: L("Medicine history (2)", "التاريخ الدوائي (2)") });
    assert.deepEqual([v2.status, v2.body.version, v2.body.status], [201, 2, "DRAFT"]);
    assert.equal((await t.http.post(`/api/v1/forms/templates/${v1.id}/versions`).set(own()).send({})).body.code, "FORM_DRAFT_EXISTS");
    await t.http.post(`/api/v1/forms/templates/${v2.body.id}/publish`).set(own()).send({});
    const all = (await t.http.get("/api/v1/forms/templates").set(own())).body.filter((x: { templateRef: string }) => x.templateRef === "med-history");
    assert.deepEqual(all.map((x: { version: number; status: string }) => [x.version, x.status]), [[2, "PUBLISHED"], [1, "RETIRED"]]);
  });

  it("another organisation sees nothing; flag OFF answers 403 and keeps submissions", async () => {
    const o = auth(other.users.owner.token);
    assert.deepEqual((await t.http.get("/api/v1/forms/templates").set(o)).body, []);
    assert.deepEqual((await t.http.get("/api/v1/forms/submissions").set(o).query({ patientId })).body, []);
    flagsOff(t, "pharmacy.digital_forms");
    try { assert.equal((await t.http.get("/api/v1/forms/templates").set(own())).body.code, "FEATURE_DISABLED"); } finally { t.flags.setSnapshot(null); }
    assert.ok(await t.prisma.formSubmission.count({ where: { orgId: f.orgId } }) >= 3);
  });
});
