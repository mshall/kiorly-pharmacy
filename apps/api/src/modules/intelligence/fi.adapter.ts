import { Inject, Injectable } from "@nestjs/common";
import type { fiMetrics, fiDetectors } from "@kiorex/engines";
import { PrismaService } from "../../prisma/prisma.service";
import { addDays, marketToday } from "../../common/dates";
import { D, type DecimalValue } from "../../common/money";
import { Prisma } from "../../generated/prisma/client";

const THREE_DECIMALS = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);
export const minorOf = (v: DecimalValue, currency: string) => Math.round(Number(D(v).mul(THREE_DECIMALS.has(currency) ? 1000 : 100)));
const iso = (d: Date) => d.toISOString().slice(0, 10);
type Flow = { id: string; branchId: string | null; on: Date; amount: unknown };

/** Pharmacy's side of the shared Financial Intelligence contract: read-only, organisation-scoped queries. Coverage says what is not complete. */
@Injectable()
export class PharmacyFiAdapter {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async facts(scope: fiMetrics.FiScope): Promise<{ facts: fiMetrics.FiFact[]; coverage: fiMetrics.Coverage }> {
    const { orgRef: org, currency, branchRef } = scope;
    const from = new Date(`${scope.from}T00:00:00.000Z`), to = new Date(`${scope.to}T23:59:59.999Z`);
    const branch = (c: Prisma.Sql) => (branchRef ? Prisma.sql`AND ${c} = ${branchRef}` : Prisma.empty);
    const facts: fiMetrics.FiFact[] = [];
    const push = (kind: fiMetrics.FactKind, sourceType: string, rows: Flow[], extra: Partial<fiMetrics.FiFact> = {}) => {
      for (const r of rows) {
        const amountMinor = minorOf((r.amount ?? 0) as DecimalValue, currency);
        if (amountMinor > 0) facts.push({ kind, amountMinor, currency, orgRef: org, ...(r.branchId ? { branchRef: r.branchId } : {}), occurredOn: iso(r.on), sourceType, sourceId: r.id, ...extra });
      }
    };
    const sale = Prisma.sql`s."orgId" = ${org} AND s.status <> 'VOIDED' AND s."soldAt" >= ${from} AND s."soldAt" <= ${to} ${branch(Prisma.sql`s."branchId"`)}`;
    const returned = Prisma.sql`s."orgId" = ${org} AND s.status <> 'VOIDED' AND rt."createdAt" >= ${from} AND rt."createdAt" <= ${to} ${branch(Prisma.sql`s."branchId"`)}`;
    const [booked, discounts, refunds, cost, priorReturns, paid, expenses] = await Promise.all([
      this.prisma.$queryRaw<Flow[]>`SELECT s.id, s."branchId", s."soldAt" AS on, SUM(sl."unitPrice" * sl.quantity - sl."vatAmount") AS amount FROM "Sale" s JOIN "SaleLine" sl ON sl."saleId" = s.id WHERE ${sale} GROUP BY s.id`,
      this.prisma.$queryRaw<Flow[]>`SELECT s.id, s."branchId", s."soldAt" AS on, SUM(sl.discount) AS amount FROM "Sale" s JOIN "SaleLine" sl ON sl."saleId" = s.id WHERE ${sale} GROUP BY s.id`,
      this.prisma.$queryRaw<Flow[]>`SELECT rt.id, s."branchId", rt."createdAt" AS on, rt.refund / (1 + COALESCE(sl."vatRate",0)) AS amount FROM "SaleReturn" rt JOIN "Sale" s ON s.id = rt."saleId" LEFT JOIN "SaleLine" sl ON sl.id = rt."saleLineId" WHERE ${returned}`,
      // cost of what was sold in the period, less what of it came back by the period end
      this.prisma.$queryRaw<Flow[]>`SELECT s.id, s."branchId", s."soldAt" AS on, SUM(sl.quantity * l."unitCost") - COALESCE((SELECT SUM(r.quantity * x."unitCost") FROM "SaleReturn" r JOIN "StockLot" x ON x.id = r."lotId" WHERE r."saleId" = s.id AND r."createdAt" <= ${to}),0) AS amount
        FROM "Sale" s JOIN "SaleLine" sl ON sl."saleId" = s.id JOIN "StockLot" l ON l.id = sl."lotId" WHERE ${sale} GROUP BY s.id`,
      this.prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM "SaleReturn" rt JOIN "Sale" s ON s.id = rt."saleId" WHERE ${returned} AND s."soldAt" < ${from}`,
      this.prisma.$queryRaw<Flow[]>`SELECT p.id, s."branchId", p."paidAt" AS on, p.amount FROM "SalePayment" p JOIN "Sale" s ON s.id = p."saleId" WHERE s."orgId" = ${org} AND s.status <> 'VOIDED' AND p.status = 'CAPTURED' AND p.method NOT IN ('CUSTOMER_CREDIT','LOYALTY_POINTS','INSURANCE','KIOREX_PREPAID') AND p."paidAt" >= ${from} AND p."paidAt" <= ${to} ${branch(Prisma.sql`s."branchId"`)}`,
      this.prisma.$queryRaw<Flow[]>`SELECT id, "branchId", "expenseDate" AS on, amount FROM "Expense" WHERE "orgId" = ${org} AND "voidedAt" IS NULL AND "expenseDate" >= ${from} AND "expenseDate" <= ${to} ${branch(Prisma.sql`"branchId"`)}`,
    ]);
    push("REVENUE_BOOKED", "Sale", booked);
    push("DISCOUNT", "Sale", discounts);
    push("REFUND", "SaleReturn", refunds);
    push("DIRECT_COST", "Sale", cost);
    push("PAYMENT_COLLECTED", "SalePayment", paid);
    push("OPERATING_EXPENSE", "Expense", expenses);

    const today = iso(marketToday());
    const asOf = scope.to < today ? scope.to : today;
    const complete: fiMetrics.SourceCoverage = { status: "complete", asOf };
    const partial: fiMetrics.SourceCoverage = { status: "partial", asOf, knownBps: 10_000 };
    const coverage: fiMetrics.Coverage = {
      REVENUE_BOOKED: complete, DISCOUNT: complete, REFUND: complete,
      DIRECT_COST: Number(priorReturns[0]?.n ?? 0) ? partial : complete,
      PAYMENT_COLLECTED: partial, // credit repayments, insurer remittances and marketplace prepayments are not till payments
      OPERATING_EXPENSE: partial, // only expenses entered in this system
    };

    // balances are current values: they are only offered when the period reaches today, never back-dated
    if (scope.to >= today) {
      const now = new Date(`${scope.to}T00:00:00.000Z`);
      const lots = await this.prisma.$queryRaw<Flow[]>`SELECT id, "branchId", ${now}::timestamp AS on, "qtyOnHand" * "unitCost" AS amount FROM "StockLot" WHERE "orgId" = ${org} AND "qtyOnHand" > 0 AND "expiryDate" >= ${marketToday()} ${branch(Prisma.sql`"branchId"`)}`;
      push("INVENTORY_VALUE", "StockLot", lots, { occurredOn: scope.to });
      coverage.INVENTORY_VALUE = complete;
      const claims = await this.prisma.$queryRaw<Flow[]>`SELECT id, "branchId", ${now}::timestamp AS on, COALESCE("approvedAmount",0) - "paidAmount" AS amount FROM "InsurerClaim" WHERE "orgId" = ${org} AND status IN ('APPROVED','PARTIALLY_APPROVED') ${branch(Prisma.sql`"branchId"`)}`;
      push("RECEIVABLE_OPEN", "InsurerClaim", claims, { occurredOn: scope.to, account: "insurer" });
      // customer accounts and supplier balances belong to the organisation, not to one branch
      if (!branchRef) {
        const accounts = await this.prisma.customerAccount.findMany({ where: { orgId: org, balance: { gt: 0 } }, select: { id: true, balance: true } });
        push("RECEIVABLE_OPEN", "CustomerAccount", accounts.map((a) => ({ id: a.id, branchId: null, on: now, amount: a.balance })), { occurredOn: scope.to, account: "customer" });
        const suppliers = await this.prisma.supplier.findMany({ where: { orgId: org, balance: { gt: 0 } }, select: { id: true, balance: true } });
        push("PAYABLE_OPEN", "Supplier", suppliers.map((a) => ({ id: a.id, branchId: null, on: now, amount: a.balance })), { occurredOn: scope.to });
        coverage.PAYABLE_OPEN = complete;
      }
      coverage.RECEIVABLE_OPEN = branchRef ? partial : complete;
    }
    return { facts, coverage };
  }

  /** The shared rules this product can feed from real records. The others are reported by the engine as not checked. */
  async detectorInput(scope: fiMetrics.FiScope): Promise<fiDetectors.DetectorInput> {
    const { orgRef: org, branchRef, currency } = scope;
    const since = addDays(new Date(`${scope.to}T00:00:00.000Z`), -90), until = new Date(`${scope.to}T23:59:59.999Z`);
    const prices = await this.prisma.$queryRaw<Array<{ id: string; drugId: string; branchId: string; unit: unknown; prior: unknown }>>`
      SELECT DISTINCT ON (g."branchId", g."supplierId", gl."drugId") gl.id, gl."drugId", g."branchId", gl."unitCost" AS unit, gl."prevUnitCost" AS prior
      FROM "GoodsReceiptLine" gl JOIN "GoodsReceipt" g ON g.id = gl."receiptId" WHERE g."orgId" = ${org} AND g."receivedAt" >= ${since} AND g."receivedAt" <= ${until} ${branchRef ? Prisma.sql`AND g."branchId" = ${branchRef}` : Prisma.empty}
      ORDER BY g."branchId", g."supplierId", gl."drugId", g."receivedAt" DESC`;
    const losses = await this.prisma.stockMovement.findMany({
      where: { orgId: org, ...(branchRef ? { branchId: branchRef } : {}), occurredAt: { gte: since, lte: until }, qtyDelta: { lt: 0 }, type: { in: ["EXPIRY_WRITE_OFF", "ADJUSTMENT", "COUNT_VARIANCE"] } },
      select: { id: true, branchId: true, type: true, qtyDelta: true, reasonCode: true, lot: { select: { drugId: true, unitCost: true } } },
    });
    const reason = (m: { type: string; reasonCode: string | null }) => (m.type === "EXPIRY_WRITE_OFF" ? "EXPIRED" : m.type === "COUNT_VARIANCE" ? "COUNT_LOSS" : m.reasonCode === "DAMAGE" ? "DAMAGED" : m.reasonCode === "LOSS" || m.reasonCode === "THEFT" ? "SHRINK" : (m.reasonCode ?? "OTHER"));
    return {
      supplierPrices: prices.map((p) => ({ ref: { sourceType: "GoodsReceiptLine", sourceId: p.id }, branchRef: p.branchId, itemRef: p.drugId, priorUnitMinor: minorOf((p.prior ?? 0) as DecimalValue, currency), unitMinor: minorOf(p.unit as DecimalValue, currency) })),
      inventoryAdjustments: losses.map((m) => ({ ref: { sourceType: "StockMovement", sourceId: m.id }, branchRef: m.branchId, itemRef: m.lot.drugId, quantity: m.qtyDelta, reason: reason(m), unitCostMinor: minorOf(m.lot.unitCost, currency) })),
    };
  }
}
