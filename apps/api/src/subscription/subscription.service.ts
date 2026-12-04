import { Inject, Injectable, Logger } from "@nestjs/common";
import { KernelError, SubscriptionEngine, policyFromJson, type BillingChargePort, type DowngradeReason, type LifecycleHooks, type SubscriptionPolicy } from "@kiorly/commerce-kernel";
import type { Edition } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { DomainError, forbidden } from "../common/errors";
import { KERNEL, type PlansPort } from "../kernel-adapter/ports";
import { PrismaSubscriptionStore } from "../kernel-adapter/kernel/prisma-store";
import { planPriceAt } from "../kernel-adapter/kernel/plan-price-at";
import type { AuthUser } from "../auth/auth-user";
import { BILLING_CHARGE } from "./renewal-charge";

/** Kernel refusals become the product's error envelope (same codes and HTTP statuses as SUB-01). */
async function k<T>(p: Promise<T>): Promise<T> {
  try { return await p; } catch (e) {
    if (e instanceof KernelError) throw new DomainError(e.code, e.message, e.httpStatus, e.details);
    throw e;
  }
}

/**
 * SUB-01 on @kiorly/commerce-kernel 0.1.0: the lifecycle (activation, renewal, dunning, downgrade to Lite with read-only grace, the signed Kiorly Pay
 * renewal callback) is the kernel's SubscriptionEngine over PrismaSubscriptionStore. This service keeps what is the product's: the owner check, the plan
 * comparison with PlanPrice display, and the invoice and notice lists.
 */
