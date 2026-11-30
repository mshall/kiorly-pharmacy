/**
 * Who receives the medicine (KPRX05 companion rule). The patient is the default. Anyone else (a collector at the counter, or the person who receives a delivery) must be recorded;
 * for a CONTROLLED medicine the collector's name, relationship AND identity document are mandatory (only the last 4 characters of the document are stored).
 * This never replaces the patient ID capture (CONTROLLED_ID_REQUIRED): both are required. Pure, so it is unit tested.
 */
export const RECIPIENT_KINDS = ["PATIENT", "COLLECTOR", "DELIVERY_RECIPIENT"] as const;
export type RecipientKind = (typeof RECIPIENT_KINDS)[number];

export interface RecipientState { recipientKind: string | null; collectorName: string | null; collectorRelationship: string | null; collectorIdLast4: string | null }

/** Null when the hand-over is allowed, else the stable error code. */
export function collectorViolation(controlled: boolean, s: RecipientState): "COLLECTOR_DETAILS_REQUIRED" | "COLLECTOR_ID_REQUIRED" | null {
  const kind = s.recipientKind ?? "PATIENT";
  if (kind === "PATIENT") return null;
  if (!s.collectorName?.trim() || !s.collectorRelationship?.trim()) return "COLLECTOR_DETAILS_REQUIRED";
  if (controlled && !s.collectorIdLast4) return "COLLECTOR_ID_REQUIRED";
  return null;
}

/** Last 4 characters of a collector's identity document: Egyptian National ID (validated by the caller) or a passport number (6 to 12 letters or digits). */
export function passportLast4(raw: string): string | null {
  const v = raw.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z0-9]{6,12}$/.test(v) ? v.slice(-4) : null;
}
