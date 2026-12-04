import { toDecimal, toMinor, type BillingInterval, type EventRow, type InvoiceRow, type InvoiceWhere, type NoticeRow, type OrgRow, type PlanPrice, type StoreTx, type SubscriptionRow, type SubscriptionStore, type SubscriptionWhere } from "@kiorly/commerce-kernel";
import type { Edition, OrgSubscription, Prisma, SubscriptionInvoice } from "../../generated/prisma/client";
import type { PrismaService } from "../../prisma/prisma.service";
import type { AuditService } from "../../audit/audit.service";

type Db = PrismaService | Prisma.TransactionClient;

const subRow = (s: OrgSubscription): SubscriptionRow => ({
  orgId: s.orgId, status: s.status as SubscriptionRow["status"], interval: s.interval as BillingInterval, autoRenew: s.autoRenew,
  autoRenewForced: (s.autoRenewForced as "ON" | "OFF" | null) ?? null, autoRenewChangedAt: s.autoRenewChangedAt, autoRenewChangedBy: s.autoRenewChangedBy,
  currentPeriodStart: s.currentPeriodStart, currentPeriodEnd: s.currentPeriodEnd,
  paymentTokenRef: s.paymentTokenRef, paymentBrand: s.paymentBrand, paymentLast4: s.paymentLast4, paymentExpMonth: s.paymentExpMonth, paymentExpYear: s.paymentExpYear,
  failedAttempts: s.failedAttempts, firstFailedAt: s.firstFailedAt, nextRetryAt: s.nextRetryAt,
  previousEdition: s.previousEdition, downgradedToLiteAt: s.downgradedToLiteAt, downgradeReason: s.downgradeReason, liteReadOnlyGraceUntil: s.liteReadOnlyGraceUntil,
});
/** Kernel subscription fields to Prisma data (editions are the product's enum). */
const subData = (p: Partial<SubscriptionRow>) => {
  const { orgId: _o, previousEdition, ...rest } = p;
  return { ...rest, ...(previousEdition !== undefined ? { previousEdition: previousEdition as Edition | null } : {}) };
};

const invRow = (i: SubscriptionInvoice): InvoiceRow => ({
  id: i.id, orgId: i.orgId, number: i.number, periodKey: i.periodKey, periodStart: i.periodStart, periodEnd: i.periodEnd, edition: i.edition, currency: i.currency,
  subtotalMinor: toMinor(i.subtotal.toFixed(2), i.currency), taxMinor: toMinor(i.tax.toFixed(2), i.currency), totalMinor: toMinor(i.total.toFixed(2), i.currency),
  status: i.status as InvoiceRow["status"], attempts: i.attempts, providerRef: i.providerRef, issuedAt: i.issuedAt, paidAt: i.paidAt,
});
/** Money columns stay Decimal(14,2): minor units are converted at this edge with the currency's exponent. */
const invData = (p: Partial<InvoiceRow>, currency: string | undefined) => {
  const { subtotalMinor, taxMinor, totalMinor, edition, orgId: _o, id: _i, ...rest } = p;
  const cur = p.currency ?? currency;
  const m = (v: number | undefined) => (v === undefined ? undefined : toDecimal(v, cur!));
  return { ...rest, ...(edition ? { edition: edition as Edition } : {}), ...(subtotalMinor !== undefined ? { subtotal: m(subtotalMinor) } : {}), ...(taxMinor !== undefined ? { tax: m(taxMinor) } : {}), ...(totalMinor !== undefined ? { total: m(totalMinor) } : {}) };
};

/**
 * @kiorly/commerce-kernel SubscriptionStore over the SUB-01 tables (orgSubscription, subscriptionInvoice, subscriptionEvent, subscriptionNotice, planPrice,
 * tenant.edition). Duplicate-safe inserts use skipDuplicates, so a lost race never aborts the surrounding Postgres transaction.
 */
class PrismaStoreTx implements StoreTx {
  constructor(protected readonly db: Db, protected readonly audit: AuditService) {}

