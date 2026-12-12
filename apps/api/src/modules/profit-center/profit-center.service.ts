import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { skuProfitability, type SkuInput } from "./profit-center.core";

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
}
