import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { D, money, type DecimalValue } from "../../common/money";
import { DomainError, notFound } from "../../common/errors";
import { addDays, marketToday } from "../../common/dates";
import { orgMoney } from "../../common/org-money";

/**
 * Financial Intelligence read models. Every figure is computed from source rows that the same call returns as its drill-down,
 * so a number and its detail cannot disagree. Nothing is stored: freshness is the time of the newest source record.
 * Period figures use calendar days in UTC (as the finance screens do); stock and balances are as of now.
 */
export interface Scope { orgId: string; branchId?: string; from: string; to: string }
export interface SourceRow { ref: string; refType: string; label: string; at: Date | null; amount: string }
export type MetricUnit = "MONEY" | "PERCENT" | "DAYS" | "COUNT";
export interface MetricDef { id: string; unit: MetricUnit; kind: "ACTUAL" | "ESTIMATE"; point: boolean; orgWide?: boolean; label: { en: string; ar: string }; formula: { en: string; ar: string }; basis: { en: string; ar: string }; source: string[] }

const def = (id: string, unit: MetricUnit, kind: "ACTUAL" | "ESTIMATE", point: boolean, en: [string, string, string], ar: [string, string, string], source: string[], orgWide = false): MetricDef =>
  ({ id, unit, kind, point, orgWide, label: { en: en[0], ar: ar[0] }, formula: { en: en[1], ar: ar[1] }, basis: { en: en[2], ar: ar[2] }, source });

/** Pharmacy operating figures only. Money statement figures (revenue, margin, balances) are the shared FI definitions served by /fi/command-center. */
export const METRICS: readonly MetricDef[] = [
  def("gross_margin_pct", "PERCENT", "ACTUAL", false, ["Gross margin %", "gross margin / net revenue x 100", "No value when there is no revenue"], ["نسبة الهامش", "الهامش ÷ صافي الإيرادات × 100", "لا قيمة عند غياب الإيرادات"], ["Sale", "SaleLine", "SaleReturn", "StockLot"]),
  def("average_basket", "MONEY", "ACTUAL", false, ["Average basket", "net revenue / number of sales with revenue in the period", "Recorded sales"], ["متوسط الفاتورة", "صافي الإيرادات ÷ عدد الفواتير", "المبيعات المسجلة"], ["Sale", "SaleLine", "SaleReturn"]),
  def("cash_variance", "MONEY", "ACTUAL", false, ["Cash count variance", "counted cash minus expected cash, over shifts closed in the period", "Closed till shifts"], ["فرق جرد النقدية", "النقدية المعدودة ناقص المتوقعة للورديات المغلقة", "ورديات الكاشير المغلقة"], ["Shift"]),
  def("expired_stock_cost", "MONEY", "ACTUAL", true, ["Expired stock still on hand", "units of expired lots x lot unit cost", "Stock ledger"], ["مخزون منتهي ما زال بالرصيد", "وحدات التشغيلات المنتهية × التكلفة", "دفتر المخزون"], ["StockLot"]),
  def("expiry_risk_cost", "MONEY", "ESTIMATE", true, ["Likely expiry loss (90 days)", "units not expected to sell before expiry (28-day average) x unit cost", "Estimate from recent demand"], ["خسارة انتهاء متوقعة (90 يوماً)", "الوحدات غير المتوقع بيعها قبل الانتهاء × التكلفة", "تقدير من الطلب الأخير"], ["StockLot", "StockMovement"]),
  def("dead_stock_cost", "MONEY", "ACTUAL", true, ["Dead stock (no sale in 90 days)", "cost of unexpired stock of medicines with no sale or dispensing in 90 days and received before that", "Stock ledger"], ["مخزون راكد (بلا بيع 90 يوماً)", "تكلفة مخزون أصناف لم تُبع خلال 90 يوماً واستُلمت قبلها", "دفتر المخزون"], ["StockLot", "StockMovement"]),
  def("days_of_inventory", "DAYS", "ESTIMATE", false, ["Days of inventory", "stock value at cost / (cost of goods sold in period / days in period)", "Estimate: current stock against past consumption"], ["أيام المخزون", "قيمة المخزون ÷ (تكلفة المبيعات ÷ عدد الأيام)", "تقدير: المخزون الحالي مقابل الاستهلاك السابق"], ["StockLot", "SaleLine"]),
  def("trade_working_capital", "MONEY", "ACTUAL", true, ["Trade working capital", "stock at cost + customer credit + approved insurance - supplier payables", "Excludes cash and bank balances, which this system does not hold"], ["رأس المال العامل التجاري", "المخزون + مديونيات العملاء + التأمين المعتمد − مستحقات الموردين", "لا يشمل النقدية والبنك"], ["StockLot", "CustomerAccount", "InsurerClaim", "Supplier"]),
  def("stockout_rate", "PERCENT", "ACTUAL", true, ["Out of stock", "medicines with a reorder level and nothing sellable / medicines with a reorder level", "No value when no reorder level is set"], ["نفاد المخزون", "أصناف لها حد طلب ولا رصيد صالح ÷ أصناف لها حد طلب", "لا قيمة إن لم يحدد حد طلب"], ["ReorderPolicy", "StockLot"]),
];