  async org(orgId: string): Promise<OrgRow | null> {
    const t = await this.db.tenant.findUnique({ where: { id: orgId }, select: { edition: true, marketCode: true } });
    return t ? { orgId, edition: t.edition, marketCode: t.marketCode } : null;
  }
  async subscription(orgId: string) { const s = await this.db.orgSubscription.findUnique({ where: { orgId } }); return s ? subRow(s) : null; }
  async createSubscription(row: SubscriptionRow) {
    await this.db.orgSubscription.createMany({ data: [{ ...subData(row), orgId: row.orgId }] as never, skipDuplicates: true });
    return subRow(await this.db.orgSubscription.findUniqueOrThrow({ where: { orgId: row.orgId } }));
  }
  async updateSubscription(orgId: string, patch: Partial<SubscriptionRow>, where: SubscriptionWhere = {}) {
    const w: Prisma.OrgSubscriptionWhereInput = { orgId };
    if (where.status) w.status = where.status;
    if (where.currentPeriodEnd || where.currentPeriodEndLte) w.currentPeriodEnd = { ...(where.currentPeriodEnd ? { equals: where.currentPeriodEnd } : {}), ...(where.currentPeriodEndLte ? { lte: where.currentPeriodEndLte } : {}) };
    return (await this.db.orgSubscription.updateMany({ where: w, data: subData(patch) as never })).count;
  }
  async setEditionIf(orgId: string, expected: string, next: string) {
    return (await this.db.tenant.updateMany({ where: { id: orgId, edition: expected as Edition }, data: { edition: next as Edition } })).count;
  }
  async createInvoice(row: InvoiceRow) {
    const r = await this.db.subscriptionInvoice.createMany({ data: [{ id: row.id, orgId: row.orgId, ...invData(row, row.currency) }] as never, skipDuplicates: true });
    return r.count ? "CREATED" : "DUPLICATE";
  }
  async invoice(id: string) { const i = await this.db.subscriptionInvoice.findUnique({ where: { id } }); return i ? invRow(i) : null; }
  async latestIssuedInvoice(orgId: string) { const i = await this.db.subscriptionInvoice.findFirst({ where: { orgId, status: "ISSUED" }, orderBy: { issuedAt: "desc" } }); return i ? invRow(i) : null; }
  async updateInvoice(id: string, patch: Partial<InvoiceRow>, where: InvoiceWhere = {}) {
    const cur = patch.currency ?? (Object.keys(patch).some((k) => k.endsWith("Minor")) ? (await this.db.subscriptionInvoice.findUnique({ where: { id }, select: { currency: true } }))?.currency : undefined);
    return (await this.db.subscriptionInvoice.updateMany({ where: { id, ...where }, data: invData(patch, cur) as never })).count;
  }
  async deleteInvoice(id: string, where: InvoiceWhere) { return (await this.db.subscriptionInvoice.deleteMany({ where: { id, ...where } })).count; }
  async addEvent(e: EventRow) {
    await this.db.subscriptionEvent.create({ data: { orgId: e.orgId, type: e.type, fromJson: (e.from ?? undefined) as Prisma.InputJsonValue | undefined, toJson: e.to as Prisma.InputJsonValue, actorId: e.actorId, at: e.at } });
    await this.audit.record({ orgId: e.orgId, actorId: e.actorId, action: `subscription.${e.type}`, entityType: "OrgSubscription", entityId: e.orgId, meta: { type: e.type } as Prisma.InputJsonValue }, this.db as never);
  }
  async addNotice(n: NoticeRow) {
    const r = await this.db.subscriptionNotice.createMany({ data: [{ orgId: n.orgId, kind: n.kind, payload: n.payload as Prisma.InputJsonValue, dedupeKey: n.dedupeKey, notBefore: n.notBefore, createdAt: n.createdAt }], skipDuplicates: true });
    return r.count ? "CREATED" : "DUPLICATE";
  }
  async noticeKeys(orgId: string, prefix: string) {
    return (await this.db.subscriptionNotice.findMany({ where: { orgId, dedupeKey: { startsWith: prefix } }, select: { dedupeKey: true } })).map((n) => n.dedupeKey);
  }
  async planPrice(edition: string, marketCode: string, interval: BillingInterval, at: Date): Promise<PlanPrice | null> {
    const p = await this.db.planPrice.findFirst({ where: { edition: edition as Edition, marketCode, interval, validFrom: { lte: at }, OR: [{ validTo: null }, { validTo: { gt: at } }] }, orderBy: { validFrom: "desc" } });
    return p ? { edition: p.edition, marketCode: p.marketCode, interval: p.interval as BillingInterval, amountMinor: toMinor(p.amount.toFixed(2), p.currency), currency: p.currency, validFrom: p.validFrom, validTo: p.validTo } : null;
  }
}

export class PrismaSubscriptionStore extends PrismaStoreTx implements SubscriptionStore {
  constructor(private readonly prisma: PrismaService, audit: AuditService) { super(prisma, audit); }
  transaction<T>(fn: (tx: StoreTx) => Promise<T>): Promise<T> { return this.prisma.$transaction((tx) => fn(new PrismaStoreTx(tx, this.audit))); }
  async subscriptions(scope: { orgIds?: readonly string[]; limit?: number } = {}) {
    const rows = await this.prisma.orgSubscription.findMany({ where: scope.orgIds ? { orgId: { in: [...scope.orgIds] } } : {}, take: scope.limit ?? 1000, orderBy: { currentPeriodEnd: "asc" } });
    return rows.map(subRow);
  }
}
