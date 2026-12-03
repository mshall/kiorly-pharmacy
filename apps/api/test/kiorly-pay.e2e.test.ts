import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { signWebhook } from "@kiorex/contracts";
import type { ClientFetch } from "@kiorex/pay-contract/client";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { PspAdapter } from "../src/platform/adapters/psp.adapter";
import { KiorlyPayBillingCharge } from "../src/subscription/billing.port";
import { SubscriptionService } from "../src/subscription/subscription.service";

/**
 * Kiorly Pay WS5: the Pharmacy as a thin client of the Kiorex product payment API, end to end on a private synthetic database, against an in-process fake
 * of the API (the real one is kiorex-platform WS2; no provider, no network). Status comes only from signed product callbacks; the till waits for Kiorly
 * Pay's own answer and gives up (cancel, decline, refund a late success) when it is not final in time.
 */
const RUN = Date.now().toString(36);
const SECRET = "kp_callback_secret_test";
const SAAS = "kiorly-saas-tenant";
const ENV: Record<string, string> = { PAYMENT_MODE: "real", BILLING_MODE: "real", KIORLY_PAY_API_URL: "https://api.kiorex.example", KIORLY_PAY_PRODUCT_KEY: "kiorly-pharmacy", KIORLY_PAY_PRODUCT_SECRET: "kp_product_secret_test", KIORLY_PAY_CALLBACK_SECRET: SECRET, KIORLY_PAY_SAAS_ORG_ID: SAAS, PUBLIC_BASE_URL: "https://pharmacy.example", KIORLY_PAY_TILL_WAIT_MS: "600" };
const DAY = 86_400_000;
let apiSeq = 0;

/** In-process fake of the product API: records every call; the till outcome is configurable (SUCCEEDED, FAILED, or PROCESSING forever). */
function fakeApi() {
  const calls: { method: string; path: string; key?: string; body: any }[] = [];
  let till: "SUCCEEDED" | "FAILED" | "PROCESSING" = "SUCCEEDED";
  const intents = new Map<string, any>(); const links = new Map<string, unknown>();
  const f: ClientFetch = async (url, init) => {
    const path = new URL(url).pathname.replace("/api/v1/kiorly-pay/v1", "");
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method: init.method, path, key: init.headers["Idempotency-Key"], body });
    const id = `${RUN}_${++apiSeq}`;
    let out: unknown = { code: "PAYMENT_NOT_FOUND" }; let status = 404;
    if (path === "/payment-intents" && init.method === "POST") {
      status = 201;
      const pos = body.channel === "pos";
      out = { id: `pay_${id}`, status: pos ? till : "REQUIRES_ACTION", amount: body.amount, refundedMinor: 0, captureMode: "AUTO", subject: body.subject, nextAction: pos ? (till === "PROCESSING" ? { type: "pending", pollAfterMs: 500 } : { type: "none" }) : { type: "redirect", url: `https://checkout.kiorex.example/p/${id}`, method: "GET" }, createdAt: new Date().toISOString(), ...(till === "FAILED" && pos ? { lastFailure: { failureClass: "DECLINED_BY_ISSUER" } } : {}) };
      intents.set((out as { id: string }).id, out);
    } else if (/^\/payment-intents\/[^/]+$/.test(path) && init.method === "GET") { const x = intents.get(path.split("/")[2]!); if (x) { status = 200; out = x; } }
    else if (/^\/payment-intents\/[^/]+\/cancel$/.test(path)) { const x = intents.get(path.split("/")[2]!); if (x) { x.status = "CANCELED"; status = 200; out = x; } }
    else if (/^\/payment-intents\/[^/]+\/refunds$/.test(path)) { status = 201; out = { id: `rfd_${id}`, paymentId: path.split("/")[2], amountMinor: body.amountMinor, status: "REQUESTED" }; }
    else if (path === "/payment-links" && init.method === "POST") { status = 201; out = links.get(String(init.headers["Idempotency-Key"])) ?? { id: `lnk_${id}`, url: `https://pay.kiorex.example/pay/l/tok_${id}`, qr: `https://pay.kiorex.example/pay/l/tok_${id}`, expiresAt: new Date(Date.now() + body.expiresInSec * 1000).toISOString(), status: "ACTIVE", amount: body.amount, subject: body.subject, paymentId: null }; links.set(String(init.headers["Idempotency-Key"]), out); }
    else if (/^\/saved-methods\/[^/]+\/charges$/.test(path)) { status = 201; out = { id: `pay_${id}`, status: "PROCESSING", amount: body.amount, refundedMinor: 0, captureMode: "AUTO", subject: body.subject, nextAction: null, createdAt: new Date().toISOString() }; }
    return { status, text: async () => JSON.stringify(out) };
  };
  return { f, calls, setTill: (v: typeof till) => { till = v; } };
}

