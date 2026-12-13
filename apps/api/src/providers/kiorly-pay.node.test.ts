import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ClientFetch } from "@kiorly/pay-contract/client";
import { KiorlyPayPaymentProvider, TILL_METHOD_FAMILY, apiKey, fromMinor, kiorlyPayClient, kiorlyPayConfig, kiorlyPayProblems, saleSubjectId, toMinor } from "./kiorly-pay";
import { paymentProvider } from "./payment-provider";
import { KiorlyPayBillingCharge } from "@kiorly/commerce-kernel";
import { isRenewalConfigError, kiorlyPayRenewalCall, renewalCharge } from "../subscription/renewal-charge";
import { ProviderError } from "./http";
import { CONTROL_PLANE_PRODUCT_KEY_HEADER } from "@kiorly/contracts";

/** Kiorly Pay WS5: the Pharmacy as a thin client of the product payment API, against a recorded fake of the API (no network, no provider). */
const ENV = { PAYMENT_MODE: "real", KIORLY_PAY_API_URL: "https://api.kiorex.example", KIORLY_PAY_PRODUCT_KEY: "kiorly-pharmacy", KIORLY_PAY_PRODUCT_SECRET: "kp_product_secret_test", KIORLY_PAY_CALLBACK_SECRET: "kp_cb", KIORLY_PAY_SAAS_ORG_ID: "kiorly-saas", PUBLIC_BASE_URL: "https://pharmacy.example" };
interface Call { url: string; method: string; headers: Record<string, string>; body: any }
function api(...replies: Array<{ status?: number; json?: unknown } | Error>) {
  const calls: Call[] = [];
  const f: ClientFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const r = replies.shift() ?? { json: {} };
    if (r instanceof Error) throw r;
    return { status: r.status ?? 200, text: async () => JSON.stringify(r.json ?? {}) };
  };
  return { f, calls };
}
const intent = (o: Record<string, unknown> = {}) => ({ id: "pay_1", status: "REQUIRES_ACTION", amount: { amountMinor: 15000, currency: "EGP" }, refundedMinor: 0, captureMode: "AUTO", subject: { type: "pharmacy_paylink", id: "pl_1" }, nextAction: { type: "redirect", url: "https://checkout.kiorex.example/p/1", method: "GET" }, createdAt: "2026-12-03T00:00:00Z", ...o });
const provider = (f: ClientFetch) => { const cfg = kiorlyPayConfig(ENV); return new KiorlyPayPaymentProvider(kiorlyPayClient(cfg, f), cfg); };

