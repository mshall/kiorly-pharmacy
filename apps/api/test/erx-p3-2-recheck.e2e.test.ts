import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { signKiorlyRequest } from "@kiorex/contracts";
import { auth, bootApp, key, ledgerOnHand, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/**
 * eRx P3-2: a marketplace order's prescription is checked with Kiorex again at pharmacist sign-off and again right before completion (not only at validation).
 * A withdrawn answer is recorded like a signed cancellation; anything but a clean ACTIVE answer stops the step (fail closed).
 */
describe("eRx P3-2: Kiorex token re-check at sign-off and completion", () => {
  let t: TestApp, f: Fixture, kiorex: Server, base = "";
  let verdict: { valid: boolean; status: string } | "down" = { valid: true, status: "ACTIVE" };
  const asked: string[] = [];
  before(async () => {
    t = await bootApp(); f = await seedTenant(t);
    assert.equal((await t.http.put(`/api/v1/kiorex-orders/settings/${f.branchId}`).set(auth(f.users.owner.token)).send({ optedIn: true, deliveryRadiusKm: "7.5", prepMinutes: 25, slaMinutes: 10 })).status, 200);
    kiorex = createServer((req, res) => {
      asked.push(req.url ?? "");
      if (verdict === "down") { res.statusCode = 503; return void res.end("{}"); }
      res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ ...verdict, clinicId: "clinic_9", signedAt: new Date().toISOString() }));
    });
    await new Promise<void>((r) => kiorex.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(kiorex.address() as { port: number }).port}`;
    await t.prisma.integrationClient.updateMany({ where: { orgId: f.orgId }, data: { kiorexBaseUrl: base } });
  });
  after(async () => { await new Promise((r) => kiorex.close(r)); await t.close(); });
  const pharm = () => auth(f.users.pharmacist.token);
  const machine = (path: string, body: object) => {
    const raw = JSON.stringify(body);
    const s = signKiorlyRequest({ clientKey: f.client.key, clientSecret: f.client.secret, method: "POST", path, body: raw });
    return t.http.post(path).set({ ...s.headers, "content-type": "application/json" }).send(raw);
  };
  const TOKEN = "kxrx2.kx_rec_p32.O.a.b.any.abcdefghijklmnopqrstuvwxyz012345";

  /** a validated, accepted marketplace Rx order with a drafted dispensing (reserved) */
  async function acceptedOrder() {
    const drug = await seedDrug(t, f, { rxOnly: true, price: "50.00", activeIngredient: "cefixime", strength: "400 mg" });
    const lot = await receive(t, f, { drugId: drug.id, quantity: 20 });
    const orderId = `kx_ph_${randomUUID()}`;
    const r = await machine("/marketplace/v1/orders", { orderId, branchId: f.branchId, patientRef: "sub_p32", customer: { name: "Salma Adel" }, lines: [{ sku: drug.id, quantity: 2, unitPrice: "50.00" }], prescription: { recordRef: "kx_rec_p32", verificationToken: TOKEN, validUntil: new Date(Date.now() + 20 * 86_400_000).toISOString(), source: "KIOREX_VAULT", prescriber: { name: "Dr Samir Fawzy", licenceNo: "EG-MD-1203", licenceVerified: true, facility: { id: "clinic_9", name: "Maadi Clinic" } }, lines: [{ name: "Suprax", activeIngredient: "cefixime", strength: "400 mg", quantity: 2, quantitySource: "PRESCRIBER" }] } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const order = await t.prisma.kiorexOrder.findFirstOrThrow({ where: { orgId: f.orgId, externalOrderId: orderId } });
    assert.equal((await t.http.post(`/api/v1/prescriptions/${order.prescriptionId}/validate`).set(pharm())).body.validated, true);
    const acc = await t.http.post(`/api/v1/kiorex-orders/${order.id}/accept`).set(pharm()).send({});
    assert.equal(acc.status, 201, JSON.stringify(acc.body));
    return { order, rxId: order.prescriptionId!, dispId: acc.body.dispensing.id as string, lot };
  }
  const signoff = (id: string) => t.http.post(`/api/v1/dispensings/${id}/signoff`).set(pharm()).send({});
  const complete = (id: string) => t.http.post(`/api/v1/dispensings/${id}/complete`).set(auth(f.users.cashier.token)).send({ idempotencyKey: key() });
  const rx = (id: string) => t.prisma.prescription.findUniqueOrThrow({ where: { id } });

  it("the token is kept sealed (never plain) and an active prescription is checked at BOTH sign-off and completion", async () => {
    verdict = { valid: true, status: "ACTIVE" };
    const { rxId, dispId } = await acceptedOrder();
    const row = await t.prisma.kiorexRxToken.findUniqueOrThrow({ where: { prescriptionId: rxId } });
    assert.ok(!row.tokenEnc.includes("kxrx2") && !row.tokenEnc.includes("kx_rec_p32"), "sealed at rest");
    const before = asked.length;
    assert.equal((await signoff(dispId)).status, 201);
    assert.equal(asked.length, before + 1, "sign-off asked Kiorx");
    assert.ok(asked.at(-1)!.includes("/api/v1/rx/verify?t=") && asked.at(-1)!.includes("&p="), "same verify call, with the pharmacy id");
    const c = await complete(dispId);
    assert.equal(c.status, 201, JSON.stringify(c.body));
    assert.equal(asked.length, before + 2, "completion asked again");
    const after = await t.prisma.kiorexRxToken.findUniqueOrThrow({ where: { prescriptionId: rxId } });
    assert.deepEqual([after.lastStatus, after.checks >= 2], ["ACTIVE", true]);
  });

  it("withdrawn at Kiorx after validation: sign-off is refused, the Rx is recorded as cancelled and flagged, nothing moves, and later steps refuse without asking again", async () => {
    verdict = { valid: true, status: "ACTIVE" };
    const { rxId, dispId, lot } = await acceptedOrder();
    const onHand = await ledgerOnHand(t.prisma, lot.id);
    verdict = { valid: false, status: "REVOKED" };
    const s = await signoff(dispId);
    assert.equal(s.status, 409); assert.equal(s.body.code, "RX_CANCELLED");
    const r = await rx(rxId);
    assert.deepEqual([r.status, r.erxState, r.erxReasonCode, r.needsReview], ["CANCELLED", "CANCELLED", "KIOREX_TOKEN_REVOKED", true]);
    assert.equal((await t.prisma.dispensing.findUniqueOrThrow({ where: { id: dispId } })).status, "RESERVED", "the pharmacist releases it the normal way");
    assert.equal(await ledgerOnHand(t.prisma, lot.id), onHand);
    const n = asked.length;
    verdict = { valid: true, status: "ACTIVE" }; // even if Kiorex said ACTIVE again, the recorded withdrawal stands
    const s2 = await signoff(dispId); assert.equal(s2.body.code, "RX_CANCELLED");
    assert.equal(asked.length, n, "the recorded withdrawal is enforced locally");
    assert.equal(await t.prisma.auditLog.count({ where: { orgId: f.orgId, action: "rx.kiorex_recheck_withdrawn", entityId: rxId } }), 1);
  });

  it("withdrawn between sign-off and completion: completion is refused before any payment or stock movement", async () => {
    verdict = { valid: true, status: "ACTIVE" };
    const { rxId, dispId, lot } = await acceptedOrder();
    assert.equal((await signoff(dispId)).status, 201);
    const onHand = await ledgerOnHand(t.prisma, lot.id);
    verdict = { valid: false, status: "REVOKED" };
    const c = await complete(dispId);
    assert.equal(c.status, 409); assert.equal(c.body.code, "RX_CANCELLED");
    assert.equal((await t.prisma.dispensing.findUniqueOrThrow({ where: { id: dispId } })).status, "SIGNED_OFF");
    assert.equal(await ledgerOnHand(t.prisma, lot.id), onHand, "no stock left");
    assert.equal(await t.prisma.sale.count({ where: { orgId: f.orgId, dispensing: { id: dispId } } }).catch(() => 0), 0);
    assert.equal((await rx(rxId)).erxState, "CANCELLED");
  });

  it("fail closed: Kiorex unreachable stops sign-off and completion (503) without recording a withdrawal; when it is back the same dispensing completes", async () => {
    verdict = { valid: true, status: "ACTIVE" };
    const { rxId, dispId } = await acceptedOrder();
    verdict = "down";
    const s = await signoff(dispId); assert.equal(s.status, 503); assert.equal(s.body.code, "RX_RECHECK_UNAVAILABLE");
    assert.equal((await rx(rxId)).erxState, null);
    verdict = { valid: true, status: "ACTIVE" };
    assert.equal((await signoff(dispId)).status, 201);
    verdict = "down";
    const c = await complete(dispId); assert.equal(c.status, 503); assert.equal(c.body.code, "RX_RECHECK_UNAVAILABLE");
    verdict = { valid: true, status: "ACTIVE" };
    assert.equal((await complete(dispId)).status, 201);
    assert.equal((await t.prisma.kiorexRxToken.findUniqueOrThrow({ where: { prescriptionId: rxId } })).lastStatus, "ACTIVE");
  });

  it("an expired or unrecognised token stops the step with its own code and does not mark the Rx cancelled", async () => {
    verdict = { valid: true, status: "ACTIVE" };
    const a = await acceptedOrder();
    verdict = { valid: false, status: "EXPIRED" };
    const e = await signoff(a.dispId); assert.equal(e.status, 409); assert.equal(e.body.code, "RX_EXPIRED_AT_KIOREX");
    verdict = { valid: false, status: "UNKNOWN" };
    const u = await signoff(a.dispId); assert.equal(u.status, 409); assert.equal(u.body.code, "RX_NOT_RECOGNISED");
    assert.equal((await rx(a.rxId)).erxState, null);
  });

  it("an order without a stored token (taken before this release) is not re-checked (nothing to ask with)", async () => {
    verdict = { valid: true, status: "ACTIVE" };
    const { rxId, dispId } = await acceptedOrder();
    await t.prisma.kiorexRxToken.delete({ where: { prescriptionId: rxId } });
    verdict = { valid: false, status: "REVOKED" };
    const n = asked.length;
    assert.equal((await signoff(dispId)).status, 201, "nothing to ask Kiorex with");
    assert.equal(asked.length, n);
  });
});
