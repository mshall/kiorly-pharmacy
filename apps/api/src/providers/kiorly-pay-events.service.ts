import { BadRequestException, Inject, Injectable, Logger, ServiceUnavailableException, UnauthorizedException, UnprocessableEntityException } from "@nestjs/common";
import { validateEvent, verifyWebhook } from "@kiorly/contracts";
import { Prisma } from "../generated/prisma/client";
import { PayLinksService } from "../modules/pos/paylinks.service";
import { PspAdapter } from "../platform/adapters/psp.adapter";
import { PrismaService } from "../prisma/prisma.service";
import { SubscriptionService } from "../subscription/subscription.service";
import { CONTRACT_PRODUCT_PHARMACY, SUBJECT_PAYLINK, SUBJECT_SALE, SUBJECT_SAAS_INVOICE, fromMinor, kiorlyPayConfig } from "./kiorly-pay";

const TYPES = ["PaymentIntentStatusChanged", "PaymentRefundStatusChanged"] as const;
type EventType = (typeof TYPES)[number];
type Envelope = { eventId: string; type: string; data: Record<string, any> };
type Outcome = "APPLIED" | "IGNORED" | "STALE";

/**
 * Signed Kiorly Pay product callbacks (Kiorly Pay WS5; contract events of @kiorly/contracts 1.46+, delivered by kiorly-marketplace WS2 with signWebhook and
 * the Pharmacy's callback secret). The ONLY source of payment and refund status for payments made through Kiorly Pay: verify the raw body -> validate the
 * contract event -> check product and organisation -> record it (KiorlyPayEvent: history and dedupe on eventId) -> apply. Ids, states and integer minor
 * amounts only. An event with a sequence older than the last applied one for its payment is recorded but never moves the state back.
 *
 *   pharmacy_sale (model A, till): mirrors the intent; a success the till had already given up on (ABANDONED or DECLINED) is refunded in full at once.
 *       Refund outcomes settle the KiorlyPayRefund asked for by a return, void or dispensing compensation; a failed refund is audited for follow-up.
 *   pharmacy_paylink (model A): SUCCEEDED books ONE payment on the customer's balance; FAILED / CANCELED close the link; refund outcomes finish the refund.
 *   pharmacy_subscription_invoice (model C, merchantRef.orgId = KIORLY_PAY_SAAS_ORG_ID): SubscriptionService.applyRenewalOutcome; never the pharmacy's ledger.
 * Wrong product, wrong organisation or a reference that does not match is refused (4xx, not retried). A callback that arrives before the Pharmacy recorded
 * what it answers is refused 503 so Kiorly Pay retries it. Accepted whatever the flag, so payments already made stay serviceable.
 */