interface Raw { ref: string; refType: string; label: string; at: Date | null; amount: unknown }
const asRows = (rows: Raw[]): SourceRow[] => rows.map((r) => ({ ref: r.ref, refType: r.refType, label: r.label, at: r.at, amount: money(r.amount as DecimalValue) }));
const total = (rows: SourceRow[]) => rows.reduce((a, r) => a.plus(r.amount), D(0));

@Injectable()
export class MetricsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private range(s: Scope) {
    const from = new Date(`${s.from}T00:00:00.000Z`), to = new Date(`${s.to}T23:59:59.999Z`);
    if (!(from.getTime() <= to.getTime())) throw new DomainError("PERIOD_INVALID", "The period starts after it ends", 422);
    const days = Math.round((to.getTime() - from.getTime()) / 86_400_000);
    if (days > 366) throw new DomainError("PERIOD_TOO_LONG", "Choose a period of at most one year", 422);
    return { from, to, days };
  }

  private branch(s: Scope, column: Prisma.Sql) { return s.branchId ? Prisma.sql`AND ${column} = ${s.branchId}` : Prisma.empty; }

  /** Per sale: revenue ex VAT and cost; per return: the same, negative. */
  private async salesRows(s: Scope) {
    const { from, to } = this.range(s);
    const rows = await this.prisma.$queryRaw<Array<{ ref: string; refType: string; label: string; at: Date; revenue: unknown; cost: unknown }>>`
      SELECT s.id AS ref, 'Sale' AS "refType", s."receiptNo" AS label, s."soldAt" AS at, SUM(sl."unitPrice" * sl.quantity - sl.discount - sl."vatAmount") AS revenue, SUM(sl.quantity * l."unitCost") AS cost
      FROM "SaleLine" sl JOIN "Sale" s ON s.id = sl."saleId" JOIN "StockLot" l ON l.id = sl."lotId"
      WHERE s."orgId" = ${s.orgId} AND s.status <> 'VOIDED' AND s."soldAt" >= ${from} AND s."soldAt" <= ${to} ${this.branch(s, Prisma.sql`s."branchId"`)}
      GROUP BY s.id
      UNION ALL
      SELECT rt.id, 'SaleReturn', s."receiptNo", rt."createdAt", -(rt.refund / (1 + COALESCE(sl."vatRate",0))), -(rt.quantity * l."unitCost")
      FROM "SaleReturn" rt JOIN "Sale" s ON s.id = rt."saleId" LEFT JOIN "SaleLine" sl ON sl.id = rt."saleLineId" JOIN "StockLot" l ON l.id = rt."lotId"
      WHERE s."orgId" = ${s.orgId} AND s.status <> 'VOIDED' AND rt."createdAt" >= ${from} AND rt."createdAt" <= ${to} ${this.branch(s, Prisma.sql`s."branchId"`)}
      ORDER BY 4 DESC`;
    const pick = (f: "revenue" | "cost" | "margin") => asRows(rows.map((r) => ({ ref: r.ref, refType: r.refType, label: r.label, at: r.at, amount: f === "margin" ? D(r.revenue as DecimalValue).minus(r.cost as DecimalValue) : (r[f] as DecimalValue) })));
    return { revenue: pick("revenue"), cost: pick("cost"), margin: pick("margin"), sales: rows.filter((r) => r.refType === "Sale").length };
  }

  private async expenseRows(s: Scope) {
    const { from, to } = this.range(s);
    return asRows(await this.prisma.$queryRaw<Raw[]>`SELECT id AS ref, 'Expense' AS "refType", category || ': ' || description AS label, "expenseDate" AS at, amount FROM "Expense" WHERE "orgId" = ${s.orgId} AND "voidedAt" IS NULL AND "expenseDate" >= ${from} AND "expenseDate" <= ${to} ${this.branch(s, Prisma.sql`"branchId"`)} ORDER BY "expenseDate" DESC`);
  }

  private async varianceRows(s: Scope) {
    const { from, to } = this.range(s);
    return asRows(await this.prisma.$queryRaw<Raw[]>`SELECT id AS ref, 'Shift' AS "refType", to_char("openedAt", 'YYYY-MM-DD HH24:MI') AS label, "closedAt" AS at, COALESCE(variance,0) AS amount FROM "Shift" WHERE "orgId" = ${s.orgId} AND status = 'CLOSED' AND "closedAt" >= ${from} AND "closedAt" <= ${to} ${this.branch(s, Prisma.sql`"branchId"`)} ORDER BY "closedAt" DESC`);
  }

  private async stockRows(s: Scope, which: "sellable" | "expired" | "dead") {
    const today = marketToday();
    const since = addDays(today, -90);
    const cond = which === "expired" ? Prisma.sql`l."expiryDate" < ${today}` : Prisma.sql`l."expiryDate" >= ${today}`;
    const dead = which !== "dead" ? Prisma.empty : Prisma.sql`AND l."receivedAt" < ${since} AND NOT EXISTS (SELECT 1 FROM "StockMovement" m JOIN "StockLot" x ON x.id = m."lotId" WHERE x."branchId" = l."branchId" AND x."drugId" = l."drugId" AND m.type IN ('SALE','DISPENSE') AND m."occurredAt" >= ${since})`;
    return asRows(await this.prisma.$queryRaw<Raw[]>`SELECT l.id AS ref, 'StockLot' AS "refType", d."brandName" || ' · ' || l."lotNumber" AS label, l."receivedAt" AS at, l."qtyOnHand" * l."unitCost" AS amount
      FROM "StockLot" l JOIN "Drug" d ON d.id = l."drugId" WHERE l."orgId" = ${s.orgId} AND l."qtyOnHand" > 0 AND ${cond} ${dead} ${this.branch(s, Prisma.sql`l."branchId"`)} ORDER BY 5 DESC`);
  }

  /** Per lot expiring within 90 days: what recent demand (28-day average, earliest expiry first) will not consume. */
  async expiryRiskRows(s: Scope) {
    const today = marketToday(), horizon = addDays(today, 90);
    const lots = await this.prisma.stockLot.findMany({ where: { orgId: s.orgId, ...(s.branchId ? { branchId: s.branchId } : {}), qtyOnHand: { gt: 0 }, status: { in: ["AVAILABLE", "RESERVED"] }, expiryDate: { gte: today, lte: horizon } }, include: { drug: { select: { brandName: true } } }, orderBy: [{ expiryDate: "asc" }, { receivedAt: "asc" }] });
    const sold = await this.prisma.$queryRaw<Array<{ branchId: string; drugId: string; units: bigint }>>`SELECT m."branchId", l."drugId", -SUM(m."qtyDelta") AS units FROM "StockMovement" m JOIN "StockLot" l ON l.id = m."lotId" WHERE m."orgId" = ${s.orgId} AND m.type IN ('SALE','DISPENSE') AND m."occurredAt" >= ${addDays(today, -28)} GROUP BY 1, 2`;
    const perDay = new Map(sold.map((x) => [`${x.branchId}:${x.drugId}`, Number(x.units) / 28]));
    const consumed = new Map<string, number>();
    const out: Array<SourceRow & { lotId: string; branchId: string; atRiskQty: number; expiryDate: Date }> = [];
    for (const l of lots) {
      const key = `${l.branchId}:${l.drugId}`;
      const daysLeft = Math.round((l.expiryDate.getTime() - today.getTime()) / 86_400_000) + 1;
      const capacity = Math.max(Math.floor((perDay.get(key) ?? 0) * daysLeft) - (consumed.get(key) ?? 0), 0);
      const sells = Math.min(capacity, l.qtyOnHand);
      consumed.set(key, (consumed.get(key) ?? 0) + sells);
      const atRisk = l.qtyOnHand - sells;
      if (atRisk > 0) out.push({ ref: l.id, refType: "StockLot", label: `${l.drug.brandName} · ${l.lotNumber}`, at: l.receivedAt, amount: money(l.unitCost.mul(atRisk)), lotId: l.id, branchId: l.branchId, atRiskQty: atRisk, expiryDate: l.expiryDate });
    }
    return out;
  }

  private async customerRows(s: Scope) {
    return asRows(await this.prisma.$queryRaw<Raw[]>`SELECT a.id AS ref, 'CustomerAccount' AS "refType", p."displayName" AS label, (SELECT MAX("createdAt") FROM "CustomerCreditEntry" e WHERE e."accountId" = a.id) AS at, a.balance AS amount FROM "CustomerAccount" a JOIN "PatientRef" p ON p.id = a."patientId" WHERE a."orgId" = ${s.orgId} AND a.balance <> 0 ORDER BY a.balance DESC`);
  }
  private async insurerRows(s: Scope) {
    return asRows(await this.prisma.$queryRaw<Raw[]>`SELECT id AS ref, 'InsurerClaim' AS "refType", status::text AS label, "createdAt" AS at, COALESCE("approvedAmount",0) - "paidAmount" AS amount FROM "InsurerClaim" WHERE "orgId" = ${s.orgId} AND status IN ('APPROVED','PARTIALLY_APPROVED') AND COALESCE("approvedAmount",0) > "paidAmount" ${this.branch(s, Prisma.sql`"branchId"`)} ORDER BY "createdAt"`);
  }
  private async supplierRows(s: Scope) {
    return asRows(await this.prisma.$queryRaw<Raw[]>`SELECT sp.id AS ref, 'Supplier' AS "refType", sp.name AS label, (SELECT MAX("createdAt") FROM "SupplierLedgerEntry" e WHERE e."supplierId" = sp.id) AS at, sp.balance AS amount FROM "Supplier" sp WHERE sp."orgId" = ${s.orgId} AND sp.balance <> 0 ORDER BY sp.balance DESC`);
  }
  private async reorderRows(s: Scope) {
    const today = marketToday();
    return this.prisma.$queryRaw<Array<{ ref: string; label: string; out: boolean }>>`SELECT p.id AS ref, d."brandName" AS label,
      COALESCE((SELECT SUM(l."qtyOnHand" - l."qtyReserved") FROM "StockLot" l WHERE l."branchId" = p."branchId" AND l."drugId" = p."drugId" AND l.status IN ('AVAILABLE','RESERVED') AND l."expiryDate" >= ${today}),0) <= 0 AS out
      FROM "ReorderPolicy" p JOIN "Drug" d ON d.id = p."drugId" WHERE p."orgId" = ${s.orgId} ${this.branch(s, Prisma.sql`p."branchId"`)}`;
  }

  /** Value and source rows of one metric. `null` value = no data (never shown as zero). */
  private async compute(id: string, s: Scope, memo: Map<string, Promise<unknown>>): Promise<{ value: string | null; rows: SourceRow[] }> {
    const once = <T>(k: string, f: () => Promise<T>) => (memo.get(k) ?? memo.set(k, f()).get(k)!) as Promise<T>;
    const sales = () => once("sales", () => this.salesRows(s));
    const stock = () => once("stock", () => this.stockRows(s, "sellable"));
    const sumOf = (rows: SourceRow[]) => ({ value: money(total(rows)), rows });
    switch (id) {
      case "net_revenue": return sumOf((await sales()).revenue);
      case "cogs": return sumOf((await sales()).cost);
      case "gross_margin": return sumOf((await sales()).margin);
      case "gross_margin_pct": { const x = await sales(); const rev = total(x.revenue); return { value: rev.gt(0) ? total(x.margin).div(rev).mul(100).toFixed(1) : null, rows: x.margin }; }
      case "average_basket": { const x = await sales(); return { value: x.sales ? money(total(x.revenue).div(x.sales)) : null, rows: x.revenue }; }
      case "operating_expenses": return sumOf(await this.expenseRows(s));
      case "cash_variance": return sumOf(await this.varianceRows(s));
      case "stock_value_cost": return sumOf(await stock());
      case "expired_stock_cost": return sumOf(await this.stockRows(s, "expired"));
      case "expiry_risk_cost": return sumOf(await this.expiryRiskRows(s));
      case "dead_stock_cost": return sumOf(await this.stockRows(s, "dead"));
      case "days_of_inventory": { const { days } = this.range(s); const cost = total((await sales()).cost); const rows = await stock(); return { value: cost.gt(0) ? total(rows).div(cost.div(Math.max(days, 1))).toFixed(0) : null, rows }; }
      case "customer_receivables": return sumOf(await once("cust", () => this.customerRows(s)));
      case "insurer_receivables": return sumOf(await once("ins", () => this.insurerRows(s)));
      case "supplier_payables": return sumOf(await once("sup", () => this.supplierRows(s)));
      case "trade_working_capital": {
        const [a, b, c, d] = await Promise.all([stock(), once("cust", () => this.customerRows(s)), once("ins", () => this.insurerRows(s)), once("sup", () => this.supplierRows(s))]);
        return sumOf([...a, ...b, ...c, ...d.map((r) => ({ ...r, amount: money(D(r.amount).neg()) }))]);
      }
      case "stockout_rate": {
        const rows = await this.reorderRows(s);
        const out = rows.filter((r) => r.out);
        return { value: rows.length ? D(out.length).div(rows.length).mul(100).toFixed(1) : null, rows: out.map((r) => ({ ref: r.ref, refType: "ReorderPolicy", label: r.label, at: null, amount: "0.00" })) };
      }
      default: throw notFound("Metric", id);
    }
  }

  async currencyOf(orgId: string) {
    return (await orgMoney(this.prisma, orgId)).currency;
  }

  /** Every dead-stock lot of the scope, for detection (the drill-down pages them). */
  deadStockRows(s: Scope) {
    return this.stockRows(s, "dead");
  }

  /** Time of the newest record in each source table, in the same scope. Null = the table has no record yet. */
  private async freshness(s: Scope): Promise<Record<string, Date | null>> {
    const o = s.orgId, b = s.branchId ? { branchId: s.branchId } : {};
    const [sale, ret, expense, shift, movement, lot, credit, claim, supplier, policy] = await Promise.all([
      this.prisma.sale.aggregate({ where: { orgId: o, ...b }, _max: { soldAt: true } }),
      this.prisma.saleReturn.aggregate({ where: { sale: { orgId: o, ...b } }, _max: { createdAt: true } }),
      this.prisma.expense.aggregate({ where: { orgId: o, ...b }, _max: { createdAt: true } }),
      this.prisma.shift.aggregate({ where: { orgId: o, ...b }, _max: { closedAt: true } }),
      this.prisma.stockMovement.aggregate({ where: { orgId: o, ...b }, _max: { occurredAt: true } }),
      this.prisma.stockLot.aggregate({ where: { orgId: o, ...b }, _max: { receivedAt: true } }),
      this.prisma.customerCreditEntry.aggregate({ where: { orgId: o }, _max: { createdAt: true } }),
      this.prisma.insurerClaim.aggregate({ where: { orgId: o, ...b }, _max: { createdAt: true } }),
      this.prisma.supplierLedgerEntry.aggregate({ where: { orgId: o }, _max: { createdAt: true } }),
      this.prisma.stockMovement.aggregate({ where: { orgId: o, ...b }, _max: { occurredAt: true } }),
    ]);
    return {
      Sale: sale._max.soldAt, SaleLine: sale._max.soldAt, SaleReturn: ret._max.createdAt, Expense: expense._max.createdAt, Shift: shift._max.closedAt, StockMovement: movement._max.occurredAt,
      StockLot: movement._max.occurredAt ?? lot._max.receivedAt, CustomerAccount: credit._max.createdAt, InsurerClaim: claim._max.createdAt, Supplier: supplier._max.createdAt, SupplierLedgerEntry: supplier._max.createdAt, ReorderPolicy: policy._max.occurredAt,
    };
  }

  private describe(m: MetricDef, s: Scope, currency: string, fresh: Record<string, Date | null>) {
    const times = m.source.map((t) => fresh[t]).filter((x): x is Date => !!x);
    return {
      ...m, currency: m.unit === "MONEY" ? currency : null, scope: m.orgWide || !s.branchId ? "ORGANISATION" : "BRANCH",
      period: m.point ? null : { from: s.from, to: s.to }, computedAt: new Date(), freshness: times.length ? new Date(Math.max(...times.map((t) => t.getTime()))) : null,
      drilldown: `/intelligence/metrics/${m.id}`,
    };
  }

  async all(s: Scope) {
    this.range(s);
    const [currency, fresh] = await Promise.all([this.currencyOf(s.orgId), this.freshness(s)]);
    const memo = new Map<string, Promise<unknown>>();
    const metrics = [];
    for (const m of METRICS) metrics.push({ ...this.describe(m, s, currency, fresh), value: (await this.compute(m.id, s, memo)).value });
    return { period: { from: s.from, to: s.to }, branchId: s.branchId ?? null, currency, metrics };
  }

  async one(id: string, s: Scope, page: number) {
    const m = METRICS.find((x) => x.id === id);
    if (!m) throw notFound("Metric", id);
    this.range(s);
    const [currency, fresh, r] = await Promise.all([this.currencyOf(s.orgId), this.freshness(s), this.compute(id, s, new Map())]);
    const size = 100, p = Math.max(1, Math.floor(page) || 1);
    return { ...this.describe(m, s, currency, fresh), value: r.value, totalRows: r.rows.length, page: p, pageSize: size, rows: r.rows.slice((p - 1) * size, p * size) };
  }

  /** Profitability of each basket (sale), branch or SKU; returns netted. */
  async profitability(s: Scope, by: "basket" | "branch" | "category" | "sku") {
    const { from, to } = this.range(s);
    const key = by === "basket" ? Prisma.sql`s.id` : by === "branch" ? Prisma.sql`s."branchId"` : by === "category" ? Prisma.sql`COALESCE(NULLIF(TRIM(d.category), ''), '')` : Prisma.sql`x."drugId"`;
    const label = by === "basket" ? Prisma.sql`MAX(s."receiptNo")` : by === "branch" ? Prisma.sql`MAX(b.name)` : by === "category" ? Prisma.sql`MAX(COALESCE(NULLIF(TRIM(d.category), ''), 'UNCATEGORIZED'))` : Prisma.sql`MAX(d."brandName")`;
    const rows = await this.prisma.$queryRaw<Array<{ key: string; label: string; units: bigint; revenue: unknown; cost: unknown }>>`
      WITH x AS (
        SELECT sl."saleId", sl."drugId", sl.quantity AS units, sl."unitPrice" * sl.quantity - sl.discount - sl."vatAmount" AS revenue, sl.quantity * l."unitCost" AS cost
        FROM "SaleLine" sl JOIN "StockLot" l ON l.id = sl."lotId" JOIN "Sale" s ON s.id = sl."saleId" WHERE s."orgId" = ${s.orgId} AND s."soldAt" >= ${from} AND s."soldAt" <= ${to}
        UNION ALL
        SELECT rt."saleId", l."drugId", -rt.quantity, -(rt.refund / (1 + COALESCE(sl."vatRate",0))), -(rt.quantity * l."unitCost")
        FROM "SaleReturn" rt JOIN "StockLot" l ON l.id = rt."lotId" LEFT JOIN "SaleLine" sl ON sl.id = rt."saleLineId" JOIN "Sale" s ON s.id = rt."saleId" WHERE s."orgId" = ${s.orgId} AND rt."createdAt" >= ${from} AND rt."createdAt" <= ${to}
      )
      SELECT ${key} AS key, ${label} AS label, SUM(x.units) AS units, SUM(x.revenue) AS revenue, SUM(x.cost) AS cost
      FROM x JOIN "Sale" s ON s.id = x."saleId" JOIN "Branch" b ON b.id = s."branchId" JOIN "Drug" d ON d.id = x."drugId"
      WHERE s."orgId" = ${s.orgId} AND s.status <> 'VOIDED' ${this.branch(s, Prisma.sql`s."branchId"`)}
      GROUP BY 1 ORDER BY SUM(x.revenue) - SUM(x.cost) ASC LIMIT 500`;
    return {
      by, period: { from: s.from, to: s.to }, currency: await this.currencyOf(s.orgId), kind: "ACTUAL" as const, formula: "margin = revenue ex VAT - lot cost; lowest margin first",
      rows: rows.map((r) => { const rev = D(r.revenue as DecimalValue), cost = D(r.cost as DecimalValue); return { key: r.key, label: r.label, units: Number(r.units), revenue: money(rev), cost: money(cost), margin: money(rev.minus(cost)), marginPct: rev.gt(0) ? Number(rev.minus(cost).div(rev).mul(100).toFixed(1)) : null }; }),
    };
  }

  /** Stock written off or counted short, at batch cost, by reason. Shown beside margin; it is not added to direct cost. */
  async losses(s: Scope) {
    const { from, to } = this.range(s);
    const rows = await this.prisma.$queryRaw<Array<{ reason: string; units: bigint; cost: unknown; records: bigint }>>`
      SELECT CASE WHEN m.type = 'EXPIRY_WRITE_OFF' THEN 'EXPIRED' WHEN m.type = 'RECALL_WRITE_OFF' THEN 'RECALLED' WHEN m.type = 'COUNT_VARIANCE' THEN 'COUNT_LOSS'
                  WHEN m."reasonCode" = 'DAMAGE' THEN 'DAMAGED' ELSE 'SHRINK' END AS reason,
             SUM(-m."qtyDelta") AS units, SUM(-m."qtyDelta" * l."unitCost") AS cost, COUNT(*) AS records
      FROM "StockMovement" m JOIN "StockLot" l ON l.id = m."lotId"
      WHERE m."orgId" = ${s.orgId} AND m."occurredAt" >= ${from} AND m."occurredAt" <= ${to} AND m."qtyDelta" < 0 ${this.branch(s, Prisma.sql`m."branchId"`)}
        AND (m.type IN ('EXPIRY_WRITE_OFF','RECALL_WRITE_OFF','COUNT_VARIANCE') OR (m.type = 'ADJUSTMENT' AND m."reasonCode" IN ('DAMAGE','LOSS','THEFT')))
      GROUP BY 1 ORDER BY SUM(-m."qtyDelta" * l."unitCost") DESC`;
    return {
      period: { from: s.from, to: s.to }, currency: await this.currencyOf(s.orgId), kind: "ACTUAL" as const, formula: "units removed x batch cost; counts found over are not netted off",
      total: money(rows.reduce((a, r) => a.plus(D(r.cost as DecimalValue)), D(0))),
      rows: rows.map((r) => ({ reason: r.reason, units: Number(r.units), records: Number(r.records), cost: money(r.cost as DecimalValue) })),
    };
  }

  /** What each supplier last charged and averaged per medicine, from goods actually received. */
  async supplierPrices(s: Scope) {
    const { from, to } = this.range(s);
    const rows = await this.prisma.$queryRaw<Array<{ drugId: string; brandName: string; supplierId: string; supplier: string; qty: bigint; spend: unknown; min: unknown; last: unknown; lastAt: Date }>>`
      SELECT gl."drugId", MAX(d."brandName") AS "brandName", g."supplierId", MAX(sp.name) AS supplier, SUM(gl.quantity) AS qty, SUM(gl.quantity * gl."unitCost") AS spend, MIN(gl."unitCost") AS min,
             (array_agg(gl."unitCost" ORDER BY g."receivedAt" DESC))[1] AS last, MAX(g."receivedAt") AS "lastAt"
      FROM "GoodsReceiptLine" gl JOIN "GoodsReceipt" g ON g.id = gl."receiptId" JOIN "Supplier" sp ON sp.id = g."supplierId" JOIN "Drug" d ON d.id = gl."drugId"
      WHERE g."orgId" = ${s.orgId} AND g."receivedAt" >= ${from} AND g."receivedAt" <= ${to} ${this.branch(s, Prisma.sql`g."branchId"`)}
      GROUP BY gl."drugId", g."supplierId"`;
    const byDrug = new Map<string, typeof rows>();
    for (const r of rows) (byDrug.get(r.drugId) ?? byDrug.set(r.drugId, []).get(r.drugId)!).push(r);
    const items = [...byDrug].map(([drugId, list]) => {
      const best = list.reduce((a, b) => (D(b.last as DecimalValue).lt(a.last as DecimalValue) ? b : a));
      const saving = list.reduce((a, r) => a.plus(D(r.last as DecimalValue).minus(best.last as DecimalValue).mul(Number(r.qty))), D(0));
      return {
        drugId, brandName: list[0]!.brandName, cheapestSupplierId: best.supplierId, potentialSaving: money(saving), potentialSavingKind: "ESTIMATE" as const,
        suppliers: list.map((r) => ({ supplierId: r.supplierId, supplier: r.supplier, quantity: Number(r.qty), averageCost: money(D(r.spend as DecimalValue).div(Number(r.qty))), lowestCost: money(r.min as DecimalValue), lastCost: money(r.last as DecimalValue), lastReceivedAt: r.lastAt })).sort((a, b) => Number(a.lastCost) - Number(b.lastCost)),
      };
    }).sort((a, b) => Number(b.potentialSaving) - Number(a.potentialSaving) || b.suppliers.length - a.suppliers.length);
    return { period: { from: s.from, to: s.to }, currency: await this.currencyOf(s.orgId), formula: "potential saving = (each supplier's last unit cost - lowest last unit cost) x units bought from them", items };
  }
}
