import { Inject, Injectable } from "@nestjs/common";
import type { fiMetrics, fiDetectors } from "@kiorex/engines";
import { PrismaService } from "../../prisma/prisma.service";
import { addDays, marketDay, marketDayStart, marketToday } from "../../common/dates";
import { orgMoney } from "../../common/org-money";
import { D, type DecimalValue } from "../../common/money";
import { Prisma } from "../../generated/prisma/client";

const THREE_DECIMALS = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);
export const minorOf = (v: DecimalValue, currency: string) => Math.round(Number(D(v).mul(THREE_DECIMALS.has(currency) ? 1000 : 100)));
const iso = (d: Date) => d.toISOString().slice(0, 10);
type Flow = { id: string; branchId: string | null; on: Date; amount: unknown; currency?: string };
type Db = Pick<Prisma.TransactionClient, "$queryRaw" | "stockMovement" | "customerAccount" | "supplier">;
const SNAPSHOT = { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 120_000 } as const;
/** The first instant of the market day `from`, and the first instant after the market day `to`. */
const period = (from: string, to: string, tz: string) => ({ from: marketDayStart(from, tz), until: marketDayStart(iso(addDays(new Date(`${to}T00:00:00.000Z`), 1)), tz) });

/**
 * Pharmacy's side of the shared Financial Intelligence contract: read-only, organisation-scoped queries. Coverage says what is not complete.
 * Amounts keep the currency they were recorded in (a requested one never relabels them), days are the organisation's local days, and every
 * record of the period is read inside one snapshot with no row limit.
 */
@Injectable()
export class PharmacyFiAdapter {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async facts(scope: fiMetrics.FiScope): Promise<{ facts: fiMetrics.FiFact[]; coverage: fiMetrics.Coverage }> {
    const money = await orgMoney(this.prisma, scope.orgRef);
    return this.prisma.$transaction((db) => this.readFacts(db, scope, money), SNAPSHOT);
  }

