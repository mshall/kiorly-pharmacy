import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { signKiorlyRequest, signWebhook } from "@kiorly/contracts";
import { auth, bootApp, key, ledgerOnHand, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("eRx P0-3: dispensing line balance is race-free", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); await openShift(t, f); });
  after(async () => { await t.close(); });
  const pharm = () => auth(f.users.pharmacist.token);

  async function setup(qty: number, stock = 60) {
    const drug = await seedDrug(t, f, { rxOnly: true, price: "10.00", activeIngredient: "cefuroxime", strength: "500 mg" });
    const lot = await receive(t, f, { drugId: drug.id, quantity: stock });
    const rx = await t.http.post("/api/v1/prescriptions/paper").set(pharm()).send({ patient: { displayName: "Race Patient" }, prescriberName: "Dr R", prescriberLicenceNo: "MD-7", lines: [{ drugId: drug.id, quantity: qty, directions: "daily" }] });
    assert.equal(rx.status, 201, JSON.stringify(rx.body));
    assert.equal((await t.http.post(`/api/v1/prescriptions/${rx.body.id}/validate`).set(pharm())).body.validated, true);
    return { drug, lot, rxId: rx.body.id as string, lineId: rx.body.lines[0].id as string };
  }
  async function draftAndSign(rxId: string, drugId: string, quantity: number) {
    const d = await t.http.post("/api/v1/dispensings").set(pharm()).send({ prescriptionId: rxId, items: [{ drugId, quantity }] });
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal((await t.http.post(`/api/v1/dispensings/${d.body.id}/signoff`).set(pharm()).send({})).status, 201);
    return d.body.id as string;
  }
  const complete = (id: string, amount: string) => t.http.post(`/api/v1/dispensings/${id}/complete`).set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount }] });

  it("8 simultaneous completions of 1 against a line of 5: exactly 5 succeed, never more than authorised, stock moves once per success", async () => {
    const { drug, lot, rxId, lineId } = await setup(5);
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) ids.push(await draftAndSign(rxId, drug.id, 1)); // drafts only reserve: all 8 are legitimately open
    const res = await Promise.all(ids.map((id) => complete(id, "10.00")));
    const ok = res.filter((r) => r.status === 201), lost = res.filter((r) => r.status !== 201);
    assert.equal(ok.length, 5, JSON.stringify(res.map((r) => [r.status, r.body.code])));
    assert.ok(lost.every((r) => r.status === 409 && r.body.code === "EXCEEDS_PRESCRIBED"), JSON.stringify(lost.map((r) => r.body)));
    const line = await t.prisma.prescriptionLine.findUniqueOrThrow({ where: { id: lineId } });
    assert.equal(line.qtyDispensed, 5);
    assert.equal((await t.prisma.prescription.findUniqueOrThrow({ where: { id: rxId } })).status, "DISPENSED");
    assert.equal(await ledgerOnHand(t.prisma, lot.id), 60 - 5, "only the winners posted a DISPENSE");
    assert.equal(await t.prisma.dispensing.count({ where: { id: { in: ids }, status: "DISPENSED" } }), 5);
  });

  it("two drafts of 4 against a line of 5: exactly one completes; the loser keeps its reservation and can be cancelled", async () => {
    const { drug, rxId, lineId } = await setup(5);
    const a = await draftAndSign(rxId, drug.id, 4), b = await draftAndSign(rxId, drug.id, 4);
    const res = await Promise.all([complete(a, "40.00"), complete(b, "40.00")]);
    assert.deepEqual(res.map((r) => r.status).sort(), [201, 409]);
    assert.equal((await t.prisma.prescriptionLine.findUniqueOrThrow({ where: { id: lineId } })).qtyDispensed, 4);
    const loserId = res[0]!.status === 409 ? a : b;
    const loser = await t.prisma.dispensing.findUniqueOrThrow({ where: { id: loserId } });
    assert.equal(loser.status, "SIGNED_OFF");
    // a fresh draft now sees the true remaining balance (1)
    const again = await t.http.post("/api/v1/dispensings").set(pharm()).send({ prescriptionId: rxId, items: [{ drugId: drug.id, quantity: 2 }] });
    assert.equal(again.body.code, "EXCEEDS_PRESCRIBED");
    assert.equal((await t.http.post(`/api/v1/dispensings/${loserId}/cancel`).set(pharm()).send({ reason: "lost the race" })).status, 201);
  });

  it("completions that exactly fit (3 + 2 of 5) both succeed concurrently and the Rx ends DISPENSED", async () => {
    const { drug, rxId, lineId } = await setup(5);
    const a = await draftAndSign(rxId, drug.id, 3), b = await draftAndSign(rxId, drug.id, 2);
    const res = await Promise.all([complete(a, "30.00"), complete(b, "20.00")]);
    assert.deepEqual(res.map((r) => r.status), [201, 201]);
    assert.equal((await t.prisma.prescriptionLine.findUniqueOrThrow({ where: { id: lineId } })).qtyDispensed, 5);
    assert.equal((await t.prisma.prescription.findUniqueOrThrow({ where: { id: rxId } })).status, "DISPENSED");
  });

  it("a draft bigger than the committed remaining is refused, and the database itself refuses an over-dispensed line", async () => {
    const { drug, rxId, lineId } = await setup(3);
    const big = await t.http.post("/api/v1/dispensings").set(pharm()).send({ prescriptionId: rxId, items: [{ drugId: drug.id, quantity: 4 }] });
    assert.equal(big.status, 409);
    assert.equal(big.body.code, "EXCEEDS_PRESCRIBED");
    await assert.rejects(t.prisma.$executeRaw`UPDATE "PrescriptionLine" SET "qtyDispensed" = 4 WHERE id = ${lineId}`, /PrescriptionLine_qty_balance_chk|check constraint/i);
    await assert.rejects(t.prisma.$executeRaw`UPDATE "PrescriptionLine" SET "qtyDispensed" = -1 WHERE id = ${lineId}`, /PrescriptionLine_qty_balance_chk|check constraint/i);
  });
});

