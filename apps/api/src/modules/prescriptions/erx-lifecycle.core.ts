/**
 * eRx P3-1 pure rules (no I/O, unit tested): what a PrescriptionCancelled / PrescriptionSuperseded event (contracts 1.16.0) does to a prescription the
 * pharmacy already holds. The two promises: (1) nothing more is dispensed from it, (2) a dispense that already completed is never rewritten
 * (status and quantities stay as they were; a pharmacist is asked to review).
 */
export type LifecycleKind = "CANCELLED" | "SUPERSEDED";

export interface RxLifecycleView {
  status: string;
  erxState: string | null;
  /** true when any quantity left the shop against this Rx (a completed dispensing exists) */
  anyDispensed: boolean;
  /** dispensings that are drafted, reserved or signed off but not completed */
  openDispensings: number;
}

export interface LifecycleDecision {
  action: "NOOP" | "APPLY";
  erxState?: LifecycleKind;
  /** the new status, or undefined to leave the status exactly as it is */
  status?: "CANCELLED" | "SUPERSEDED";
  needsReview?: boolean;
  reviewReason?: string;
}

/** Statuses that are already an end state for a reason unrelated to the issuer: the status is kept, the state is still recorded. */
const KEEP_STATUS = new Set(["REJECTED", "EXPIRED", "TRANSFERRED_OUT"]);

export function decideLifecycle(rx: RxLifecycleView, kind: LifecycleKind): LifecycleDecision {
  // CANCELLED is final and never downgraded; the same state twice changes nothing.
  if (rx.erxState === "CANCELLED") return { action: "NOOP" };
  if (rx.erxState === "SUPERSEDED" && kind === "SUPERSEDED") return { action: "NOOP" };

  if (rx.anyDispensed || rx.status === "DISPENSED" || rx.status === "PARTIALLY_DISPENSED") {
    return { action: "APPLY", erxState: kind, needsReview: true, reviewReason: kind === "CANCELLED" ? "ERX_CANCELLED_AFTER_DISPENSE" : "ERX_SUPERSEDED_AFTER_DISPENSE" };
  }
  if (rx.status === "TRANSFERRED_OUT") return { action: "APPLY", erxState: kind, needsReview: true, reviewReason: kind === "CANCELLED" ? "ERX_CANCELLED_AFTER_TRANSFER" : "ERX_SUPERSEDED_AFTER_TRANSFER" };
  const review = rx.openDispensings > 0 ? { needsReview: true, reviewReason: "ERX_OPEN_DISPENSING_BLOCKED" } : {};
  if (KEEP_STATUS.has(rx.status)) return { action: "APPLY", erxState: kind, ...review };
  // (a SUPERSEDED Rx upgraded to CANCELLED lands here too: status SUPERSEDED -> CANCELLED)
  return { action: "APPLY", erxState: kind, status: kind, ...review };
}

/** The error a guarded dispensing step answers with, or null when the Rx may proceed. */
export function lifecycleBlock(rx: { erxState?: string | null; status: string }): { code: "RX_CANCELLED" | "RX_SUPERSEDED"; message: string } | null {
  if (rx.erxState === "CANCELLED")
    return { code: "RX_CANCELLED", message: "The prescriber cancelled this prescription; nothing more can be dispensed from it" };
  if (rx.erxState === "SUPERSEDED" || rx.status === "SUPERSEDED")
    return { code: "RX_SUPERSEDED", message: "The prescriber replaced this prescription with a newer version; dispense from the new one" };
  return null;
}
