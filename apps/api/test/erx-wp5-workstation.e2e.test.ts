// WP5 through the real API: entitlement gate in dispensing (flag ERX_ENTITLEMENT_LEDGER), substitution policy, delivery gate and OTP, role refusal, and the workstation.
// Scenarios 6 to 10, 23, 28, 29, 34 and the "cannot verify = block" rule. Every flag is set only inside this file's process.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signWebhook } from "@kiorly/contracts";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("WP5 e-Prescription pharmacy workstation, entitlement, substitution, delivery", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  before(async () => {
    delete process.env.ERX_TRUST_ENFORCE; delete process.env.ERX_LEDGER_URL;
    t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); await openShift(t, f); await openShift(t, g);
  });
  after(async () => { for (const k of ["ERX_ENTITLEMENT_LEDGER", "ERX_SUBSTITUTION_POLICY", "ERX_DELIVERY_POLICY", "ERX_COUNTRY_POLICY", "ERX_LEDGER_URL", "ERX_LEDGER_SECRET", "ERX_LEDGER_CLIENT_KEY"]) delete process.env[k]; await t.close(); });
  const pharm = (fx = f) => auth(fx.users.pharmacist.token);

  const post = (body: { eventId: string; type: string }, fx: Fixture) => {
    const raw = JSON.stringify(body);
    const signed = signWebhook({ secret: fx.client.webhookSecret, body: raw, eventType: body.type, eventId: body.eventId, clientKey: fx.client.key });
    return t.http.post("/api/v1/webhooks/kiorex").set({ ...signed.headers, "x-kiorly-branch-id": fx.branchId }).send(raw);
  };
  const envelope = (type: string, id: string, data: Record<string, unknown>) => ({ eventId: `ev_${randomUUID()}`, type, aggregateType: "Prescription", aggregateId: id, target: "KIOREX", occurredAt: new Date().toISOString(), data: { ...data, aggregateType: "Prescription", aggregateId: id } });
  const issued = (rxRef: string, ing: string, quantity: number, o: Record<string, unknown> = {}) => envelope("PrescriptionIssued", rxRef, { prescriptionId: rxRef, encounterId: rxRef, clinicId: "clinic_1", patientRef: `pat_${rxRef}`, prescriberId: "clin_1", consentToken: "ct_01JF3ZC111", issuedAt: new Date().toISOString(), prescriber: { id: "clin_1", name: "Dr Wp5", licenceNo: "EG-MD-5", licenceVerified: true }, items: [{ activeIngredient: ing, strength: "400 mg", quantity, quantitySource: "PRESCRIBER" }], ...o });
  const ref = () => `enc_${randomUUID().slice(0, 8)}`;

  async function stocked(fx: Fixture, ing: string, qty = 100) {
    const d = await seedDrug(t, fx, { rxOnly: true, price: "10.00", activeIngredient: ing, strength: "400 mg" });
    await receive(t, fx, { drugId: d.id, quantity: qty });
    return d;
  }
  async function rxAt(fx: Fixture, rxRef: string, ing: string, quantity: number, issuedAt = new Date().toISOString()) {
    const res = await post(issued(rxRef, ing, quantity, { issuedAt }), fx); assert.equal(res.status, 200, JSON.stringify(res.body));
    const v = await t.http.post(`/api/v1/prescriptions/${res.body.prescriptionId}/validate`).set(pharm(fx)); assert.equal(v.body.validated, true, JSON.stringify(v.body));
    return res.body.prescriptionId as string;
  }
  const draft = (fx: Fixture, rxId: string, drugId: string, quantity: number) => t.http.post("/api/v1/dispensings").set(pharm(fx)).send({ branchId: fx.branchId, prescriptionId: rxId, items: [{ drugId, quantity }] });
  const ledgerState = async (rxRef: string) => { const e = await t.prisma.dispensingEntitlement.findUniqueOrThrow({ where: { ref: rxRef }, include: { lines: true } }); return e.lines.map((l) => ({ authorised: l.authorisedQty, dispensed: l.dispensedQty, reserved: l.reservedQty })); };

  it("OFF by default: no ledger rows and the existing dispensing path is unchanged", async () => {
    const ing = `ing-${randomUUID().slice(0, 6)}`; const d = await stocked(f, ing); const r = ref();
    const rxId = await rxAt(f, r, ing, 4);
    const x = await draft(f, rxId, d.id, 4); assert.equal(x.status, 201, JSON.stringify(x.body));
    assert.equal((await t.prisma.dispensing.findUniqueOrThrow({ where: { id: x.body.id } })).entitlementReservationId, null);
    assert.equal(await t.prisma.dispensingEntitlement.count({ where: { ref: r } }), 0);
  });

  describe("entitlement gate ON", () => {
    before(() => { process.env.ERX_ENTITLEMENT_LEDGER = "on"; });
    after(() => { delete process.env.ERX_ENTITLEMENT_LEDGER; delete process.env.ERX_LEDGER_URL; delete process.env.ERX_LEDGER_SECRET; delete process.env.ERX_LEDGER_CLIENT_KEY; });

    it("scenarios 6 and 7: reserve at draft, commit at completion, payment only after the commit", async () => {
      const ing = `ing-${randomUUID().slice(0, 6)}`; const d = await stocked(f, ing); const r = ref();
      const rxId = await rxAt(f, r, ing, 6);
      const x = await draft(f, rxId, d.id, 6); assert.equal(x.status, 201, JSON.stringify(x.body));
      assert.deepEqual(await ledgerState(r), [{ authorised: 6, dispensed: 0, reserved: 6 }]);
      assert.ok((await t.prisma.dispensing.findUniqueOrThrow({ where: { id: x.body.id } })).entitlementReservationId);
      await t.http.post(`/api/v1/dispensings/${x.body.id}/signoff`).set(pharm()).send({});
      const c = await t.http.post(`/api/v1/dispensings/${x.body.id}/complete`).set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "1000.00" }] });
      assert.equal(c.status, 201, JSON.stringify(c.body));
      assert.deepEqual(await ledgerState(r), [{ authorised: 6, dispensed: 6, reserved: 0 }]);
    });

    it("scenario 10: two pharmacies draft the whole prescription at once: exactly one gets it, the other is refused and nothing is stored", async () => {
      const ing = `ing-${randomUUID().slice(0, 6)}`; const df = await stocked(f, ing); const dg = await stocked(g, ing); const r = ref();
      const at = new Date().toISOString(); const rf = await rxAt(f, r, ing, 10, at); const rg = await rxAt(g, r, ing, 10, at);
      const [a, b] = await Promise.all([draft(f, rf, df.id, 10), draft(g, rg, dg.id, 10)]);
      assert.deepEqual([a.status, b.status].sort(), [201, 409], `${a.status}:${a.body.code} ${b.status}:${b.body.code}`);
      const loser = a.status === 409 ? a : b; assert.equal(loser.body.code, "ENTITLEMENT_EXCEEDS_REMAINING");
      assert.deepEqual(await ledgerState(r), [{ authorised: 10, dispensed: 0, reserved: 10 }]);
      assert.equal(await t.prisma.dispensing.count({ where: { prescriptionId: { in: [rf, rg] } } }), 1);
    });

    it("scenarios 8 and 9: a partial fill here, the rest at another pharmacy", async () => {
      const ing = `ing-${randomUUID().slice(0, 6)}`; const df = await stocked(f, ing); const dg = await stocked(g, ing); const r = ref();
      const at = new Date().toISOString(); const rf = await rxAt(f, r, ing, 10, at); const rg = await rxAt(g, r, ing, 10, at);
      const a = await draft(f, rf, df.id, 4); assert.equal(a.status, 201, JSON.stringify(a.body));
      await t.http.post(`/api/v1/dispensings/${a.body.id}/signoff`).set(pharm()).send({});
      assert.equal((await t.http.post(`/api/v1/dispensings/${a.body.id}/complete`).set(pharm()).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "1000.00" }] })).status, 201);
      const tooMuch = await draft(g, rg, dg.id, 7); assert.equal(tooMuch.status, 409); assert.equal(tooMuch.body.code, "ENTITLEMENT_EXCEEDS_REMAINING");
      const rest = await draft(g, rg, dg.id, 6); assert.equal(rest.status, 201, JSON.stringify(rest.body));
      assert.deepEqual(await ledgerState(r), [{ authorised: 10, dispensed: 4, reserved: 6 }]);
    });

    it("cancelling a draft puts the quantity back at once", async () => {
      const ing = `ing-${randomUUID().slice(0, 6)}`; const d = await stocked(f, ing); const r = ref();
      const rxId = await rxAt(f, r, ing, 5);
      const x = await draft(f, rxId, d.id, 5); assert.equal(x.status, 201);
      assert.equal((await t.http.post(`/api/v1/dispensings/${x.body.id}/cancel`).set(pharm()).send({ reason: "patient left" })).status, 201);
      assert.deepEqual(await ledgerState(r), [{ authorised: 5, dispensed: 0, reserved: 0 }]);
    });

    it("scenario 28: the reservation ran out before payment: nothing is charged, nothing is dispensed, stock and sale untouched", async () => {
      const ing = `ing-${randomUUID().slice(0, 6)}`; const d = await stocked(f, ing); const r = ref();
      const rxId = await rxAt(f, r, ing, 3);
      const x = await draft(f, rxId, d.id, 3); assert.equal(x.status, 201);
      await t.http.post(`/api/v1/dispensings/${x.body.id}/signoff`).set(pharm()).send({});
      await t.prisma.entitlementReservation.updateMany({ where: { entitlement: { ref: r } }, data: { expiresAt: new Date(Date.now() - 1000) } });
      const sales = await t.prisma.sale.count({ where: { orgId: f.orgId } });
      const c = await t.http.post(`/api/v1/dispensings/${x.body.id}/complete`).set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "1000.00" }] });
      assert.equal(c.status, 409, JSON.stringify(c.body)); assert.equal(c.body.code, "ENTITLEMENT_RESERVATION_EXPIRED");
      assert.equal(await t.prisma.sale.count({ where: { orgId: f.orgId } }), sales);
      assert.equal((await t.prisma.dispensing.findUniqueOrThrow({ where: { id: x.body.id } })).status, "SIGNED_OFF");
      assert.deepEqual(await ledgerState(r), [{ authorised: 3, dispensed: 0, reserved: 0 }]);
    });

    it("a cancelled prescription (issuer revoked) cannot be dispensed even with a signed-off draft", async () => {
      const ing = `ing-${randomUUID().slice(0, 6)}`; const d = await stocked(f, ing); const r = ref();
      const rxId = await rxAt(f, r, ing, 3);
      const x = await draft(f, rxId, d.id, 3); assert.equal(x.status, 201);
      await t.http.post(`/api/v1/dispensings/${x.body.id}/signoff`).set(pharm()).send({});
      const { PrismaEntitlementLedger } = await import("../src/modules/dispensing/entitlement/prisma-entitlement-ledger");
      assert.equal((await new PrismaEntitlementLedger(t.prisma).setStatus(r, "REVOKED", key())).outcome, "UPDATED");
      const c = await t.http.post(`/api/v1/dispensings/${x.body.id}/complete`).set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "1000.00" }] });
      assert.equal(c.status, 409); assert.equal(c.body.code, "ENTITLEMENT_REVOKED");
    });

    it("cannot verify = blocked: an unreachable ledger stops digital dispensing and stores nothing", async () => {
      process.env.ERX_LEDGER_URL = "http://127.0.0.1:9"; process.env.ERX_LEDGER_SECRET = "s"; process.env.ERX_LEDGER_CLIENT_KEY = "k";
      try {
        const ing = `ing-${randomUUID().slice(0, 6)}`; const d = await stocked(f, ing); const r = ref();
        const rxId = await rxAt(f, r, ing, 2);
        const x = await draft(f, rxId, d.id, 2);
        assert.equal(x.status, 503, JSON.stringify(x.body)); assert.equal(x.body.code, "ENTITLEMENT_UNAVAILABLE");
        assert.equal(await t.prisma.dispensing.count({ where: { prescriptionId: rxId } }), 0);
      } finally { delete process.env.ERX_LEDGER_URL; delete process.env.ERX_LEDGER_SECRET; delete process.env.ERX_LEDGER_CLIENT_KEY; }
    });

    it("a legacy prescription line without a ledger line number is refused, not guessed", async () => {
      const ing = `ing-${randomUUID().slice(0, 6)}`; const d = await stocked(f, ing); const r = ref();
      const rxId = await rxAt(f, r, ing, 2);
      await t.prisma.prescriptionLine.updateMany({ where: { prescriptionId: rxId }, data: { lineNo: null } });
      const x = await draft(f, rxId, d.id, 2); assert.equal(x.status, 409); assert.equal(x.body.code, "ENTITLEMENT_LEGACY_PRESCRIPTION");
    });
  });

  describe("only a licensed pharmacist approves dispensing (HTTP role matrix)", () => {
    it("cashier, branch manager and chain ops are refused sign-off and overrides; a pharmacist without a licence number is refused", async () => {
      const ing = `ing-${randomUUID().slice(0, 6)}`; const d = await stocked(f, ing); const r = ref();
      const rxId = await rxAt(f, r, ing, 2);
      const x = await draft(f, rxId, d.id, 2); assert.equal(x.status, 201);
      for (const who of [f.users.cashier, f.users.manager, f.users.chainOps]) {
        const s = await t.http.post(`/api/v1/dispensings/${x.body.id}/signoff`).set(auth(who.token)).send({});
        assert.ok([401, 403].includes(s.status), `${who.email} -> ${s.status}`);
      }
      await t.prisma.staffUser.update({ where: { id: f.users.pharmacist.id }, data: { pharmacistLicenceNo: null } });
      try {
        const s = await t.http.post(`/api/v1/dispensings/${x.body.id}/signoff`).set(auth(f.users.pharmacist.token)).send({});
        assert.ok([401, 403].includes(s.status) && s.body.code !== undefined || s.status === 403, `${s.status} ${JSON.stringify(s.body)}`);
      } finally { await t.prisma.staffUser.update({ where: { id: f.users.pharmacist.id }, data: { pharmacistLicenceNo: `PH-RESTORED` } }); }
      assert.equal((await t.prisma.dispensing.findUniqueOrThrow({ where: { id: x.body.id } })).status, "RESERVED");
    });
  });

  describe("workstation", () => {
    it("the panel has eight verdicts, is never GREEN, names the network limit, and the lookup takes a QR link", async () => {
      const ing = `ing-${randomUUID().slice(0, 6)}`; await stocked(f, ing); const r = ref();
      const rxId = await rxAt(f, r, ing, 3);
      const ws = await t.http.get(`/api/v1/erx-workstation/${rxId}`).set(pharm()); assert.equal(ws.status, 200, JSON.stringify(ws.body));
      assert.equal(Object.keys(ws.body.panel.verdicts).length, 8);
      assert.notEqual(ws.body.panel.overall, "GREEN");
      assert.equal(ws.body.panel.verdicts.certificateValidityAtSigning.verdict, "UNKNOWN");
      assert.equal(ws.body.panel.verdicts.dispensingEligibility.verdict, "UNKNOWN"); // ledger OFF: unknown, not pass
      assert.equal(ws.body.duplicateCheck.status, "UNAVAILABLE"); assert.match(ws.body.disclosure.en, /outside the network/); assert.ok(ws.body.disclosure.ar.length > 20);
      assert.equal(ws.body.prescriber.licenceNo, "EG-MD-5");
      assert.equal(ws.body.lines[0].remainingBasis, "THIS_PHARMACY_ONLY");
      const found = await t.http.get(`/api/v1/erx-workstation/lookup`).query({ scan: `https://verify.kiorly.com/rx/${r}` }).set(pharm());
      assert.equal(found.status, 200, JSON.stringify(found.body)); assert.equal(found.body.prescriptionId, rxId);
      assert.equal((await t.http.get(`/api/v1/erx-workstation/lookup`).query({ scan: "no" }).set(pharm())).status, 422);
      assert.equal((await t.http.get(`/api/v1/erx-workstation/${rxId}`).set(pharm(g))).status, 404, "another organisation cannot open it");
      assert.equal((await t.http.get(`/api/v1/erx-workstation/lookup`).query({ scan: r }).set(pharm(g))).status, 404);
    });
    it("a cancelled prescription turns the panel RED", async () => {
      const ing = `ing-${randomUUID().slice(0, 6)}`; await stocked(f, ing); const r = ref();
      const rxId = await rxAt(f, r, ing, 3);
      await t.prisma.prescription.update({ where: { id: rxId }, data: { erxState: "CANCELLED" } });
      const ws = await t.http.get(`/api/v1/erx-workstation/${rxId}`).set(pharm());
      assert.equal(ws.body.panel.overall, "RED"); assert.equal(ws.body.panel.verdicts.lifecycleStatus.reason, "WITHDRAWN");
    });
    it("clarification request and resolution are recorded and audited; a cashier cannot ask", async () => {
      const ing = `ing-${randomUUID().slice(0, 6)}`; await stocked(f, ing); const rxId = await rxAt(f, ref(), ing, 3);
      assert.ok([401, 403].includes((await t.http.post(`/api/v1/erx-workstation/${rxId}/clarifications`).set(auth(f.users.cashier.token)).send({ reasonCode: "UNCLEAR_DOSE" })).status));
      const c = await t.http.post(`/api/v1/erx-workstation/${rxId}/clarifications`).set(pharm()).send({ reasonCode: "UNCLEAR_DOSE", note: "frequency missing" }); assert.equal(c.status, 201, JSON.stringify(c.body));
      assert.equal((await t.http.post(`/api/v1/erx-workstation/${rxId}/clarifications`).set(pharm()).send({ reasonCode: "MADE_UP" })).status, 400);
      const ws = await t.http.get(`/api/v1/erx-workstation/${rxId}`).set(pharm()); assert.equal(ws.body.clarifications[0].status, "OPEN");
      assert.equal((await t.http.post(`/api/v1/erx-workstation/clarifications/${c.body.id}/resolve`).set(pharm(g)).send({ outcome: "ANSWERED" })).status, 404);
      const r1 = await t.http.post(`/api/v1/erx-workstation/clarifications/${c.body.id}/resolve`).set(pharm()).send({ outcome: "ANSWERED", note: "doctor confirmed twice daily" }); assert.equal(r1.status, 200);
      assert.equal((await t.http.post(`/api/v1/erx-workstation/clarifications/${c.body.id}/resolve`).set(pharm()).send({ outcome: "ANSWERED" })).status, 409);
      assert.equal(await t.prisma.auditLog.count({ where: { orgId: f.orgId, action: { in: ["rx.clarification_requested", "rx.clarification_resolved"] }, entityId: rxId } }), 2);
    });
  });

  describe("substitution policy ON (scenario 23)", () => {
    before(() => { process.env.ERX_SUBSTITUTION_POLICY = "on"; process.env.ERX_COUNTRY_POLICY = JSON.stringify({ EG: { substitution: { allowed: true, requiresPrescriberConsent: false }, delivery: { allowed: false } } }); });
    after(() => { delete process.env.ERX_SUBSTITUTION_POLICY; delete process.env.ERX_COUNTRY_POLICY; });
    it("refused unless the signed line allows it; allowed and recorded separately when everything holds", async () => {
      const ing = `ing-${randomUUID().slice(0, 6)}`;
      const brand = await seedDrug(t, f, { brandName: "BrandX", activeIngredient: ing, strength: "400 mg", dosageForm: "capsule", rxOnly: true });
      const generic = await seedDrug(t, f, { brandName: "GenericY", activeIngredient: ing, strength: "400 mg", dosageForm: "capsule", rxOnly: true });
      await receive(t, f, { drugId: brand.id }); await receive(t, f, { drugId: generic.id });
      const mk = async () => { const r = await t.http.post("/api/v1/prescriptions/paper").set(pharm()).send({ patient: { displayName: "Pat Ient" }, prescriberName: "Dr T", prescriberLicenceNo: "MD-9", lines: [{ drugId: brand.id, quantity: 2, directions: "daily" }] }); await t.http.post(`/api/v1/prescriptions/${r.body.id}/validate`).set(pharm()); return r.body.id as string; };
      const attempt = (rx: string, sub: Record<string, unknown>) => t.http.post("/api/v1/dispensings").set(pharm()).send({ prescriptionId: rx, items: [{ drugId: generic.id, quantity: 1, substitution: { fromDrugId: brand.id, consent: true, ...sub } }] });
      const rx = await mk();
      assert.equal((await attempt(rx, { reason: "out of stock" })).body.code, "SUBSTITUTION_PERMISSION_UNKNOWN"); // a paper/v1 line does not say: refused
      await t.prisma.prescriptionLine.updateMany({ where: { prescriptionId: rx }, data: { substitutionPermission: "NOT_ALLOWED", medicationClass: "ORDINARY" } });
      assert.equal((await attempt(rx, { reason: "out of stock" })).body.code, "SUBSTITUTION_NOT_PERMITTED_BY_PRESCRIBER");
      await t.prisma.prescriptionLine.updateMany({ where: { prescriptionId: rx }, data: { substitutionPermission: "ALLOWED", medicationClass: "RESTRICTED" } });
      assert.equal((await attempt(rx, { reason: "out of stock" })).body.code, "SUBSTITUTION_EXCLUDED_CLASS");
      await t.prisma.prescriptionLine.updateMany({ where: { prescriptionId: rx }, data: { medicationClass: "ORDINARY" } });
      assert.equal((await attempt(rx, {})).body.code, "SUBSTITUTION_REASON_REQUIRED");
      const ok = await attempt(rx, { reason: "out of stock" }); assert.equal(ok.status, 201, JSON.stringify(ok.body));
      const dl = await t.prisma.dispensingLine.findFirstOrThrow({ where: { dispensingId: ok.body.id } });
      assert.equal(dl.drugId, generic.id); assert.equal(dl.substitutedFromDrugId, brand.id); assert.equal(dl.substitutionReason, "out of stock");
      assert.deepEqual(dl.substitutionAuthority, ["SIGNED_LINE_ALLOWED", "COUNTRY_POLICY_ALLOWED", "PHARMACIST_DECIDED", "PATIENT_CONSENTED"]);
      const line = await t.prisma.prescriptionLine.findFirstOrThrow({ where: { prescriptionId: rx } }); assert.equal(line.drugId, brand.id, "the prescribed product is untouched");
    });
    it("an unknown country policy refuses substitution", async () => {
      process.env.ERX_COUNTRY_POLICY = "{}";
      try {
        const ing = `ing-${randomUUID().slice(0, 6)}`;
        const brand = await seedDrug(t, f, { activeIngredient: ing, strength: "400 mg", rxOnly: true }); const generic = await seedDrug(t, f, { activeIngredient: ing, strength: "400 mg", rxOnly: true });
        await receive(t, f, { drugId: brand.id }); await receive(t, f, { drugId: generic.id });
        const r = await t.http.post("/api/v1/prescriptions/paper").set(pharm()).send({ patient: { displayName: "Pat Ient" }, prescriberName: "Dr T", prescriberLicenceNo: "MD-9", lines: [{ drugId: brand.id, quantity: 2 }] });
        await t.http.post(`/api/v1/prescriptions/${r.body.id}/validate`).set(pharm());
        await t.prisma.prescriptionLine.updateMany({ where: { prescriptionId: r.body.id }, data: { substitutionPermission: "ALLOWED", medicationClass: "ORDINARY" } });
        const x = await t.http.post("/api/v1/dispensings").set(pharm()).send({ prescriptionId: r.body.id, items: [{ drugId: generic.id, quantity: 1, substitution: { fromDrugId: brand.id, consent: true, reason: "stock" } }] });
        assert.equal(x.body.code, "SUBSTITUTION_POLICY_UNKNOWN");
      } finally { process.env.ERX_COUNTRY_POLICY = JSON.stringify({ EG: { substitution: { allowed: true, requiresPrescriberConsent: false }, delivery: { allowed: false } } }); }
    });
  });

  describe("delivery gate ON (scenario 29)", () => {
    before(() => { process.env.ERX_DELIVERY_POLICY = "on"; });
    after(() => { delete process.env.ERX_DELIVERY_POLICY; delete process.env.ERX_COUNTRY_POLICY; });
    async function dispensedSale() {
      const ing = `ing-${randomUUID().slice(0, 6)}`; const d = await stocked(f, ing);
      const rxId = await rxAt(f, ref(), ing, 2);
      const x = await draft(f, rxId, d.id, 2); assert.equal(x.status, 201, JSON.stringify(x.body));
      await t.http.post(`/api/v1/dispensings/${x.body.id}/signoff`).set(pharm()).send({});
      const c = await t.http.post(`/api/v1/dispensings/${x.body.id}/complete`).set(pharm()).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "1000.00" }] }); assert.equal(c.status, 201, JSON.stringify(c.body));
      return { rxId, saleId: c.body.sale.id as string };
    }
    const order = (saleId: string) => t.http.post("/api/v1/delivery/orders").set(pharm()).send({ saleId, recipientName: "Mona Hassan", phone: "+201000000001", address: "1 Nile Street, Dokki" });
    it("delivery is denied when the policy is unknown or disabled, even for a permitted pharmacy", async () => {
      const { saleId } = await dispensedSale();
      delete process.env.ERX_COUNTRY_POLICY;
      assert.equal((await order(saleId)).body.code, "DELIVERY_POLICY_UNKNOWN");
      process.env.ERX_COUNTRY_POLICY = JSON.stringify({ EG: { substitution: { allowed: true, requiresPrescriberConsent: false }, delivery: { allowed: false } } });
      assert.equal((await order(saleId)).body.code, "DELIVERY_NOT_PERMITTED");
      assert.equal(await t.prisma.deliveryOrder.count({ where: { orgId: f.orgId, saleId } }), 0);
    });
    it("a permitted class: 6-digit OTP, attempt limit, minimal courier view, custody log", async () => {
      process.env.ERX_COUNTRY_POLICY = JSON.stringify({ EG: { substitution: { allowed: true, requiresPrescriberConsent: false }, delivery: { allowed: true, classes: ["ORDINARY"] } } });
      const { rxId, saleId } = await dispensedSale();
      assert.equal((await order(saleId)).body.code, "DELIVERY_CLASS_UNKNOWN", "a line with no recorded class is not delivered");
      await t.prisma.prescriptionLine.updateMany({ where: { prescriptionId: rxId }, data: { medicationClass: "ORDINARY" } });
      const o = await order(saleId); assert.equal(o.status, 201, JSON.stringify(o.body));
      assert.match(o.body.handoverCode, /^\d{6}$/); assert.equal(o.body.order.otpHash, undefined); assert.equal(o.body.order.otpSalt, undefined);
      const id = o.body.order.id as string;
      const drv = f.users.cashier; // cashier carries delivery.drive and is not a manager
      const run = await t.http.post("/api/v1/delivery/runs").set(pharm()).send({ driverId: drv.id, orderIds: [id] }); assert.equal(run.status, 201, JSON.stringify(run.body));
      assert.equal((await t.http.post(`/api/v1/delivery/runs/${run.body.run.id}/start`).set(auth(drv.token)).send({})).status, 200);
      const mine = await t.http.get("/api/v1/delivery/my-run").set(auth(drv.token)); assert.equal(mine.status, 200);
      const seen = mine.body.orders[0]; assert.equal(seen.recipientFirstName, "Mona"); assert.equal(seen.recipientName, undefined);
      assert.doesNotMatch(JSON.stringify(seen), /prescri|drug|Hassan|rx/i);
      const wrong = o.body.handoverCode === "000000" ? "000001" : "000000";
      for (let i = 0; i < 5; i++) assert.equal((await t.http.post(`/api/v1/delivery/orders/${id}/deliver`).set(auth(drv.token)).send({ receivedBy: "Mona", code: wrong })).body.code, "HANDOVER_CODE_INVALID");
      const locked = await t.http.post(`/api/v1/delivery/orders/${id}/deliver`).set(auth(drv.token)).send({ receivedBy: "Mona", code: o.body.handoverCode });
      assert.equal(locked.body.code, "HANDOVER_CODE_LOCKED", "after five wrong tries even the right code is refused: bring the medicine back");
      assert.equal((await t.prisma.deliveryOrder.findUniqueOrThrow({ where: { id } })).status, "OUT_FOR_DELIVERY");
    });
    it("the right OTP hands over once and the chain of custody is kept", async () => {
      process.env.ERX_COUNTRY_POLICY = JSON.stringify({ EG: { substitution: { allowed: true, requiresPrescriberConsent: false }, delivery: { allowed: true, classes: ["ORDINARY"] } } });
      const { rxId, saleId } = await dispensedSale();
      await t.prisma.prescriptionLine.updateMany({ where: { prescriptionId: rxId }, data: { medicationClass: "ORDINARY" } });
      const o = await order(saleId); assert.equal(o.status, 201, JSON.stringify(o.body)); const id = o.body.order.id as string; const drv = f.users.pharmacist; // the first test left the cashier on an unfinished run
      const run = await t.http.post("/api/v1/delivery/runs").set(pharm()).send({ driverId: drv.id, orderIds: [id] });
      await t.http.post(`/api/v1/delivery/runs/${run.body.run.id}/start`).set(auth(drv.token)).send({});
      const ok = await t.http.post(`/api/v1/delivery/orders/${id}/deliver`).set(auth(drv.token)).send({ receivedBy: "Mona", code: o.body.handoverCode }); assert.equal(ok.status, 200, JSON.stringify(ok.body));
      const row = await t.prisma.deliveryOrder.findUniqueOrThrow({ where: { id } });
      assert.deepEqual((row.custody as Array<{ step: string }>).map((c) => c.step), ["CREATED", "OUT_FOR_DELIVERY", "HANDED_OVER_WITH_OTP"]);
      assert.equal(row.rxDelivery, true);
    });
    it("controlled medicine is never delivered, whatever the policy lists", async () => {
      process.env.ERX_COUNTRY_POLICY = JSON.stringify({ EG: { substitution: { allowed: true, requiresPrescriberConsent: false }, delivery: { allowed: true, classes: ["ORDINARY", "CONTROLLED"] } } });
      const { rxId, saleId } = await dispensedSale();
      await t.prisma.prescriptionLine.updateMany({ where: { prescriptionId: rxId }, data: { medicationClass: "CONTROLLED", controlled: true } });
      assert.equal((await order(saleId)).body.code, "DELIVERY_RESTRICTED_CLASS");
    });
  });
});
