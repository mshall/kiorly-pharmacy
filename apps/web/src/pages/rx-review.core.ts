/** eRx needs-review queue: pure rules for the pharmacist screen (no I/O). The API is the source of truth; this only shapes it for display. */
export const REVIEW_REASONS = ["ERX_CANCELLED_AFTER_DISPENSE", "ERX_SUPERSEDED_AFTER_DISPENSE", "ERX_CANCELLED_AFTER_TRANSFER", "ERX_SUPERSEDED_AFTER_TRANSFER", "ERX_OPEN_DISPENSING_BLOCKED"] as const;
export const ISSUER_REASONS = ["ISSUED_IN_ERROR", "CLINICAL_CHANGE", "PATIENT_REQUEST", "SAFETY", "OTHER", "AMENDED"] as const;

export interface ReviewRow {
  id: string; status: string; branchId: string;
  patient: { id: string; displayName: string } | null;
  erxState: "CANCELLED" | "SUPERSEDED" | null; erxStateAt: string | null; erxReasonCode: string | null; supersededByRef: string | null;
  needsReview: boolean; reviewReason: string | null; reviewNote: string | null; reviewResolvedAt: string | null;
  lines: Array<{ id: string; activeIngredient: string | null; strength: string | null; quantity: number; qtyDispensed: number; drug?: { brandName: string; brandNameAr: string | null } | null }>;
  dispensed: Array<{ id: string; dispensedAt: string | null; quantity: number }>;
  openDispensings: Array<{ id: string; status: string; quantity: number }>;
}

/** Translation key for a review reason; unknown codes fall back to a generic text so a new server code never shows raw. */
export function reviewReasonKey(code: string | null | undefined): string {
  return (REVIEW_REASONS as readonly string[]).includes(code ?? "") ? `rxReview.reason.${code}` : "rxReview.reason.UNKNOWN";
}
export function issuerReasonKey(code: string | null | undefined): string | null {
  if (!code) return null;
  return (ISSUER_REASONS as readonly string[]).includes(code) ? `rxReview.issuer.${code}` : "rxReview.issuer.UNKNOWN";
}

/** { dispensed, prescribed } over all lines of the Rx. */
export function dispensedTotals(r: Pick<ReviewRow, "lines">): { dispensed: number; prescribed: number } {
  return r.lines.reduce((a, l) => ({ dispensed: a.dispensed + l.qtyDispensed, prescribed: a.prescribed + l.quantity }), { dispensed: 0, prescribed: 0 });
}

/** A review can be resolved only when no open dispensing still holds a reservation: each must be cancelled first, explicitly. */
export function canResolve(r: Pick<ReviewRow, "openDispensings">): boolean {
  return r.openDispensings.length === 0;
}

export function noteValid(note: string): boolean {
  const n = note.trim().length;
  return n >= 3 && n <= 500;
}

/** The Rx screen and the list show the banner for any prescription the issuer withdrew, resolved or not. */
export function showsLifecycleBanner(rx: { erxState?: string | null; needsReview?: boolean }): boolean {
  return !!rx.erxState || !!rx.needsReview;
}
