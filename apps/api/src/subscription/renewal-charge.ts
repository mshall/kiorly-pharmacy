import { KiorlyPayBillingCharge, ModeSelectedBillingCharge, type BillingChargePort, type KiorlyPayChargeSavedMethod } from "@kiorly/commerce-kernel";
import type { ClientFetch } from "@kiorex/pay-contract/client";
import { ProviderError } from "../providers/http";
import { chargeSavedMethod, kiorlyPayConfig } from "../providers/kiorly-pay";

/**
 * Subscription renewals (Kiorly SaaS billing, operating model C) on @kiorly/commerce-kernel's billing adapters. BILLING_MODE=mock (default): the kernel's
 * deterministic mock, no network. BILLING_MODE=real: KiorlyPayBillingCharge charges the pharmacy's saved method at Kiorly Pay (MIT, consent recorded there)
 * for the Kiorly SaaS merchant (KIORLY_PAY_SAAS_ORG_ID), only while pharmacy.kiorly_pay is on for the organisation. The answer is only ever "pending" or
 * "failed": the invoice is paid when the signed PaymentIntentStatusChanged says SUCCEEDED. An unknown outcome (timeout, 5xx) stays pending.
 */
export const BILLING_CHARGE = Symbol("SUBSCRIPTION_BILLING_CHARGE");

/** Test seam for the Kiorly Pay HTTP call. */
export const RenewalCharge: { fetchImpl?: ClientFetch } = {};

const PRE_SEND = new Set(["NOT_CONFIGURED", "INVALID_AMOUNT", "UNSUPPORTED", "BAD_REQUEST", "AUTH"]);

/** The product's Kiorly Pay client call in the kernel's shape (payerOrgRef = the billed pharmacy, pay-contract 1.3.0 CustomerRef). */
export const kiorlyPayRenewalCall = (env: NodeJS.ProcessEnv = process.env, fetchImpl?: ClientFetch): KiorlyPayChargeSavedMethod => async (i) => {
  try {
    return await chargeSavedMethod(kiorlyPayConfig(env), { tokenId: i.tokenId, ownerRef: i.payerOrgRef, amountMinor: i.amountMinor, currency: i.currency, subjectId: i.subjectId, idempotencyKey: i.idempotencyKey }, fetchImpl ?? RenewalCharge.fetchImpl);
  } catch (e) {
    // refused before anything was sent (not configured, bad amount or request): an operator must look, nothing was charged. Marked as a 4xx so the kernel
    // rethrows it and withdraws the fresh invoice. Timeouts, network errors and 5xx stay unknown outcomes (pending), never charged again under another key.
    if (e instanceof ProviderError && PRE_SEND.has(e.code)) throw Object.assign(e, { status: e.httpStatus ?? 400, body: { code: e.code } });
    throw e;
  }
};

/** BILLING_MODE is read at each charge (as PAYMENT_MODE is by PspAdapter), so a configuration change needs no restart. */
export const renewalCharge = (enabled: (orgId: string) => Promise<boolean>, env: NodeJS.ProcessEnv = process.env): BillingChargePort =>
  new ModeSelectedBillingCharge(() => env.BILLING_MODE, () => new KiorlyPayBillingCharge(kiorlyPayRenewalCall(env), enabled));