let seq = 0;
function callback(t: TestApp, type: "PaymentIntentStatusChanged" | "PaymentRefundStatusChanged", data: Record<string, unknown>, o: { secret?: string; eventId?: string; sequence?: number } = {}) {
  const eventId = o.eventId ?? `kpe_${RUN}_${++seq}`;
  const raw = JSON.stringify({ eventId, type, aggregateType: type === "PaymentIntentStatusChanged" ? "PaymentIntent" : "PaymentRefund", aggregateId: String(data.refundId ?? data.intentId), occurredAt: new Date().toISOString(), data: { sequence: o.sequence ?? ++seq, occurredAt: new Date().toISOString(), ...data } });
  const s = signWebhook({ secret: o.secret ?? SECRET, body: raw, eventType: type });
  return t.http.post("/api/v1/integration/v1/kiorly-pay/events").set({ "content-type": "application/json", ...s.headers }).send(raw).then((r) => ({ status: r.status, body: r.body, eventId }));
}
const intentEvt = (orgId: string, subject: { type: string; id: string }, intentId: string, status: string, amountMinor: number, extra: Record<string, unknown> = {}) =>
  ({ intentId, status, captureMode: "AUTO", capturedMinor: status === "SUCCEEDED" ? amountMinor : 0, refundedMinor: 0, merchantRef: { product: "PHARMACY", orgId }, subject, amountMinor, currency: "EGP", ...extra });

