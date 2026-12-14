// Enterprise programme §27 mandatory pharmacy scenario (synthetic only, flags OFF, no AI substitution).
// Rx → insufficient stock → clarification → authorized partial dispense (FEFO, recall excluded) → parallel cancel restores once →
// remaining fulfillment → quantity / ledger reconciliation.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signWebhook } from "@kiorly/contracts";
import { auth, bootApp, isoDate, key, ledgerOnHand, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("Enterprise §27 mandatory pharmacy scenario", () => {
  let t: TestApp, f: Fixture;
  before(async () => {
    t = await bootApp();
    f = await seedTenant(t, { settings: { ownerPhone: "+201000000000", erxPartialFill: "REASON_REQUIRED" } });
    await openShift(t, f);
  });
  after(async () => { await t.close(); });

  const pharm = () => auth(f.users.pharmacist.token);
  const cash = () => auth(f.users.cashier.token);
  const post = (body: { eventId: string; type: string }) => {
    const raw = JSON.stringify(body);
    const signed = signWebhook({ secret: f.client.webhookSecret, body: raw, eventType: body.type, eventId: body.eventId, clientKey: f.client.key });
    return t.http.post("/api/v1/webhooks/kiorex").set({ ...signed.headers, "x-kiorly-branch-id": f.branchId }).send(raw);
  };
  const issued = (rxRef: string, ing: string, quantity: number) => ({
    eventId: `ev_${randomUUID()}`, type: "PrescriptionIssued", aggregateType: "Prescription", aggregateId: rxRef, target: "KIOREX", occurredAt: new Date().toISOString(),
    data: { prescriptionId: rxRef, encounterId: rxRef, clinicId: "clinic_1", patientRef: `pat_${rxRef}`, prescriberId: "clin_1", consentToken: "ct_01JF3ZC111", issuedAt: new Date().toISOString(), prescriber: { id: "clin_1", name: "Dr Enterprise", licenceNo: "EG-MD-27", licenceVerified: true }, items: [{ activeIngredient: ing, strength: "400 mg", quantity }] },
  });
  const draft = (rxId: string, drugId: string, quantity: number, extra: Record<string, unknown> = {}) =>
    t.http.post("/api/v1/dispensings").set(pharm()).send({ branchId: f.branchId, prescriptionId: rxId, items: [{ drugId, quantity }], ...extra });
  const signoff = (id: string) => t.http.post(`/api/v1/dispensings/${id}/signoff`).set(pharm()).send({});
  const complete = (id: string, k = key()) => t.http.post(`/api/v1/dispensings/${id}/complete`).set(cash()).send({ idempotencyKey: k, payments: [{ method: "CASH", amount: "2000.00" }] });
  const cancel = (id: string, reason: string) => t.http.post(`/api/v1/dispensings/${id}/cancel`).set(pharm()).send({ reason });

  it("runs the §27 mandatory path on real Postgres with inventory integrity", async () => {
    const ing = `ing-s27-${randomUUID().slice(0, 6)}`;
    const drug = await seedDrug(t, f, { rxOnly: true, price: "10.00", activeIngredient: ing, strength: "400 mg" });
    const early = await receive(t, f, { drugId: drug.id, quantity: 4, expiryDays: 90, lotNumber: `S27-E-${randomUUID().slice(0, 4)}` });
    const late = await receive(t, f, { drugId: drug.id, quantity: 2, expiryDays: 400, lotNumber: `S27-L-${randomUUID().slice(0, 4)}` });
    const recalled = await receive(t, f, { drugId: drug.id, quantity: 50, expiryDays: 200, lotNumber: `S27-R-${randomUUID().slice(0, 4)}` });
    await t.prisma.stockLot.update({ where: { id: recalled.id }, data: { status: "RECALLED", blockedReason: "Synthetic recall (test)" } });

    const rxRef = `enc_${randomUUID().slice(0, 8)}`;
    const intake = await post(issued(rxRef, ing, 10));
    assert.equal(intake.status, 200, JSON.stringify(intake.body));
    const rxId = intake.body.prescriptionId as string;
    assert.equal((await t.http.post(`/api/v1/prescriptions/${rxId}/validate`).set(pharm())).body.validated, true);

    const noStock = await draft(rxId, drug.id, 10);
    assert.equal(noStock.status, 409, JSON.stringify(noStock.body));
    assert.equal(noStock.body.code, "INSUFFICIENT_STOCK");

    const wsBefore = await t.http.get(`/api/v1/erx-workstation/${rxId}`).set(pharm());
    assert.equal(wsBefore.status, 200);
    assert.equal(wsBefore.body.lines[0].remainingQty, 10);

    const clar = await t.http.post(`/api/v1/erx-workstation/${rxId}/clarifications`).set(pharm()).send({ reasonCode: "UNCLEAR_DOSE", note: "confirm frequency" });
    assert.equal(clar.status, 201, JSON.stringify(clar.body));
    assert.equal((await t.http.post(`/api/v1/erx-workstation/clarifications/${clar.body.id}/resolve`).set(pharm()).send({ outcome: "ANSWERED", note: "twice daily" })).status, 200);

    const needReason = await draft(rxId, drug.id, 6);
    assert.equal(needReason.status, 409);
    assert.equal(needReason.body.code, "PARTIAL_REASON_REQUIRED");

    const partial = await draft(rxId, drug.id, 6, { partialReason: "Short supply; will back-order remainder" });
    assert.equal(partial.status, 201, JSON.stringify(partial.body));
    assert.deepEqual(
      partial.body.lines.map((l: { lotId: string; quantity: number }) => [l.lotId, l.quantity]).sort(),
      [[early.id, 4], [late.id, 2]].sort(),
      "FEFO across eligible lots; recalled lot untouched",
    );
    assert.equal(await ledgerOnHand(t.prisma, recalled.id), 50);

    const disp1 = partial.body.id as string;
    assert.equal((await signoff(disp1)).status, 201);

    const onHandBeforeCancel = await ledgerOnHand(t.prisma, early.id) + await ledgerOnHand(t.prisma, late.id);
    const cancels = await Promise.all([cancel(disp1, "patient will return tomorrow"), cancel(disp1, "retry"), cancel(disp1, "retry")]);
    assert.ok(cancels.some((r) => r.status === 200 || r.status === 201), cancels.map((r) => `${r.status}:${r.body?.code}`).join(" "));
    assert.ok(cancels.every((r) => [200, 201, 409].includes(r.status)), cancels.map((r) => `${r.status}:${r.body?.code}`).join(" "));
    assert.equal((await t.prisma.dispensing.findUniqueOrThrow({ where: { id: disp1 } })).status, "CANCELLED");
    const onHandAfterCancel = await ledgerOnHand(t.prisma, early.id) + await ledgerOnHand(t.prisma, late.id);
    assert.equal(onHandAfterCancel, onHandBeforeCancel, "parallel cancels release reservations once, never double-restore");
    assert.equal(await t.prisma.stockMovement.count({ where: { orgId: f.orgId, refId: disp1, type: "RELEASE_RESERVATION" } }), 2);

    const fill6 = await draft(rxId, drug.id, 6, { partialReason: "Short supply; will back-order remainder" });
    assert.equal(fill6.status, 201, JSON.stringify(fill6.body));
    const disp6 = fill6.body.id as string;
    assert.equal((await signoff(disp6)).status, 201);
    assert.equal((await complete(disp6)).status, 201);
    assert.equal((await t.prisma.prescription.findUniqueOrThrow({ where: { id: rxId } })).status, "PARTIALLY_DISPENSED");
    assert.equal((await t.prisma.prescriptionLine.findFirstOrThrow({ where: { prescriptionId: rxId } })).qtyDispensed, 6);
    assert.equal(await ledgerOnHand(t.prisma, early.id), 0);
    assert.equal(await ledgerOnHand(t.prisma, late.id), 0);

    await t.http.post("/api/v1/inventory/receipts").set(pharm()).send({
      branchId: f.branchId,
      lines: [{ drugId: drug.id, lotNumber: `S27-B-${randomUUID().slice(0, 4)}`, expiryDate: isoDate(300), quantity: 4, unitCost: "10.00" }],
    });

    const remainder = await draft(rxId, drug.id, 4);
    assert.equal(remainder.status, 201, JSON.stringify(remainder.body));
    const disp4 = remainder.body.id as string;
    assert.equal((await signoff(disp4)).status, 201);
    assert.equal((await complete(disp4)).status, 201);
    assert.equal((await t.prisma.prescription.findUniqueOrThrow({ where: { id: rxId } })).status, "DISPENSED");
    assert.equal((await t.prisma.prescriptionLine.findFirstOrThrow({ where: { prescriptionId: rxId } })).qtyDispensed, 10);
    assert.equal(await t.prisma.dispensing.count({ where: { orgId: f.orgId, prescriptionId: rxId, status: "DISPENSED" } }), 2);
    assert.ok((await t.prisma.stockMovement.count({ where: { orgId: f.orgId, type: "DISPENSE", refId: { in: [disp6, disp4] } } })) >= 2);
  });

  it("lists three-way match discrepancies in the purchasing queue and command center", async () => {
    const sup = (await t.http.post("/api/v1/suppliers").set(auth(f.users.owner.token)).send({ name: `S27-${randomUUID().slice(0, 5)}`, phone: "01000000027" })).body;
    const drug = await seedDrug(t, f);
    const po = (await t.http.post("/api/v1/purchase-orders").set(auth(f.users.owner.token)).send({ branchId: f.branchId, supplierId: sup.id, lines: [{ drugId: drug.id, qtyOrdered: 10, unitCost: "10.00" }] })).body;
    await t.http.post(`/api/v1/purchase-orders/${po.id}/send`).set(auth(f.users.owner.token)).send({ via: "EMAIL" });
    await t.http.post("/api/v1/inventory/receipts").set(auth(f.users.owner.token)).send({
      branchId: f.branchId, purchaseOrderId: po.id, supplierId: sup.id, invoiceTotal: "130.00",
      lines: [{ drugId: drug.id, lotNumber: `M-${randomUUID().slice(0, 4)}`, expiryDate: isoDate(300), quantity: 10, unitCost: "12.00" }],
    });
    const list = await t.http.get(`/api/v1/purchasing/match-discrepancies?branchId=${f.branchId}`).set(auth(f.users.owner.token));
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.ok(list.body.some((x: { purchaseOrderId: string }) => x.purchaseOrderId === po.id));
    const cc = await t.http.get(`/api/v1/dashboard/command-center?branchId=${f.branchId}`).set(auth(f.users.owner.token));
    const matchItem = cc.body.items.find((i: { id: string }) => i.id === "purchasing.match_discrepancy");
    assert.ok(matchItem && matchItem.count >= 1, JSON.stringify(cc.body.items));
  });
});