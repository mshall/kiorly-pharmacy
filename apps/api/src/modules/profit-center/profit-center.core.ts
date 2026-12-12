/**
 * Pharmacy Profit Optimization Center: pure calculations (no I/O).
 * Money is integer minor units (piastres). Unknown inputs stay null; they never become zero.
 * Every figure carries a basis: ACTUAL (from recorded transactions) or ESTIMATE (modelled).
 */

export type Basis = "ACTUAL" | "ESTIMATE";

// ---------- supplier quote comparison (effective acquisition cost) ----------

export interface SupplierQuote {
  supplierId: string;
  /** Advertised price per sellable unit, minor units. */
  unitPrice: number;
  /** Trade discount, percent of unit price. */
  discountPct?: number;
  /** Rebate promised on the order, percent. Counted only when `rebateConfirmed`. */
  rebatePct?: number;
  rebateConfirmed?: boolean;
  /** Delivery cost for the whole order, minor units. */
  freight?: number;
  minOrderQty?: number;
  packSize?: number;
  /** Days until payment is due; longer terms are worth money to the buyer. */
  paymentTermsDays?: number;
  available?: boolean;
  /** Supplier flagged by compliance or quality; excluded, never silently ranked. */
  blocked?: boolean;
}

export interface QuoteAssessment {
  supplierId: string;
  qty: number;
  effectiveUnitCost: number | null;
  totalCost: number | null;
  status: "OK" | "BELOW_MIN_ORDER" | "UNAVAILABLE" | "BLOCKED";
  notes: string[];
  basis: Basis;
}

/** Cost of money used to value payment terms: annual percent. A policy setting, never invented here. */
export function assessQuote(q: SupplierQuote, qty: number, costOfCapitalPctYear: number | null): QuoteAssessment {
  const notes: string[] = [];
  const base: Omit<QuoteAssessment, "effectiveUnitCost" | "totalCost" | "status"> = { supplierId: q.supplierId, qty, notes, basis: "ACTUAL" };
  if (q.blocked) return { ...base, effectiveUnitCost: null, totalCost: null, status: "BLOCKED", notes: ["supplier blocked"] };
  if (q.available === false) return { ...base, effectiveUnitCost: null, totalCost: null, status: "UNAVAILABLE", notes: ["not available"] };
  if (q.minOrderQty && qty < q.minOrderQty) return { ...base, effectiveUnitCost: null, totalCost: null, status: "BELOW_MIN_ORDER", notes: [`minimum order ${q.minOrderQty}`] };
  let orderQty = qty;
  if (q.packSize && q.packSize > 1 && qty % q.packSize !== 0) {
    orderQty = Math.ceil(qty / q.packSize) * q.packSize;
    notes.push(`rounded up to whole packs: ${orderQty}`);
  }
  const afterDiscount = q.unitPrice * (1 - (q.discountPct ?? 0) / 100);
  let gross = afterDiscount * orderQty + (q.freight ?? 0);
  if (q.rebatePct) {
    if (q.rebateConfirmed) gross -= afterDiscount * orderQty * (q.rebatePct / 100);
    else notes.push("rebate not confirmed, not counted");
  }
  let basis: Basis = "ACTUAL";
  if (q.paymentTermsDays && q.paymentTermsDays > 0) {
    if (costOfCapitalPctYear == null) notes.push("payment terms not valued: no cost of capital configured");
    else {
      gross -= gross * (costOfCapitalPctYear / 100) * (q.paymentTermsDays / 365);
      basis = "ESTIMATE";
      notes.push("payment terms valued at the configured cost of capital");
    }
  }
  const total = Math.round(gross);
  return { supplierId: q.supplierId, qty: orderQty, effectiveUnitCost: Math.round(total / orderQty), totalCost: total, status: "OK", notes, basis };
}

export function compareQuotes(quotes: SupplierQuote[], qty: number, costOfCapitalPctYear: number | null): QuoteAssessment[] {
  const all = quotes.map((q) => assessQuote(q, qty, costOfCapitalPctYear));
  const ok = all.filter((a) => a.status === "OK").sort((a, b) => (a.effectiveUnitCost as number) - (b.effectiveUnitCost as number) || a.supplierId.localeCompare(b.supplierId));
  const rest = all.filter((a) => a.status !== "OK").sort((a, b) => a.supplierId.localeCompare(b.supplierId));
  return [...ok, ...rest];
}

