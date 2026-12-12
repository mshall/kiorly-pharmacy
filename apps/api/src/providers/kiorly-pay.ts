import { createHash } from "node:crypto";
import { payRedirectAllowed } from "../common/pay-redirect-allowlist";
import { signControlPlaneRequest } from "@kiorly/contracts";
import { createPayClient, currencyExponent, IDEMPOTENCY_KEY_PATTERN, KIORLY_PAY_API_BASE_PATH, PayApiError, type ClientFetch, type PayClient, type PaymentIntentView, type ServedMethodFamily } from "@kiorly/pay-contract/client";
import { ProviderError } from "./http";
import type { ChargeRequest, ChargeResult, PayLinkRequest, PayLinkResult, RefundRequest, RefundResult } from "./provider-types";
import type { PaymentProvider } from "./payment-provider";

/**
 * Kiorly Pay WS5 (mandate sections 7, 18, 21, 32): the Pharmacy is a thin client of the Kiorex product payment API (`@kiorly/pay-contract/client`,
 * base /api/v1/kiorly-pay/v1, product-key HMAC, Idempotency-Key on every POST). The Pharmacy holds NO provider code, provider credential or card data:
 * it sends a merchant reference, an opaque subject id, an integer amount and a method family; Kiorly Pay routes. Nothing clinical goes to the gateway:
 * no prescription, dispensing, product or patient value, no description and no metadata.
 *
 * Operating models are kept apart by merchant (the control plane gives each merchant its model and its ledger book):
 *   A, standalone: merchantRef.orgId = the pharmacy's organisation. Till card / wallet payments (subject pharmacy_sale:<digest>) and customer-credit
 *      pay links (subject pharmacy_paylink:<PayLink id>); book into the pharmacy's own records.
 *   B, marketplace: Kiorex orders are paid at Kiorex checkout (platform merchant flows); the Pharmacy never charges them.
 *   C, SaaS renewal: merchantRef.orgId = KIORLY_PAY_SAAS_ORG_ID (Kiorly's SaaS tenant); subject pharmacy_subscription_invoice:<invoice id>; never the
 *      pharmacy's ledger.
 * Cash, customer credit, loyalty points and POS-terminal recording stay local.
 *
 * Env (names only in logs): KIORLY_PAY_API_URL, KIORLY_PAY_PRODUCT_KEY, KIORLY_PAY_PRODUCT_SECRET, KIORLY_PAY_CALLBACK_SECRET (+ _PREVIOUS for rotation),
 * KIORLY_PAY_SAAS_ORG_ID, KIORLY_PAY_RETURN_URL (defaults to PUBLIC_BASE_URL), KIORLY_PAY_TILL_WAIT_MS (default 8000). Values come from the secret store at deploy.
 */
export const KIORLY_PAY_FLAG = "pharmacy.kiorly_pay";
export const SUBJECT_SALE = "pharmacy_sale";
export const SUBJECT_PAYLINK = "pharmacy_paylink";
export const SUBJECT_SAAS_INVOICE = "pharmacy_subscription_invoice";
/** The contract product code Kiorly Pay puts in merchantRef.product for the Pharmacy's product key. */
export const CONTRACT_PRODUCT_PHARMACY = "PHARMACY";

type Env = Record<string, string | undefined>;
const clean = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);

export interface KiorlyPayConfig { apiUrl?: string; productKey?: string; productSecret?: string; callbackSecrets: string[]; saasOrgId?: string; returnUrl?: string; timeoutMs: number; tillWaitMs: number }
export function kiorlyPayConfig(env: Env = process.env): KiorlyPayConfig {
  return {
    apiUrl: clean(env.KIORLY_PAY_API_URL)?.replace(/\/+$/, ""),
    productKey: clean(env.KIORLY_PAY_PRODUCT_KEY),
    productSecret: clean(env.KIORLY_PAY_PRODUCT_SECRET),
    callbackSecrets: [clean(env.KIORLY_PAY_CALLBACK_SECRET), clean(env.KIORLY_PAY_CALLBACK_SECRET_PREVIOUS)].filter((x): x is string => !!x),
    saasOrgId: clean(env.KIORLY_PAY_SAAS_ORG_ID),
    returnUrl: clean(env.KIORLY_PAY_RETURN_URL) ?? clean(env.PUBLIC_BASE_URL),
    timeoutMs: Number(clean(env.KIORLY_PAY_TIMEOUT_MS) ?? 15000) || 15000,
    tillWaitMs: Math.min(30000, Math.max(0, Number(clean(env.KIORLY_PAY_TILL_WAIT_MS) ?? 8000) || 0)),
  };
}
/** Names only, never values. Empty = ready. Checked when PAYMENT_MODE=real (startup and /health). */
export function kiorlyPayProblems(env: Env = process.env): string[] {
  const c = kiorlyPayConfig(env); const out: string[] = [];
  const need = (n: string, v: unknown) => { if (!v) out.push(`PAYMENT_MODE=real routes payments through Kiorly Pay but ${n} is not set`); };
  need("KIORLY_PAY_API_URL", c.apiUrl); need("KIORLY_PAY_PRODUCT_KEY", c.productKey); need("KIORLY_PAY_PRODUCT_SECRET", c.productSecret); need("KIORLY_PAY_CALLBACK_SECRET", c.callbackSecrets[0]);
  if (c.apiUrl) { try { const u = new URL(c.apiUrl); if (env.NODE_ENV === "production" && u.protocol !== "https:") out.push("KIORLY_PAY_API_URL must be https in production"); } catch { out.push("KIORLY_PAY_API_URL is not a valid URL"); } }
  for (const n of ["PAYMENT_API_URL", "PAYMENT_API_KEY", "PAYMENT_PROVIDER", "PAYMENT_MERCHANT_CODE", "PAYMENT_INTEGRATION_IDS", "PAYMENT_PUBLIC_KEY"]) if (clean(env[n])) out.push(`${n} is set but the Pharmacy no longer calls a payment provider directly (Kiorly Pay WS5): remove it`);
  return out;
}

