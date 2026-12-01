import { D, money, type DecimalValue } from "../../common/money";

/**
 * Three-way match (E27 Procurement): purchase order vs goods received vs the supplier invoice total. Read-only advisory check:
 * it never blocks a receipt or a payment, it tells a pharmacist what does not add up. Contract mirrors platform/engines/procurement.ts.
 */
export interface MatchPoLine { drugId: string; qtyOrdered: number; unitCost: DecimalValue }
export interface MatchReceiptLine { drugId: string; quantity: number; unitCost: DecimalValue }
export interface MatchReceipt { invoiceNo?: string | null; invoiceTotal?: DecimalValue | null; lines: MatchReceiptLine[] }
export type MatchProblemKind = "OVER_RECEIVED" | "NOT_ON_PO" | "COST_ABOVE_PO" | "INVOICE_ABOVE_RECEIVED_VALUE" | "NO_INVOICE" | "NOT_FULLY_RECEIVED";
export interface MatchProblem { kind: MatchProblemKind; drugId?: string; detail: string }
export interface MatchResult { ok: boolean; orderedValue: string; receivedValue: string; invoicedValue: string | null; problems: MatchProblem[] }

export function threeWayMatch(poLines: MatchPoLine[], receipts: MatchReceipt[], toleranceAbs: DecimalValue = "0.01"): MatchResult {
  const problems: MatchProblem[] = [];
  const po = new Map<string, { qty: number; cost: ReturnType<typeof D> }>();
  for (const l of poLines) { const e = po.get(l.drugId); po.set(l.drugId, { qty: (e?.qty ?? 0) + l.qtyOrdered, cost: D(l.unitCost) }); }
  const got = new Map<string, number>(); let receivedValue = D(0); let invoiced = D(0); let anyInvoice = false;
  for (const r of receipts) {
    if (r.invoiceTotal !== null && r.invoiceTotal !== undefined) { invoiced = invoiced.plus(D(r.invoiceTotal)); anyInvoice = true; }
    for (const l of r.lines) {
      got.set(l.drugId, (got.get(l.drugId) ?? 0) + l.quantity); receivedValue = receivedValue.plus(D(l.unitCost).mul(l.quantity));
      const p = po.get(l.drugId);
      if (!p) { problems.push({ kind: "NOT_ON_PO", drugId: l.drugId, detail: "received an item that is not on the purchase order" }); continue; }
      if (D(l.unitCost).gt(p.cost)) problems.push({ kind: "COST_ABOVE_PO", drugId: l.drugId, detail: `received at ${money(l.unitCost)}, ordered at ${money(p.cost)}` });
    }
  }
  let orderedValue = D(0);
  for (const [drugId, p] of po) {
    orderedValue = orderedValue.plus(p.cost.mul(p.qty)); const n = got.get(drugId) ?? 0;
    if (n > p.qty) problems.push({ kind: "OVER_RECEIVED", drugId, detail: `received ${n}, ordered ${p.qty}` });
    else if (n < p.qty && receipts.length) problems.push({ kind: "NOT_FULLY_RECEIVED", drugId, detail: `received ${n} of ${p.qty}` });
  }
  if (receipts.length && !anyInvoice) problems.push({ kind: "NO_INVOICE", detail: "goods were received but no supplier invoice total was recorded" });
  if (anyInvoice && invoiced.minus(receivedValue).gt(D(toleranceAbs))) problems.push({ kind: "INVOICE_ABOVE_RECEIVED_VALUE", detail: `invoiced ${money(invoiced)}, received value ${money(receivedValue)}` });
  return { ok: problems.length === 0, orderedValue: money(orderedValue), receivedValue: money(receivedValue), invoicedValue: anyInvoice ? money(invoiced) : null, problems };
}