describe("eRx P0-5: intake keeps the issuer's identity, quantity and validity", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); await openShift(t, f); });
  after(async () => { await t.close(); });
  const pharm = () => auth(f.users.pharmacist.token);

  const event = (data: Record<string, unknown>) => {
    const eventId = `ev_${randomUUID()}`;
    return {
      eventId, type: "PrescriptionIssued", aggregateType: "Prescription", aggregateId: `rx_${eventId}`, target: "KIOREX", occurredAt: new Date().toISOString(),
      data: { prescriptionId: `rx_${eventId}`, encounterId: "enc_1", clinicId: "clinic_1", patientRef: "sub_p0_5", prescriberId: "clin_01JF3Z7AAA", consentToken: "ct_01JF3ZC111", issuedAt: new Date().toISOString(), items: [{ activeIngredient: "amoxicillin", strength: "500 mg", quantity: 1 }], ...data },
    };
  };
  const post = (body: { eventId: string }) => {
    const raw = JSON.stringify(body);
    const signed = signWebhook({ secret: f.client.webhookSecret, body: raw, eventType: "PrescriptionIssued", eventId: body.eventId, clientKey: f.client.key });
    return t.http.post("/api/v1/webhooks/kiorex").set({ ...signed.headers, "x-kiorex-branch-id": f.branchId }).send(raw);
  };

  it("stores the real prescriber, facility, validUntil and the prescriber's quantity (no placeholders)", async () => {
    const validUntil = new Date(Date.now() + 12 * 86_400_000).toISOString();
    const r = await post(event({ validUntil, prescriber: { id: "clin_01JF3Z7AAA", name: "Dr Amira Hassan", licenceNo: "EG-MD-4411", licenceVerified: true, profession: "PHYSICIAN", facility: { id: "clinic_1", name: "Nile Clinic" } }, items: [{ activeIngredient: "amoxicillin", strength: "500 mg", quantity: 21, quantitySource: "PRESCRIBER", frequency: "TID", durationDays: 7, dose: "1 cap" }] }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const rx = await t.prisma.prescription.findUniqueOrThrow({ where: { id: r.body.prescriptionId }, include: { lines: true } });
    assert.deepEqual([rx.prescriberName, rx.prescriberLicenceNo, rx.prescriberFacility, rx.prescriberVerifiedBadge], ["Dr Amira Hassan", "EG-MD-4411", "Nile Clinic", true]);
    assert.equal(rx.validUntil?.toISOString(), validUntil);
    assert.equal(rx.validUntilSource, "EVENT");
    assert.deepEqual([rx.lines[0]!.quantity, rx.lines[0]!.quantitySource, rx.lines[0]!.directions], [21, "PRESCRIBER", "1 cap · TID · 7 d"]);
    const v = await t.http.post(`/api/v1/prescriptions/${rx.id}/validate`).set(pharm());
    assert.equal(v.body.validated, true, JSON.stringify(v.body));
  });

  it("an event with no validity gets 14 days by default; the organisation setting (owner, audited, 1 to 90) changes it; bad values are refused", async () => {
    const owner = auth(f.users.owner.token);
    const days = async () => { const r = await post(event({})); const rx = await t.prisma.prescription.findUniqueOrThrow({ where: { id: r.body.prescriptionId } }); assert.equal(rx.validUntilSource, "MARKET_DEFAULT"); return Math.round((rx.validUntil!.getTime() - rx.issuedAt!.getTime()) / 86_400_000); };
    assert.equal(await days(), 14);
    for (const bad of [0, 91, 1.5, "7"]) assert.equal((await t.http.patch("/api/v1/settings").set(owner).send({ erxValidityDays: bad })).status, 400, `rejects ${JSON.stringify(bad)}`);
    assert.equal((await t.http.patch("/api/v1/settings").set(pharm()).send({ erxValidityDays: 5 })).status, 403, "a pharmacist cannot change it");
    assert.equal((await t.http.patch("/api/v1/settings").set(owner).send({ erxValidityDays: 5 })).status, 200);
    assert.equal(await days(), 5);
    assert.ok(await t.prisma.auditLog.findFirst({ where: { orgId: f.orgId, action: "settings.erx_validity" } }), "the change is audited");
    assert.equal((await t.http.patch("/api/v1/settings").set(owner).send({ erxValidityDays: null })).status, 200);
    assert.equal(await days(), 14);
  });

  it("validityDays is honoured when no validUntil is sent", async () => {
    const r = await post(event({ validityDays: 90 }));
    const rx = await t.prisma.prescription.findUniqueOrThrow({ where: { id: r.body.prescriptionId } });
    assert.equal(rx.validUntilSource, "EVENT_DAYS");
    assert.equal(Math.round((rx.validUntil!.getTime() - rx.issuedAt!.getTime()) / 86_400_000), 90);
  });

  it("UNSPECIFIED quantity forces pharmacist review: cannot validate or draft until the quantity is confirmed", async () => {
    const drug = await seedDrug(t, f, { rxOnly: true, price: "10.00", activeIngredient: "amoxicillin", strength: "500 mg", dosageForm: "capsule" });
    await receive(t, f, { drugId: drug.id, quantity: 30 });
    const r = await post(event({ prescriber: { name: "Dr Q", licenceNo: "L-1", licenceVerified: true }, items: [{ activeIngredient: "amoxicillin", strength: "500 mg", quantity: 1, quantitySource: "UNSPECIFIED" }] }));
    const rxId = r.body.prescriptionId as string;
    const line = (await t.prisma.prescriptionLine.findFirstOrThrow({ where: { prescriptionId: rxId } }));
    assert.equal(line.quantitySource, "UNSPECIFIED");
    const v = await t.http.post(`/api/v1/prescriptions/${rxId}/validate`).set(pharm());
    assert.equal(v.body.validated, false);
    assert.ok(v.body.issues.some((i: { code: string; lineId: string }) => i.code === "QUANTITY_UNCONFIRMED" && i.lineId === line.id));
    assert.equal((await t.http.put(`/api/v1/prescriptions/${rxId}/lines/${line.id}/quantity`).set(auth(f.users.cashier.token)).send({ quantity: 10 })).status, 403, "pharmacist only");
    assert.equal((await t.http.put(`/api/v1/prescriptions/${rxId}/lines/${line.id}/quantity`).set(pharm()).send({ quantity: 0 })).status, 400);
    const ok = await t.http.put(`/api/v1/prescriptions/${rxId}/lines/${line.id}/quantity`).set(pharm()).send({ quantity: 10 });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.quantity, 10);
    assert.equal((await t.http.post(`/api/v1/prescriptions/${rxId}/validate`).set(pharm())).body.validated, true);
    assert.ok(await t.prisma.auditLog.findFirst({ where: { orgId: f.orgId, action: "rx.line_quantity_confirm", entityId: rxId } }));
    // a prescriber-stated quantity cannot be rewritten here
    const r2 = await post(event({ items: [{ activeIngredient: "amoxicillin", strength: "500 mg", quantity: 6, quantitySource: "PRESCRIBER" }] }));
    const l2 = await t.prisma.prescriptionLine.findFirstOrThrow({ where: { prescriptionId: r2.body.prescriptionId } });
    assert.equal((await t.http.put(`/api/v1/prescriptions/${r2.body.prescriptionId}/lines/${l2.id}/quantity`).set(pharm()).send({ quantity: 60 })).body.code, "QUANTITY_FROM_PRESCRIBER");
  });

  it("a prescriber block without a licence cannot validate until the pharmacist enters the verified licence", async () => {
    const r = await post(event({ prescriber: { name: "Dr No Licence" } }));
    const rxId = r.body.prescriptionId as string;
    const v = await t.http.post(`/api/v1/prescriptions/${rxId}/validate`).set(pharm());
    assert.ok(v.body.issues.some((i: { code: string }) => i.code === "PRESCRIBER_MISSING"));
    assert.equal((await t.http.patch(`/api/v1/prescriptions/${rxId}`).set(pharm()).send({ prescriberLicenceNo: "EG-MD-9" })).status, 200);
    assert.equal((await t.http.post(`/api/v1/prescriptions/${rxId}/validate`).set(pharm())).body.validated, true);
  });

  it("legacy events (no prescriber, validity or quantitySource) behave as before", async () => {
    const r = await post(event({}));
    const rx = await t.prisma.prescription.findUniqueOrThrow({ where: { id: r.body.prescriptionId }, include: { lines: true } });
    assert.match(rx.prescriberName!, /^Clinic prescriber /);
    assert.match(rx.prescriberLicenceNo!, /^KIORLY:/);
    assert.equal(rx.validUntilSource, "MARKET_DEFAULT");
    assert.equal(Math.round((rx.validUntil!.getTime() - rx.issuedAt!.getTime()) / 86_400_000), 14); // default changed 30 to 14 by the founder on 30 Nov 2026
    assert.equal(rx.lines[0]!.quantity, 1);
    assert.equal(rx.lines[0]!.quantitySource, "LEGACY");
    const v = await t.http.post(`/api/v1/prescriptions/${rx.id}/validate`).set(pharm());
    assert.equal(v.body.validated, true);
    assert.ok(v.body.issues.some((i: { code: string; severity: string }) => i.code === "QUANTITY_LEGACY_PLACEHOLDER" && i.severity === "WARN"));
  });
});

