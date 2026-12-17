import { MARKET_TZ, marketDay, marketDayStart, marketToday } from "../../common/dates";
import { BadRequestException, Body, Controller, Get, Inject, Injectable, Module, Put, Query } from "@nestjs/common";
import { IsArray, IsOptional, IsString } from "class-validator";
import { applyLayout, toLayout } from "./layout";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { PrismaService } from "../../prisma/prisma.service";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { resolveBranchId } from "../../common/branch-scope";
import { money } from "../../common/money";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import { PermissionsService } from "../../auth/permissions.service";
import { FinanceService } from "../finance/finance.service";
import { FinanceModule } from "../finance/finance.module";
import { AlertsService } from "../admin/alerts.service";
import { AdminModule } from "../admin/admin.module";
import { SuppliersModule } from "../suppliers/suppliers.module";
import { PoMatchService } from "../purchasing/po-match.service";

@Injectable()
export class DashboardService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService, @Inject(PermissionsService) private readonly perms: PermissionsService, @Inject(FinanceService) private readonly finance: FinanceService, @Inject(AlertsService) private readonly alerts: AlertsService, @Inject(PoMatchService) private readonly poMatch: PoMatchService) {}

  async summary(u: AuthUser, branchId: string) {
    const start = marketToday();
    const in30 = new Date(start.getTime() + 30 * 86_400_000);
    const ordersOn = this.flags.isEnabled("pharmacy.kiorly_orders", { orgId: u.orgId, market: u.market });
    const [sales, rxQueue, blocked, expiring, expired, shift, orders, pendingDisp, conflicts, lowRows] = await Promise.all([
      this.prisma.sale.aggregate({ where: { orgId: u.orgId, branchId, soldAt: { gte: start }, status: { not: "VOIDED" } }, _sum: { total: true }, _count: true }),
      this.prisma.prescription.count({ where: { orgId: u.orgId, branchId, status: { in: ["RECEIVED", "VALIDATING", "VALIDATED", "PARTIALLY_DISPENSED"] } } }),
      this.prisma.stockLot.count({ where: { orgId: u.orgId, branchId, status: { in: ["QUARANTINE", "RECALLED", "EXPIRED"] }, qtyOnHand: { gt: 0 } } }),
      this.prisma.stockLot.count({ where: { orgId: u.orgId, branchId, status: { in: ["AVAILABLE", "RESERVED"] }, qtyOnHand: { gt: 0 }, expiryDate: { gte: start, lte: in30 } } }),
      this.prisma.stockLot.count({ where: { orgId: u.orgId, branchId, status: { in: ["AVAILABLE", "RESERVED"] }, qtyOnHand: { gt: 0 }, expiryDate: { lt: start } } }),
      this.prisma.shift.findFirst({ where: { orgId: u.orgId, branchId, status: "OPEN" } }),
      ordersOn ? this.prisma.kiorexOrder.count({ where: { orgId: u.orgId, branchId, status: "RECEIVED" } }) : Promise.resolve(null),
      this.prisma.dispensing.count({ where: { orgId: u.orgId, branchId, status: { in: ["RESERVED"] } } }),
      this.prisma.syncConflict.count({ where: { orgId: u.orgId, branchId, resolved: false } }),
      this.prisma.$queryRaw<Array<{ n: bigint }>>`
        SELECT COUNT(*) AS n FROM "ReorderPolicy" p WHERE p."orgId" = ${u.orgId} AND p."branchId" = ${branchId} AND
        COALESCE((SELECT SUM(l."qtyOnHand" - l."qtyReserved") FROM "StockLot" l WHERE l."branchId" = p."branchId" AND l."drugId" = p."drugId" AND l.status IN ('AVAILABLE','RESERVED') AND l."expiryDate" >= kx_today()),0) <= p."minQty"`,
    ]);
    const [trend, top, refills, rxWaiting, discrepancies, can] = await Promise.all([
      // "soldAt" is a `timestamp without time zone` holding UTC (Prisma): tag it UTC first, then convert to Cairo's wall
      // clock before taking the calendar day (same form as trend() below). A single AT TIME ZONE would re-interpret the
      // stored UTC wall time as if it were already Cairo time and shift the day the wrong way.
      this.prisma.$queryRaw<Array<{ day: Date; total: string }>>`SELECT date_trunc('day', (s."soldAt" AT TIME ZONE 'UTC') AT TIME ZONE ${MARKET_TZ})::date AS day, SUM(s.total) AS total FROM "Sale" s WHERE s."orgId" = ${u.orgId} AND s."branchId" = ${branchId} AND s.status <> 'VOIDED' AND s."soldAt" >= ${new Date(start.getTime() - 6 * 86_400_000)} GROUP BY 1 ORDER BY 1`,
      this.prisma.$queryRaw<Array<{ brandName: string; qty: bigint }>>`SELECT d."brandName", SUM(sl.quantity) AS qty FROM "SaleLine" sl JOIN "Sale" s ON s.id = sl."saleId" JOIN "Drug" d ON d.id = sl."drugId" WHERE s."orgId" = ${u.orgId} AND s."branchId" = ${branchId} AND s.status <> 'VOIDED' AND s."soldAt" >= ${new Date(start.getTime() - 6 * 86_400_000)} GROUP BY 1 ORDER BY 2 DESC LIMIT 5`,
      this.prisma.prescription.count({ where: { orgId: u.orgId, branchId, status: "DISPENSED", nextRefillDueAt: { not: null, lte: new Date(Date.now() + 3 * 86_400_000) } } }),
      this.prisma.prescription.count({ where: { orgId: u.orgId, branchId, status: { in: ["RECEIVED", "VALIDATING"] } } }),
      this.prisma.controlledDiscrepancy.count({ where: { orgId: u.orgId, branchId, status: "OPEN" } }),
      this.perms.forRole(u.orgId, u.role),
    ]);
    const finance = can.has("finance.read") ? await this.finance.overview({ orgId: u.orgId, branchId, from: start, to: new Date() }) : null;
    return {
      salesTrend: trend.map((r) => ({ day: r.day.toISOString().slice(0, 10), total: money(r.total) })), topSellers: top.map((r) => ({ brandName: r.brandName, qty: Number(r.qty) })), refillsDue: refills, rxVerification: rxWaiting, controlledDiscrepancies: discrepancies,
      finance: finance ? { revenueNet: finance.sales.revenueNet, grossMargin: finance.grossMargin, grossMarginPct: finance.grossMarginPct, expenses: finance.expenses.total, receivables: finance.receivables, payables: finance.payables } : null,
      today: { salesCount: sales._count, salesTotal: money(sales._sum.total) }, rxQueue, awaitingSignoff: pendingDisp, blockedLots: blocked, expiring30: expiring, expiredInStock: expired, lowStock: Number(lowRows[0]?.n ?? 0),
      openShift: shift ? { id: shift.id, openedAt: shift.openedAt } : null, kiorexOrdersPending: orders, syncConflicts: conflicts,
    };
  }

  /**
   * Sales per market day for the last `days` days and the same number before (the dashboard chart). A read of existing sales only: voided sales
   * are not counted, nothing is estimated, and a day without sales is a real zero. Same branch scope as the summary.
   */
  async trend(u: AuthUser, branchId: string, q: { days?: string } = {}) {
    const days = Math.min(30, Math.max(7, Math.round(Number(q.days) || 14)));
    const today = marketDay(new Date()), DAY = 86_400_000;
    const at = (back: number) => new Date(new Date(`${today}T00:00:00.000Z`).getTime() - back * DAY).toISOString().slice(0, 10);
    const first = at(2 * days - 1);
    const rows = await this.prisma.$queryRaw<Array<{ day: Date; total: string; n: bigint }>>`SELECT date_trunc('day', (s."soldAt" AT TIME ZONE 'UTC') AT TIME ZONE ${MARKET_TZ})::date AS day, SUM(s.total) AS total, COUNT(*) AS n FROM "Sale" s WHERE s."orgId" = ${u.orgId} AND s."branchId" = ${branchId} AND s.status <> 'VOIDED' AND s."soldAt" >= ${marketDayStart(first)} GROUP BY 1`;
    const by = new Map(rows.map((r) => [r.day.toISOString().slice(0, 10), { total: Number(r.total), n: Number(r.n) }]));
    const all = Array.from({ length: 2 * days }, (_, i) => at(2 * days - 1 - i));
    const total = all.map((d) => by.get(d)?.total ?? 0), count = all.map((d) => by.get(d)?.n ?? 0);
    return { days, labels: all.slice(days), sales: total.slice(days), previous: total.slice(0, days), counts: count.slice(days) };
  }

  /** Operational command center: what needs a person at this branch now. Counts only (no patient data), each linked to its source. */
  async commandCenter(u: AuthUser, branchId: string, now = new Date()) {
    const start = marketToday(), in30 = new Date(start.getTime() + 30 * 86_400_000);
    const at = { orgId: u.orgId, branchId };
    const held = { ...at, qtyOnHand: { gt: 0 }, status: { in: ["AVAILABLE" as const, "RESERVED" as const] } };
    const can = await this.perms.forRole(u.orgId, u.role);
    const [rx, pending, market, delivery, { out, low }, expiring, expired, poOpen, poLate, poMatch, transfers, returns, shift, conflicts, controlled] = await Promise.all([
      this.prisma.prescription.count({ where: { ...at, status: { in: ["RECEIVED", "VALIDATING", "VALIDATED", "PARTIALLY_DISPENSED"] } } }),
      this.prisma.dispensing.count({ where: { ...at, status: "RESERVED" } }),
      this.prisma.kiorexOrder.count({ where: { ...at, status: { in: ["RECEIVED", "ACCEPTED", "PARTIALLY_ACCEPTED"] } } }),
      this.prisma.kiorexOrder.count({ where: { ...at, status: { in: ["READY", "OUT_FOR_DELIVERY"] } } }),
      this.reorderCounts(u.orgId, branchId),
      this.prisma.stockLot.count({ where: { ...held, expiryDate: { gte: start, lte: in30 } } }),
      this.prisma.stockLot.count({ where: { ...held, expiryDate: { lt: start } } }),
      this.prisma.purchaseOrder.count({ where: { ...at, status: { in: ["SENT", "PARTIALLY_RECEIVED"] } } }),
      this.prisma.purchaseOrder.count({ where: { ...at, status: { in: ["SENT", "PARTIALLY_RECEIVED"] }, expectedAt: { lt: start } } }),
      this.poMatch.countDiscrepancies(u.orgId, branchId),
      this.prisma.stockTransfer.count({ where: { orgId: u.orgId, OR: [{ fromBranchId: branchId, status: "REQUESTED" }, { toBranchId: branchId, status: "IN_TRANSIT" }] } }),
      this.prisma.saleReturn.count({ where: { sale: at, createdAt: { gte: start } } }),
      this.prisma.shift.count({ where: { ...at, status: "OPEN" } }),
      this.prisma.syncConflict.count({ where: { ...at, resolved: false } }),
      this.prisma.controlledDiscrepancy.count({ where: { ...at, status: "OPEN" } }),
    ]);
    const item = (id: string, severity: "CRITICAL" | "HIGH" | "MEDIUM" | "INFO", count: number, source: string, route: string, permission: string) => ({ id, severity, count, source, route, permission });
    const items = [
      item("controlled.discrepancy", "CRITICAL", controlled, "ControlledDiscrepancy", "/controlled", "controlled.read"),
      item("stock.expired", "CRITICAL", expired, "StockLot", "/inventory", "inventory.read"),
      item("stock.out", "HIGH", out, "ReorderPolicy", "/inventory", "inventory.read"),
      item("stock.low", "HIGH", low, "ReorderPolicy", "/inventory", "inventory.read"),
      item("stock.expiring_30d", "MEDIUM", expiring, "StockLot", "/inventory", "inventory.read"),
      item("rx.queue", "HIGH", rx, "Prescription", "/rx", "rx.read"),
      item("dispensing.pending", "HIGH", pending, "Dispensing", "/rx", "rx.read"),
      item("marketplace.to_prepare", "HIGH", market, "KiorexOrder", "/orders", "orders.read"),
      item("marketplace.delivery_pickup", "MEDIUM", delivery, "KiorexOrder", "/orders", "orders.read"),
      item("purchasing.incoming", "INFO", poOpen, "PurchaseOrder", "/purchasing", "supplier.read"),
      item("purchasing.late", "HIGH", poLate, "PurchaseOrder", "/purchasing", "supplier.read"),
      item("purchasing.match_discrepancy", "HIGH", poMatch, "PurchaseOrder", "/purchasing", "supplier.read"),
      item("transfers.open", "MEDIUM", transfers, "StockTransfer", "/inventory", "inventory.read"),
      item("returns.today", "INFO", returns, "SaleReturn", "/pos", "pos.sell"),
      item("register.open_shifts", "INFO", shift, "Shift", "/pos", "pos.sell"),
      item("sync.conflicts", "HIGH", conflicts, "SyncConflict", "/pos", "pos.sell"),
    ];
    const visible = items.filter((i) => can.has(i.permission as never)).map(({ permission: _, ...i }) => i);
    const [saved] = await this.prisma.$queryRaw<Array<{ body: unknown }>>`select body from command_center_layout where org_id = ${u.orgId} and user_id = ${u.userId} and surface = 'operations'`;
    return { generatedAt: now.toISOString(), branchId, items: applyLayout(visible, saved?.body, (i) => i.severity === "CRITICAL") };
  }

  /** Order and hiding only; an empty body restores the default. */
  async saveLayout(u: AuthUser, branchId: string, body: { order?: unknown; hidden?: unknown }) {
    const { items } = await this.commandCenter(u, branchId);
    let layout;
    try { layout = toLayout(body, items.map((i) => i.id), items.filter((i) => i.mandatory).map((i) => i.id)); } catch (e) {
      if (e instanceof RangeError) throw new BadRequestException({ code: "LAYOUT_INVALID", message: e.message });
      throw e;
    }
    if (!layout.order.length && !layout.hidden.length) await this.prisma.$executeRaw`delete from command_center_layout where org_id = ${u.orgId} and user_id = ${u.userId} and surface = 'operations'`;
    else await this.prisma.$executeRaw`insert into command_center_layout(org_id,user_id,surface,body) values (${u.orgId},${u.userId},'operations',${JSON.stringify(layout)}::jsonb) on conflict (org_id,user_id,surface) do update set body = excluded.body, updated_at = now()`;
    return layout;
  }

  private async reorderCounts(orgId: string, branchId: string): Promise<{ out: number; low: number }> {
    const rows = await this.prisma.$queryRaw<Array<{ minQty: number; usable: bigint }>>`
      SELECT p."minQty", COALESCE((SELECT SUM(l."qtyOnHand" - l."qtyReserved") FROM "StockLot" l WHERE l."branchId" = p."branchId" AND l."drugId" = p."drugId" AND l.status IN ('AVAILABLE','RESERVED') AND l."expiryDate" >= kx_today()),0) AS usable
      FROM "ReorderPolicy" p WHERE p."orgId" = ${orgId} AND p."branchId" = ${branchId}`;
    return { out: rows.filter((r) => Number(r.usable) <= 0).length, low: rows.filter((r) => Number(r.usable) > 0 && Number(r.usable) <= r.minQty).length };
  }
}