describe("Kiorly Pay product client (model A pay links and refunds)", () => {
  it("a pay link is a signed Kiorly Pay payment link for the pharmacy's organisation with an opaque subject and nothing else about the customer", async () => {
    const t = api({ status: 201, json: { id: "lnk_1", url: "https://pay.kiorex.example/pay/l/tok1", qr: "https://pay.kiorex.example/pay/l/tok1", expiresAt: "2026-12-07T00:00:00Z", status: "ACTIVE", paymentId: null } });
    const r = await provider(t.f).createPayLink({ orgId: "org_ph_1", amount: "150.00", currency: "EGP", reference: "pl_1", description: "Account balance Synthetic Patient amoxicillin", idempotencyKey: "paylink:acc_1:3f0e", expiresAt: new Date(Date.now() + 72 * 3600_000).toISOString(), customer: { name: "Synthetic Patient", phone: "+201000000001", email: "p@example.test" } });
    assert.deepEqual(r, { providerRef: "", payUrl: "https://pay.kiorex.example/pay/l/tok1", status: "PENDING", gatewayLinkId: "lnk_1" });
    const c = t.calls[0]!;
    assert.equal(c.url, "https://api.kiorex.example/api/v1/kiorly-pay/v1/payment-links");
    assert.equal(c.headers["Idempotency-Key"], "paylink:acc_1:3f0e");
    assert.equal(c.headers[CONTROL_PLANE_PRODUCT_KEY_HEADER] ?? c.headers[CONTROL_PLANE_PRODUCT_KEY_HEADER.toLowerCase()], "kiorly-pharmacy");
    assert.ok(Object.keys(c.headers).some((h) => /signature/i.test(h)), "product-key HMAC signature");
    const { expiresInSec, ...rest } = c.body;
    assert.deepEqual(rest, { merchantRef: { orgId: "org_ph_1" }, subject: { type: "pharmacy_paylink", id: "pl_1" }, amount: { amountMinor: 15000, currency: "EGP" }, method: "card" });
    assert.ok(expiresInSec > 71 * 3600 && expiresInSec <= 72 * 3600, String(expiresInSec));
    const wire = JSON.stringify(c);
    for (const phi of ["Synthetic Patient", "+201000000001", "p@example.test", "amoxicillin", "Account balance", "kp_product_secret_test"]) assert.ok(!wire.includes(phi), `nothing clinical or personal leaves the Pharmacy: ${phi}`);
  });
  it("a refund is asked of Kiorly Pay and stays PENDING until the signed callback", async () => {
    const t = api({ status: 201, json: { id: "rfd_1", paymentId: "pay_1", amountMinor: 5000, status: "SUCCEEDED" } });
    assert.deepEqual(await provider(t.f).refund({ orgId: "org_ph_1", providerRef: "pay_1", amount: "50.00", currency: "EGP", reason: "duplicate", idempotencyKey: "refund:pl_1:50" }), { providerRef: "rfd_1", status: "PENDING" });
    assert.equal(t.calls[0]!.url, "https://api.kiorex.example/api/v1/kiorly-pay/v1/payment-intents/pay_1/refunds");
    assert.deepEqual(t.calls[0]!.body, { orgId: "org_ph_1", amountMinor: 5000, reason: "duplicate" });
  });
  it("API errors keep their code; no hosted checkout is an error; the link provider never charges a card token; mock mode is untouched", async () => {
    await assert.rejects(() => provider(api({ status: 422, json: { code: "NO_ELIGIBLE_PROVIDER", message: "none" } }).f).createPayLink({ orgId: "o", amount: "1.00", currency: "EGP", reference: "pl", description: "d", idempotencyKey: "k-12345678" }), (e: ProviderError) => e.code === "NO_ELIGIBLE_PROVIDER" && e.httpStatus === 422 && !e.retryable);
    await assert.rejects(() => provider(api({ status: 201, json: { id: "lnk_x" } }).f).createPayLink({ orgId: "o", amount: "1.00", currency: "EGP", reference: "pl", description: "d", idempotencyKey: "k-12345678" }), (e: ProviderError) => e.code === "BAD_RESPONSE");
    const t = api(); await assert.rejects(() => provider(t.f).charge({ amount: "1.00", currency: "EGP", method: "CARD", reference: "r", idempotencyKey: "k", cardToken: "tok_ok" }), (e: ProviderError) => e.code === "UNSUPPORTED"); assert.equal(t.calls.length, 0);
    assert.equal(paymentProvider({}).name, "mock");
    assert.equal(paymentProvider(ENV, api().f).name, "kiorly-pay");
  });
  it("money: integer minor units with the ISO 4217 exponent; idempotency keys fit the API pattern", () => {
    assert.equal(toMinor("150.00", "EGP"), 15000); assert.equal(toMinor("150", "EGP"), 15000); assert.equal(toMinor("1.5", "EGP"), 150);
    assert.equal(toMinor("1.234", "KWD"), 1234); assert.equal(toMinor("500", "JPY"), 500);
    assert.throws(() => toMinor("1.005", "EGP"), (e: ProviderError) => e.code === "INVALID_AMOUNT"); assert.throws(() => toMinor("-1", "EGP"));
    assert.equal(fromMinor(15000, "EGP"), "150.00"); assert.equal(fromMinor(1234, "KWD"), "1.234"); assert.equal(fromMinor(500, "JPY"), "500");
    assert.equal(apiKey("paylink:inv_1:3f0e"), "paylink:inv_1:3f0e");
    assert.match(apiKey("my key / with spaces"), /^ph:[0-9a-f]{48}$/); assert.equal(apiKey("x y"), apiKey("x y"));
  });
  it("configuration problems name variables, never values, and refuse leftover direct-provider settings", () => {
    assert.deepEqual(kiorlyPayProblems(ENV), []);
    const p = kiorlyPayProblems({ PAYMENT_MODE: "real", KIORLY_PAY_PRODUCT_SECRET: "kp_product_secret_test", PAYMENT_API_KEY: "egy_sk_live_x" });
    for (const n of ["KIORLY_PAY_API_URL", "KIORLY_PAY_PRODUCT_KEY", "KIORLY_PAY_CALLBACK_SECRET", "PAYMENT_API_KEY"]) assert.ok(p.some((x) => x.includes(n)), n);
    assert.ok(!p.join("|").includes("kp_product_secret_test") && !p.join("|").includes("egy_sk_live_x"));
    assert.ok(kiorlyPayProblems({ ...ENV, NODE_ENV: "production", KIORLY_PAY_API_URL: "http://api.kiorex.example" }).some((x) => x.includes("https")));
  });
});

