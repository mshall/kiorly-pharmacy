import { procurementAuto as pa } from "@kiorly/engines";

/**
 * Draft-only procurement recommendation (V5.1). Wraps the shared procurementAuto engine; it never submits anything.
 * No supplier adapter is qualified and auto purchase is switched off in the policy, so decideOrder can only return DRAFT or NEEDS_APPROVAL or BLOCKED.
 * Unit prices are the last received lot cost per supplier (there is no quotation table): the output says so.
 */
export interface DraftInput {
  drugId: string;
  name: string;
  onHand: number;
  onOrder: number;
  avgDailyDemand: number;
  leadDays: number;
  minQty: number;
  maxQty: number;
  shortDatedQty: number;
  currency: string;
  today: string;
  /** Last received cost per supplier for this drug, in minor units. */
  supplierCosts: Array<{ supplierId: string; unitMinor: number; active: boolean; leadDays: number }>;
  duplicateOfOpenOrder: boolean;
  approvalsRequiredByTier: number;
}

export interface DraftLine {
  drugId: string; name: string; status: "REORDER" | "OK" | "BLOCKED"; reason: string;
  qty: number; supplierId: string | null; totalMinor: number | null;
  authority: pa.Authority; reasons: string[]; approvalsRequired: number;
  priceBasis: "LAST_RECEIVED_COST";
}

export function draftLine(i: DraftInput): DraftLine {
  const r = pa.reorder({ sku: i.drugId, onHand: i.onHand, onOrder: i.onOrder, avgDailyDemand: i.avgDailyDemand, leadDays: i.leadDays, safetyStock: i.minQty, minLevel: i.minQty, maxLevel: i.maxQty, shortDatedQty: i.shortDatedQty });
  const base = { drugId: i.drugId, name: i.name, status: r.status, reason: r.reason, priceBasis: "LAST_RECEIVED_COST" as const };
  if (r.status !== "REORDER" || r.qty <= 0) return { ...base, qty: 0, supplierId: null, totalMinor: null, authority: "BLOCKED", reasons: [r.reason], approvalsRequired: 0 };
  const quotes: pa.SupplierQuote[] = i.supplierCosts.map((s) => ({ supplierId: s.supplierId, approved: s.active, unitMinor: s.unitMinor, minOrderQty: 1, leadDays: s.leadDays, currency: i.currency }));
  const choice = pa.chooseSupplier(r.qty, quotes, { currency: i.currency, on: i.today });
  const best = choice.ranked[0];
  if (!choice.supplierId || !best) return { ...base, qty: r.qty, supplierId: null, totalMinor: null, authority: "BLOCKED", reasons: ["no approved supplier with a known cost", ...choice.rejected.map((x) => `${x.supplierId}: ${x.why}`)], approvalsRequired: 0 };
  const d = pa.decideOrder({
    sku: i.drugId, totalMinor: best.totalMinor, currency: i.currency,
    budget: { limitMinor: Number.MAX_SAFE_INTEGER, committedMinor: 0, currency: i.currency },
    policy: { autoPurchaseEnabled: false, supplierIntegrationQualified: false, autoLimitMinor: 0, eligibleSkus: [], duplicateGuardActive: true, recordingAndReconciliationReady: false, requireApprovalAboveMinor: 0 },
    duplicateOfOpenOrder: i.duplicateOfOpenOrder, approvalsRequiredByTier: i.approvalsRequiredByTier,
  });
  return { ...base, qty: r.qty, supplierId: choice.supplierId, totalMinor: best.totalMinor, authority: d.authority, reasons: d.reasons, approvalsRequired: d.approvalsRequired };
}