// ---------- SKU profitability ----------

export interface SkuInput {
  skuId: string;
  units: number;
  grossSales: number;
  discounts: number;
  returns: number;
  /** Actual acquisition cost of the units sold; null when any sold lot has no cost. */
  cogs: number | null;
  expiryLoss?: number | null;
  /** Estimated carrying cost; labelled ESTIMATE when present. */
  carryingCost?: number | null;
}

export interface SkuProfit {
  skuId: string;
  units: number;
  netSales: number;
  grossMargin: number | null;
  grossMarginPct: number | null;
  contribution: number | null;
  contributionBasis: Basis;
  costComplete: boolean;
}

export function skuProfitability(rows: SkuInput[]): SkuProfit[] {
  return rows.map((r) => {
    const netSales = r.grossSales - r.discounts - r.returns;
    const costComplete = r.cogs != null;
    const grossMargin = costComplete ? netSales - (r.cogs as number) : null;
    const grossMarginPct = grossMargin != null && netSales > 0 ? Math.round((grossMargin / netSales) * 1000) / 10 : null;
    const losses = r.expiryLoss == null ? 0 : r.expiryLoss;
    const hasCarrying = r.carryingCost != null;
    const contribution = grossMargin == null ? null : grossMargin - losses - (hasCarrying ? (r.carryingCost as number) : 0);
    return { skuId: r.skuId, units: r.units, netSales, grossMargin, grossMarginPct, contribution, contributionBasis: (hasCarrying ? "ESTIMATE" : "ACTUAL") as Basis, costComplete };
  }).sort((a, b) => (b.contribution ?? -Infinity) - (a.contribution ?? -Infinity) || a.skuId.localeCompare(b.skuId));
}

// ---------- stockout lost-sales estimate ----------

export interface StockoutInput {
  /** Days the SKU had nothing sellable in the window. */
  stockoutDays: number;
  /** Days with stock in the window; demand is learned only from these. */
  daysAvailable: number;
  unitsSoldWhileAvailable: number;
  unitMargin: number | null;
}

export interface LostSales {
  estimatedUnits: number | null;
  estimatedMargin: number | null;
  basis: "ESTIMATE";
  reason?: string;
}

/** Observed sales on stocked days are not true demand for stocked-out days; this is a labelled estimate and needs enough stocked days. */
export function lostSalesEstimate(i: StockoutInput, minAvailableDays = 14): LostSales {
  if (i.stockoutDays <= 0) return { estimatedUnits: 0, estimatedMargin: 0, basis: "ESTIMATE" };
  if (i.daysAvailable < minAvailableDays) return { estimatedUnits: null, estimatedMargin: null, basis: "ESTIMATE", reason: "not enough stocked days to estimate demand" };
  const daily = i.unitsSoldWhileAvailable / i.daysAvailable;
  const units = Math.round(daily * i.stockoutDays);
  return { estimatedUnits: units, estimatedMargin: i.unitMargin == null ? null : units * i.unitMargin, basis: "ESTIMATE", reason: i.unitMargin == null ? "unit margin unknown" : undefined };
}

// ---------- branch redistribution ----------

export interface BranchStock {
  branchId: string;
  /** Sellable units not expired, not reserved, not quarantined, not recalled. */
  sellable: number;
  dailyDemand: number;
  /** Units that will expire before this branch can sell them at its own pace. */
  atExpiryRisk: number;
  /** Shelf days left on the nearest-expiry sellable lot that could move. */
  shelfDaysLeft: number;
}

export interface TransferProposal {
  fromBranchId: string;
  toBranchId: string;
  qty: number;
  reason: "EXPIRY_RISK" | "STOCKOUT_RISK";
  requiresApproval: true;
  basis: "ESTIMATE";
}