  private async readFacts(db: Db, scope: fiMetrics.FiScope, org_: { currency: string; timeZone: string }): Promise<{ facts: fiMetrics.FiFact[]; coverage: fiMetrics.Coverage }> {
    const { orgRef: org, branchRef } = scope, tz = org_.timeZone;
    const { from, until } = period(scope.from, scope.to, tz);
    const branch = (c: Prisma.Sql) => (branchRef ? Prisma.sql`AND ${c} = ${branchRef}` : Prisma.empty);
    const facts: fiMetrics.FiFact[] = [];
    const seen = new Map<fiMetrics.FactKind, { total: number; excluded: number }>();
    const push = (kind: fiMetrics.FactKind, sourceType: string, rows: Flow[], extra: Partial<fiMetrics.FiFact> = {}) => {
      for (const r of rows) {
        const currency = r.currency ?? org_.currency;
        const amountMinor = minorOf((r.amount ?? 0) as DecimalValue, currency);
        if (!(amountMinor > 0)) continue;
        const n = seen.get(kind) ?? { total: 0, excluded: 0 };
        seen.set(kind, n);
        n.total++;
        if (currency !== scope.currency) n.excluded++;
        facts.push({ kind, amountMinor, currency, orgRef: org, ...(r.branchId ? { branchRef: r.branchId } : {}), occurredOn: marketDay(r.on, tz), sourceType, sourceId: r.id, ...extra });
      }
    };
    const sale = Prisma.sql`s."orgId" = ${org} AND s.status <> 'VOIDED' AND s."soldAt" >= ${from} AND s."soldAt" < ${until} ${branch(Prisma.sql`s."branchId"`)}`;
    const returned = Prisma.sql`s."orgId" = ${org} AND s.status <> 'VOIDED' AND rt."createdAt" >= ${from} AND rt."createdAt" < ${until} ${branch(Prisma.sql`s."branchId"`)}`;
    const queries = [
      () => db.$queryRaw<Flow[]>`SELECT s.id, s."branchId", s."soldAt" AS on, SUM(sl."unitPrice" * sl.quantity - sl."vatAmount") AS amount FROM "Sale" s JOIN "SaleLine" sl ON sl."saleId" = s.id WHERE ${sale} GROUP BY s.id`,
      () => db.$queryRaw<Flow[]>`SELECT s.id, s."branchId", s."soldAt" AS on, SUM(sl.discount) AS amount FROM "Sale" s JOIN "SaleLine" sl ON sl."saleId" = s.id WHERE ${sale} GROUP BY s.id`,
      () => db.$queryRaw<Flow[]>`SELECT rt.id, s."branchId", rt."createdAt" AS on, rt.refund / (1 + COALESCE(sl."vatRate",0)) AS amount FROM "SaleReturn" rt JOIN "Sale" s ON s.id = rt."saleId" LEFT JOIN "SaleLine" sl ON sl.id = rt."saleLineId" WHERE ${returned}`,
      // cost of what was sold in the period, less what of it came back by the period end
      () => db.$queryRaw<Flow[]>`SELECT s.id, s."branchId", s."soldAt" AS on, SUM(sl.quantity * l."unitCost") - COALESCE((SELECT SUM(r.quantity * x."unitCost") FROM "SaleReturn" r JOIN "StockLot" x ON x.id = r."lotId" WHERE r."saleId" = s.id AND r."createdAt" < ${until}),0) AS amount
        FROM "Sale" s JOIN "SaleLine" sl ON sl."saleId" = s.id JOIN "StockLot" l ON l.id = sl."lotId" WHERE ${sale} GROUP BY s.id`,
      // a batch received without a cost has an unknown cost, not a zero one
      () => db.$queryRaw<Array<{ n: bigint; unknown: bigint }>>`SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE l."unitCost" <= 0) AS unknown FROM "Sale" s JOIN "SaleLine" sl ON sl."saleId" = s.id JOIN "StockLot" l ON l.id = sl."lotId" WHERE ${sale}`,
      () => db.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM "SaleReturn" rt JOIN "Sale" s ON s.id = rt."saleId" WHERE ${returned} AND s."soldAt" < ${from}`,
      () => db.$queryRaw<Flow[]>`SELECT p.id, s."branchId", p."paidAt" AS on, p.amount FROM "SalePayment" p JOIN "Sale" s ON s.id = p."saleId" WHERE s."orgId" = ${org} AND s.status <> 'VOIDED' AND p.status = 'CAPTURED' AND p.method NOT IN ('CUSTOMER_CREDIT','LOYALTY_POINTS','INSURANCE','KIOREX_PREPAID') AND p."paidAt" >= ${from} AND p."paidAt" < ${until} ${branch(Prisma.sql`s."branchId"`)}`,
      () => db.$queryRaw<Flow[]>`SELECT id, "branchId", ("expenseDate" + TIME '12:00') AS on, amount FROM "Expense" WHERE "orgId" = ${org} AND "voidedAt" IS NULL AND "expenseDate" >= ${scope.from}::date AND "expenseDate" <= ${scope.to}::date ${branch(Prisma.sql`"branchId"`)}`,
    ] as const;
    // one after another: they share the transaction's single connection
    const booked = await queries[0](), discounts = await queries[1](), refunds = await queries[2](), cost = await queries[3]();
    const costLines = await queries[4](), priorReturns = await queries[5](), paid = await queries[6](), expenses = await queries[7]();
    push("REVENUE_BOOKED", "Sale", booked);
    push("DISCOUNT", "Sale", discounts);
    push("REFUND", "SaleReturn", refunds);
    push("DIRECT_COST", "Sale", cost);
    push("PAYMENT_COLLECTED", "SalePayment", paid);
    push("OPERATING_EXPENSE", "Expense", expenses);

    const today = marketDay(new Date(), tz);
    const asOf = scope.to < today ? scope.to : today;
    const complete: fiMetrics.SourceCoverage = { status: "complete", asOf };
    const partial: fiMetrics.SourceCoverage = { status: "partial", asOf, knownBps: 10_000 };
    const lines = Number(costLines[0]?.n ?? 0), unknownLines = Number(costLines[0]?.unknown ?? 0);
    const coverage: fiMetrics.Coverage = {
      REVENUE_BOOKED: complete, DISCOUNT: complete, REFUND: complete,
      DIRECT_COST: unknownLines ? { status: "partial", asOf, knownBps: Math.floor(((lines - unknownLines) / lines) * 10_000) } : Number(priorReturns[0]?.n ?? 0) ? partial : complete,
      PAYMENT_COLLECTED: partial, // credit repayments, insurer remittances and marketplace prepayments are not till payments
      OPERATING_EXPENSE: partial, // only expenses entered in this system
    };

    // balances are current values: they are only offered when the period reaches today, never back-dated
    if (scope.to >= today) {
      const now = new Date(`${scope.to}T12:00:00.000Z`);
      const lots = await db.$queryRaw<Flow[]>`SELECT id, "branchId", ${now}::timestamp AS on, "qtyOnHand" * "unitCost" AS amount FROM "StockLot" WHERE "orgId" = ${org} AND "qtyOnHand" > 0 AND "expiryDate" >= ${marketToday()} ${branch(Prisma.sql`"branchId"`)}`;
      push("INVENTORY_VALUE", "StockLot", lots, { occurredOn: scope.to });
      coverage.INVENTORY_VALUE = complete;
      const claims = await db.$queryRaw<Flow[]>`SELECT c.id, c."branchId", ${now}::timestamp AS on, COALESCE(c."approvedAmount",0) - c."paidAmount" AS amount, p.currency FROM "InsurerClaim" c LEFT JOIN "Payer" p ON p.id = c."payerId" WHERE c."orgId" = ${org} AND c.status IN ('APPROVED','PARTIALLY_APPROVED') ${branch(Prisma.sql`c."branchId"`)}`;
      // a claim without a registered payer is in the organisation's own currency
      push("RECEIVABLE_OPEN", "InsurerClaim", claims.map((c) => ({ ...c, currency: c.currency ?? undefined })), { occurredOn: scope.to, account: "insurer" });
      // customer accounts and supplier balances belong to the organisation, not to one branch
      if (!branchRef) {
        const accounts = await db.customerAccount.findMany({ where: { orgId: org, balance: { gt: 0 } }, select: { id: true, balance: true } });
        push("RECEIVABLE_OPEN", "CustomerAccount", accounts.map((a) => ({ id: a.id, branchId: null, on: now, amount: a.balance })), { occurredOn: scope.to, account: "customer" });
        const suppliers = await db.supplier.findMany({ where: { orgId: org, balance: { gt: 0 } }, select: { id: true, balance: true } });
        push("PAYABLE_OPEN", "Supplier", suppliers.map((a) => ({ id: a.id, branchId: null, on: now, amount: a.balance })), { occurredOn: scope.to });
        coverage.PAYABLE_OPEN = complete;
      }
      coverage.RECEIVABLE_OPEN = branchRef ? partial : complete;
    }
    // a total that leaves records out is never offered as complete
    for (const [kind, n] of seen) {
      const c = coverage[kind];
      if (c && n.excluded) coverage[kind] = { status: "partial", asOf, knownBps: Math.floor(((n.total - n.excluded) / n.total) * (c.knownBps ?? 10_000)) };
    }
    return { facts, coverage };
  }

  /** The shared rules this product can feed from real records. The others are reported by the engine as not checked. */
  async detectorInput(scope: fiMetrics.FiScope): Promise<fiDetectors.DetectorInput> {
    const money = await orgMoney(this.prisma, scope.orgRef);
    const { orgRef: org, branchRef } = scope;
    // the engine prices findings in the scope currency; these records are in the organisation's own
    const currency = money.currency, priced = currency === scope.currency;
    const { from: since, until } = period(iso(addDays(new Date(`${scope.to}T00:00:00.000Z`), -90)), scope.to, money.timeZone);
    const prices = await this.prisma.$queryRaw<Array<{ id: string; drugId: string; branchId: string; unit: unknown; prior: unknown }>>`
      SELECT DISTINCT ON (g."branchId", g."supplierId", gl."drugId") gl.id, gl."drugId", g."branchId", gl."unitCost" AS unit, gl."prevUnitCost" AS prior
      FROM "GoodsReceiptLine" gl JOIN "GoodsReceipt" g ON g.id = gl."receiptId" WHERE g."orgId" = ${org} AND g."receivedAt" >= ${since} AND g."receivedAt" < ${until} ${branchRef ? Prisma.sql`AND g."branchId" = ${branchRef}` : Prisma.empty}
      ORDER BY g."branchId", g."supplierId", gl."drugId", g."receivedAt" DESC`;
    const losses = await this.prisma.stockMovement.findMany({
      where: { orgId: org, ...(branchRef ? { branchId: branchRef } : {}), occurredAt: { gte: since, lt: until }, qtyDelta: { lt: 0 }, type: { in: ["EXPIRY_WRITE_OFF", "ADJUSTMENT", "COUNT_VARIANCE"] } },
      select: { id: true, branchId: true, type: true, qtyDelta: true, reasonCode: true, lot: { select: { drugId: true, unitCost: true } } },
    });
    const reason = (m: { type: string; reasonCode: string | null }) => (m.type === "EXPIRY_WRITE_OFF" ? "EXPIRED" : m.type === "COUNT_VARIANCE" ? "COUNT_LOSS" : m.reasonCode === "DAMAGE" ? "DAMAGED" : m.reasonCode === "LOSS" || m.reasonCode === "THEFT" ? "SHRINK" : (m.reasonCode ?? "OTHER"));
    return {
      supplierPrices: (priced ? prices : []).map((p) => ({ ref: { sourceType: "GoodsReceiptLine", sourceId: p.id }, branchRef: p.branchId, itemRef: p.drugId, priorUnitMinor: minorOf((p.prior ?? 0) as DecimalValue, currency), unitMinor: minorOf(p.unit as DecimalValue, currency) })),
      inventoryAdjustments: losses.map((m) => ({ ref: { sourceType: "StockMovement", sourceId: m.id }, branchRef: m.branchId, itemRef: m.lot.drugId, quantity: m.qtyDelta, reason: reason(m), unitCostMinor: priced ? minorOf(m.lot.unitCost, currency) : null })),
    };
  }
}
