import { Inject, Injectable } from "@nestjs/common";
import { DomainError } from "../../common/errors";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import {
  compareQuotes,
  findInvoiceDuplicates,
  invoiceFingerprint,
  lostSalesEstimate,
  proposeTransfers,
  skuProfitability,
  type InvoiceKey,
  type SkuInput,
  type SupplierQuote,
} from "./profit-center.core";
import { draftLine, type DraftLine } from "./procurement-draft.core";

const minor = (v: unknown) => Math.round(Number(v ?? 0) * 100);

/** Read-only SKU profitability from sales, returns and the stock ledger cost. Nothing is stored. */
@Injectable()
export class ProfitCenterService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async skuProfit(orgId: string, branchId: string | undefined, from: Date, to: Date) {
    const br = branchId ? Prisma.sql`AND s."branchId" = ${branchId}` : Prisma.empty;
    const sold = await this.prisma.$queryRaw<Array<{ drugId: string; name: string; units: unknown; gross: unknown; discounts: unknown; cogs: unknown; nocost: unknown }>>`
      SELECT sl."drugId" AS "drugId", d."brandName" AS name, SUM(sl.quantity) AS units,
             SUM(sl."unitPrice" * sl.quantity - sl."vatAmount") AS gross, SUM(sl.discount) AS discounts,
             SUM(sl.quantity * l."unitCost") AS cogs, SUM(CASE WHEN l."unitCost" IS NULL THEN 1 ELSE 0 END) AS nocost
      FROM "SaleLine" sl JOIN "Sale" s ON s.id = sl."saleId" JOIN "StockLot" l ON l.id = sl."lotId" JOIN "Drug" d ON d.id = sl."drugId"
      WHERE s."orgId" = ${orgId} AND s.status <> 'VOIDED' AND s."soldAt" >= ${from} AND s."soldAt" <= ${to} ${br}
      GROUP BY sl."drugId", d."brandName"`;
    const returned = await this.prisma.$queryRaw<Array<{ drugId: string; refunds: unknown; cost: unknown; units: unknown }>>`
      SELECT l."drugId" AS "drugId", SUM(rt.refund / (1 + COALESCE(sl."vatRate", 0))) AS refunds, SUM(rt.quantity * l."unitCost") AS cost, SUM(rt.quantity) AS units
      FROM "SaleReturn" rt JOIN "Sale" s ON s.id = rt."saleId" LEFT JOIN "SaleLine" sl ON sl.id = rt."saleLineId" JOIN "StockLot" l ON l.id = rt."lotId"
      WHERE s."orgId" = ${orgId} AND s.status <> 'VOIDED' AND rt."createdAt" >= ${from} AND rt."createdAt" <= ${to} ${br}
      GROUP BY l."drugId"`;
    const ret = new Map(returned.map((r) => [r.drugId, r]));
    const names = new Map(sold.map((r) => [r.drugId, r.name]));
    const inputs: SkuInput[] = sold.map((r) => {
      const x = ret.get(r.drugId);
      return {
        skuId: r.drugId,
        units: Number(r.units) - Number(x?.units ?? 0),
        grossSales: minor(r.gross),
        discounts: minor(r.discounts),
        returns: minor(x?.refunds),
        // cost of units that came back is returned to stock, so it is taken off the cost of goods sold
        cogs: Number(r.nocost) > 0 ? null : minor(r.cogs) - minor(x?.cost),
      };
    });
    return {
      basis: "ACTUAL" as const,
      currencyUnit: "minor",
      from, to, branchId: branchId ?? null,
      rows: skuProfitability(inputs).map((p) => ({ ...p, name: names.get(p.skuId) ?? p.skuId })),
      note: "Gross margin only. Expiry loss and carrying cost are not allocated here; a SKU with an unknown lot cost shows no margin.",
    };
  }

  /** Draft-only reorder recommendations for one branch from the reorder policies. Writes nothing. */
  async procurementDraft(orgId: string, branchId: string, approvalsRequiredByTier: number) {
    const today = new Date().toISOString().slice(0, 10);
    const [policies, stock, onOrderRows, demand, shortDated, costs, suppliers, openPo] = await Promise.all([
      this.prisma.reorderPolicy.findMany({ where: { orgId, branchId }, include: { drug: { select: { brandName: true } } } }),
      this.prisma.$queryRaw<Array<{ drugId: string; q: bigint }>>`SELECT "drugId", COALESCE(SUM("qtyOnHand" - "qtyReserved"),0) AS q FROM "StockLot" WHERE "orgId" = ${orgId} AND "branchId" = ${branchId} AND status IN ('AVAILABLE','RESERVED') AND "expiryDate" >= kx_today() GROUP BY "drugId"`,
      this.prisma.purchaseOrderLine.findMany({ where: { purchaseOrder: { orgId, branchId, status: { in: ["SENT", "PARTIALLY_RECEIVED", "DRAFT"] } } }, select: { drugId: true, qtyOrdered: true, qtyReceived: true, purchaseOrder: { select: { status: true } } } }),
      this.prisma.$queryRaw<Array<{ drugId: string; u: bigint }>>`SELECT sl."drugId", SUM(sl.quantity) AS u FROM "SaleLine" sl JOIN "Sale" s ON s.id = sl."saleId" WHERE s."orgId" = ${orgId} AND s."branchId" = ${branchId} AND s.status <> 'VOIDED' AND s."soldAt" >= now() - interval '28 days' GROUP BY sl."drugId"`,
      this.prisma.$queryRaw<Array<{ drugId: string; q: bigint }>>`SELECT "drugId", COALESCE(SUM("qtyOnHand" - "qtyReserved"),0) AS q FROM "StockLot" WHERE "orgId" = ${orgId} AND "branchId" = ${branchId} AND status IN ('AVAILABLE','RESERVED') AND "expiryDate" >= kx_today() AND "expiryDate" < kx_today() + 60 GROUP BY "drugId"`,
      this.prisma.$queryRaw<Array<{ drugId: string; supplierId: string; unitCost: unknown }>>`SELECT DISTINCT ON ("drugId","supplierId") "drugId", "supplierId", "unitCost" FROM "StockLot" WHERE "orgId" = ${orgId} AND "supplierId" IS NOT NULL ORDER BY "drugId","supplierId","receivedAt" DESC`,
      this.prisma.supplier.findMany({ where: { orgId }, select: { id: true, active: true, leadTimeDays: true } }),
      this.prisma.purchaseOrderLine.findMany({ where: { purchaseOrder: { orgId, branchId, status: { in: ["DRAFT", "SENT"] } } }, select: { drugId: true } }),
    ]);
    const num = (rows: Array<{ drugId: string }>, k: "q" | "u") => new Map(rows.map((r) => [r.drugId, Number((r as unknown as Record<string, bigint>)[k])]));
    const on = num(stock, "q"), dem = num(demand, "u"), sd = num(shortDated, "q");
    const onOrder = new Map<string, number>();
    for (const l of onOrderRows) onOrder.set(l.drugId, (onOrder.get(l.drugId) ?? 0) + Math.max(l.qtyOrdered - l.qtyReceived, 0));
    const sup = new Map(suppliers.map((x) => [x.id, x]));
    const dup = new Set(openPo.map((x) => x.drugId));
    const lines: DraftLine[] = policies.map((p) => draftLine({
      drugId: p.drugId, name: p.drug.brandName, onHand: on.get(p.drugId) ?? 0, onOrder: onOrder.get(p.drugId) ?? 0,
      avgDailyDemand: (dem.get(p.drugId) ?? 0) / 28, leadDays: p.leadTimeDays, minQty: p.minQty, maxQty: p.maxQty, shortDatedQty: sd.get(p.drugId) ?? 0,
      currency: "EGP", today,
      supplierCosts: costs.filter((c) => c.drugId === p.drugId && sup.has(c.supplierId)).map((c) => ({ supplierId: c.supplierId, unitMinor: minor(c.unitCost), active: sup.get(c.supplierId)!.active, leadDays: sup.get(c.supplierId)!.leadTimeDays })),
      duplicateOfOpenOrder: dup.has(p.drugId), approvalsRequiredByTier,
    }));
    return { mode: "DRAFT_ONLY" as const, note: "Recommendations only. Nothing is ordered. Prices are the last received lot cost; there is no supplier quotation.", branchId, lines: lines.filter((l) => l.qty > 0 || l.status === "BLOCKED") };
  }

  compareQuotes(qty: number, costOfCapitalPctYear: number | null, quotes: SupplierQuote[]) {
    const n = Math.max(1, Math.floor(Number(qty) || 1));
    return { qty: n, assessments: compareQuotes(quotes, n, costOfCapitalPctYear), note: "Advisory only. Blocked suppliers are excluded from ranking." };
  }

  async redistributionProposals(orgId: string, opts: { drugId?: string; targetCoverDays: number; transitDays: number; minShelfDaysAfterTransit: number }) {
    if (!opts.drugId?.trim()) throw new DomainError("VALIDATION_FAILED", "drugId is required", 400);
    const drugId = opts.drugId.trim();
    const branches = await this.prisma.branch.findMany({ where: { orgId, active: true }, select: { id: true } });
    const drugFilter = Prisma.sql`AND "drugId" = ${drugId}`;
    const stock = await this.prisma.$queryRaw<Array<{ branchId: string; drugId: string; sellable: bigint; shortDated: bigint; shelfDays: number | null }>>`
      SELECT l."branchId", l."drugId",
             COALESCE(SUM(l."qtyOnHand" - l."qtyReserved"), 0) AS sellable,
             COALESCE(SUM(CASE WHEN l."expiryDate" < kx_today() + 60 THEN l."qtyOnHand" - l."qtyReserved" ELSE 0 END), 0) AS "shortDated",
             MIN(CASE WHEN l."qtyOnHand" - l."qtyReserved" > 0 THEN l."expiryDate" - kx_today() END)::int AS "shelfDays"
      FROM "StockLot" l
      WHERE l."orgId" = ${orgId} AND l.status IN ('AVAILABLE','RESERVED') AND l."expiryDate" >= kx_today() ${drugFilter}
      GROUP BY l."branchId", l."drugId"`;
    const demand = await this.prisma.$queryRaw<Array<{ branchId: string; drugId: string; u: bigint }>>`
      SELECT s."branchId", sl."drugId", SUM(sl.quantity) AS u
      FROM "SaleLine" sl JOIN "Sale" s ON s.id = sl."saleId"
      WHERE s."orgId" = ${orgId} AND s.status <> 'VOIDED' AND s."soldAt" >= now() - interval '28 days' AND sl."drugId" = ${drugId}
      GROUP BY s."branchId", sl."drugId"`;
    const demMap = new Map(demand.map((d) => [d.branchId, Number(d.u) / 28]));
    const byBranch = new Map(stock.map((r) => [r.branchId, r]));
    const inputs = branches.map((b) => {
      const r = byBranch.get(b.id);
      return {
        branchId: b.id, sellable: Number(r?.sellable ?? 0), dailyDemand: demMap.get(b.id) ?? 0,
        atExpiryRisk: Number(r?.shortDated ?? 0), shelfDaysLeft: r?.shelfDays ?? 0,
      };
    }).filter((x) => x.dailyDemand > 0 || x.sellable > 0 || x.atExpiryRisk > 0);
    const proposals = proposeTransfers(inputs, {
      targetCoverDays: opts.targetCoverDays, transitDays: opts.transitDays, minShelfDaysAfterTransit: opts.minShelfDaysAfterTransit, sameLegalEntity: true,
    });
    return { mode: "PROPOSAL_ONLY" as const, requiresApproval: true, sameLegalEntity: true, proposals, note: "Estimates only. Every transfer needs human approval and stays inside the organisation." };
  }

  async lostSalesEstimate(orgId: string, branchId: string | undefined, drugId: string, from: Date, to: Date) {
    const br = branchId ? Prisma.sql`AND "branchId" = ${branchId}` : Prisma.empty;
    const events = await this.prisma.stockoutEvent.findMany({
      where: { orgId, drugId, ...(branchId ? { branchId } : {}), startedOn: { lte: to } },
      select: { startedOn: true, endedOn: true },
    });
    const dayMs = 86_400_000;
    const daysBetween = (a: Date, b: Date) => Math.max(0, Math.floor((b.getTime() - a.getTime()) / dayMs) + 1);
    let stockoutDays = 0;
    for (const e of events) {
      const start = e.startedOn < from ? from : e.startedOn;
      const end = (e.endedOn && e.endedOn < to ? e.endedOn : to);
      if (start <= end) stockoutDays += daysBetween(start, end);
    }
    const windowDays = daysBetween(from, to);
    const sold = await this.prisma.$queryRaw<Array<{ units: bigint }>>`
      SELECT COALESCE(SUM(sl.quantity), 0) AS units FROM "SaleLine" sl
      JOIN "Sale" s ON s.id = sl."saleId"
      WHERE s."orgId" = ${orgId} AND sl."drugId" = ${drugId} AND s.status <> 'VOIDED'
        AND s."soldAt" >= ${from} AND s."soldAt" <= ${to} ${br}`;
    const unitsSold = Number(sold[0]?.units ?? 0);
    const daysAvailable = Math.max(0, windowDays - stockoutDays);
    const sku = await this.skuProfit(orgId, branchId, from, to);
    const row = sku.rows.find((r) => r.skuId === drugId);
    const unitMargin = row?.grossMargin != null && row.units > 0 ? Math.round((row.grossMargin as number) / row.units) : null;
    const est = lostSalesEstimate({ stockoutDays, daysAvailable, unitsSoldWhileAvailable: unitsSold, unitMargin });
    return { drugId, from, to, branchId: branchId ?? null, stockoutDays, daysAvailable, unitsSoldWhileAvailable: unitsSold, ...est };
  }

  /** Advisory duplicate check against goods-receipt invoice numbers for the supplier. Writes nothing. */
  async checkInvoiceDuplicate(orgId: string, incoming: InvoiceKey) {
    if (!incoming.supplierId?.trim() || !incoming.invoiceNo?.trim()) {
      throw new DomainError("VALIDATION_FAILED", "supplierId and invoiceNo are required", 400);
    }
    const date = (incoming.date || new Date().toISOString()).slice(0, 10);
    const total = Number(incoming.total);
    if (!Number.isFinite(total)) throw new DomainError("VALIDATION_FAILED", "total must be a number", 400);
    const rows = await this.prisma.goodsReceipt.findMany({
      where: { orgId, supplierId: incoming.supplierId, invoiceNo: { not: null } },
      select: { supplierId: true, invoiceNo: true, invoiceTotal: true, receivedAt: true },
      take: 500,
      orderBy: { receivedAt: "desc" },
    });
    const existing: InvoiceKey[] = rows
      .filter((r) => r.supplierId && r.invoiceNo)
      .map((r) => ({
        supplierId: r.supplierId as string,
        invoiceNo: r.invoiceNo as string,
        total: minor(r.invoiceTotal),
        date: r.receivedAt.toISOString().slice(0, 10),
      }));
    const key: InvoiceKey = { supplierId: incoming.supplierId.trim(), invoiceNo: incoming.invoiceNo, total, date };
    const result = findInvoiceDuplicates(existing, key);
    return {
      mode: "ADVISORY" as const,
      fingerprint: invoiceFingerprint(key),
      ...result,
      note: "Advisory only. Does not block receipt; a human decides whether to continue.",
    };
  }
}
