import { D, round2, sum, type Dec, type DecimalValue } from "../../../common/money";

/**
 * Inventory costing rules (G01 S06): bonus (free) quantities, landed cost, weighted average cost, valuation and consignment ownership.
 * Pure functions over decimals; no database, no I/O. Money is rounded half-up to 2 dp only at the edge, and allocations are exact: the parts always
 * add up to the whole (largest-remainder), so a receipt can never invent or lose a cent.
 */

/** Cost of one received line when the supplier adds bonus (free) units: what was paid is spread over everything that arrived. */
export function bonusLineCost(l: { paidQty: number; bonusQty: number; unitPrice: DecimalValue; discountPct?: DecimalValue }): { receivedQty: number; paid: Dec; effectiveUnitCost: Dec } {
  if (!Number.isInteger(l.paidQty) || !Number.isInteger(l.bonusQty) || l.paidQty < 1 || l.bonusQty < 0) throw new RangeError("paidQty must be a whole number >= 1 and bonusQty a whole number >= 0");
  const disc = D(l.discountPct ?? 0);
  if (disc.isNeg() || disc.gt(100)) throw new RangeError("discountPct must be between 0 and 100");
  const paid = D(l.unitPrice).mul(l.paidQty).mul(D(100).minus(disc)).div(100);
  const receivedQty = l.paidQty + l.bonusQty;
  return { receivedQty, paid: round2(paid), effectiveUnitCost: round2(paid.div(receivedQty)) };
}

export type LandedBasis = "VALUE" | "QUANTITY" | "WEIGHT";
/** `weight` (any one unit, kept the same across lines) is only needed when a charge is split by WEIGHT. */
export interface LandedLine { id: string; qty: number; value: DecimalValue; weight?: DecimalValue }
export interface LandedCharge { name: string; amount: DecimalValue; basis: LandedBasis }

/** Split `total` (2 dp) over `weights` so the shares add up exactly to `total` (largest remainder, ties by position). */
export function apportion(total: DecimalValue, weights: DecimalValue[]): Dec[] {
  const cents = D(total).mul(100).toDecimalPlaces(0, 4);
  const w = weights.map((x) => D(x));
  const wsum = sum(w);
  if (wsum.lte(0)) throw new RangeError("weights must add up to more than zero");
  const raw = w.map((x) => cents.mul(x).div(wsum));
  const floors = raw.map((r) => r.floor());
  let left = cents.minus(sum(floors)).toNumber();
  const order = raw.map((r, i) => ({ i, frac: r.minus(floors[i]!) })).sort((a, b) => b.frac.comparedTo(a.frac) || a.i - b.i);
  const out = floors.map((f) => f);
  for (const { i } of order) { if (left <= 0) break; out[i] = out[i]!.plus(1); left--; }
  return out.map((c) => c.div(100));
}

/** Landed cost: freight, duty and handling charged on the delivery are added to the lines (by value or by quantity) so each lot carries its true unit cost. */
export function allocateLanded(lines: LandedLine[], charges: LandedCharge[]): Array<{ id: string; landedTotal: Dec; landedUnitCost: Dec; extra: Dec }> {
  if (!lines.length) throw new RangeError("a delivery needs at least one line");
  const extra = lines.map(() => D(0));
  for (const c of charges) {
    if (D(c.amount).isNeg()) throw new RangeError(`charge ${c.name} must not be negative`);
    if (c.basis === "WEIGHT" && lines.some((l) => l.weight == null || D(l.weight).lte(0))) throw new RangeError(`charge ${c.name} is split by weight: every line needs a weight above zero`);
    const shares = apportion(c.amount, lines.map((l) => (c.basis === "VALUE" ? l.value : c.basis === "WEIGHT" ? l.weight! : l.qty)));
    shares.forEach((s, i) => { extra[i] = extra[i]!.plus(s); });
  }
  return lines.map((l, i) => {
    if (!Number.isInteger(l.qty) || l.qty < 1) throw new RangeError("qty must be a whole number >= 1");
    const total = D(l.value).plus(extra[i]!);
    return { id: l.id, landedTotal: round2(total), landedUnitCost: round2(total.div(l.qty)), extra: extra[i]! };
  });
}

export type Ownership = "OWNED" | "CONSIGNED";
export interface CostLot { id: string; qty: number; unitCost: DecimalValue; ownership?: Ownership }

/** Weighted average cost per unit across lots (owned and consigned alike: the cost of what is on the shelf). Zero stock = no cost, never a division by zero. */
export function weightedAverageCost(lots: CostLot[]): Dec | null {
  const q = lots.reduce((a, l) => a + Math.max(0, l.qty), 0);
  if (q === 0) return null;
  return round2(sum(lots.filter((l) => l.qty > 0).map((l) => D(l.unitCost).mul(l.qty))).div(q));
}

/** Valuation: what the pharmacy owns (counts as stock value) versus what it holds for a supplier (consignment: no asset, no payable until sold). */
export function valuation(lots: CostLot[]): { ownedValue: Dec; consignedValue: Dec; ownedQty: number; consignedQty: number; weightedAverage: Dec | null } {
  const part = (o: Ownership) => lots.filter((l) => (l.ownership ?? "OWNED") === o && l.qty > 0);
  const val = (xs: CostLot[]) => round2(sum(xs.map((l) => D(l.unitCost).mul(l.qty))));
  return { ownedValue: val(part("OWNED")), consignedValue: val(part("CONSIGNED")), ownedQty: part("OWNED").reduce((a, l) => a + l.qty, 0), consignedQty: part("CONSIGNED").reduce((a, l) => a + l.qty, 0), weightedAverage: weightedAverageCost(lots) };
}

/** Consignment settlement: the supplier is owed for units SOLD from consigned lots (at the lot's cost); the consigned units still on the shelf (`qty`) are returnable and owe nothing. */
export function consignmentPayable(lots: Array<CostLot & { soldQty: number }>): { payable: Dec; returnable: Array<{ id: string; qty: number }> } {
  const consigned = lots.filter((l) => (l.ownership ?? "OWNED") === "CONSIGNED");
  for (const l of consigned) if (l.soldQty < 0) throw new RangeError("soldQty must not be negative");
  return { payable: round2(sum(consigned.map((l) => D(l.unitCost).mul(l.soldQty)))), returnable: consigned.filter((l) => l.qty > 0).map((l) => ({ id: l.id, qty: l.qty })) };
}
