/**
 * eRx P3-2 pure rules (no I/O, unit tested): what the pharmacy does with Kiorex's answer when it re-checks the verification token of a marketplace order's
 * prescription at sign-off and at completion (not only at validation). Fail closed: anything but a clean ACTIVE answer stops the step.
 */
export type RecheckStage = "SIGN_OFF" | "COMPLETE";
export interface KiorexVerdict { valid: boolean; status?: string }

export type RecheckDecision =
  | { allow: true }
  | { allow: false; code: "RX_CANCELLED" | "RX_EXPIRED_AT_KIOREX" | "RX_NOT_RECOGNISED" | "RX_RECHECK_UNAVAILABLE"; message: string; httpStatus: number; recordStatus: string; withdrawn: boolean };

/** `verdict` null = Kiorex could not be asked (network, timeout, non-2xx). */
export function decideRecheck(verdict: KiorexVerdict | null): RecheckDecision {
  if (!verdict) return { allow: false, code: "RX_RECHECK_UNAVAILABLE", message: "Kiorex could not confirm that this prescription is still valid; try again when the connection is back", httpStatus: 503, recordStatus: "UNREACHABLE", withdrawn: false };
  if (verdict.valid && (verdict.status ?? "ACTIVE") === "ACTIVE") return { allow: true };
  const status = verdict.status ?? "UNKNOWN";
  // REVOKED = the clinic cancelled or replaced it, or the patient withdrew the share: permanent for THIS token (a re-share is a new record and a new order)
  if (status === "REVOKED") return { allow: false, code: "RX_CANCELLED", message: "Kiorex reports this prescription was withdrawn (cancelled, replaced or un-shared); nothing more can be dispensed from it", httpStatus: 409, recordStatus: "REVOKED", withdrawn: true };
  if (status === "EXPIRED") return { allow: false, code: "RX_EXPIRED_AT_KIOREX", message: "Kiorex reports this prescription (or its order token) has expired", httpStatus: 409, recordStatus: "EXPIRED", withdrawn: false };
  return { allow: false, code: "RX_NOT_RECOGNISED", message: "Kiorex does not recognise this prescription token", httpStatus: 409, recordStatus: "UNKNOWN", withdrawn: false };
}

/** A Rx is re-checked only when it came through the marketplace AND the pharmacy still holds its token. Anything else has nothing to ask Kiorex with (e-Rx hand-offs are covered by the signed lifecycle events). */
export function needsRecheck(rx: { source: string }, hasToken: boolean): boolean {
  return rx.source === "KIOREX_UPLOAD" && hasToken;
}