export function kiorlyPayClient(cfg: KiorlyPayConfig, fetchImpl?: ClientFetch): PayClient {
  if (!cfg.apiUrl || !cfg.productKey || !cfg.productSecret) throw new ProviderError("NOT_CONFIGURED", "Kiorly Pay is not configured (KIORLY_PAY_API_URL, KIORLY_PAY_PRODUCT_KEY, KIORLY_PAY_PRODUCT_SECRET)");
  return createPayClient({ baseUrl: cfg.apiUrl, productKey: cfg.productKey, productSecret: cfg.productSecret, signer: signControlPlaneRequest, fetch: fetchImpl, timeoutMs: cfg.timeoutMs });
}

/** Decimal major-unit string -> integer minor units with the ISO 4217 exponent (never a float round trip for the stored value). */
export function toMinor(amount: string, currency: string): number {
  const e = currencyExponent(currency);
  const m = /^(\d+)(?:\.(\d+))?$/.exec(amount.trim());
  if (!m) throw new ProviderError("INVALID_AMOUNT", "amount must be a positive decimal");
  const frac = (m[2] ?? "").padEnd(e, "0");
  if (frac.length > e && /[1-9]/.test(frac.slice(e))) throw new ProviderError("INVALID_AMOUNT", `amount has more than ${e} decimals for ${currency}`);
  return Number(m[1]) * 10 ** e + Number(frac.slice(0, e) || "0");
}
export function fromMinor(minor: number, currency: string): string {
  const e = currencyExponent(currency);
  return e === 0 ? String(minor) : (minor / 10 ** e).toFixed(e);
}
/** The API's Idempotency-Key pattern; a caller key outside it is replaced by a stable digest (same key in, same key out). */
export function apiKey(key: string): string {
  return IDEMPOTENCY_KEY_PATTERN.test(key) ? key : `ph:${createHash("sha256").update(key).digest("hex").slice(0, 48)}`;
}
/** Opaque subject id for a till payment: a digest of the organisation and the sale's own key, so no sale, prescription or dispensing id leaves. */
export const saleSubjectId = (orgId: string, key: string) => createHash("sha256").update(`${orgId}:${key}`).digest("hex").slice(0, 40);

/** Till methods that go through the gateway, and the method family each one asks for. CASH, CUSTOMER_CREDIT, LOYALTY_POINTS and terminal recording stay local. */
export const TILL_METHOD_FAMILY: Record<string, ServedMethodFamily> = { CARD: "card", WALLET: "wallet", INSTAPAY: "bank_transfer", FAWRY: "cash_reference" };

export function asProviderError(e: unknown): never {
  if (e instanceof PayApiError) throw new ProviderError(e.body.code, e.body.message ?? `Kiorly Pay answered ${e.status}`, e.status, e.status >= 500);
  if (e instanceof ProviderError) throw e;
  throw new ProviderError("NETWORK", `Kiorly Pay unreachable: ${(e as Error).message}`, undefined, true);
}

/** Model A pay links and refunds for one organisation. Till charges have their own path (PspAdapter.chargeThroughKiorlyPay): they wait for a final state. */
export class KiorlyPayPaymentProvider implements PaymentProvider {
  readonly mode = "real" as const;
  readonly name = "kiorly-pay";
  constructor(readonly client: PayClient, private readonly cfg: KiorlyPayConfig) {}

