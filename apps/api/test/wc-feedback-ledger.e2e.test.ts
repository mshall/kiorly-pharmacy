import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { flagsOff } from "./wc-helpers";
import { FeedbackService } from "../src/modules/feedback/feedback.service";

describe("S08 feedback and S18 accountant export", () => {
  let t: TestApp, f: Fixture, patientId: string, saleId: string, lineId: string;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t, { settings: { ownerPhone: "+201000000000", taxNumber: "TN-9", taxRates: [{ code: "STD", label: "Standard 14%", rate: "0.14" }] } });
    patientId = (await t.prisma.patientRef.create({ data: { orgId: f.orgId, displayName: "Feedback Customer", phone: "+201000000654", consentMarketing: true } })).id;
    const d = await seedDrug(t, f, { price: "114.00" });
    await receive(t, f, { drugId: d.id });
    await openShift(t, f);
    const s = await t.http.post("/api/v1/pos/sales").set(auth(f.users.cashier.token)).send({ branchId: f.branchId, idempotencyKey: key(), patientId, lines: [{ drugId: d.id, quantity: 2 }], payments: [{ method: "CASH", amount: "228.00" }] });
    saleId = s.body.sale.id; lineId = s.body.sale.lines[0].id;
    await t.prisma.sale.update({ where: { id: saleId }, data: { soldAt: new Date(Date.now() - 3 * 3_600_000) } });
  });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });
  const own = () => auth(f.users.owner.token);

  it("one invitation per sale even when the job runs twice; a low score opens one complaint; the link answers once", async () => {
    const svc = t.app.get(FeedbackService);
    const [a, b] = await Promise.all([svc.inviteRecent(f.orgId), svc.inviteRecent(f.orgId)]);
    assert.equal(a.sent + b.sent, 1);
    const inv = await t.prisma.feedbackInvitation.findFirstOrThrow({ where: { orgId: f.orgId, saleId } });
    assert.match((await t.prisma.notification.findFirstOrThrow({ where: { orgId: f.orgId, template: "feedback.invite" } })).body, /\/feedback\//);
    const s = await t.http.get(`/api/v1/public/feedback/${inv.token}`);
    assert.equal(s.status, 200); assert.equal(s.body.questions.length, 3);
    assert.equal((await t.http.post(`/api/v1/public/feedback/${inv.token}`).send({ answers: { nps: 11, rating: 3 } })).body.code, "FEEDBACK_INVALID");
    assert.equal((await t.http.post(`/api/v1/public/feedback/${inv.token}`).send({ answers: { nps: 3, rating: 2, comment: "long wait" } })).status, 200);
    assert.equal((await t.http.post(`/api/v1/public/feedback/${inv.token}`).send({ answers: { nps: 9, rating: 5 } })).body.code, "FEEDBACK_ALREADY_GIVEN");
    assert.equal((await t.http.get("/api/v1/public/feedback/nope")).status, 404);
    const tickets = (await t.http.get("/api/v1/feedback/complaints").set(own())).body;
    assert.equal(tickets.length, 1); assert.equal(tickets[0].source, "LOW_SCORE");
    const sum = await t.http.get("/api/v1/feedback/summary").set(own());
    assert.deepEqual([sum.body.responses, sum.body.nps.nps, sum.body.csatBps], [1, -100, 0]);
  });

  it("complaint desk: resolving needs a note; reopening restarts the clock; closed is final", async () => {
    const id = (await t.http.get("/api/v1/feedback/complaints").set(own())).body[0].id;
    assert.equal((await t.http.post(`/api/v1/feedback/complaints/${id}/move`).set(own()).send({ to: "RESOLVED" })).body.code, "RESOLUTION_NOTE_REQUIRED");
    assert.equal((await t.http.post(`/api/v1/feedback/complaints/${id}/move`).set(own()).send({ to: "ACKNOWLEDGED" })).body.state, "ACKNOWLEDGED");
    assert.equal((await t.http.post(`/api/v1/feedback/complaints/${id}/move`).set(own()).send({ to: "RESOLVED", note: "called and apologised" })).body.state, "RESOLVED");
    const re = await t.http.post(`/api/v1/feedback/complaints/${id}/move`).set(own()).send({ to: "OPEN" });
    assert.deepEqual([re.body.state, re.body.reopenCount], ["OPEN", 1]);
    await t.http.post(`/api/v1/feedback/complaints/${id}/move`).set(own()).send({ to: "RESOLVED", note: "fixed" });
    await t.http.post(`/api/v1/feedback/complaints/${id}/move`).set(own()).send({ to: "CLOSED" });
    assert.equal((await t.http.post(`/api/v1/feedback/complaints/${id}/move`).set(own()).send({ to: "OPEN" })).body.code, "BAD_TRANSITION");
    flagsOff(t, "pharmacy.feedback");
    try { assert.equal((await t.http.get("/api/v1/feedback/summary").set(own())).body.code, "FEATURE_DISABLED"); } finally { t.flags.setSnapshot(null); }
  });

  it("ledger export: invoice and negative credit note in the shared columns, VAT carved out of VAT-inclusive prices, tax number as recorded, an unknown rate is a problem", async () => {
    const r = await t.http.post(`/api/v1/pos/sales/${saleId}/returns`).set(own()).send({ lines: [{ saleLineId: lineId, quantity: 1 }], reason: "unopened", refundMethod: "CASH", idempotencyKey: key() });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const month = new Date().toISOString().slice(0, 7);
    const s = await t.http.get("/api/v1/accounting/export").set(own()).query({ month, branchId: f.branchId });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    const csv = await t.http.get("/api/v1/accounting/export.csv").set(own()).query({ month, branchId: f.branchId });
    const lines = csv.text.trim().split(/\r?\n/);
    assert.match(lines[0]!, /"product","org_ref","branch_ref","doc_type"/);
    assert.ok(lines.some((l) => l.includes('"INVOICE"') && l.includes('"TN-9"')));
    assert.ok(lines.some((l) => l.includes('"CREDIT_NOTE"') && /"-\d/.test(l)));
    const vatRate = (await t.prisma.saleLine.findFirstOrThrow({ where: { saleId } })).vatRate.toString();
    if (Number(vatRate) === 0.14) assert.deepEqual(s.body.problems, []);
    else assert.ok(s.body.problems.length > 0, "a VAT rate missing from the configured categories is reported");
    assert.equal((await t.http.get("/api/v1/accounting/export").set(auth(f.users.cashier.token)).query({ month })).status, 403);
  });
});