/** Proposals only. Execution needs an approved transfer within one legal entity. */
export function proposeTransfers(branches: BranchStock[], opts: { targetCoverDays: number; transitDays: number; minShelfDaysAfterTransit: number; sameLegalEntity: boolean }): TransferProposal[] {
  if (!opts.sameLegalEntity) return [];
  const need = new Map<string, number>();
  for (const b of branches) {
    if (b.dailyDemand <= 0) continue;
    const want = Math.ceil(b.dailyDemand * opts.targetCoverDays);
    if (b.sellable < want) need.set(b.branchId, want - b.sellable);
  }
  const out: TransferProposal[] = [];
  const donors = branches
    .filter((b) => b.shelfDaysLeft - opts.transitDays >= opts.minShelfDaysAfterTransit)
    .map((b) => ({ ...b, spare: Math.max(0, b.atExpiryRisk > 0 ? b.atExpiryRisk : b.sellable - Math.ceil(b.dailyDemand * opts.targetCoverDays)) }))
    .filter((b) => b.spare > 0)
    .sort((a, b) => b.spare - a.spare || a.branchId.localeCompare(b.branchId));
  for (const d of donors) {
    let spare = d.spare;
    for (const [toId, n] of [...need.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
      if (spare <= 0) break;
      if (toId === d.branchId || n <= 0) continue;
      const qty = Math.min(spare, n);
      out.push({ fromBranchId: d.branchId, toBranchId: toId, qty, reason: d.atExpiryRisk > 0 ? "EXPIRY_RISK" : "STOCKOUT_RISK", requiresApproval: true, basis: "ESTIMATE" });
      spare -= qty;
      need.set(toId, n - qty);
    }
  }
  return out;
}

// ---------- duplicate supplier invoice ----------

export interface InvoiceKey { supplierId: string; invoiceNo: string; total: number; date: string }

export function invoiceFingerprint(i: InvoiceKey): string {
  return [i.supplierId, i.invoiceNo.trim().toUpperCase().replace(/[^A-Z0-9]/g, ""), i.total, i.date.slice(0, 10)].join("|");
}

/** Same supplier and number (any total) is a duplicate; same supplier, total and date with a different number is a suspect. */
export function findInvoiceDuplicates(existing: InvoiceKey[], incoming: InvoiceKey): { kind: "DUPLICATE" | "SUSPECT" | "NONE"; match?: InvoiceKey } {
  const norm = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const same = existing.find((e) => e.supplierId === incoming.supplierId && norm(e.invoiceNo) === norm(incoming.invoiceNo));
  if (same) return { kind: "DUPLICATE", match: same };
  const suspect = existing.find((e) => e.supplierId === incoming.supplierId && e.total === incoming.total && e.date.slice(0, 10) === incoming.date.slice(0, 10));
  return suspect ? { kind: "SUSPECT", match: suspect } : { kind: "NONE" };
}

// ---------- expiry and dead-stock recovery: which actions are lawful for this product ----------

export interface RecoveryInput {
  rxOnly: boolean;
  controlled: boolean;
  otc: boolean;
  /** Negative = already expired. */
  daysToExpiry: number;
  quarantinedOrRecalled: boolean;
  /** Days left in which the supplier accepts returns; null = unknown, which blocks a return recommendation. */
  supplierReturnWindowDaysLeft: number | null;
  otherBranchHasDemand: boolean;
  sameLegalEntityBranches: boolean;
}

export type RecoveryAction = "BLOCK_SALE" | "DISPOSAL_PROCESS" | "SUPPLIER_RETURN" | "BRANCH_TRANSFER" | "PROMOTION" | "INVESTIGATE";

/** Ordered, most useful first. Prescription and controlled medicines are never promoted; expired, quarantined or recalled stock is never offered for sale or transfer. */
export function recoveryActions(i: RecoveryInput): RecoveryAction[] {
  if (i.quarantinedOrRecalled || i.daysToExpiry < 0) return ["BLOCK_SALE", "DISPOSAL_PROCESS", ...(i.supplierReturnWindowDaysLeft != null && i.supplierReturnWindowDaysLeft > 0 ? ["SUPPLIER_RETURN" as const] : [])];
  const out: RecoveryAction[] = [];
  if (i.supplierReturnWindowDaysLeft != null && i.supplierReturnWindowDaysLeft > 0) out.push("SUPPLIER_RETURN");
  if (i.otherBranchHasDemand && i.sameLegalEntityBranches) out.push("BRANCH_TRANSFER");
  if (i.otc && !i.rxOnly && !i.controlled) out.push("PROMOTION");
  if (!out.length) out.push("INVESTIGATE");
  return out;
}