describe("Kiorly Pay WS5: Pharmacy payments through the product API (flag pharmacy.kiorly_pay)", () => {
  let t: TestApp, f: Fixture, g: Fixture, api: ReturnType<typeof fakeApi>;
  const saved: Record<string, string | undefined> = {};
  const flagOn = () => t.flags.setSnapshot({ product: "kiorly-pharmacy", version: Date.now(), generatedAt: new Date().toISOString(), flags: [{ key: "pharmacy.kiorly_pay", class: "Launch-locked", launchLocked: true, gateSatisfied: true, scopes: {}, values: { global: "ON" } }] } as never);
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); await openShift(t, f);
    await t.prisma.$executeRawUnsafe(`TRUNCATE TABLE "PlanPrice"`); await t.prisma.planPrice.create({ data: { edition: "PRO", marketCode: "EG", interval: "MONTHLY", currency: "EGP", amount: "100.00" } });
  });
  after(async () => { t.flags.setSnapshot(null); await t.prisma.$executeRawUnsafe(`TRUNCATE TABLE "PlanPrice"`); await t.close(); });
  beforeEach(() => { for (const k of Object.keys(ENV)) { saved[k] = process.env[k]; process.env[k] = ENV[k]; } api = fakeApi(); PspAdapter.fetchImpl = api.f; KiorlyPayBillingCharge.fetchImpl = api.f; flagOn(); });
  afterEach(() => { for (const k of Object.keys(ENV)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } PspAdapter.fetchImpl = undefined; KiorlyPayBillingCharge.fetchImpl = undefined; t.flags.setSnapshot(null); });

  const cashier = () => auth(f.users.cashier.token); const owner = () => auth(f.users.owner.token);
  async function otcItem(price = "40.00") { const d = await seedDrug(t, f, { price, brandName: `KP-OTC-${RUN}-${++seq}`, activeIngredient: `kp-otc-${RUN}-${seq}` }); await receive(t, f, { drugId: d.id, quantity: 50 }); return d; }
  const sell = (drugId: string, method: string, amount: string, k = key()) => t.http.post("/api/v1/pos/sales").set(cashier()).send({ branchId: f.branchId, idempotencyKey: k, lines: [{ drugId, quantity: 1 }], payments: [{ method, amount }] });
  async function creditCustomer(balance = 120) {
    const p = await t.prisma.patientRef.create({ data: { orgId: f.orgId, displayName: `KP Credit ${RUN}`, phone: "+201000000777", email: "kp.credit@example.test" } });
    const acc = await t.prisma.customerAccount.create({ data: { orgId: f.orgId, patientId: p.id, creditLimit: 1000, balance } });
    await t.prisma.customerCreditEntry.create({ data: { orgId: f.orgId, accountId: acc.id, kind: "CHARGE", amount: balance, createdBy: "t" } });
    return acc;
  }
  const balanceOf = async (id: string) => Number((await t.prisma.customerAccount.findUniqueOrThrow({ where: { id } })).balance);

  it("flag OFF (default): real mode declines a till card payment and refuses a new pay link without calling Kiorly Pay; cash and mock are unchanged", async () => {
    t.flags.setSnapshot(null);
    const d = await otcItem();
    const r = await sell(d.id, "CARD", "40.00");
    assert.equal(r.status, 402, JSON.stringify(r.body)); assert.match(r.body.message, /KIORLY_PAY_DISABLED/);
    const cash = await sell(d.id, "CASH", "50.00");
    assert.equal(cash.status, 201, JSON.stringify(cash.body));
    const acc = await creditCustomer();
    const l = await t.http.post(`/api/v1/pos/customers/${acc.id}/pay-link`).set(owner()).send({ amount: "10.00" });
    assert.deepEqual([l.status, l.body.code], [503, "KIORLY_PAY_DISABLED"]);
    assert.equal(api.calls.length, 0, "nothing reached the gateway");
    process.env.PAYMENT_MODE = "mock";
    const m = await sell(d.id, "CARD", "40.00");
    assert.equal(m.status, 201, JSON.stringify(m.body)); assert.match(m.body.sale.payments[0].reference, /^mockpsp_/);
    assert.equal(api.calls.length, 0);
  });

  it("till card: one signed intent (method family, channel pos, opaque subject, nothing clinical); a return asks for a refund settled only by its callback", async () => {
    const d = await otcItem();
    const k = `till-${RUN}-rx_secret_123`;
    const r = await sell(d.id, "CARD", "40.00", k);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const pay = r.body.sale.payments.find((p: { method: string }) => p.method === "CARD");
    const req = api.calls.find((c) => c.path === "/payment-intents")!;
    assert.equal(pay.reference, `pay_${RUN}_${apiSeq}`);
    assert.deepEqual({ ...req.body, subject: { type: req.body.subject.type } }, { merchantRef: { orgId: f.orgId }, subject: { type: "pharmacy_sale" }, amount: { amountMinor: 4000, currency: "EGP" }, captureMode: "AUTO", method: "card", channel: "pos" });
    assert.match(req.body.subject.id, /^[0-9a-f]{40}$/);
    for (const v of [d.brandName, "rx_secret_123", k, f.users.cashier.email]) assert.ok(!JSON.stringify(req).includes(v), `nothing clinical or personal goes to the gateway: ${v}`);
    const mirror = await t.prisma.kiorlyPayIntent.findUniqueOrThrow({ where: { id: pay.reference } });
    assert.deepEqual([mirror.purpose, mirror.status, mirror.tillOutcome, mirror.amountMinor], ["TILL", "SUCCEEDED", "CAPTURED", 4000]);

    // a return refunds through Kiorly Pay: asked now, settled by the signed callback
    const sale = (await t.http.get(`/api/v1/pos/sales/${r.body.sale.id}`).set(owner())).body;
    const ret = await t.http.post(`/api/v1/pos/sales/${sale.id}/returns`).set(owner()).send({ lines: [{ saleLineId: sale.lines[0].id, quantity: 1 }], reason: "customer return", refundMethod: "CARD", idempotencyKey: `ret-${RUN}` });
    assert.equal(ret.status, 201, JSON.stringify(ret.body));
    const rq = api.calls.find((c) => /\/refunds$/.test(c.path))!;
    assert.equal(rq.path, `/payment-intents/${pay.reference}/refunds`); assert.equal(rq.body.orgId, f.orgId); assert.ok(rq.body.amountMinor > 0);
    assert.match(rq.key!, /^rf:[0-9a-f]{40}$/); assert.ok(!rq.key!.includes(sale.id), "no sale id in the key");
    const refund = await t.prisma.kiorlyPayRefund.findFirstOrThrow({ where: { intentId: pay.reference } });
    assert.equal(refund.status, "REQUESTED");
    const subject = { type: "pharmacy_sale", id: mirror.subjectId };
    const ok = await callback(t, "PaymentRefundStatusChanged", { refundId: refund.id, intentId: pay.reference, status: "SUCCEEDED", merchantRef: { product: "PHARMACY", orgId: f.orgId }, subject, amountMinor: refund.amountMinor, currency: "EGP" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await t.prisma.kiorlyPayRefund.findUniqueOrThrow({ where: { id: refund.id } })).status, "SUCCEEDED");
    const dup = await callback(t, "PaymentRefundStatusChanged", { refundId: refund.id, intentId: pay.reference, status: "FAILED", merchantRef: { product: "PHARMACY", orgId: f.orgId }, subject, amountMinor: refund.amountMinor, currency: "EGP" }, { eventId: ok.eventId });
    assert.equal(dup.body.duplicate, true);
    assert.equal((await callback(t, "PaymentRefundStatusChanged", { refundId: refund.id, intentId: pay.reference, status: "FAILED", merchantRef: { product: "PHARMACY", orgId: f.orgId }, subject, amountMinor: refund.amountMinor, currency: "EGP" })).body.outcome, "IGNORED", "a refund finishes once");
    assert.ok(await t.prisma.kiorlyPayEvent.count({ where: { intentId: pay.reference } }) >= 2, "history kept");
  });

  it("till card: a decline is a decline; not final in time = cancelled, declined, and a late success is refunded in full on its signed callback", async () => {
    const d = await otcItem();
    api.setTill("FAILED");
    const no = await sell(d.id, "CARD", "40.00");
    assert.equal(no.status, 402); assert.match(no.body.message, /KIORLY_PAY_DECLINED_BY_ISSUER/);
    api.setTill("PROCESSING");
    const slow = await sell(d.id, "CARD", "40.00");
    assert.equal(slow.status, 402); assert.match(slow.body.message, /PAYMENT_PENDING/);
    const intentId = slow.body.details.reference as string;
    assert.ok(api.calls.some((c) => c.path === `/payment-intents/${intentId}/cancel`), "the till cancels what it stopped waiting for");
    const mirror = await t.prisma.kiorlyPayIntent.findUniqueOrThrow({ where: { id: intentId } });
    assert.equal(mirror.tillOutcome, "ABANDONED");
    const before = api.calls.length;
    const late = await callback(t, "PaymentIntentStatusChanged", intentEvt(f.orgId, { type: "pharmacy_sale", id: mirror.subjectId }, intentId, "SUCCEEDED", 4000), { sequence: 100 });
    assert.equal(late.status, 200, JSON.stringify(late.body));
    const refundCall = api.calls.slice(before).find((c) => c.path === `/payment-intents/${intentId}/refunds`)!;
    assert.equal(refundCall.body.amountMinor, 4000); assert.match(refundCall.key!, /^rf:[0-9a-f]{40}$/);
    assert.equal(await t.prisma.auditLog.count({ where: { orgId: f.orgId, action: "kiorly_pay.late_success_refunded", entityId: intentId } }), 1);
    // an older event never moves the state back
    const stale = await callback(t, "PaymentIntentStatusChanged", intentEvt(f.orgId, { type: "pharmacy_sale", id: mirror.subjectId }, intentId, "PROCESSING", 4000), { sequence: 50 });
    assert.equal(stale.body.outcome, "STALE");
    assert.equal((await t.prisma.kiorlyPayIntent.findUniqueOrThrow({ where: { id: intentId } })).status, "SUCCEEDED");
  });

  it("pay link: hosted checkout with no customer data; paid ONLY by the signed callback; refund pending until its callback; refused callbacks book nothing", async () => {
    const acc = await creditCustomer(120);
    const a = await t.http.post(`/api/v1/pos/customers/${acc.id}/pay-link`).set(owner()).send({ amount: "70.00" });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.equal(a.body.link.route, "KIORLY_PAY"); assert.match(a.body.link.payUrl, /^https:\/\/pay\.kiorex\.example\/pay\/l\//);
    assert.equal(a.body.link.providerRef, null, "the payment intent is named by the first callback"); assert.match(a.body.link.gatewayLinkId, /^lnk_/);
    const req = api.calls.find((c) => c.path === "/payment-links")!;
    const { expiresInSec, ...body } = req.body;
    assert.deepEqual(body, { merchantRef: { orgId: f.orgId }, subject: { type: "pharmacy_paylink", id: a.body.link.id }, amount: { amountMinor: 7000, currency: "EGP" }, method: "card" });
    assert.ok(expiresInSec > 71 * 3600, String(expiresInSec));
    for (const v of ["KP Credit", "+201000000777", "kp.credit@example.test"]) assert.ok(!JSON.stringify(req).includes(v), v);
    const subject = { type: "pharmacy_paylink", id: a.body.link.id }; const intentId = `pay_link_${RUN}_${++seq}`; // the payer's payment, created by Kiorly Pay when the link is opened

    assert.equal((await callback(t, "PaymentIntentStatusChanged", intentEvt(f.orgId, subject, intentId, "SUCCEEDED", 7000), { secret: "wrong" })).status, 401);
    // the platform merges its two Content-Type headers into "application/json, application/json": the raw bytes are still what is verified
    { const raw = JSON.stringify({ eventId: `kpe_${RUN}_ct`, type: "PaymentIntentStatusChanged", aggregateType: "PaymentIntent", aggregateId: intentId, occurredAt: new Date().toISOString(), data: { ...intentEvt(f.orgId, subject, intentId, "PROCESSING", 7000), sequence: 1, occurredAt: new Date().toISOString() } });
      const sg = signWebhook({ secret: SECRET, body: raw, eventType: "PaymentIntentStatusChanged" });
      const r = await t.http.post("/api/v1/integration/v1/kiorly-pay/events").set({ ...sg.headers, "content-type": "application/json, application/json" }).send(raw);
      assert.equal(r.status, 200, JSON.stringify(r.body)); }
    const cross = await callback(t, "PaymentIntentStatusChanged", intentEvt(g.orgId, subject, intentId, "SUCCEEDED", 7000));
    assert.deepEqual([cross.status, cross.body.code], [422, "MERCHANT_MISMATCH"]);
    const lab = await callback(t, "PaymentIntentStatusChanged", { ...intentEvt(f.orgId, subject, intentId, "SUCCEEDED", 7000), merchantRef: { product: "LAB", orgId: f.orgId } });
    assert.deepEqual([lab.status, lab.body.code], [422, "NOT_A_PHARMACY_PAYMENT"]);
    assert.equal(await balanceOf(acc.id), 120, "refused callbacks book nothing");
    const paid = await callback(t, "PaymentIntentStatusChanged", intentEvt(f.orgId, subject, intentId, "SUCCEEDED", 7000));
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    assert.equal(await balanceOf(acc.id), 50);
    await callback(t, "PaymentIntentStatusChanged", intentEvt(f.orgId, subject, intentId, "SUCCEEDED", 7000));
    assert.equal(await balanceOf(acc.id), 50, "booked once");
    const other = await callback(t, "PaymentIntentStatusChanged", intentEvt(f.orgId, subject, `pay_someone_else_${RUN}`, "SUCCEEDED", 7000));
    assert.deepEqual([other.status, other.body.code], [422, "REFERENCE_MISMATCH"]);

    const rf = await t.http.post(`/api/v1/pos/pay-links/${a.body.link.id}/refund`).set(owner()).send({ amount: "20.00", reason: "partial" });
    assert.deepEqual([rf.status, rf.body.pending, rf.body.link.status], [201, true, "REFUND_PENDING"]);
    assert.equal(await balanceOf(acc.id), 50, "not booked until Kiorly Pay confirms");
    const early = await callback(t, "PaymentRefundStatusChanged", { refundId: `rfd_unknown_${RUN}`, intentId, status: "SUCCEEDED", merchantRef: { product: "PHARMACY", orgId: f.orgId }, subject, amountMinor: 100, currency: "EGP" });
    assert.deepEqual([early.status, early.body.code], [503, "REFUND_NOT_YET_RECORDED"]);
    assert.equal(await t.prisma.kiorlyPayEvent.count({ where: { eventId: early.eventId } }), 0, "a refused event is not recorded as seen");
    const r1 = await callback(t, "PaymentRefundStatusChanged", { refundId: rf.body.link.refundRef, intentId, status: "SUCCEEDED", merchantRef: { product: "PHARMACY", orgId: f.orgId }, subject, amountMinor: 2000, currency: "EGP" });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.equal(await balanceOf(acc.id), 70);
  });

  it("with the flag switched OFF afterwards, a payment already made stays serviceable: its callbacks apply and its refund goes through Kiorly Pay", async () => {
    const acc = await creditCustomer(100);
    const a = (await t.http.post(`/api/v1/pos/customers/${acc.id}/pay-link`).set(owner()).send({ amount: "30.00" })).body;
    t.flags.setSnapshot(null);
    const subject = { type: "pharmacy_paylink", id: a.link.id }; const intentId = `pay_link_${RUN}_${++seq}`;
    assert.equal((await callback(t, "PaymentIntentStatusChanged", intentEvt(f.orgId, subject, intentId, "SUCCEEDED", 3000))).status, 200);
    assert.equal(await balanceOf(acc.id), 70);
    const rf = await t.http.post(`/api/v1/pos/pay-links/${a.link.id}/refund`).set(owner()).send({ amount: "10.00" });
    assert.equal(rf.status, 201, JSON.stringify(rf.body)); assert.equal(rf.body.pending, true);
    assert.ok(api.calls.some((c) => c.path === `/payment-intents/${intentId}/refunds`));
  });

  it("renewal (model C): charged to the Kiorly SaaS merchant, pending until the signed callback, then paid once; never the pharmacy's books", async () => {
    const svc = t.app.get(SubscriptionService);
    const h = await seedTenant(t, { edition: "PRO" });
    await t.http.put("/api/v1/subscription/payment-method").set(auth(h.users.owner.token)).send({ tokenRef: "pmt_saved_1", brand: "Visa", last4: "4242", expMonth: 12, expYear: 2030 });
    await svc.ensure(h.orgId);
    await t.prisma.orgSubscription.update({ where: { orgId: h.orgId }, data: { currentPeriodEnd: new Date(Date.now() - DAY), currentPeriodStart: new Date(Date.now() - 31 * DAY) } });
    await svc.runDaily();
    const inv = await t.prisma.subscriptionInvoice.findFirstOrThrow({ where: { orgId: h.orgId } });
    assert.equal(inv.status, "ISSUED", "pending: not paid by the charge answer");
    const c = api.calls.find((x) => x.path === "/saved-methods/pmt_saved_1/charges")!;
    assert.deepEqual(c.body, { orgId: SAAS, customer: { orgRef: h.orgId }, amount: { amountMinor: 10000, currency: "EGP" }, initiator: "MIT", subject: { type: "pharmacy_subscription_invoice", id: inv.id } });
    const own = await callback(t, "PaymentIntentStatusChanged", intentEvt(h.orgId, { type: "pharmacy_subscription_invoice", id: inv.id }, inv.providerRef!, "SUCCEEDED", 10000));
    assert.deepEqual([own.status, own.body.code], [422, "MERCHANT_MISMATCH"], "a renewal paid to the pharmacy's own merchant is refused");
    const ok = await callback(t, "PaymentIntentStatusChanged", intentEvt(SAAS, { type: "pharmacy_subscription_invoice", id: inv.id }, inv.providerRef!, "SUCCEEDED", 10000));
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await t.prisma.subscriptionInvoice.findUniqueOrThrow({ where: { id: inv.id } })).status, "PAID");
    assert.ok((await t.prisma.orgSubscription.findUniqueOrThrow({ where: { orgId: h.orgId } })).currentPeriodEnd > new Date());
    assert.equal(await t.prisma.customerCreditEntry.count({ where: { orgId: h.orgId } }), 0);
  });
});
