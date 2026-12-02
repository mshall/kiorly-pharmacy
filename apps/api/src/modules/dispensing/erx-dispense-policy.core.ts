/**
 * E16 eRx dispense rules that are pure and unit tested (2 Dec 2026 closure).
 *
 * Partial fulfilment of an electronic prescription follows the organisation policy `settings.erxPartialFill`:
 *  - ALLOW (default; unchanged behaviour): any quantity up to the remaining balance;
 *  - REASON_REQUIRED: a dispensing that leaves a balance on any line needs `partialReason`;
 *  - DENY: a dispensing must cover the whole remaining balance of every line.
 * Paper and Kiorex upload prescriptions are not affected (their partial fills are a pharmacist decision recorded as before).
 */
export const ERX_PARTIAL_FILL = ["ALLOW", "REASON_REQUIRED", "DENY"] as const;
export type ErxPartialFill = (typeof ERX_PARTIAL_FILL)[number];

export function erxPartialFillOf(settings: unknown): ErxPartialFill {
  const v = (settings as { erxPartialFill?: unknown } | null | undefined)?.erxPartialFill;
  return typeof v === "string" && (ERX_PARTIAL_FILL as readonly string[]).includes(v) ? (v as ErxPartialFill) : "ALLOW";
}

export interface RxLineBalance { id: string; quantity: number; qtyDispensed: number }

/** Null when allowed, else the stable error code. `requested` sums the quantities this dispensing binds to each Rx line. */
export function partialFillViolation(policy: ErxPartialFill, lines: RxLineBalance[], requested: Map<string, number>, partialReason?: string | null): "PARTIAL_NOT_PERMITTED" | "PARTIAL_REASON_REQUIRED" | null {
  if (policy === "ALLOW") return null;
  const partial = lines.some((l) => l.quantity - l.qtyDispensed > (requested.get(l.id) ?? 0));
  if (!partial) return null;
  if (policy === "DENY") return "PARTIAL_NOT_PERMITTED";
  return partialReason?.trim() ? null : "PARTIAL_REASON_REQUIRED";
}

/** A prescription whose validity has ended cannot be dispensed (checked at creation, sign-off and completion; completion is checked again under the row lock). */
export const rxExpired = (validUntil: Date | null | undefined, now = new Date()) => !!validUntil && validUntil.getTime() < now.getTime();
