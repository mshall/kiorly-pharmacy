import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { flagsOff } from "./wc-helpers";
import { FeedbackService } from "../src/modules/feedback/feedback.service";
import { signKiorlyRequest, verifySurveyToken } from "@kiorex/contracts";

describe("S08 feedback and S18 accountant export", () => {
  let t: TestApp, f: Fixture, other: Fixture, patientId: string, saleId: string, lineId: string;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t, { settings: { ownerPhone: "+201000000000", taxNumber: "TN-9", taxRates: [{ code: "STD", label: "Standard 14%", rate: "0.14" }] } }); other = await seedTenant(t);
    patientId = (await t.prisma.patientRef.create({ data: { orgId: f.orgId, displayName: "Feedback Customer", phone: "+201000000654", consentMarketing: true } })).id;
    const d = await seedDrug(t, f, { price: "114.00" });
    await receive(t, f, { drugId: d.id });
    await openShift(t, f);
    const s = await t.http.post("/api/v1/pos/sales").set(auth(f.users.cashier.token)).send({ branchId: f.branchId, idempotencyKey: key(), patientId, lines: [{ drugId: d.id, quantity: 2 }], payments: [{ method: "CASH", amount: "228.00" }] });
    saleId = s.body.sale.id; lineId = s.body.sale.lines[0].id;
    await t.prisma.sale.update({ where: { id: saleId }, data: { soldAt: new Date(Date.now() - 3 * 3_600_000) } });
  });
  after(async () => { t.flags.setSnapshot(null); delete process.env.KIOREX_SURVEY_BASE_URL; await t.close(); });
  const own = () => auth(f.users.owner.token);

  it("one invitation per sale with a signed Kiorex survey link; Kiorex posts the answer back signed (idempotent, one answer per survey); a low score opens one complaint; the old public page is gone", async () => {
    const svc = t.app.get(FeedbackService);
    delete process.env.KIOREX_SURVEY_BASE_URL;
    assert.equal((await svc.inviteRecent(f.orgId)).skipped, "KIOREX_SURVEY_BASE_URL_NOT_SET", "no Kiorex page base: nothing is sent");
    process.env.KIOREX_SURVEY_BASE_URL = "https://kiorex.example/survey/";
    await t.prisma.branchMarketplaceSetting.create({ data: { orgId: f.orgId, branchId: f.branchId, optedIn: true } });
    const [a, b] = await Promise.all([svc.inviteRecent(f.orgId), svc.inviteRecent(f.orgId)]);
    assert.equal((a.sent ?? 0) + (b.sent ?? 0), 1);
    const inv = await t.prisma.feedbackInvitation.findFirstOrThrow({ where: { orgId: f.orgId, saleId } });
    const v = verifySurveyToken(inv.token, [f.client.webhookSecret]);
    assert.ok(v.ok, JSON.stringify(v));
    assert.deepEqual(v.ok && [v.claims.product, v.claims.clientKey, v.claims.orgRef, v.claims.surveyRef], ["PHARMACY", f.client.key, f.orgId, inv.id]);
    const pr = v.ok ? (v.claims as { providerRef?: string }).providerRef : undefined;
    assert.ok(pr === undefined || pr === f.branchId, "providerRef, when it fits the token, is the listed branch");
    const msg = await t.prisma.notification.findFirstOrThrow({ where: { orgId: f.orgId, template: "feedback.invite" } });
    assert.ok(msg.body.includes(`https://kiorex.example/survey/${inv.token}`), msg.body);
    // the Kiorex answer, signed like the marketplace API with this organisation's client
    const post = (surveyRef: string, body: object, orgRef = f.orgId, client = f.client) => {
      const raw = JSON.stringify(body); const path = `/vertical/v1/surveys/${surveyRef}/responses`;
      const sgn = signKiorlyRequest({ clientKey: client.key, clientSecret: client.secret, method: "POST", path, body: raw });
      return t.http.post(path).set({ ...sgn.headers, "x-kiorly-org-ref": orgRef, "content-type": "application/json" }).send(raw);
    };
    const rid = `kx-resp-${Date.now()}`;
    const answer = { responseId: rid, nps: 3, comment: "long wait", answeredAt: new Date().toISOString(), stars: { service: 2 } };
    assert.equal((await t.http.post(`/vertical/v1/surveys/${inv.id}/responses`).send(answer)).status, 401, "unsigned is refused");
    assert.equal((await post(inv.id, answer, other.orgId)).status, 404, "another organisation reference is refused");
    assert.equal((await post(inv.id, answer, other.orgId, other.client)).status, 404, "another organisation's client cannot answer this survey");
    assert.equal((await post(inv.id, { ...answer, nps: 11 })).status, 400);
    const r1 = await post(inv.id, answer);
    assert.deepEqual([r1.status, r1.body.replayed], [200, false], JSON.stringify(r1.body));
    assert.equal((await post(inv.id, answer)).body.replayed, true, "the same responseId replays");
    const r3 = await post(inv.id, { ...answer, responseId: `${rid}-b` });
    assert.deepEqual([r3.status, r3.body.code], [409, "ALREADY_ANSWERED"]);
    const resp = await t.prisma.feedbackResponse.findFirstOrThrow({ where: { invitationId: inv.id } });
    assert.deepEqual(resp.answers, { nps: 3, comment: "long wait", kiorex: { stars: { service: 2 } } }, "extra fields from Kiorex are kept");
    assert.equal((await t.http.get(`/api/v1/public/feedback/${inv.token}`)).status, 410);
    const tickets = (await t.http.get("/api/v1/feedback/complaints").set(own())).body;
    assert.equal(tickets.length, 1); assert.equal(tickets[0].source, "LOW_SCORE");
    const sum = await t.http.get("/api/v1/feedback/summary").set(own());
    assert.deepEqual([sum.body.responses, sum.body.nps.nps], [1, -100]);
    flagsOff(t, "pharmacy.feedback");
    try { assert.equal((await post(inv.id, answer)).status, 403); } finally { t.flags.setSnapshot(null); }
  });

  it("public Kiorex rating (ProviderRatingUpdated): signed, idempotent on eventId, older updates ignored, a new 1-2 star review raises one alert, numbers only", async () => {
    const post = (body: object, orgRef = f.orgId, client = f.client) => {
      const raw = JSON.stringify(body); const path = "/vertical/v1/ratings";
      const sgn = signKiorlyRequest({ clientKey: client.key, clientSecret: client.secret, method: "POST", path, body: raw });
      return t.http.post(path).set({ ...sgn.headers, "x-kiorly-org-ref": orgRef, "content-type": "application/json" }).send(raw);
    };
    const base = { ratingId: `PHARMACY:${f.branchId}`, providerType: "PHARMACY", providerRef: f.branchId, orgRef: f.orgId, average: 4.25, count: 4, distribution: { "1": 0, "2": 1, "3": 0, "4": 0, "5": 3 }, dimensions: { advice: 4.5, speed: 4 } };
    const e1 = { eventId: `ev-rating-${Date.now()}`, ...base, updatedAt: "2027-05-10T10:00:00.000Z", lowScoreReviewRef: "rv-0001" };
    assert.equal((await t.http.post("/vertical/v1/ratings").send(e1)).status, 401);
    assert.equal((await post(e1, other.orgId, other.client)).status, 200, "another organisation's client records only its own");
    assert.equal(await t.prisma.providerRating.count({ where: { orgId: f.orgId } }), 0);
    assert.equal((await post(e1, other.orgId)).status, 404);
    assert.equal((await post({ ...e1, providerType: "LAB" })).status, 400);
    const r1 = await post(e1);
    assert.deepEqual([r1.status, r1.body.replayed], [200, false], JSON.stringify(r1.body));
    assert.equal((await post(e1)).body.replayed, true);
    const old = await post({ ...e1, eventId: `${e1.eventId}-old`, average: 1, updatedAt: "2027-05-09T10:00:00.000Z", lowScoreReviewRef: undefined });
    assert.equal(old.body.stale, true);
    const read = (await t.http.get("/api/v1/feedback/public-ratings").set(own())).body;
    assert.deepEqual([read.length, read[0].average, read[0].count, read[0].branch], [1, 4.25, 4, "Main"]);
    assert.equal(await t.prisma.alert.count({ where: { orgId: f.orgId, kind: "PUBLIC_LOW_RATING" } }), 1);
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
