import { Inject, Injectable, Logger } from "@nestjs/common";
import { toCsv } from "@kiorly/vertical-framework";
import { PrismaService } from "../../prisma/prisma.service";
import { NotificationsService } from "../../platform/adapters/notifications.service";
import { DomainError, notFound } from "../../common/errors";
import { marketToday } from "../../common/dates";
import { xlsxWriter } from "@kiorly/engines";
import type { AuthUser } from "../../auth/auth-user";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import { PHARMACY_KPIS, nextRun, pharmacyKpis, previousPeriod, type BranchFacts } from "./analytics.core";

const asDate = (s: string) => new Date(`${s}T00:00:00.000Z`);
const n = (v: unknown) => Math.round(Number(v ?? 0) * 100);

/** S09 management analytics: branch comparison over the KPI definitions, spreadsheet export and scheduled e-mails (aggregates only). */
@Injectable()
export class AnalyticsService {
  private readonly log = new Logger("Analytics");
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(NotificationsService) private readonly notify: NotificationsService, @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService) {}

  /** Facts per branch for [from, to] (market dates, inclusive). Stock figures are as of now. */
  async facts(orgId: string, from: string, to: string, branchIds?: string[]): Promise<BranchFacts[]> {
    if (from > to) throw new DomainError("PERIOD_INVALID", "The period starts after it ends", 422);
    if ((asDate(to).getTime() - asDate(from).getTime()) / 86_400_000 > 366) throw new DomainError("PERIOD_TOO_LONG", "Choose a period of at most one year", 422);
    const branches = await this.prisma.branch.findMany({ where: { orgId, ...(branchIds?.length ? { id: { in: branchIds } } : {}) }, select: { id: true } });
    const ids = branches.map((b) => b.id);
    const start = asDate(from), end = new Date(asDate(to).getTime() + 86_400_000);
    const today = marketToday(), soon = new Date(today.getTime() + 90 * 86_400_000);
    const [sales, cost, refunds, reorder, stock, claims] = await Promise.all([
      this.prisma.$queryRaw<Array<{ branchId: string; total: unknown; cnt: bigint; rx: bigint }>>`SELECT "branchId", SUM(total) AS total, COUNT(*) AS cnt, COUNT(*) FILTER (WHERE "dispensingId" IS NOT NULL) AS rx FROM "Sale" WHERE "orgId" = ${orgId} AND status IN ('COMPLETED','PARTIALLY_RETURNED','RETURNED') AND "soldAt" >= ${start} AND "soldAt" < ${end} GROUP BY "branchId"`,
      this.prisma.$queryRaw<Array<{ branchId: string; cost: unknown }>>`SELECT s."branchId", SUM(l.quantity * lot."unitCost") AS cost FROM "SaleLine" l JOIN "Sale" s ON s.id = l."saleId" JOIN "StockLot" lot ON lot.id = l."lotId" WHERE s."orgId" = ${orgId} AND s.status IN ('COMPLETED','PARTIALLY_RETURNED','RETURNED') AND s."soldAt" >= ${start} AND s."soldAt" < ${end} GROUP BY s."branchId"`,
      this.prisma.$queryRaw<Array<{ branchId: string; refund: unknown }>>`SELECT s."branchId", SUM(r.refund) AS refund FROM "SaleReturn" r JOIN "Sale" s ON s.id = r."saleId" WHERE s."orgId" = ${orgId} AND r."createdAt" >= ${start} AND r."createdAt" < ${end} GROUP BY s."branchId"`,
      this.prisma.$queryRaw<Array<{ branchId: string; tracked: bigint; out: bigint }>>`SELECT p."branchId", COUNT(*) AS tracked, COUNT(*) FILTER (WHERE COALESCE((SELECT SUM(l."qtyOnHand") FROM "StockLot" l WHERE l."branchId" = p."branchId" AND l."drugId" = p."drugId" AND l.status IN ('AVAILABLE','RESERVED') AND l."expiryDate" >= ${today}), 0) <= 0) AS out FROM "ReorderPolicy" p WHERE p."orgId" = ${orgId} GROUP BY p."branchId"`,
      this.prisma.$queryRaw<Array<{ branchId: string; value: unknown; soon: unknown }>>`SELECT "branchId", SUM("qtyOnHand" * "unitCost") AS value, SUM("qtyOnHand" * "unitCost") FILTER (WHERE "expiryDate" < ${soon}) AS soon FROM "StockLot" WHERE "orgId" = ${orgId} AND status IN ('AVAILABLE','RESERVED') AND "qtyOnHand" > 0 AND "expiryDate" >= ${today} GROUP BY "branchId"`,
      this.prisma.$queryRaw<Array<{ branchId: string; approved: unknown; paid: unknown }>>`SELECT "branchId", SUM(COALESCE("approvedAmount", 0)) AS approved, SUM("paidAmount") AS paid FROM "InsurerClaim" WHERE "orgId" = ${orgId} AND status IN ('APPROVED','PARTIALLY_APPROVED','PAID') AND "createdAt" >= ${start} AND "createdAt" < ${end} GROUP BY "branchId"`,
    ]);
    const by = <T extends { branchId: string }>(rows: T[], id: string) => rows.find((r) => r.branchId === id);
    return ids.map((id) => ({ branchRef: id, salesMinor: n(by(sales, id)?.total), salesCount: Number(by(sales, id)?.cnt ?? 0), costMinor: n(by(cost, id)?.cost), rxSales: Number(by(sales, id)?.rx ?? 0), refundsMinor: n(by(refunds, id)?.refund), reorderTracked: Number(by(reorder, id)?.tracked ?? 0), reorderOut: Number(by(reorder, id)?.out ?? 0), stockMinor: n(by(stock, id)?.value), nearExpiryMinor: n(by(stock, id)?.soon), approvedMinor: n(by(claims, id)?.approved), paidMinor: n(by(claims, id)?.paid) }));
  }

  async kpis(u: AuthUser, q: { from: string; to: string; branchIds?: string[] }) {
    const scope = u.branchId ? [u.branchId] : q.branchIds;
    const facts = await this.facts(u.orgId, q.from, q.to, scope);
    const branches = await this.prisma.branch.findMany({ where: { id: { in: facts.map((f) => f.branchRef) } }, select: { id: true, name: true, code: true } });
    return { from: q.from, to: q.to, definitions: PHARMACY_KPIS, branches, values: pharmacyKpis(facts) };
  }

  async export(u: AuthUser, q: { from: string; to: string; format: "csv" | "xlsx"; locale?: string }) {
    const r = await this.kpis(u, q);
    const ar = q.locale === "ar";
    const name = (g: string) => (g === "all" ? (ar ? "كل الفروع" : "All branches") : r.branches.find((b) => b.id === g)?.name ?? g);
    const header = [ar ? "المؤشر" : "KPI", ar ? "الفرع" : "Branch", ar ? "البسط" : "Numerator", ar ? "المقام" : "Denominator", ar ? "القيمة" : "Value", ar ? "الوحدة" : "Unit"];
    const rows = r.values.map((v) => { const d = PHARMACY_KPIS.find((k) => k.id === v.id)!; const money = d.unit === "MINOR"; return [ar ? d.label.ar : d.label.en, name(v.group), money ? v.numerator / 100 : v.numerator, v.denominator, v.value === null ? null : money ? v.value / 100 : v.value, d.unit === "MINOR" ? (ar ? "مبلغ" : "money") : d.unit === "PERCENT" ? "%" : d.unit.toLowerCase()] as Array<string | number | null>; });
    if (q.format === "xlsx") return { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: `kpis-${q.from}-${q.to}.xlsx`, body: xlsxWriter.xlsxSimple(`${q.from} ${q.to}`, header, rows) };
    return { type: "text/csv; charset=utf-8", name: `kpis-${q.from}-${q.to}.csv`, body: Buffer.from("﻿" + toCsv(header, rows), "utf8") };
  }

  // ---------- schedules
  async schedules(u: AuthUser) { return this.prisma.reportSchedule.findMany({ where: { orgId: u.orgId }, orderBy: { createdAt: "desc" } }); }
  async createSchedule(u: AuthUser, d: { frequency: "WEEKLY" | "MONTHLY"; recipients: string[]; locale?: string }) {
    const recipients = [...new Set(d.recipients.map((r) => r.trim().toLowerCase()))];
    const staff = await this.prisma.staffUser.findMany({ where: { orgId: u.orgId, active: true, email: { in: recipients } }, select: { email: true } });
    const unknown = recipients.filter((r) => !staff.some((s) => s.email?.toLowerCase() === r));
    if (unknown.length) throw new DomainError("RECIPIENT_NOT_STAFF", "Reports go only to active staff of this pharmacy", 422, { unknown });
    const s = await this.prisma.reportSchedule.create({ data: { orgId: u.orgId, frequency: d.frequency, recipients, locale: d.locale ?? "ar", nextRunAt: nextRun(d.frequency, new Date()), createdBy: u.userId } });
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "analytics.schedule_created", entityType: "ReportSchedule", entityId: s.id, meta: { frequency: d.frequency, recipients: recipients.length } } });
    return s;
  }
  async deleteSchedule(u: AuthUser, id: string) {
    const n2 = await this.prisma.reportSchedule.updateMany({ where: { id, orgId: u.orgId, active: true }, data: { active: false } });
    if (!n2.count) throw notFound("Schedule", id);
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "analytics.schedule_stopped", entityType: "ReportSchedule", entityId: id } });
    return { ok: true };
  }

  /** Sends every due schedule once (claimed by moving nextRunAt first, so two workers never send the same run). */
  async runDue(now = new Date()) {
    const due = await this.prisma.reportSchedule.findMany({ where: { active: true, nextRunAt: { lte: now } }, take: 50 });
    let sent = 0;
    for (const s of due) {
      const claimed = await this.prisma.reportSchedule.updateMany({ where: { id: s.id, nextRunAt: s.nextRunAt }, data: { nextRunAt: nextRun(s.frequency as "WEEKLY" | "MONTHLY", now), lastRunAt: now } });
      if (!claimed.count) continue;
      if (!this.flags.isEnabled("pharmacy.analytics", { orgId: s.orgId })) continue;
      const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: s.orgId }, select: { name: true } });
      const p = previousPeriod(s.frequency as "WEEKLY" | "MONTHLY", marketToday(now).toISOString().slice(0, 10));
      const v = pharmacyKpis(await this.facts(s.orgId, p.from, p.to)).filter((x) => x.group === "all");
      const val = (id: string) => v.find((x) => x.id === id)?.value;
      for (const to of s.recipients) {
        try { await this.notify.send({ orgId: s.orgId, channel: "EMAIL", recipient: to, template: "report.scheduled", locale: s.locale === "en" ? "en" : "ar", vars: { pharmacy: tenant.name, from: p.from, to: p.to, sales: ((val("net_sales") ?? 0) / 100).toFixed(2), basket: val("average_basket") == null ? "-" : (val("average_basket")! / 100).toFixed(2), margin: val("gross_margin") ?? "-", stockouts: val("stockout_rate") ?? "-" }, refType: "ReportSchedule", refId: s.id }); sent++; }
        catch (e) { this.log.warn(`scheduled report ${s.id} not sent (${String((e as Error).message).slice(0, 80)})`); }
      }
    }
    return { due: due.length, sent };
  }
}