describe("eRx P0-6: Kiorly order Rx lines come from the signed prescription; the token is verified with p=<pharmacyId>", () => {
  let t: TestApp, f: Fixture, kiorex: Server;
  const seen: string[] = [];
  before(async () => {
    t = await bootApp(); f = await seedTenant(t);
    await t.http.put(`/api/v1/kiorex-orders/settings/${f.branchId}`).set(auth(f.users.owner.token)).send({ optedIn: true, deliveryRadiusKm: "7.5", prepMinutes: 25, slaMinutes: 10 });
    kiorex = createServer((req, res) => { seen.push(req.url ?? ""); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ valid: true, status: "ACTIVE", clinicId: "clinic_9", signedAt: new Date().toISOString() })); });
    await new Promise<void>((r) => kiorex.listen(0, "127.0.0.1", r));
    await t.prisma.integrationClient.updateMany({ where: { orgId: f.orgId }, data: { kiorexBaseUrl: `http://127.0.0.1:${(kiorex.address() as { port: number }).port}` } });
  });
  after(async () => { await new Promise((r) => kiorex.close(r)); await t.close(); });
  const pharm = () => auth(f.users.pharmacist.token);
  const machine = (path: string, body: object) => {
    const raw = JSON.stringify(body);
    const s = signKiorlyRequest({ clientKey: f.client.key, clientSecret: f.client.secret, method: "POST", path, body: raw });
    return t.http.post(path).set({ ...s.headers, "content-type": "application/json" }).send(raw);
  };

  it("builds the Rx from prescription.lines (not the SKUs), keeps prescriber and validUntil, and the order accepts against it", async () => {
    // the pharmacy sells a brand; the signed Rx prescribes the ingredient with its own quantity (30) and directions
    const brand = await seedDrug(t, f, { brandName: "Zithrokan 500", rxOnly: true, price: "50.00", activeIngredient: "azithromycin", strength: "500 mg", dosageForm: "tablet" });
    await receive(t, f, { drugId: brand.id, quantity: 40 });
    const orderId = `kx_ph_${randomUUID()}`;
    const validUntil = new Date(Date.now() + 20 * 86_400_000).toISOString();
    const r = await machine("/marketplace/v1/orders", {
      orderId, branchId: f.branchId, patientRef: "sub_hassan", lines: [{ sku: brand.id, quantity: 2, unitPrice: "50.00" }],
      prescription: {
        recordRef: "kx_rec_1", verificationToken: "kxrx2.kx_rec_1.O.a.b.any.abcdefghijklmnopqrstuvwxyz012345", validUntil, source: "KIOREX_VAULT",
        prescriber: { name: "Dr Samir Fawzy", licenceNo: "EG-MD-1203", licenceVerified: true, facility: { id: "clinic_9", name: "Maadi Clinic" } },
        lines: [{ name: "Zithromax", activeIngredient: "azithromycin", strength: "500 mg", form: "tablet", dose: "1 tab", frequency: "daily", durationDays: 3, quantity: 3, quantitySource: "PRESCRIBER" }],
      },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const order = await t.prisma.kiorexOrder.findFirstOrThrow({ where: { orgId: f.orgId, externalOrderId: orderId } });
    const rx = await t.prisma.prescription.findUniqueOrThrow({ where: { id: order.prescriptionId! }, include: { lines: true } });
    assert.deepEqual([rx.prescriberName, rx.prescriberLicenceNo, rx.prescriberFacility, rx.prescriberVerifiedBadge], ["Dr Samir Fawzy", "EG-MD-1203", "Maadi Clinic", true]);
    assert.equal(rx.validUntil?.toISOString(), validUntil);
    assert.equal(rx.lines.length, 1);
    const l = rx.lines[0]!;
    assert.deepEqual([l.drugName, l.activeIngredient, l.quantity, l.quantitySource, l.drugId, l.directions], ["Zithromax", "azithromycin", 3, "PRESCRIBER", null, "1 tab · daily · 3 d"], "the line is the prescription's, not the ordered SKU's (qty 2, brand name)");
    assert.equal((await t.http.post(`/api/v1/prescriptions/${rx.id}/validate`).set(pharm())).body.validated, true);
    // the order came without a name: nothing is dispensed until staff add it
    const unnamed = await t.http.post(`/api/v1/kiorex-orders/${order.id}/accept`).set(pharm()).send({});
    assert.equal(unnamed.body.code, "PATIENT_INCOMPLETE_FOR_DISPENSING", JSON.stringify(unnamed.body));
    const named = await t.http.patch(`/api/v1/customers/${rx.patientId}`).set(pharm()).send({ displayName: "Hassan Nabil" });
    assert.equal(named.status, 200, JSON.stringify(named.body));
    const acc = await t.http.post(`/api/v1/kiorex-orders/${order.id}/accept`).set(pharm()).send({});
    assert.equal(acc.status, 201, JSON.stringify(acc.body));
    assert.equal((await t.prisma.dispensingLine.findFirstOrThrow({ where: { dispensingId: acc.body.dispensing.id } })).prescriptionLineId, l.id);
  });

  it("an Rx-only SKU that is not on the signed prescription is refused (422), and nothing is stored", async () => {
    const other = await seedDrug(t, f, { rxOnly: true, price: "20.00", activeIngredient: "warfarin", strength: "5 mg" });
    await receive(t, f, { drugId: other.id, quantity: 5 });
    const orderId = `kx_ph_${randomUUID()}`;
    const r = await machine("/marketplace/v1/orders", { orderId, branchId: f.branchId, lines: [{ sku: other.id, quantity: 1, unitPrice: "20.00" }], prescription: { recordRef: "kx_rec_2", verificationToken: "kxrx2.x", lines: [{ name: "Zithromax", activeIngredient: "azithromycin", strength: "500 mg", quantity: 3 }] } });
    assert.equal(r.status, 422);
    assert.equal(r.body.code, "SKU_NOT_ON_PRESCRIPTION");
    assert.equal(await t.prisma.kiorexOrder.count({ where: { orgId: f.orgId, externalOrderId: orderId } }), 0);
  });

  it("a signed line without a quantity is UNSPECIFIED and blocks validation until confirmed", async () => {
    const d = await seedDrug(t, f, { rxOnly: true, price: "15.00", activeIngredient: "cefixime", strength: "400 mg", dosageForm: "capsule" });
    await receive(t, f, { drugId: d.id, quantity: 5 });
    const orderId = `kx_ph_${randomUUID()}`;
    const r = await machine("/marketplace/v1/orders", { orderId, branchId: f.branchId, lines: [{ sku: d.id, quantity: 1, unitPrice: "15.00" }], prescription: { recordRef: "kx_rec_3", verificationToken: "kxrx2.y", prescriber: { name: "Dr Z", licenceNo: "L-3" }, lines: [{ name: "Suprax", activeIngredient: "cefixime", strength: "400 mg" }] } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const order = await t.prisma.kiorexOrder.findFirstOrThrow({ where: { orgId: f.orgId, externalOrderId: orderId } });
    const v = await t.http.post(`/api/v1/prescriptions/${order.prescriptionId}/validate`).set(pharm());
    assert.ok(v.body.issues.some((i: { code: string }) => i.code === "QUANTITY_UNCONFIRMED"));
    const rx = await t.prisma.prescription.findUniqueOrThrow({ where: { id: order.prescriptionId! }, include: { lines: true } });
    assert.equal(rx.validUntilSource, "MARKET_DEFAULT", "no validUntil sent: the market default, marked as such");
    assert.equal(rx.lines[0]!.quantitySource, "UNSPECIFIED");
  });

  it("an intent without the 1.15.0 fields keeps the old behaviour (lines from the SKUs, placeholders)", async () => {
    const d = await seedDrug(t, f, { rxOnly: true, price: "12.00", activeIngredient: "loratadine", strength: "10 mg" });
    await receive(t, f, { drugId: d.id, quantity: 5 });
    const orderId = `kx_ph_${randomUUID()}`;
    const r = await machine("/marketplace/v1/orders", { orderId, branchId: f.branchId, lines: [{ sku: d.id, quantity: 2, unitPrice: "12.00" }], prescription: { recordRef: "kx_rec_4", verificationToken: "kxrx1.abc.def" } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const order = await t.prisma.kiorexOrder.findFirstOrThrow({ where: { orgId: f.orgId, externalOrderId: orderId } });
    const rx = await t.prisma.prescription.findUniqueOrThrow({ where: { id: order.prescriptionId! }, include: { lines: true } });
    assert.equal(rx.prescriberLicenceNo, "KIOREX-ERX");
    assert.deepEqual([rx.lines.length, rx.lines[0]!.drugId, rx.lines[0]!.quantity], [1, d.id, 2]);
  });

  it("validating the order token presents p=<the pharmacy id Kiorly knows>", async () => {
    const d = await seedDrug(t, f, { rxOnly: true, price: "11.00", activeIngredient: "montelukast", strength: "10 mg" });
    await receive(t, f, { drugId: d.id, quantity: 5 });
    const orderId = `kx_ph_${randomUUID()}`;
    await machine("/marketplace/v1/orders", { orderId, branchId: f.branchId, lines: [{ sku: d.id, quantity: 1, unitPrice: "11.00" }], prescription: { recordRef: "kx_rec_5", verificationToken: "kxrx2.z", prescriber: { name: "Dr P", licenceNo: "L-5" }, lines: [{ name: "Singulair", activeIngredient: "montelukast", strength: "10 mg", quantity: 28, quantitySource: "PRESCRIBER" }] } });
    seen.length = 0;
    const v = await machine("/marketplace/v1/prescriptions/validate", { orderId, prescriptionRef: "kx_rec_5", verificationToken: "kxrx2.z" });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    assert.equal(seen.length, 1);
    const u = new URL(seen[0]!, "http://x");
    assert.equal(u.searchParams.get("t"), "kxrx2.z");
    assert.equal(u.searchParams.get("p"), f.externalOrgId);
  });
});
