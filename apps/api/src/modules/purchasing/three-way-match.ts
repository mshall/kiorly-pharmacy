import { procurement } from "@kiorex/engines";
import { D, money, type DecimalValue } from "../../common/money";

/**
 * Three-way match (E27): purchase order vs goods received vs the supplier invoice total. Read-only advisory check: it never blocks a receipt or a payment,
 * it tells a pharmacist what does not add up. The decision logic lives in @kiorex/engines (procurement.matchPurchaseOrder, integer minor units);
 * this file only converts Pharmacy's Decimal money to minor units and back.
 */
export interface MatchPoLine { drugId: string; qtyOrdered: number; unitCost: DecimalValue }
export interface MatchReceiptLine { drugId: string; quantity: number; unitCost: DecimalValue }
export interface MatchReceipt { invoiceNo?: string | null; invoiceTotal?: DecimalValue | null; lines: MatchReceiptLine[] }
export type MatchProblemKind = procurement.MatchProblemKind;
export interface MatchProblem { kind: MatchProblemKind; drugId?: string; detail: string }
export interface MatchResult { ok: boolean; orderedValue: string; receivedValue: string; invoicedValue: string | null; problems: MatchProblem[] }

const minor = (v: DecimalValue): number => D(v).mul(100).toDecimalPlaces(0).toNumber();
const fromMinor = (n: number): string => money(D(n).div(100));

export function threeWayMatch(poLines: MatchPoLine[], receipts: MatchReceipt[], toleranceAbs: DecimalValue = "0.01"): MatchResult {
  const r = procurement.matchPurchaseOrder(
    poLines.map((l) => ({ id: l.drugId, qty: l.qtyOrdered, unitMinor: minor(l.unitCost) })),
    receipts.map((x) => ({ invoiceTotalMinor: x.invoiceTotal === null || x.invoiceTotal === undefined ? null : minor(x.invoiceTotal), lines: x.lines.map((l) => ({ id: l.drugId, qty: l.quantity, unitMinor: minor(l.unitCost) })) })),
    minor(toleranceAbs),
  );
  const text = (p: procurement.MatchProblem): string => p.kind === "COST_ABOVE_PO" ? `received at ${fromMinor(p.got!)}, ordered at ${fromMinor(p.want!)}` : p.kind === "INVOICE_ABOVE_RECEIVED_VALUE" ? `invoiced ${fromMinor(p.got!)}, received value ${fromMinor(p.want!)}` : p.detail;
  return { ok: r.ok, orderedValue: fromMinor(r.orderedMinor), receivedValue: fromMinor(r.receivedMinor), invoicedValue: r.invoicedMinor === null ? null : fromMinor(r.invoicedMinor), problems: r.problems.map((p) => ({ kind: p.kind, ...(p.id ? { drugId: p.id } : {}), detail: text(p) })) };
}