describe("Kiorly Pay renewal charge (model C, SaaS)", () => {
  const req = { orgId: "org_ph_1", tokenRef: "pmt_1", amountMinor: 99000, currency: "EGP", invoiceId: "subinv_1", idempotencyKey: "renew:org_ph_1:2026-12-01" };
  const charge = (t: ReturnType<typeof api>, on = true) => new KiorlyPayBillingCharge(kiorlyPayRenewalCall(ENV, t.f), async () => on, { isConfigError: isRenewalConfigError });
  it("charges the saved method for the Kiorly SaaS merchant (MIT), never the pharmacy's merchant, and is only ever pending", async () => {
    const t = api({ status: 201, json: intent({ id: "pay_saas_1", status: "PROCESSING", nextAction: null, subject: { type: "pharmacy_subscription_invoice", id: "subinv_1" } }) });
    assert.deepEqual(await charge(t).charge(req), { providerRef: "pay_saas_1", status: "pending" });
    const c = t.calls[0]!;
    assert.equal(c.url, "https://api.kiorex.example/api/v1/kiorly-pay/v1/saved-methods/pmt_1/charges");
    assert.deepEqual(c.body, { orgId: "kiorly-saas", customer: { orgRef: "org_ph_1" }, amount: { amountMinor: 99000, currency: "EGP" }, initiator: "MIT", subject: { type: "pharmacy_subscription_invoice", id: "subinv_1" } });
    assert.equal(c.headers["Idempotency-Key"], "renew:org_ph_1:2026-12-01");
    assert.ok(Object.keys(c.headers).some((h) => /signature/i.test(h)));
  });
  it("a definite refusal fails the renewal; an unknown outcome stays pending; our own mistakes and a closed flag throw", async () => {
    assert.deepEqual(await charge(api({ status: 409, json: { code: "MIT_CONSENT_MISSING" } })).charge(req), { providerRef: "", status: "failed" });
    assert.deepEqual(await charge(api({ status: 201, json: intent({ status: "FAILED" }) })).charge(req), { providerRef: "pay_1", status: "failed" });
    assert.deepEqual(await charge(api({ status: 503, json: { code: "UNAVAILABLE" } })).charge(req), { providerRef: "", status: "pending" });
    assert.deepEqual(await charge(api(new Error("socket hang up"))).charge(req), { providerRef: "", status: "pending" });
    await assert.rejects(() => charge(api({ status: 401, json: { code: "UNKNOWN_PRODUCT_KEY" } })).charge(req), /UNKNOWN_PRODUCT_KEY/);
    const off = api(); await assert.rejects(() => charge(off, false).charge(req), (e: { code?: string }) => e.code === "KIORLY_PAY_DISABLED"); assert.equal(off.calls.length, 0);
    await assert.rejects(() => new KiorlyPayBillingCharge(kiorlyPayRenewalCall({ ...ENV, KIORLY_PAY_SAAS_ORG_ID: "" }, api().f), async () => true, { isConfigError: isRenewalConfigError }).charge(req), (e: ProviderError) => e.code === "NOT_CONFIGURED");
    const mock = api(); assert.deepEqual(await renewalCharge(async () => true, {}).charge(req), { providerRef: `mock_${req.idempotencyKey}`, status: "succeeded" }); assert.equal(mock.calls.length, 0, "BILLING_MODE unset = the kernel mock, no network");
  });
});

describe("no payment provider code or credential is left in the Pharmacy (mandate section 7)", () => {
  it("no vendor wire format, provider URL or psp-vendors import under src", () => {
    const files: string[] = [];
    const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) { if (n !== "generated") walk(p); } else if (/\.ts$/.test(n) && !/\.test\.ts$/.test(n)) files.push(p); } };
    walk(join(__dirname, ".."));
    const bad = files.filter((f) => /@kiorly\/pay-contract\/psp-vendors|accept\.paymob\.com|atfawry\.com|api\.stripe\.com|paymobIntentionBody|fawryCheckoutUrl/.test(readFileSync(f, "utf8")));
    assert.deepEqual(bad, []);
  });
});

describe("till methods and subjects (model A, channel pos)", () => {
  it("card, wallet, InstaPay and Fawry ask for a method family; cash, credit and loyalty never reach the gateway", () => {
    assert.deepEqual(TILL_METHOD_FAMILY, { CARD: "card", WALLET: "wallet", INSTAPAY: "bank_transfer", FAWRY: "cash_reference" });
    for (const m of ["CASH", "CUSTOMER_CREDIT", "LOYALTY_POINTS", "KIOREX_PREPAID"]) assert.equal(TILL_METHOD_FAMILY[m], undefined, m);
  });
  it("a till subject is an opaque digest: no sale, dispensing or prescription id leaves the Pharmacy", () => {
    const id = saleSubjectId("org_ph_1", "disp:rx_123:pay:0");
    assert.match(id, /^[0-9a-f]{40}$/); assert.ok(!id.includes("rx_123"));
    assert.equal(id, saleSubjectId("org_ph_1", "disp:rx_123:pay:0")); assert.notEqual(id, saleSubjectId("org_ph_2", "disp:rx_123:pay:0"));
  });
});
