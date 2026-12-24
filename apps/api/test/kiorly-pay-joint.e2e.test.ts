import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/**
 * Joint run, Kiorly Pay WS5 Pharmacy x WS2 platform (no fake on either side). Skipped unless KIORLY_PAY_JOINT_URL is set. The platform side runs pay-core's
 * fixtures in kiorly-marketplace (test/joint-pharmacy-ws5.int.spec.ts in a private worktree; recipe in Docs/KIORLY_PAY.md): KX_PAY_ORCHESTRATION=true, a
 * STANDALONE merchant for this run's pharmacy organisation on the synthetic provider account, and a product callback to this process. The two sides meet
 * through files: this side writes its organisation id, the platform writes when it is ready, this side writes when it is done.
 *
 * What it proves end to end: the Pharmacy's signed product-key requests are accepted by the real product API; a till card payment is authorised by the real
 * orchestration (synthetic provider approval) and recorded at the till; real signed PaymentIntentStatusChanged / PaymentRefundStatusChanged callbacks from the
 * platform outbox verify with the Pharmacy's callback secret and move the Pharmacy's state (pay link paid, refunds settled).
 */
const URL_ = process.env.KIORLY_PAY_JOINT_URL;
const ORG_FILE = process.env.JOINT_ORG_FILE ?? ""; const READY = process.env.JOINT_READY_FILE ?? ""; const DONE = process.env.JOINT_DONE_FILE ?? "";
const PORT = Number(process.env.JOINT_PHARMACY_PORT ?? 3198);
const SYNTH = process.env.SYNTHETIC_PSP_SECRET ?? "synthetic-dev-secret-not-for-production"; // the platform's dev constant for its synthetic provider (not a credential)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v as T; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(250); }
}