@Injectable()
export class KiorlyPayEventsService {
  private readonly log = new Logger(KiorlyPayEventsService.name);
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PayLinksService) private readonly payLinks: PayLinksService,
    @Inject(SubscriptionService) private readonly subs: SubscriptionService,
    @Inject(PspAdapter) private readonly psp: PspAdapter,
  ) {}

  async ingest(rawBody: string, headers: Record<string, unknown>) {
    const cfg = kiorlyPayConfig();
    if (!cfg.callbackSecrets.length) throw new ServiceUnavailableException({ code: "WEBHOOK_NOT_CONFIGURED", message: "KIORLY_PAY_CALLBACK_SECRET is not set" });
    const h = (n: string) => { const v = headers[n.toLowerCase()]; return Array.isArray(v) ? String(v[0]) : v === undefined ? undefined : String(v); };
    const checks = cfg.callbackSecrets.map((secret) => verifyWebhook({ secret, body: rawBody, timestamp: h("x-kiorly-timestamp"), signature: h("x-kiorly-signature") }));
    if (!checks.some((c) => c.ok)) throw new UnauthorizedException({ code: "INVALID_WEBHOOK_SIGNATURE", reason: (checks[0] as { reason?: string }).reason ?? (rawBody ? "MISMATCH" : "NO_BODY") });
    let env: Envelope;
    try { env = JSON.parse(rawBody); } catch { throw new BadRequestException({ code: "INVALID_JSON" }); }
    if (!env || typeof env.eventId !== "string" || !env.eventId) throw new BadRequestException({ code: "INVALID_EVENT" });
    if (!(TYPES as readonly string[]).includes(env.type)) return { ignored: true, reason: "EVENT_TYPE_NOT_HANDLED" }; // 2xx: Kiorly Pay must not retry it
    const v = validateEvent(env.type as never, env);
    if (!v.valid) throw new BadRequestException({ code: "EVENT_CONTRACT_VIOLATION", errors: (v as { errors?: unknown }).errors });
    const d = env.data;
    if (d.merchantRef?.product !== CONTRACT_PRODUCT_PHARMACY) throw new UnprocessableEntityException({ code: "NOT_A_PHARMACY_PAYMENT" });
    const type = env.type as EventType;
    try {
      await this.prisma.kiorlyPayEvent.create({ data: { eventId: env.eventId, type, orgId: String(d.merchantRef.orgId), intentId: String(d.intentId), refundId: type === "PaymentRefundStatusChanged" ? String(d.refundId) : null, status: String(d.status), sequence: Number(d.sequence) || 0, data: d as Prisma.InputJsonValue } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { duplicate: true, eventId: env.eventId };
      throw e;
    }
    try {
      const outcome = await this.apply(type, d, cfg.saasOrgId);
      await this.prisma.kiorlyPayEvent.update({ where: { eventId: env.eventId }, data: { outcome } });
      return { applied: outcome === "APPLIED", outcome, eventId: env.eventId };
    } catch (e) {
      await this.prisma.kiorlyPayEvent.deleteMany({ where: { eventId: env.eventId } }); // a retry is applied again
      throw e;
    }
  }

  private async apply(type: EventType, d: Record<string, any>, saasOrgId: string | undefined): Promise<Outcome> {
    const subject = d.subject as { type: string; id: string };
    if (subject.type === SUBJECT_SALE) return this.applySale(type, d);
    if (subject.type === SUBJECT_PAYLINK) { await this.mirror(d, "PAYLINK"); return this.applyPayLink(type, d, subject.id); }
    if (subject.type === SUBJECT_SAAS_INVOICE) {
      if (!saasOrgId || d.merchantRef.orgId !== saasOrgId) throw new UnprocessableEntityException({ code: "MERCHANT_MISMATCH", message: "A renewal must be paid to the Kiorly SaaS merchant" });
      if (type !== "PaymentIntentStatusChanged") return "IGNORED"; // SaaS refunds are Kiorly's, recorded on the platform
      await this.mirror(d, "SAAS");
      const outcome = d.status === "SUCCEEDED" ? "SUCCEEDED" : d.status === "FAILED" || d.status === "CANCELED" ? "FAILED" : null;
      if (!outcome) return "IGNORED";
      if (!(await this.subs.applyRenewalOutcome(subject.id, d.intentId, outcome))) throw new UnprocessableEntityException({ code: "INVOICE_NOT_FOUND" });
      return "APPLIED";
    }
    return "IGNORED";
  }

  /** Mirror of a link or renewal intent, created on the first callback; the state only moves forward in sequence. */
  private async mirror(d: Record<string, any>, purpose: "PAYLINK" | "SAAS") {
    if (d.status === undefined || d.refundId !== undefined) return;
    await this.prisma.kiorlyPayIntent.upsert({
      where: { id: d.intentId },
      create: { id: d.intentId, orgId: d.merchantRef.orgId, purpose, subjectType: d.subject.type, subjectId: d.subject.id, amountMinor: d.amountMinor, currency: d.currency, status: d.status, refundedMinor: d.refundedMinor ?? 0, lastSequence: d.sequence },
      update: {},
    });
    await this.prisma.kiorlyPayIntent.updateMany({ where: { id: d.intentId, lastSequence: { lt: d.sequence } }, data: { status: d.status, refundedMinor: d.refundedMinor ?? 0, lastSequence: d.sequence } });
  }

  private async applySale(type: EventType, d: Record<string, any>): Promise<Outcome> {
    const intent = await this.prisma.kiorlyPayIntent.findUnique({ where: { id: d.intentId } });
    if (!intent) throw new ServiceUnavailableException({ code: "PAYMENT_NOT_YET_RECORDED" }); // the till stores it right after Kiorly Pay answers
    if (intent.orgId !== d.merchantRef.orgId || intent.purpose !== "TILL" || intent.subjectId !== d.subject.id) {
      await this.prisma.auditLog.create({ data: { orgId: intent.orgId, actorId: null, action: "kiorly_pay.callback_mismatch", entityType: "KiorlyPayIntent", entityId: intent.id, meta: {} } });
      throw new UnprocessableEntityException({ code: "MERCHANT_MISMATCH" });
    }
    if (intent.currency !== d.currency) throw new UnprocessableEntityException({ code: "CURRENCY_MISMATCH" });
    if (type === "PaymentRefundStatusChanged") {
      if (d.status === "REQUESTED") return "IGNORED";
      const r = await this.prisma.kiorlyPayRefund.findUnique({ where: { id: d.refundId } });
      if (!r) throw new ServiceUnavailableException({ code: "REFUND_NOT_YET_RECORDED" });
      if (r.intentId !== intent.id) throw new UnprocessableEntityException({ code: "REFERENCE_MISMATCH" });
      if (r.status !== "REQUESTED") return "IGNORED"; // a refund finishes once
      await this.prisma.kiorlyPayRefund.update({ where: { id: r.id }, data: { status: d.status === "SUCCEEDED" ? "SUCCEEDED" : "FAILED" } });
      if (d.status !== "SUCCEEDED") await this.prisma.auditLog.create({ data: { orgId: intent.orgId, actorId: null, action: "kiorly_pay.refund_failed", entityType: "KiorlyPayRefund", entityId: r.id, meta: { intentId: intent.id, amount: fromMinor(r.amountMinor, intent.currency), source: r.source } } });
      return "APPLIED";
    }
    const moved = await this.prisma.kiorlyPayIntent.updateMany({ where: { id: intent.id, lastSequence: { lt: d.sequence } }, data: { status: d.status, refundedMinor: d.refundedMinor ?? 0, lastSequence: d.sequence } });
    if (!moved.count) return "STALE";
    // a payment the till gave up on (declined the sale) that succeeds afterwards: give the money back in full, once (same idempotency key at Kiorly Pay)
    if (d.status === "SUCCEEDED" && (intent.tillOutcome === "ABANDONED" || intent.tillOutcome === "DECLINED")) {
      await this.psp.refund({ orgId: intent.orgId, reference: intent.id, amount: fromMinor(intent.amountMinor, intent.currency), idempotencyKey: `late-success:${intent.id}`, reason: "late success after the till declined the sale", source: "late_success" });
      await this.prisma.auditLog.create({ data: { orgId: intent.orgId, actorId: null, action: "kiorly_pay.late_success_refunded", entityType: "KiorlyPayIntent", entityId: intent.id, meta: { amount: fromMinor(intent.amountMinor, intent.currency) } } });
    }
    return "APPLIED";
  }

  private async applyPayLink(type: EventType, d: Record<string, any>, linkId: string): Promise<Outcome> {
    const link = await this.prisma.payLink.findUnique({ where: { id: linkId } });
    if (!link) throw new UnprocessableEntityException({ code: "PAYLINK_NOT_FOUND" });
    if (link.orgId !== d.merchantRef.orgId) { // tenant isolation: a callback can only touch its own organisation's link
      await this.prisma.auditLog.create({ data: { orgId: link.orgId, actorId: null, action: "paylink.callback_org_mismatch", entityType: "CustomerAccount", entityId: link.accountId, meta: { linkId } } });
      throw new UnprocessableEntityException({ code: "MERCHANT_MISMATCH" });
    }
    if (link.route !== "KIORLY_PAY") throw new UnprocessableEntityException({ code: "NOT_A_KIORLY_PAY_LINK" });
    if (link.currency !== d.currency) throw new UnprocessableEntityException({ code: "CURRENCY_MISMATCH" });
    if (link.providerRef && link.providerRef !== d.intentId) throw new UnprocessableEntityException({ code: "REFERENCE_MISMATCH" });
    if (type === "PaymentIntentStatusChanged") {
      if (!link.providerRef) await this.prisma.payLink.updateMany({ where: { id: link.id, providerRef: null }, data: { providerRef: d.intentId } }); // the callback may beat the create answer
      if (d.status === "SUCCEEDED") return (await this.payLinks.onPaid(d.intentId, fromMinor(d.amountMinor, d.currency))) ? "APPLIED" : "IGNORED";
      if (d.status === "FAILED" || d.status === "CANCELED") return (await this.payLinks.onNotPaid(d.intentId, "FAILED", d.failureClass ? `KIORLY_PAY_${d.failureClass}` : undefined)) ? "APPLIED" : "IGNORED";
      return "IGNORED"; // REQUIRES_*, PROCESSING, AUTHORIZED, UNKNOWN: wait; refunds are applied from their own event
    }
    if (d.status === "REQUESTED") return "IGNORED";
    const inFlight = await this.prisma.payLink.findFirst({ where: { id: link.id, refundRef: d.refundId } });
    if (!inFlight) { // already finished (an earlier event for this refund was applied), or Kiorly Pay answered before the Pharmacy stored the refund id
      const done = await this.prisma.kiorlyPayEvent.findFirst({ where: { refundId: d.refundId, outcome: "APPLIED" } });
      if (done) return "IGNORED";
      throw new ServiceUnavailableException({ code: "REFUND_NOT_YET_RECORDED" });
    }
    if (d.status === "SUCCEEDED") return (await this.payLinks.onRefundSucceeded(d.refundId)) ? "APPLIED" : "IGNORED";
    return (await this.payLinks.onRefundFailed(d.refundId, "KIORLY_PAY_REFUND_FAILED")) ? "APPLIED" : "IGNORED";
  }
}