@Injectable()
export class SubscriptionService {
  private readonly log = new Logger(SubscriptionService.name);
  readonly engine: SubscriptionEngine<string>;
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) audit: AuditService,
    @Inject(KERNEL.plans) private readonly plans: PlansPort,
    @Inject(BILLING_CHARGE) billing: BillingChargePort,
  ) {
    const hooks: LifecycleHooks = { onHookError: (e, where) => this.log.warn(`subscription ${where}: ${e instanceof Error ? e.message : String(e)}`) };
    this.engine = new SubscriptionEngine<string>({
      store: new PrismaSubscriptionStore(prisma, audit), billing, catalog: plans as never,
      policy: () => policyFromJson(process.env.SUBSCRIPTION_POLICY_JSON), usage: (orgId) => this.usage(orgId), hooks,
    });
  }

  policy(): SubscriptionPolicy { return this.engine.policy(); }
  private assertManager(u: AuthUser) { if (u.role !== "OWNER") throw forbidden("OWNER_ONLY", "Only the pharmacy owner can change the subscription"); }

  /** Lazily creates the subscription row for a tenant that predates SUB-01. */
  ensure(orgId: string) { return k(this.engine.ensure(orgId)); }

  async usage(orgId: string) {
    const [users, branches] = await Promise.all([this.prisma.staffUser.count({ where: { orgId, active: true } }), this.prisma.branch.count({ where: { orgId } })]);
    return { users, branches };
  }

  impact(orgId: string, to?: Edition) { return k(this.engine.impact(orgId, to)); }

  /** The plan price in force now (kernel planPriceFor); null = not decided (NEEDS_HUMAN), never invented. */
  priceFor(edition: Edition, marketCode: string, interval: string) { return planPriceAt(this.prisma, edition, marketCode, interval, new Date()); }

  state(u: AuthUser) { return k(this.engine.view(u.orgId, { isOwner: u.role === "OWNER" })); }

  /** Plan comparison. Every value comes from the kernel catalogue and PlanPrice; a missing price is `price: null` (NEEDS_HUMAN), never invented. */
  async compare(u: AuthUser) {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: u.orgId } });
    const usage = await this.usage(u.orgId);
    const policy = this.policy();
    const out = [];
    for (const p of [...this.plans.plans].sort((a, b) => a.rank - b.rank)) {
      const price = await this.priceFor(p.edition as Edition, t.marketCode, "MONTHLY");
      const annual = await this.priceFor(p.edition as Edition, t.marketCode, "ANNUAL");
      const relation = this.plans.relation(t.edition, p.edition);
      out.push({
        edition: p.edition, relation, maxUsers: p.maxUsers, maxBranches: p.maxBranches, capabilities: [...p.capabilities], addOns: [...p.addOns],
        prices: [price, annual].filter(Boolean).map((x) => ({ interval: x!.interval, amount: x!.amount, currency: x!.currency })),
        priceNeedsHuman: p.edition !== "LITE" && !price,
        downgradeImpact: relation === "DOWNGRADE" ? await this.impact(u.orgId, p.edition as Edition) : null,
      });
    }
    return { currentEdition: t.edition, usage, taxLine: policy.taxRatePercent > 0 ? { ratePercent: policy.taxRatePercent } : null, plans: out };
  }

  async setAutoRenew(u: AuthUser, body: { enabled: boolean; confirmDowngrade?: boolean }) {
    this.assertManager(u);
    await k(this.engine.setAutoRenew(u.orgId, body, u.userId));
    return this.state(u);
  }

  /** The web sends only a provider token reference and the last four digits; a card number is refused by the kernel (never stored). */
  async setPaymentMethod(u: AuthUser, body: { tokenRef: string; brand?: string; last4: string; expMonth?: number; expYear?: number }) {
    this.assertManager(u);
    await k(this.engine.setPaymentMethod(u.orgId, body, u.userId));
    return this.state(u);
  }

  async forceAutoRenew(orgId: string, force: "ON" | "OFF" | null, reason: string, actorId: string) {
    if (!reason?.trim()) throw new DomainError("REASON_REQUIRED", "reason is required", 400);
    await k(this.engine.forceAutoRenew(orgId, force, reason.trim(), actorId));
    return { orgId, autoRenewForced: force };
  }

  downgradeToLite(orgId: string, reason: DowngradeReason, actorId: string | null, now?: Date) { return k(this.engine.downgradeToLite(orgId, reason, actorId, now)); }

  async reactivate(u: AuthUser, body: { edition?: Edition; interval?: "MONTHLY" | "ANNUAL" } = {}) {
    this.assertManager(u);
    const r = await k(this.engine.reactivate(u.orgId, body, u.userId));
    return { reactivated: r.activated, needsPaymentMethod: r.needsPaymentMethod, state: await this.state(u) };
  }

  async listInvoices(orgId: string) {
    const rows = await this.prisma.subscriptionInvoice.findMany({ where: { orgId }, orderBy: { issuedAt: "desc" }, take: 24 });
    return rows.map((r) => ({ id: r.id, number: r.number, periodKey: r.periodKey, status: r.status, currency: r.currency, subtotal: r.subtotal.toFixed(2), tax: r.tax.toFixed(2), total: r.total.toFixed(2), issuedAt: r.issuedAt.toISOString(), paidAt: r.paidAt?.toISOString() ?? null }));
  }
  async listNotices(orgId: string) {
    return (await this.prisma.subscriptionNotice.findMany({ where: { orgId }, orderBy: { createdAt: "desc" }, take: 50 })).map((n) => ({ id: n.id, kind: n.kind, notBefore: n.notBefore.toISOString(), payload: n.payload }));
  }

  /** Renewals, dunning, downgrades and reminders (idempotent; safe to run many times a day). `scope.orgIds` limits the pass. */
  async runDaily(now = new Date(), scope?: { orgIds?: readonly string[] }) {
    const r = await this.engine.runDaily(now, scope);
    for (const e of r.errors) this.log.warn(`subscription ${e.orgId}: ${e.error}`);
    return r;
  }

  /** Kiorly Pay WS5 (model C): the signed PaymentIntentStatusChanged for a renewal charge. False = unknown invoice. Never the pharmacy's own books. */
  applyRenewalOutcome(invoiceId: string, intentId: string, outcome: "SUCCEEDED" | "FAILED", now?: Date) { return this.engine.applyRenewalOutcome(invoiceId, intentId, outcome, now); }
}
