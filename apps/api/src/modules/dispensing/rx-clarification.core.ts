/**
 * Depth Master 06.06 (contracts 1.87.0, flag pharmacy.rx_clarification, launch-locked, OFF): a clarification the pharmacist records (WP5 workstation) reaches the prescribing
 * Clinic as the closed contract event PrescriptionClarificationRequested, and the Clinic's closed answer comes back as PrescriptionClarificationAnswered. Ids and closed codes only:
 * the pharmacist's short note never leaves the pharmacy. The pharmacy never changes, substitutes or fills the prescription on its own; an amended prescription arrives as a new
 * version (PrescriptionSuperseded) and a cancelled one as PrescriptionCancelled, through the existing lifecycle path.
 */
export const CLARIFICATION_OUTCOMES = ["CONFIRMED_AS_WRITTEN", "AMENDED_NEW_VERSION", "CANCELLED", "DECLINED_TO_CLARIFY"] as const;
export type ClarificationOutcome = (typeof CLARIFICATION_OUTCOMES)[number];
export const isOutcome = (v: unknown): v is ClarificationOutcome => typeof v === "string" && (CLARIFICATION_OUTCOMES as readonly string[]).includes(v);

/** The workstation's reason codes mapped onto the contract's closed list. */
export const CONTRACT_REASON: Record<string, "ILLEGIBLE_OR_INCOMPLETE" | "DOSE_OR_QUANTITY_QUERY" | "INTERACTION_OR_SAFETY_QUERY" | "NOT_AVAILABLE_ALTERNATIVE_NEEDED" | "OTHER"> = {
  UNCLEAR_DOSE: "DOSE_OR_QUANTITY_QUERY", UNCLEAR_QUANTITY: "DOSE_OR_QUANTITY_QUERY", INTERACTION_CONCERN: "INTERACTION_OR_SAFETY_QUERY", ALLERGY_CONCERN: "INTERACTION_OR_SAFETY_QUERY",
  SUBSTITUTION_REQUEST: "NOT_AVAILABLE_ALTERNATIVE_NEEDED", LEGIBILITY: "ILLEGIBLE_OR_INCOMPLETE", OTHER: "OTHER",
};

/** Only a prescription issued by a Clinic (it carries the issuing clinic and the Clinic's prescription id) and still honoured can be asked about. */
export function canSend(p: { erxState: string | null; status: string; clinicRef: string | null; sourceRxRef: string | null }): boolean {
  if (!p.clinicRef || !p.sourceRxRef) return false;
  return !(p.erxState === "CANCELLED" || p.erxState === "SUPERSEDED" || p.status === "DISPENSED" || p.status === "CANCELLED" || p.status === "REJECTED" || p.status === "SUPERSEDED");
}

export function requestedData(i: { clarificationId: string; prescriptionId: string; clinicId: string; pharmacyRef: string; reasonCode: string; requestedAt: Date }): Record<string, unknown> {
  const m = /^(.*):v(\d{1,4})$/.exec(i.prescriptionId);
  return { clarificationId: i.clarificationId, prescriptionId: i.prescriptionId, clinicId: i.clinicId, pharmacyRef: i.pharmacyRef, version: m ? Number(m[2]) : 1, reasonCode: CONTRACT_REASON[i.reasonCode] ?? "OTHER", requestedAt: i.requestedAt.toISOString(), aggregateType: "Prescription", aggregateId: i.prescriptionId };
}
