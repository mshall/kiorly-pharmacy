/**
 * V5 P1 pharmacy fixture (flags OFF, synthetic, no AI substitution):
 * partial fill across FEFO lots, remaining Rx balance, idempotent fill ids, cancel restores stock.
 */
import { allocateFefo, type PickCandidate, type PickLine } from "../inventory/lot-guard/lot-guard";
import { partialFillViolation, type ErxPartialFill } from "./erx-dispense-policy.core";

export interface LotStock extends PickCandidate {
  qtyOnHand: number;
  qtyReserved: number;
}

export interface FillRecord {
  fillId: string;
  picks: PickLine[];
  qtyFilled: number;
  remainingAfter: number;
}

export interface PharmacyState {
  lots: LotStock[];
  prescribed: number;
  qtyDispensed: number;
  fills: FillRecord[];
}

function cloneLots(lots: LotStock[]): LotStock[] {
  return lots.map((l) => ({ ...l }));
}

function applyPicks(lots: LotStock[], picks: PickLine[], direction: 1 | -1): LotStock[] {
  const next = cloneLots(lots);
  for (const p of picks) {
    const lot = next.find((l) => l.id === p.lotId);
    if (!lot) throw Object.assign(new Error("LOT_MISSING"), { code: "LOT_MISSING" });
    lot.qtyOnHand -= direction * p.quantity;
    if (lot.qtyOnHand < 0) throw Object.assign(new Error("NEGATIVE_STOCK"), { code: "NEGATIVE_STOCK" });
  }
  return next;
}

export function partialFill(state: PharmacyState, input: {
  fillId: string;
  requestQty: number;
  today: Date;
  policy?: ErxPartialFill;
  partialReason?: string | null;
}): { state: PharmacyState; fill: FillRecord; shortage: number } {
  const replay = state.fills.find((f) => f.fillId === input.fillId);
  if (replay) return { state, fill: replay, shortage: 0 };

  const remaining = state.prescribed - state.qtyDispensed;
  const take = Math.min(input.requestQty, remaining);
  const violation = partialFillViolation(
    input.policy ?? "ALLOW",
    [{ id: "rx-line", quantity: state.prescribed, qtyDispensed: state.qtyDispensed }],
    new Map([["rx-line", take]]),
    input.partialReason,
  );
  if (violation) throw Object.assign(new Error(violation), { code: violation });

  const { picks, shortage } = allocateFefo(state.lots, take, input.today);
  const filled = picks.reduce((s, p) => s + p.quantity, 0);
  const lots = applyPicks(state.lots, picks, 1);
  const fill: FillRecord = {
    fillId: input.fillId,
    picks,
    qtyFilled: filled,
    remainingAfter: remaining - filled,
  };
  return {
    state: { ...state, lots, qtyDispensed: state.qtyDispensed + filled, fills: [...state.fills, fill] },
    fill,
    shortage,
  };
}

export function cancelFill(state: PharmacyState, fillId: string): PharmacyState {
  const fill = state.fills.find((f) => f.fillId === fillId);
  if (!fill) return state;
  if (state.fills.some((f) => f.fillId === `void:${fillId}`)) return state;
  return {
    ...state,
    lots: applyPicks(state.lots, fill.picks, -1),
    qtyDispensed: state.qtyDispensed - fill.qtyFilled,
    fills: [...state.fills, { fillId: `void:${fillId}`, picks: fill.picks, qtyFilled: 0, remainingAfter: state.prescribed - (state.qtyDispensed - fill.qtyFilled) }],
  };
}
