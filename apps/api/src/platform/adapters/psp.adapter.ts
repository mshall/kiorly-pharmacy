import { ConflictException, Inject, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { nextPollDelayMs, type ClientFetch, type PaymentIntentView } from "@kiorex/pay-contract/client";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import { PrismaService } from "../../prisma/prisma.service";
import { ProviderError } from "../../providers/http";
import { KIORLY_PAY_FLAG, KiorlyPayPaymentProvider, SUBJECT_SALE, TILL_METHOD_FAMILY, apiKey, kiorlyPayConfig, saleSubjectId, toMinor } from "../../providers/kiorly-pay";
import { paymentProvider, routeOfMode, type PayRoute } from "../../providers/payment-provider";
import type { PayLinkRequest, PayLinkResult, RefundResult } from "../../providers/provider-types";

export type PspMethod = "CARD" | "INSTAPAY" | "FAWRY" | "WALLET";
export interface PspChargeInput { orgId: string; method: PspMethod; amount: string; idempotencyKey: string; walletRef?: string; currency?: string }
export interface PspChargeResult { status: "CAPTURED" | "DECLINED"; reference: string; declineReason?: string }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FINAL_FAIL = new Set(["FAILED", "CANCELED"]);

/**
 * Payments port of the Pharmacy (Kiorly Pay WS5). PAYMENT_MODE=mock|real (legacy PSP_MODE is the default).
 *   mock = deterministic fake, unchanged (amounts whose cents are `.13` decline; a wallet needs a walletRef; the dev simulator posts the signed webhooks).
 *   real = Kiorly Pay product API (providers/kiorly-pay.ts). A NEW payment needs the flag pharmacy.kiorly_pay for the organisation (launch-locked, OFF):
 *          off -> declined KIORLY_PAY_DISABLED (till) or 503 (links). A payment already made through Kiorly Pay keeps its route: its refund goes through
 *          Kiorly Pay whatever the flag, and its signed callbacks are applied.
 * The Pharmacy never calls a payment provider directly. Cash, customer credit, loyalty points and POS-terminal recording stay local (sales.service).
 *
 * Till charges need an answer while the customer waits: the till creates a payment intent with the method family (channel pos) and waits up to
 * KIORLY_PAY_TILL_WAIT_MS for a final state in Kiorly Pay's own answer to the signed request (server to server; a redirect or client result is never
 * used). Not final in time: the intent is cancelled, the sale is declined (PAYMENT_PENDING) and the intent is marked ABANDONED; if a signed callback later
 * says it succeeded, the events service refunds it in full automatically (kiorly-pay-events.service.ts).
 */
@Injectable()
export class PspAdapter {
  private readonly log = new Logger(PspAdapter.name);
  /** Test seam for the Kiorly Pay HTTP client. */
  static fetchImpl?: ClientFetch;
  constructor(@Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService, @Inject(PrismaService) private readonly prisma: PrismaService) {}

  private provider(route: PayRoute) {
    try { return paymentProvider(process.env, PspAdapter.fetchImpl, route); }
    catch (e) { if (e instanceof ProviderError) throw new ServiceUnavailableException({ code: "PSP_NOT_CONFIGURED", message: e.message }); throw e; }
  }
  /** The route a new payment would take. */
  routeForNew(): PayRoute { return routeOfMode(process.env); }
  async kiorlyPayEnabled(orgId: string): Promise<boolean> {
    const t = await this.prisma.tenant.findUnique({ where: { id: orgId }, select: { marketCode: true } });
    return !!t && this.flags.evaluate(KIORLY_PAY_FLAG, { orgId, market: t.marketCode }).enabled;
  }
  /** Refuses a NEW real payment while pharmacy.kiorly_pay is off for the organisation. Mock mode is never gated. */
  async assertNewPaymentsAllowed(orgId: string): Promise<PayRoute> {
    const route = this.routeForNew();
    if (route === "MOCK") return route;
    if (!(await this.kiorlyPayEnabled(orgId))) throw new ServiceUnavailableException({ code: "KIORLY_PAY_DISABLED", message: "Online payments through Kiorly Pay are not enabled for this pharmacy" });
    return route;
  }

  /** Till charge for a non-cash method. */
  async charge(i: PspChargeInput): Promise<PspChargeResult> {
    const route = this.routeForNew();
    if (route === "MOCK") {
      const r = await this.provider("MOCK").charge({ amount: i.amount, currency: i.currency ?? "EGP", method: i.method, reference: i.idempotencyKey, idempotencyKey: `${i.orgId}:${i.idempotencyKey}`, walletRef: i.walletRef });
      return r.status === "CAPTURED" ? { status: "CAPTURED", reference: r.providerRef } : { status: "DECLINED", reference: r.providerRef, declineReason: r.status === "PENDING" ? "PAYMENT_PENDING" : r.declineReason ?? "DECLINED" };
    }
    const ref = `kp_declined_${createHash("sha256").update(`${i.orgId}:${i.idempotencyKey}`).digest("hex").slice(0, 12)}`;
    if (!(await this.kiorlyPayEnabled(i.orgId))) return { status: "DECLINED", reference: ref, declineReason: "KIORLY_PAY_DISABLED" };
    const family = TILL_METHOD_FAMILY[i.method];
    if (!family) return { status: "DECLINED", reference: ref, declineReason: "METHOD_NOT_SUPPORTED" };
    let kp: KiorlyPayPaymentProvider;
    try { kp = this.provider("KIORLY_PAY") as KiorlyPayPaymentProvider; } catch { return { status: "DECLINED", reference: ref, declineReason: "PSP_NOT_CONFIGURED" }; }
    const cfg = kiorlyPayConfig(); const currency = i.currency ?? (await this.currencyOf(i.orgId));
    const subjectId = saleSubjectId(i.orgId, i.idempotencyKey);
    let intent: PaymentIntentView;
    try {
      intent = await kp.client.createIntent({ merchantRef: { orgId: i.orgId }, subject: { type: SUBJECT_SALE, id: subjectId }, amount: { amountMinor: toMinor(i.amount, currency), currency }, captureMode: "AUTO", method: family, channel: "pos" }, { idempotencyKey: `till:${subjectId}` }); // a digest, not the sale key: a dispensing key can name a prescription
    } catch (e) {
      const code = e instanceof ProviderError ? e.code : (e as { body?: { code?: string } }).body?.code ?? "UNREACHABLE";
      return { status: "DECLINED", reference: ref, declineReason: `KIORLY_PAY_${code}` }; // nothing created, or the same key replays it on the next try
    }
    await this.mirror(intent, i.orgId, subjectId, currency);
    const deadline = Date.now() + cfg.tillWaitMs;
    for (let n = 0; !this.isFinal(intent) && Date.now() < deadline; n++) {
      await sleep(Math.min(nextPollDelayMs(n, 300, 2000), Math.max(0, deadline - Date.now())));
      try { intent = await kp.client.getIntent(intent.id, i.orgId); await this.mirror(intent, i.orgId, subjectId, currency); } catch { /* keep waiting until the deadline */ }
    }
    if (intent.status === "SUCCEEDED") { await this.till(intent.id, "CAPTURED"); return { status: "CAPTURED", reference: intent.id }; }
    if (FINAL_FAIL.has(intent.status)) { await this.till(intent.id, "DECLINED"); return { status: "DECLINED", reference: intent.id, declineReason: `KIORLY_PAY_${intent.lastFailure?.failureClass ?? intent.status}` }; }
    // not final in time: stop the payment if Kiorly Pay still can; a late success is refunded on its signed callback
    await this.till(intent.id, "ABANDONED");
    await kp.client.cancelIntent(intent.id, { orgId: i.orgId }, { idempotencyKey: apiKey(`till-cancel:${intent.id}`) }).catch((e) => this.log.warn(`till intent ${intent.id} not cancelled: ${(e as Error).message}`));
    return { status: "DECLINED", reference: intent.id, declineReason: "PAYMENT_PENDING" };
  }

  /**
   * Refund of a till payment (return, void, dispensing compensation, late success). Kiorly Pay payments: the refund is ASKED here and recorded REQUESTED;
   * the outcome arrives by the signed PaymentRefundStatusChanged. Mock payments: unchanged. A non-mock reference from before WS5 cannot be refunded here.
   */
  async refund(i: { orgId: string; reference: string; amount: string; idempotencyKey: string; reason?: string; source?: string }): Promise<{ reference: string }> {
    const kpi = await this.prisma.kiorlyPayIntent.findFirst({ where: { id: i.reference, orgId: i.orgId, purpose: "TILL" } });
    if (kpi) {
      const kp = this.provider("KIORLY_PAY") as KiorlyPayPaymentProvider;
      let r: RefundResult;
      try { r = await kp.refund({ orgId: i.orgId, providerRef: kpi.id, amount: i.amount, currency: kpi.currency, reason: i.reason ?? "pharmacy refund", idempotencyKey: `rf:${saleSubjectId(i.orgId, i.idempotencyKey)}` }); } // digest: a dispensing key can name a prescription
      catch (e) { if (e instanceof ProviderError) throw new ServiceUnavailableException({ code: "KIORLY_PAY_REFUND_FAILED", providerCode: e.code, message: e.message }); throw e; }
      await this.prisma.kiorlyPayRefund.upsert({ where: { id: r.providerRef }, create: { id: r.providerRef, intentId: kpi.id, orgId: i.orgId, amountMinor: toMinor(i.amount, kpi.currency), source: (i.source ?? i.idempotencyKey).slice(0, 120) }, update: {} });
      return { reference: r.providerRef };
    }
    if (i.reference.startsWith("mockpsp_")) return { reference: (await this.provider("MOCK").refund({ providerRef: i.reference, amount: i.amount, currency: "EGP", idempotencyKey: `${i.orgId}:${i.idempotencyKey}` })).providerRef };
    throw new ConflictException({ code: "LEGACY_PAYMENT_REFUND_AT_PROVIDER", message: "This payment was not taken through Kiorly Pay or the mock; refund it at the provider and record the refund manually" });
  }

  /** Callers check assertNewPaymentsAllowed first (before any row is written). */
  async createPayLink(r: PayLinkRequest & { orgId: string }, route: PayRoute): Promise<PayLinkResult> {
    return this.provider(route).createPayLink(r);
  }
  /** Refund of a pay-link payment on the route it was paid on. A link from before WS5 that was not a mock link cannot be refunded here. */
  async refundPayment(r: { orgId: string; providerRef: string; amount: string; currency: string; reason?: string; idempotencyKey: string }, route: string | null): Promise<RefundResult> {
    const effective: PayRoute | null = route === "MOCK" || route === "KIORLY_PAY" ? route : r.providerRef.startsWith("mocklink_") ? "MOCK" : null;
    if (!effective) throw new ConflictException({ code: "LEGACY_PAYMENT_REFUND_AT_PROVIDER", message: "This payment was taken before Kiorly Pay; refund it at the provider and record the refund manually" });
    return this.provider(effective).refund(r);
  }

  private isFinal(i: PaymentIntentView) { return i.status === "SUCCEEDED" || FINAL_FAIL.has(i.status); }
  private async currencyOf(orgId: string): Promise<string> {
    const t = await this.prisma.tenant.findUnique({ where: { id: orgId }, select: { settings: true } });
    const c = ((t?.settings ?? {}) as { currency?: string }).currency;
    return c && /^[A-Z]{3}$/.test(c) ? c : process.env.PAYMENT_CURRENCY?.trim() || "EGP";
  }
  /** Local mirror of a till intent: the API answer only while the till waits; afterwards only signed callbacks move it. */
  private async mirror(x: PaymentIntentView, orgId: string, subjectId: string, currency: string) {
    await this.prisma.kiorlyPayIntent.upsert({
      where: { id: x.id },
      create: { id: x.id, orgId, purpose: "TILL", subjectType: SUBJECT_SALE, subjectId, amountMinor: x.amount.amountMinor, currency, status: x.status },
      update: { status: x.status },
    });
  }
  private async till(id: string, outcome: "CAPTURED" | "DECLINED" | "ABANDONED") { await this.prisma.kiorlyPayIntent.update({ where: { id }, data: { tillOutcome: outcome } }); }
}

export const pspProvider = PspAdapter;
