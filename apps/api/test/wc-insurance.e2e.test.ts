import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, isoDate, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { marketDayStart } from "../src/common/dates";
import { flagsOff, lockedFlagOn } from "./wc-helpers";

describe("S06/P07 insurance: payers, formulary and contracted prices, insured sales, TPA batches, adjudication, remittance and denials", () => {
  let t: TestApp, f: Fixture, other: Fixture;
  let payerId: string, planId: string, mockPayerId: string, mockPlanId: string, patientId: string, drug: { id: string }, preDrug: { id: string };
  before(async () => {
    t = await bootApp(); f = await seedTenant(t, { edition: "CHAIN" }); other = await seedTenant(t, { edition: "CHAIN" });
    await openShift(t, f);
    drug = await seedDrug(t, f, { price: "50.00" }); preDrug = await seedDrug(t, f, { price: "200.00" });
    await receive(t, f, { drugId: drug.id, quantity: 50 }); await receive(t, f, { drugId: preDrug.id, quantity: 10 });
    patientId = (await t.prisma.patientRef.create({ data: { orgId: f.orgId, displayName: "Insured Customer", phone: "+201000000555" } })).id;
  });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });
  const own = () => auth(f.users.owner.token);
  const cash = () => auth(f.users.cashier.token);

  it("registry: MANUAL and MOCK payers with plans; REAL is refused; codes are unique", async () => {
    const p = await t.http.post("/api/v1/insurance/payers").set(own()).send({ code: "AXA", name: "AXA Egypt", kind: "INSURER", mode: "MANUAL" });
    assert.equal(p.status, 201, JSON.stringify(p.body)); payerId = p.body.id;
    planId = (await t.http.post(`/api/v1/insurance/payers/${payerId}/plans`).set(own()).send({ code: "GOLD", name: "Gold", coverageBps: 8000, copay: "10.00", annualLimit: "5000.00" })).body.id;
    const m = await t.http.post("/api/v1/insurance/payers").set(own()).send({ code: "MOCKTPA", name: "Mock TPA", kind: "TPA", mode: "MOCK" });
    mockPayerId = m.body.id;
    mockPlanId = (await t.http.post(`/api/v1/insurance/payers/${mockPayerId}/plans`).set(own()).send({ code: "STD", name: "Standard", coverageBps: 10000 })).body.id;
    const real = await t.http.post("/api/v1/insurance/payers").set(own()).send({ code: "REAL1", name: "Real", mode: "REAL" });
    assert.equal(real.status, 422);
    assert.equal((await t.http.post("/api/v1/insurance/payers").set(own()).send({ code: "axa", name: "Again", mode: "MANUAL" })).body.code, "PAYER_EXISTS");
    // cashiers cannot change the registry
    assert.equal((await t.http.post("/api/v1/insurance/payers").set(cash()).send({ code: "X1", name: "X", mode: "MANUAL" })).status, 403);
  });

  it("formulary: a covered medicine needs a contracted price; a new row closes the previous one", async () => {
    assert.equal((await t.http.post(`/api/v1/insurance/payers/${payerId}/formulary`).set(own()).send({ drugId: drug.id, status: "COVERED" })).body.code, "CONTRACTED_PRICE_REQUIRED");
    assert.equal((await t.http.post(`/api/v1/insurance/payers/${payerId}/formulary`).set(own()).send({ drugId: drug.id, status: "COVERED", contractedPrice: "45.00", validFrom: isoDate(-30) })).status, 201);
    assert.equal((await t.http.post(`/api/v1/insurance/payers/${payerId}/formulary`).set(own()).send({ drugId: drug.id, status: "COVERED", contractedPrice: "40.00", validFrom: isoDate(-1) })).status, 201);
    await t.http.post(`/api/v1/insurance/payers/${payerId}/formulary`).set(own()).send({ drugId: preDrug.id, status: "PREAUTH", contractedPrice: "180.00", validFrom: isoDate(-1) });
    await t.http.post(`/api/v1/insurance/payers/${mockPayerId}/formulary`).set(own()).send({ drugId: drug.id, status: "COVERED", contractedPrice: "50.00", validFrom: isoDate(-1) });
    const rows = (await t.http.get(`/api/v1/insurance/payers/${payerId}/formulary`).set(own())).body as Array<{ drugId: string; contractedPrice: string; validTo: string | null }>;
    const mine = rows.filter((r) => r.drugId === drug.id);
    assert.deepEqual(mine.map((r) => [r.contractedPrice, r.validTo]), [["40.00", null], ["45.00", isoDate(-2)]]);
  });

  it("without a usable eligibility answer nothing is covered; a MANUAL answer must be given", async () => {
    const q = await t.http.post("/api/v1/insurance/quote").set(cash()).send({ patientId, payerId, planId, memberRef: "M-1001", lines: [{ drugId: drug.id, quantity: 2, unitPrice: "50.00" }] });
    assert.deepEqual([q.status, q.body.payerShare, q.body.eligibilityUsable], [200, "0.00", false]);
    const noAnswer = await t.http.post("/api/v1/insurance/eligibility").set(cash()).send({ patientId, payerId, planId, memberRef: "M-1001" });
    assert.deepEqual([noAnswer.status, noAnswer.body.code], [422, "INSURANCE_MANUAL_ANSWER_REQUIRED"], "a MANUAL check without the payer's answer is refused, never ELIGIBLE");
    const ok = await t.http.post("/api/v1/insurance/eligibility").set(cash()).send({ patientId, payerId, planId, memberRef: "M-1001", manual: { status: "ELIGIBLE" }, validUntil: isoDate(30) });
    assert.deepEqual([ok.status, ok.body.status, ok.body.usable], [201, "ELIGIBLE", true]);
  });

  let claimId: string;
  it("insured sale at the till: the customer pays the copay part, the insurer's share becomes a DRAFT claim; a wrong share is refused", async () => {
    const q = await t.http.post("/api/v1/insurance/quote").set(cash()).send({ patientId, payerId, planId, memberRef: "M-1001", lines: [{ drugId: drug.id, quantity: 2, unitPrice: "50.00" }] });
    // contracted 40.00 x 2 = 80.00 billable; (80 - 10 copay) x 80% = 56.00
    assert.deepEqual([q.body.total, q.body.payerShare, q.body.patientShare], ["100.00", "56.00", "44.00"]);
    const tender = { payerId, planId, memberRef: "M-1001" };
    const wrong = await t.http.post("/api/v1/pos/sales").set(cash()).send({ branchId: f.branchId, idempotencyKey: key(), patientId, lines: [{ drugId: drug.id, quantity: 2 }], payments: [{ method: "INSURANCE", amount: "60.00", insurance: tender }, { method: "CASH", amount: "40.00" }] });
    assert.deepEqual([wrong.status, wrong.body.code, wrong.body.details?.payerShare], [409, "INSURANCE_SHARE_MISMATCH", "56.00"]);
    assert.equal(await t.prisma.sale.count({ where: { orgId: f.orgId } }), 0, "nothing was sold");
    const noPatient = await t.http.post("/api/v1/pos/sales").set(cash()).send({ branchId: f.branchId, idempotencyKey: key(), lines: [{ drugId: drug.id, quantity: 2 }], payments: [{ method: "INSURANCE", amount: "56.00", insurance: tender }, { method: "CASH", amount: "44.00" }] });
    assert.equal(noPatient.body.code, "INSURANCE_PATIENT_REQUIRED");
    const s = await t.http.post("/api/v1/pos/sales").set(cash()).send({ branchId: f.branchId, idempotencyKey: key(), patientId, lines: [{ drugId: drug.id, quantity: 2 }], payments: [{ method: "INSURANCE", amount: "56.00", insurance: tender }, { method: "CASH", amount: "44.00" }] });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    const c = await t.prisma.insurerClaim.findFirstOrThrow({ where: { saleId: s.body.sale.id } });
    claimId = c.id;
    assert.deepEqual([c.status, c.amountClaimed.toFixed(2), c.patientCopay.toFixed(2), c.payerId, c.patientId], ["DRAFT", "56.00", "44.00", payerId, patientId]);
    assert.deepEqual(c.items, [{ drugId: drug.id, quantity: 2, amountMinor: 5600 }]);
    // the insurer part is not cash in the drawer and an insured sale cannot be returned before its claim is corrected
    const r = await t.http.post(`/api/v1/pos/sales/${s.body.sale.id}/returns`).set(own()).send({ lines: [{ saleLineId: s.body.sale.lines[0].id, quantity: 1 }], reason: "return", refundMethod: "CASH", idempotencyKey: key() });
    assert.deepEqual([r.status, r.body.code], [409, "INSURED_SALE_RETURN"]);
  });

  it("pre-authorisation: a PREAUTH medicine is covered only once the payer approved it", async () => {
    const lines = [{ drugId: preDrug.id, quantity: 1, unitPrice: "200.00" }];
    const before = await t.http.post("/api/v1/insurance/quote").set(cash()).send({ patientId, payerId, planId, memberRef: "M-1001", lines });
    assert.deepEqual([before.body.payerShare, before.body.lines[0].problems], ["0.00", ["PATIENT_PAYS_PRICE_DIFFERENCE", "PREAUTH_MISSING"]]);
    const pa = await t.http.post("/api/v1/insurance/preauths").set(own()).send({ patientId, payerId, planId, memberRef: "M-1001", items: [{ drugId: preDrug.id, quantity: 1, amount: "180.00" }] });
    assert.equal(pa.status, 201);
    const jump = await t.http.post(`/api/v1/insurance/preauths/${pa.body.id}/move`).set(own()).send({ to: "APPROVED" });
    assert.equal(jump.status, 422, "DRAFT cannot jump to APPROVED (engine state machine)");
    await t.http.post(`/api/v1/insurance/preauths/${pa.body.id}/move`).set(own()).send({ to: "SUBMITTED" });
    const ap = await t.http.post(`/api/v1/insurance/preauths/${pa.body.id}/move`).set(own()).send({ to: "APPROVED", payerReference: "PA-77", approved: ["180.00"], validUntil: isoDate(30) });
    assert.deepEqual([ap.status, ap.body.status], [200, "APPROVED"]);
    const after = await t.http.post("/api/v1/insurance/quote").set(cash()).send({ patientId, payerId, planId, memberRef: "M-1001", lines });
    assert.equal(after.body.payerShare, "136.00"); // (180 - 10) x 80%
  });

  it("TPA batch: draft claims of the period are submitted once under the reference (replay is a no-op); file is formula-safe CSV", async () => {
    const b = await t.http.post("/api/v1/insurance/batches").set(own()).send({ payerId, periodFrom: isoDate(-1), periodTo: isoDate(0), reference: "AXA-2027-06" });
    assert.equal(b.status, 201, JSON.stringify(b.body));
    assert.deepEqual([b.body.batch.claimCount, b.body.batch.total, b.body.replayed], [1, "56.00", false]);
    assert.equal((await t.http.post("/api/v1/insurance/batches").set(own()).send({ payerId, periodFrom: isoDate(-1), periodTo: isoDate(0), reference: "AXA-2027-06" })).body.replayed, true);
    assert.equal((await t.http.post("/api/v1/insurance/batches").set(own()).send({ payerId, periodFrom: isoDate(-1), periodTo: isoDate(0), reference: "AXA-2027-06B" })).body.code, "BATCH_EMPTY");
    assert.equal((await t.prisma.insurerClaim.findUniqueOrThrow({ where: { id: claimId } })).status, "SUBMITTED");
    const csv = await t.http.get(`/api/v1/insurance/batches/${b.body.batch.id}/file`).set(own());
    assert.equal(csv.status, 200);
    assert.match(csv.text, /AXA-2027-06,.*,M-1001,.*,2,56\.00/);
  });

  it("manual adjudication: part approved -> PARTIALLY_APPROVED; remittance through claim payments; denials report the partial denial", async () => {
    const a = await t.http.post(`/api/v1/insurance/claims/${claimId}/adjudicate`).set(own()).send({ approved: ["50.00"], note: "price cap" });
    assert.deepEqual([a.status, a.body.status, a.body.approvedAmount], [200, "PARTIALLY_APPROVED", "50.00"]);
    const pay = await t.http.post(`/api/v1/claims/${claimId}/payments`).set(own()).send({ amount: "50.00", reference: "RA-1" });
    assert.equal(pay.status, 201, JSON.stringify(pay.body));
    assert.equal((await t.prisma.insurerClaim.findUniqueOrThrow({ where: { id: claimId } })).status, "PAID");
    const d = (await t.http.get("/api/v1/insurance/denials").set(own()).query({ payerId })).body[0];
    assert.deepEqual([d.partial.count, d.partial.denied, d.outstanding], [1, "6.00", "0.00"]);
  });

  it("MOCK payer: batch adjudicated by the engine's fixture; a rejection needs a code and can be corrected once", async () => {
    await t.http.post("/api/v1/insurance/eligibility").set(cash()).send({ patientId, payerId: mockPayerId, planId: mockPlanId, memberRef: "MK-10" });
    const tender = { payerId: mockPayerId, planId: mockPlanId, memberRef: "MK-10" };
    const q = await t.http.post("/api/v1/insurance/quote").set(cash()).send({ patientId, ...tender, lines: [{ drugId: drug.id, quantity: 1, unitPrice: "50.00" }] });
    assert.equal(q.body.eligibility.status, "NOT_ELIGIBLE", "mock member ending 0 is not eligible");
    await t.http.post("/api/v1/insurance/eligibility").set(cash()).send({ patientId, payerId: mockPayerId, planId: mockPlanId, memberRef: "MK-11" });
    const s = await t.http.post("/api/v1/pos/sales").set(cash()).send({ branchId: f.branchId, idempotencyKey: key(), patientId, lines: [{ drugId: drug.id, quantity: 1 }], payments: [{ method: "INSURANCE", amount: "50.00", insurance: { ...tender, memberRef: "MK-11" } }] });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    const b = (await t.http.post("/api/v1/insurance/batches").set(own()).send({ payerId: mockPayerId, periodFrom: isoDate(0), periodTo: isoDate(0), reference: "MOCK-1" })).body.batch;
    assert.equal((await t.http.post(`/api/v1/insurance/batches/${b.id}/mock-adjudicate`).set(own())).body.adjudicated, 1);
    const c = await t.prisma.insurerClaim.findFirstOrThrow({ where: { batchId: b.id } });
    assert.equal(c.status, "APPROVED");
    assert.equal((await t.http.post(`/api/v1/insurance/batches/${b.id}/mock-adjudicate`).set(own())).body.adjudicated, 0, "only submitted claims are answered");
    // a MANUAL payer cannot be mock-adjudicated
    const manualBatch = (await t.http.get("/api/v1/insurance/batches").set(own()).query({ payerId })).body[0];
    assert.equal((await t.http.post(`/api/v1/insurance/batches/${manualBatch.id}/mock-adjudicate`).set(own())).body.code, "PAYER_NOT_MOCK");
  });

  it("rejection and resubmission: the original stays REJECTED, the correction is a new DRAFT; events only while pharmacy.vertical_events is ON", async () => {
    lockedFlagOn(t, "pharmacy.vertical_events");
    try {
      const s = await t.http.post("/api/v1/pos/sales").set(cash()).send({ branchId: f.branchId, idempotencyKey: key(), patientId, lines: [{ drugId: drug.id, quantity: 1 }], payments: [{ method: "INSURANCE", amount: "24.00", insurance: { payerId, planId, memberRef: "M-1001" } }, { method: "CASH", amount: "26.00" }] });
      assert.equal(s.status, 201, JSON.stringify(s.body)); // (40 - 10) x 80% = 24.00
      const c = await t.prisma.insurerClaim.findFirstOrThrow({ where: { saleId: s.body.sale.id } });
      await t.http.post("/api/v1/insurance/batches").set(own()).send({ payerId, periodFrom: isoDate(0), periodTo: isoDate(0), reference: "AXA-R" });
      assert.equal((await t.http.post(`/api/v1/insurance/claims/${c.id}/adjudicate`).set(own()).send({ approved: ["0"] })).body.code, "REJECTION_CODE_REQUIRED");
      const rej = await t.http.post(`/api/v1/insurance/claims/${c.id}/adjudicate`).set(own()).send({ approved: ["0"], rejectionCode: "MEMBER-EXPIRED" });
      const queues = (await t.http.get("/api/v1/insurance/queues").set(own())).body;
      assert.ok(queues.summary.find((s: { name: string }) => s.name === "denied").count >= 1);
      assert.equal(rej.body.status, "REJECTED");
      const appeal = () => t.http.post(`/api/v1/insurance/claims/${c.id}/appeals`).set(own()).send({ reason: "member was covered on the sale date" });
      const filed = await appeal();
      assert.equal(filed.status, 201, JSON.stringify(filed.body));
      assert.equal((await appeal()).body.code, "APPEAL_ALREADY_OPEN");
      const openAppeals = async () => (await t.http.get("/api/v1/insurance/queues").set(own())).body.summary.find((s: { name: string }) => s.name === "appealsOpen").count;
      assert.equal(await openAppeals(), 1);
      const decide = () => t.http.post(`/api/v1/insurance/appeals/${filed.body.id}/decide`).set(own()).send({ outcome: "UPHELD" });
      assert.equal((await decide()).status, 200);
      assert.equal((await decide()).body.code, "APPEAL_NOT_OPEN");
      assert.equal(await openAppeals(), 0);
      assert.equal((await t.prisma.insurerClaim.findUniqueOrThrow({ where: { id: c.id } })).status, "REJECTED");
      const open = (await t.http.get("/api/v1/insurance/denials").set(own()).query({ payerId })).body[0];
      assert.deepEqual(open.rejected.byCode["MEMBER-EXPIRED"], { count: 1, amount: "24.00" });
      const fix = await t.http.post(`/api/v1/insurance/claims/${c.id}/resubmit`).set(own()).send({ note: "member renewed" });
      assert.deepEqual([fix.status, fix.body.status, fix.body.resubmissionOf], [201, "DRAFT", c.id]);
      assert.equal((await t.http.post(`/api/v1/insurance/claims/${c.id}/resubmit`).set(own()).send({})).body.code, "ALREADY_RESUBMITTED");
      const evs = await t.prisma.outboxEvent.findMany({ where: { orgId: f.orgId, type: "InsuranceClaimStateChanged", aggregateId: c.id } });
      assert.deepEqual(evs.map((e) => (e.payload as { data: { status: string } }).data.status).sort(), ["REJECTED", "SUBMITTED"]);
      for (const e of evs) assert.ok(!JSON.stringify(e.payload).includes("M-1001"), "the member number never leaves the Pharmacy");
      const d = (await t.http.get("/api/v1/insurance/denials").set(own()).query({ payerId })).body[0];
      assert.equal(d.rejected.byCode["MEMBER-EXPIRED"], undefined, "a corrected rejection is no longer an open denial");
    } finally { t.flags.setSnapshot(null); }
  });

  it("a batch period is a market (Cairo) date: a claim made in the first minute after midnight belongs to that day", async () => {
    const s = await t.http.post("/api/v1/pos/sales").set(cash()).send({ branchId: f.branchId, idempotencyKey: key(), patientId, lines: [{ drugId: drug.id, quantity: 1 }], payments: [{ method: "INSURANCE", amount: "24.00", insurance: { payerId, planId, memberRef: "M-1001" } }, { method: "CASH", amount: "26.00" }] });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    const c = await t.prisma.insurerClaim.findFirstOrThrow({ where: { saleId: s.body.sale.id } });
    await t.prisma.insurerClaim.update({ where: { id: c.id }, data: { createdAt: new Date(marketDayStart(isoDate(-10)).getTime() + 60_000) } });
    const batch = (day: string, reference: string) => t.http.post("/api/v1/insurance/batches").set(own()).send({ payerId, periodFrom: day, periodTo: day, reference });
    assert.equal((await batch(isoDate(-11), "TZ-PREV")).body.code, "BATCH_EMPTY", "not part of the day before");
    const b = await batch(isoDate(-10), "TZ-DAY");
    assert.equal(b.status, 201, JSON.stringify(b.body));
    assert.equal(b.body.batch.claimCount, 1);
    const csv = await t.http.get(`/api/v1/insurance/batches/${b.body.batch.id}/file`).set(own());
    assert.ok(csv.text.includes(`,${isoDate(-10)},`), "the file shows the market date");
  });

  it("insured prescription: dispensing completion takes the INSURANCE tender and creates the claim for the Rx patient", async () => {
    const rxDrug = await seedDrug(t, f, { rxOnly: true, price: "100.00", activeIngredient: `amox-${Date.now()}` });
    await receive(t, f, { drugId: rxDrug.id, quantity: 5 });
    await t.http.post(`/api/v1/insurance/payers/${payerId}/formulary`).set(own()).send({ drugId: rxDrug.id, status: "COVERED", contractedPrice: "100.00" });
    const pharm = auth(f.users.pharmacist.token);
    const rx = await t.http.post("/api/v1/prescriptions/paper").set(pharm).send({ patient: { displayName: "Rx Insured" }, prescriberName: "Dr T", prescriberLicenceNo: "MD-9", lines: [{ drugId: rxDrug.id, quantity: 1, directions: "daily" }] });
    await t.http.post(`/api/v1/prescriptions/${rx.body.id}/validate`).set(pharm);
    const d = await t.http.post("/api/v1/dispensings").set(pharm).send({ prescriptionId: rx.body.id, items: [{ drugId: rxDrug.id, quantity: 1 }] });
    assert.equal(d.status, 201, JSON.stringify(d.body));
    await t.http.post(`/api/v1/dispensings/${d.body.id}/signoff`).set(pharm).send({});
    const rxPatient = d.body.patientId as string;
    await t.http.post("/api/v1/insurance/eligibility").set(pharm).send({ patientId: rxPatient, payerId, planId, memberRef: "M-2002", manual: { status: "ELIGIBLE" }, validUntil: isoDate(5) });
    const q = await t.http.post("/api/v1/insurance/quote").set(pharm).send({ patientId: rxPatient, payerId, planId, memberRef: "M-2002", lines: [{ drugId: rxDrug.id, quantity: 1, unitPrice: "100.00" }] });
    assert.equal(q.body.payerShare, "72.00"); // (100 - 10) x 80%
    const done = await t.http.post(`/api/v1/dispensings/${d.body.id}/complete`).set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), payments: [{ method: "INSURANCE", amount: "72.00", insurance: { payerId, planId, memberRef: "M-2002" } }, { method: "CASH", amount: "28.00" }] });
    assert.equal(done.status, 201, JSON.stringify(done.body));
    const c = await t.prisma.insurerClaim.findFirstOrThrow({ where: { saleId: done.body.sale.id } });
    assert.deepEqual([c.status, c.amountClaimed.toFixed(2), c.patientId], ["DRAFT", "72.00", rxPatient]);
  });

  it("isolation and flag: another organisation sees no payer or claim; flag OFF answers 403 and the cash path is untouched", async () => {
    const o = auth(other.users.owner.token);
    assert.deepEqual((await t.http.get("/api/v1/insurance/payers").set(o)).body, []);
    assert.equal((await t.http.post(`/api/v1/insurance/claims/${claimId}/adjudicate`).set(o).send({ approved: ["1.00"] })).status, 404);
    assert.equal((await t.http.post("/api/v1/insurance/quote").set(auth(other.users.cashier.token)).send({ patientId, payerId, planId, memberRef: "M-1001", lines: [{ drugId: drug.id, quantity: 1, unitPrice: "50.00" }] })).body.code, "INSURANCE_PAYER_UNKNOWN");
    flagsOff(t, "pharmacy.insurer_claims");
    try {
      const r = await t.http.get("/api/v1/insurance/payers").set(own());
      assert.deepEqual([r.status, r.body.code], [403, "FEATURE_DISABLED"]);
      const s = await t.http.post("/api/v1/pos/sales").set(cash()).send({ branchId: f.branchId, idempotencyKey: key(), lines: [{ drugId: drug.id, quantity: 1 }], payments: [{ method: "CASH", amount: "50.00" }] });
      assert.equal(s.status, 201);
    } finally { t.flags.setSnapshot(null); }
  });
});