  async charge(_r: ChargeRequest): Promise<ChargeResult> {
    throw new ProviderError("UNSUPPORTED", "Till payments through Kiorly Pay use PspAdapter.charge (payment intent with a method family)");
  }
  /**
   * A Kiorly Pay payment link (POST payment-links): signed, single-use, amount-locked and expiring; a replay with the same Idempotency-Key returns the same url.
   * The payer's payment is an orchestrated intent whose subject is this link, so its signed callbacks name the intent (stored as providerRef on the first one).
   * No customer name, phone, e-mail or description leaves the Pharmacy with the payment: the link id is the only reference.
   */
  async createPayLink(r: PayLinkRequest): Promise<PayLinkResult> {
    if (!r.orgId) throw new ProviderError("BAD_REQUEST", "orgId is required");
    const expiresInSec = r.expiresAt ? Math.max(300, Math.round((new Date(r.expiresAt).getTime() - Date.now()) / 1000)) : undefined;
    try {
      const l = await this.client.createPaymentLink({
        merchantRef: { orgId: r.orgId }, subject: { type: SUBJECT_PAYLINK, id: r.reference }, amount: { amountMinor: toMinor(r.amount, r.currency), currency: r.currency }, method: "card",
        ...(expiresInSec ? { expiresInSec } : {}),
      } as never, { idempotencyKey: apiKey(r.idempotencyKey) });
      if (!l?.id || typeof l.url !== "string" || !/^https?:\/\//.test(l.url)) throw new ProviderError("BAD_RESPONSE", "Kiorly Pay returned no payment link url");
      // Kiorly Pay threat 5: a payer is only ever sent to a trusted checkout host (PAY_REDIRECT_HOSTS or the Kiorly Pay host; strict in production)
      if (!payRedirectAllowed(l.url)) throw new ProviderError("CHECKOUT_HOST_NOT_ALLOWED", `Kiorly Pay returned a payment link on a host that is not allowed (${hostOf(l.url)}); set PAY_REDIRECT_HOSTS`);
      return { providerRef: "", payUrl: l.url, status: "PENDING", gatewayLinkId: l.id };
    } catch (e) { return asProviderError(e); }
  }
  /** Always PENDING: the refund is booked when the signed PaymentRefundStatusChanged SUCCEEDED arrives. */
  async refund(r: RefundRequest): Promise<RefundResult> {
    if (!r.orgId) throw new ProviderError("BAD_REQUEST", "orgId is required");
    try {
      const x = await this.client.createRefund(r.providerRef, { orgId: r.orgId, amountMinor: toMinor(r.amount, r.currency), reason: (r.reason ?? "refund").slice(0, 200).padEnd(3, ".") }, { idempotencyKey: apiKey(r.idempotencyKey) });
      return { providerRef: x.id, status: "PENDING" };
    } catch (e) { return asProviderError(e); }
  }
  /** Kiorly Pay callbacks have their own signed intake (kiorly-pay-events.service.ts); nothing arrives on the legacy provider webhook. */
  parseWebhook(): never[] { return []; }
}

/**
 * Model C: charge a saved method for a SaaS renewal (MIT, with the payer's recorded consent at Kiorly Pay). The 1.2.0 client has no call for the served
 * route POST saved-methods/{id}/charges, so this one request is signed here with the same signer and headers as the client (temporary: replace with
 * client.chargeSavedMethod when pay-contract adds it).
 */
export async function chargeSavedMethod(cfg: KiorlyPayConfig, x: { tokenId: string; ownerRef: string; amountMinor: number; currency: string; subjectId: string; idempotencyKey: string }, fetchImpl?: ClientFetch): Promise<PaymentIntentView> {
  if (!cfg.apiUrl || !cfg.productKey || !cfg.productSecret) throw new ProviderError("NOT_CONFIGURED", "Kiorly Pay is not configured");
  if (!cfg.saasOrgId) throw new ProviderError("NOT_CONFIGURED", "KIORLY_PAY_SAAS_ORG_ID is not set (the Kiorly SaaS merchant for renewals)");
  const path = `${KIORLY_PAY_API_BASE_PATH}/saved-methods/${encodeURIComponent(x.tokenId)}/charges`;
  // WS2 (518c0ed3): the billed organisation is the customer's orgRef; the merchant is Kiorly's SaaS tenant (model C)
  const body = JSON.stringify({ orgId: cfg.saasOrgId, customer: { orgRef: x.ownerRef }, amount: { amountMinor: x.amountMinor, currency: x.currency }, initiator: "MIT", subject: { type: SUBJECT_SAAS_INVOICE, id: x.subjectId } });
  const signed = signControlPlaneRequest({ productKey: cfg.productKey, productSecret: cfg.productSecret, method: "POST", path, body });
  const f: ClientFetch = fetchImpl ?? ((u, i) => globalThis.fetch(u, i));
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), cfg.timeoutMs);
  try {
    const res = await f(`${cfg.apiUrl}${path}`, { method: "POST", headers: { accept: "application/json", "content-type": "application/json", ...signed.headers, "Idempotency-Key": apiKey(x.idempotencyKey) }, body, signal: ac.signal });
    const text = await res.text(); const json = text ? JSON.parse(text) : undefined;
    if (res.status >= 400) throw new PayApiError(res.status, json && typeof json.code === "string" ? json : { code: "INTERNAL", message: `HTTP ${res.status}` });
    return json as PaymentIntentView;
  } finally { clearTimeout(t); }
}

const hostOf = (u: string) => { try { return new URL(u).hostname; } catch { return "invalid"; } };