(URL_ ? describe : describe.skip)("joint run: Pharmacy WS5 against the real platform product API", () => {
  let t: TestApp, f: Fixture;
  const evidence: Record<string, unknown> = { at: new Date().toISOString() };
  before(async () => {
    Object.assign(process.env, { PAYMENT_MODE: "real", KIORLY_PAY_API_URL: URL_, KIORLY_PAY_PRODUCT_KEY: "ff_kiorly-pharmacy_dev", KIORLY_PAY_PRODUCT_SECRET: process.env.JOINT_PRODUCT_SECRET ?? "ff_dev_secret_change_me", KIORLY_PAY_CALLBACK_SECRET: process.env.JOINT_CB_SECRET, KIORLY_PAY_TILL_WAIT_MS: "8000", PUBLIC_BASE_URL: "https://pharmacy.joint.invalid" });
    t = await bootApp(); f = await seedTenant(t); await openShift(t, f);
    const { kiorlyPayConfig } = await import("../src/providers/kiorly-pay");
    assert.ok(process.env.JOINT_CB_SECRET && kiorlyPayConfig().callbackSecrets[0] === process.env.JOINT_CB_SECRET, `callback secret configured (${kiorlyPayConfig().callbackSecrets.length} secrets)`);
    t.flags.setSnapshot({ product: "kiorly-pharmacy", version: Date.now(), generatedAt: new Date().toISOString(), flags: [{ key: "pharmacy.kiorly_pay", class: "Launch-locked", launchLocked: true, gateSatisfied: true, scopes: {}, values: { global: "ON" } }] } as never);
    await t.app.listen(PORT, "127.0.0.1");
    writeFileSync(ORG_FILE, f.orgId);
    await until("platform ready", async () => existsSync(READY), 300_000);
  });
  after(async () => { writeFileSync(`${DONE}.pharmacy.json`, JSON.stringify(evidence, null, 1)); writeFileSync(DONE, "done"); t.flags.setSnapshot(null); await t.close(); });
  const owner = () => auth(f.users.owner.token);
  const synthCapture = (intentId: string, amountMinor: number) => {
    const ev = JSON.stringify({ eventId: `cap_${intentId}`, type: "payment.captured", pspRef: `syn_acct_synth_eg_${intentId}`, paymentId: intentId, amountMinor, currency: "EGP", occurredAt: new Date().toISOString() });
    return fetch(`${URL_}/api/v1/pay/webhooks/synth`, { method: "POST", headers: { "content-type": "application/json", "x-synthetic-signature": createHmac("sha256", SYNTH).update(ev).digest("hex") }, body: ev });
  };

  it("till card payment: authorised by the real orchestration, recorded at the till, confirmed by the signed callback; a return is refunded and settled by callback", async () => {
    const d = await seedDrug(t, f, { price: "40.00", brandName: `Joint-OTC-${Date.now()}`, activeIngredient: `joint-otc-${Date.now()}` }); await receive(t, f, { drugId: d.id, quantity: 20 });
    const s = await t.http.post("/api/v1/pos/sales").set(auth(f.users.cashier.token)).send({ branchId: f.branchId, idempotencyKey: key(), lines: [{ drugId: d.id, quantity: 1 }], payments: [{ method: "CARD", amount: "40.00" }] });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    const intentId = s.body.sale.payments.find((p: { method: string }) => p.method === "CARD").reference as string;
    assert.match(intentId, /^pay_/);
    const mirror = await t.prisma.kiorlyPayIntent.findUniqueOrThrow({ where: { id: intentId } });
    assert.deepEqual([mirror.status, mirror.tillOutcome], ["SUCCEEDED", "CAPTURED"]);
    const cb = await until("signed SUCCEEDED callback for the till payment", () => t.prisma.kiorlyPayEvent.findFirst({ where: { intentId, status: "SUCCEEDED", type: "PaymentIntentStatusChanged" } }));
    evidence.till = { intentId, callbackEventId: cb.eventId, sequence: cb.sequence };
    const sale = (await t.http.get(`/api/v1/pos/sales/${s.body.sale.id}`).set(owner())).body;
    const ret = await t.http.post(`/api/v1/pos/sales/${sale.id}/returns`).set(owner()).send({ lines: [{ saleLineId: sale.lines[0].id, quantity: 1 }], reason: "joint run return", refundMethod: "CARD", idempotencyKey: key() });
    assert.equal(ret.status, 201, JSON.stringify(ret.body));
    const refund = await t.prisma.kiorlyPayRefund.findFirstOrThrow({ where: { intentId } });
    const settled = await until("signed refund callback", async () => { const r = await t.prisma.kiorlyPayRefund.findUnique({ where: { id: refund.id } }); return r && r.status !== "REQUESTED" ? r : null; });
    assert.equal(settled.status, "SUCCEEDED");
    evidence.tillRefund = { refundId: refund.id, status: settled.status, amountMinor: settled.amountMinor };
  });

  it("pay link: real hosted checkout; paid only when the platform's signed callback arrives; refund settled by callback", async () => {
    const p = await t.prisma.patientRef.create({ data: { orgId: f.orgId, displayName: "Joint Credit", phone: "+201000000888" } });
    const acc = await t.prisma.customerAccount.create({ data: { orgId: f.orgId, patientId: p.id, creditLimit: 1000, balance: 100 } });
    await t.prisma.customerCreditEntry.create({ data: { orgId: f.orgId, accountId: acc.id, kind: "CHARGE", amount: 100, createdBy: "joint" } });
    const bal = async () => Number((await t.prisma.customerAccount.findUniqueOrThrow({ where: { id: acc.id } })).balance);
    const a = await t.http.post(`/api/v1/pos/customers/${acc.id}/pay-link`).set(owner()).send({ amount: "70.00" });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.equal(a.body.link.route, "KIORLY_PAY"); assert.match(a.body.link.payUrl, /\/pay\/l\/[^/]+$/);
    assert.equal(await bal(), 100, "creating the link pays nothing");
    // the payer opens the link: the platform redeems the token and starts one orchestrated payment for it (subject = this pay link)
    const token = new URL(a.body.link.payUrl).pathname.split("/").pop()!;
    const co = await fetch(`${URL_}/api/v1/pay/l/${token}/checkout`, { method: "POST" });
    const coBody = await co.json() as { paymentId?: string; id?: string };
    assert.ok(co.ok, `link checkout ${co.status} ${JSON.stringify(coBody)}`);
    const intentId = (coBody.paymentId ?? coBody.id)!;
    const cap = await synthCapture(intentId, 7000);
    assert.ok(cap.ok, `synthetic capture accepted by the platform (${cap.status})`);
    await until("balance paid by the signed callback", async () => (await bal()) === 30);
    assert.equal((await t.prisma.payLink.findUniqueOrThrow({ where: { id: a.body.link.id } })).providerRef, intentId, "the callback named the payment");
    const rf = await t.http.post(`/api/v1/pos/pay-links/${a.body.link.id}/refund`).set(owner()).send({ amount: "20.00", reason: "joint run refund" });
    assert.deepEqual([rf.status, rf.body.pending], [201, true], JSON.stringify(rf.body));
    await until("refund booked by the signed callback", async () => (await bal()) === 50);
    evidence.payLink = { intentId, payUrlHost: new URL(a.body.link.payUrl).host, refundRef: rf.body.link.refundRef, events: await t.prisma.kiorlyPayEvent.count({ where: { intentId } }) };
  });
});
