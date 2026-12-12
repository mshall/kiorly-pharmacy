/**
 * WP5 (spec 21 and 24, PAY-01, scenario 28): five separate facts about a prescription order. Pure.
 *  entitlement reservation, inventory reservation, payment authorisation, dispensing (a pharmacist's approval), handover (pickup or delivery).
 * Payment never authorises dispensing: `mayDispense` does not read the payment at all. When money was taken but the medicine cannot be dispensed,
 * `compensationFor` says what must happen (a refund through Kiorly Pay, never a duplicate payment path), with a stable idempotency key.
 */
export interface FulfilmentFacts {
  entitlementReserved: boolean;
  inventoryReserved: boolean;
  pharmacistApproved: boolean;
  /** Informational only. */
  paymentCaptured?: boolean;
}
export type DispenseBlock = "NO_ENTITLEMENT_RESERVATION" | "NO_INVENTORY_RESERVATION" | "NO_PHARMACIST_APPROVAL";
export function mayDispense(f: FulfilmentFacts): { ok: true } | { ok: false; blocks: DispenseBlock[] } {
  const blocks: DispenseBlock[] = [];
  if (!f.entitlementReserved) blocks.push("NO_ENTITLEMENT_RESERVATION");
  if (!f.inventoryReserved) blocks.push("NO_INVENTORY_RESERVATION");
  if (!f.pharmacistApproved) blocks.push("NO_PHARMACIST_APPROVAL");
  return blocks.length ? { ok: false, blocks } : { ok: true };
}
/** Handover (physical) only follows a dispensing. */
export const mayHandOver = (dispensed: boolean) => dispensed;

export type NotDispensableReason = "ENTITLEMENT_EXHAUSTED" | "ENTITLEMENT_REVOKED" | "ENTITLEMENT_EXPIRED" | "LEDGER_UNAVAILABLE" | "OUT_OF_STOCK" | "PHARMACIST_REJECTED" | "CLARIFICATION_UNANSWERED";
export interface CompensationInput { orderRef: string; capturedAmount: string; dispensedValue?: string; handedOver?: boolean; reason: NotDispensableReason }
export type CompensationPlan =
  | { action: "NONE" }
  | { action: "REFUND"; amount: string; idempotencyKey: string; releaseEntitlement: boolean; releaseInventory: boolean; notifyPatient: true; reason: NotDispensableReason }
  | { action: "MANUAL_REVIEW"; why: string };
const cents = (s: string) => { const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(s.trim()); return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null; };
const fmt = (c: number) => `${Math.floor(c / 100)}.${String(c % 100).padStart(2, "0")}`;
export function compensationFor(i: CompensationInput): CompensationPlan {
  const paid = cents(i.capturedAmount), used = cents(i.dispensedValue ?? "0");
  if (paid == null || used == null) return { action: "MANUAL_REVIEW", why: "amounts could not be read" };
  if (paid === 0) return { action: "NONE" };
  if (used > paid) return { action: "MANUAL_REVIEW", why: "dispensed value exceeds the amount captured" };
  if (i.handedOver && used === 0) return { action: "MANUAL_REVIEW", why: "handed over with nothing dispensed" };
  const back = paid - used;
  if (back === 0) return { action: "NONE" };
  return { action: "REFUND", amount: fmt(back), idempotencyKey: `rx-comp:${i.orderRef}`, releaseEntitlement: true, releaseInventory: true, notifyPatient: true, reason: i.reason };
}
