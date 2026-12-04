import type { KpiDef } from "@kiorly/vertical-framework";

/**
 * S09 Pharmacy KPI definitions in the KVF reporting shape (explicit numerator and denominator; a zero denominator is "no data", never 0%).
 * The KVF set is visit-based (utilisation, no-show); these are the retail-pharmacy measures leading products report per branch.
 */
export const PHARMACY_KPIS: readonly KpiDef[] = [
  { id: "net_sales", label: { en: "Net sales", ar: "صافي المبيعات" }, unit: "MINOR", numerator: "sales total minus refunds", denominator: "1 (sum)" },
  { id: "average_basket", label: { en: "Average basket", ar: "متوسط الفاتورة" }, unit: "MINOR", numerator: "sales total", denominator: "number of sales" },
  { id: "gross_margin", label: { en: "Gross margin", ar: "هامش الربح الإجمالي" }, unit: "PERCENT", numerator: "sales total minus cost of the lots sold", denominator: "sales total" },
  { id: "rx_share", label: { en: "Prescription share", ar: "نسبة الروشتات" }, unit: "PERCENT", numerator: "sales from dispensed prescriptions", denominator: "number of sales" },
  { id: "return_rate", label: { en: "Returns", ar: "المرتجعات" }, unit: "PERCENT", numerator: "refunds", denominator: "sales total" },
  { id: "stockout_rate", label: { en: "Out of stock", ar: "نفاد المخزون" }, unit: "PERCENT", numerator: "medicines with a reorder level and nothing sellable", denominator: "medicines with a reorder level" },
  { id: "near_expiry_share", label: { en: "Stock expiring in 90 days", ar: "مخزون ينتهي خلال 90 يومًا" }, unit: "PERCENT", numerator: "cost of stock expiring within 90 days", denominator: "cost of all sellable stock" },
  { id: "claims_collection", label: { en: "Insurance collected", ar: "تحصيل التأمين" }, unit: "PERCENT", numerator: "paid by insurers", denominator: "approved by insurers" },
];

export interface BranchFacts { branchRef: string; salesMinor: number; salesCount: number; costMinor: number; rxSales: number; refundsMinor: number; reorderTracked: number; reorderOut: number; stockMinor: number; nearExpiryMinor: number; approvedMinor: number; paidMinor: number }
export interface KpiValue { id: string; group: string; numerator: number; denominator: number; value: number | null }

const ratio = (n: number, d: number, pct: boolean) => (d === 0 ? null : pct ? Math.round((n / d) * 10_000) / 100 : Math.round(n / d));

/** One value per KPI and group ("all" sums the branches first, so ratios are never averaged). */
export function pharmacyKpis(facts: readonly BranchFacts[]): KpiValue[] {
  const sum = (k: keyof Omit<BranchFacts, "branchRef">) => facts.reduce((a, f) => a + f[k], 0);
  const all: BranchFacts = { branchRef: "all", salesMinor: sum("salesMinor"), salesCount: sum("salesCount"), costMinor: sum("costMinor"), rxSales: sum("rxSales"), refundsMinor: sum("refundsMinor"), reorderTracked: sum("reorderTracked"), reorderOut: sum("reorderOut"), stockMinor: sum("stockMinor"), nearExpiryMinor: sum("nearExpiryMinor"), approvedMinor: sum("approvedMinor"), paidMinor: sum("paidMinor") };
  const out: KpiValue[] = [];
  for (const f of [...facts, all]) {
    const g = f.branchRef;
    out.push({ id: "net_sales", group: g, numerator: f.salesMinor - f.refundsMinor, denominator: 1, value: f.salesMinor - f.refundsMinor });
    out.push({ id: "average_basket", group: g, numerator: f.salesMinor, denominator: f.salesCount, value: ratio(f.salesMinor, f.salesCount, false) });
    out.push({ id: "gross_margin", group: g, numerator: f.salesMinor - f.costMinor, denominator: f.salesMinor, value: ratio(f.salesMinor - f.costMinor, f.salesMinor, true) });
    out.push({ id: "rx_share", group: g, numerator: f.rxSales, denominator: f.salesCount, value: ratio(f.rxSales, f.salesCount, true) });
    out.push({ id: "return_rate", group: g, numerator: f.refundsMinor, denominator: f.salesMinor, value: ratio(f.refundsMinor, f.salesMinor, true) });
    out.push({ id: "stockout_rate", group: g, numerator: f.reorderOut, denominator: f.reorderTracked, value: ratio(f.reorderOut, f.reorderTracked, true) });
    out.push({ id: "near_expiry_share", group: g, numerator: f.nearExpiryMinor, denominator: f.stockMinor, value: ratio(f.nearExpiryMinor, f.stockMinor, true) });
    out.push({ id: "claims_collection", group: g, numerator: f.paidMinor, denominator: f.approvedMinor, value: ratio(f.paidMinor, f.approvedMinor, true) });
  }
  return out;
}

/** The previous full period for a schedule run (weekly: the last 7 days ending yesterday; monthly: the previous calendar month), as market dates. */
export function previousPeriod(frequency: "WEEKLY" | "MONTHLY", today: string): { from: string; to: string } {
  const d = new Date(`${today}T00:00:00Z`);
  if (frequency === "WEEKLY") { const to = new Date(d.getTime() - 86_400_000); const from = new Date(to.getTime() - 6 * 86_400_000); return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) }; }
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)); const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0));
  return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
}
export function nextRun(frequency: "WEEKLY" | "MONTHLY", after: Date): Date {
  const d = new Date(Date.UTC(after.getUTCFullYear(), after.getUTCMonth(), after.getUTCDate(), 5, 0, 0));
  if (frequency === "WEEKLY") return new Date(d.getTime() + 7 * 86_400_000);
  return new Date(Date.UTC(after.getUTCFullYear(), after.getUTCMonth() + 1, 1, 5, 0, 0));
}
