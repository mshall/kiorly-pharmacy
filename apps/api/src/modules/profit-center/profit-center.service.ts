import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { skuProfitability, type SkuInput } from "./profit-center.core";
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
}