class LayoutDto {
  @IsOptional() @IsArray() @IsString({ each: true }) order?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) hidden?: string[];
}

@ApiTags("dashboard")
@ApiBearerAuth()
@Controller("dashboard")
export class DashboardController {
  constructor(@Inject(DashboardService) private readonly svc: DashboardService, @Inject(PrismaService) private readonly prisma: PrismaService) {}
  @Get() @Perm("catalogue.read")
  async get(@CurrentUser() u: AuthUser, @Query("branchId") branchId?: string) { return this.svc.summary(u, await resolveBranchId(this.prisma, u, branchId)); }

  @Get("trend") @Perm("catalogue.read")
  async trend(@CurrentUser() u: AuthUser, @Query("branchId") branchId?: string, @Query("days") days?: string) { return this.svc.trend(u, await resolveBranchId(this.prisma, u, branchId), { days }); }

  @Get("command-center") @Perm("catalogue.read")
  async commandCenter(@CurrentUser() u: AuthUser, @Query("branchId") branchId?: string) { return this.svc.commandCenter(u, await resolveBranchId(this.prisma, u, branchId)); }

  @Put("command-center/layout") @Perm("catalogue.read")
  async layout(@CurrentUser() u: AuthUser, @Body() body: LayoutDto, @Query("branchId") branchId?: string) { return this.svc.saveLayout(u, await resolveBranchId(this.prisma, u, branchId), body); }

  /** Dev inbox of every (mock) outbound message — WhatsApp / SMS / email. */
  @Get("notifications") @Perm("settings.read")
  notifications(@CurrentUser() u: AuthUser) { return this.prisma.notification.findMany({ where: { orgId: u.orgId }, orderBy: { createdAt: "desc" }, take: 100 }); }

  /** Outbox visibility for operators (events to Kiorly and their delivery state). */
  @Get("outbox") @Perm("settings.read")
  outbox(@CurrentUser() u: AuthUser) { return this.prisma.outboxEvent.findMany({ where: { orgId: u.orgId }, orderBy: { occurredAt: "desc" }, take: 100, select: { id: true, type: true, aggregateId: true, status: true, attempts: true, lastError: true, occurredAt: true, sentAt: true } }); }
}

@Module({ imports: [FinanceModule, AdminModule, SuppliersModule], controllers: [DashboardController], providers: [DashboardService] })
export class DashboardModule {}
