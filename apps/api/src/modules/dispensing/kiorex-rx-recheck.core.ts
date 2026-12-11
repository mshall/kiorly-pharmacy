import { evaluateTrust } from "@kiorex/erx-core";
/**
 * eRx P3-2 pure rules (no I/O, unit tested): what the pharmacy does with Kiorex's answer when it re-checks the verification token of a marketplace order's
 * prescription at sign-off and at completion (not only at validation). Fail closed: anything but a clean ACTIVE answer stops the step.
 */
export type RecheckStage = "SIGN_OFF" | "COMPLETE";
export interface MarketplaceVerdict { valid: boolean; status?: string; /** Signature trust level the prescription carries (L0 to L4); absent until Kiorly reports it. */ trustLevel?: string }
/** D-1 (30 Nov 2026): minimum signature trust level. Enforced only when `enforced` is true (env `ERX_TRUST_ENFORCE`; off by default because Kiorex reports no level yet). */
export interface TrustCheck { enforced: boolean; policy?: unknown; market?: string | null; drugClass?: string }

export type RecheckDecision =
  | { allow: true }
  | { allow: false; code: "RX_CANCELLED" | "RX_EXPIRED_AT_KIOREX" | "RX_NOT_RECOGNISED" | "RX_RECHECK_UNAVAILABLE" | "RX_TRUST_LEVEL_TOO_LOW"; message: string; httpStatus: number; recordStatus: string; withdrawn: boolean };

/** `verdict` null = Kiorex could not be asked (network, timeout, non-2xx). */
export function decideRecheck(verdict: MarketplaceVerdict | null, trust?: TrustCheck): RecheckDecision {
  if (!verdict) return { allow: false, code: "RX_RECHECK_UNAVAILABLE", message: "Kiorly could not confirm that this prescription is still valid; try again when the connection is back", httpStatus: 503, recordStatus: "UNREACHABLE", withdrawn: false };
  if (verdict.valid && (verdict.status ?? "ACTIVE") === "ACTIVE") {
    if (trust?.enforced) {
      const t = evaluateTrust({ policy: trust.policy, market: trust.market, drugClass: trust.drugClass ?? "STANDARD", achieved: verdict.trustLevel });
      if (!t.allowed) return { allow: false, code: "RX_TRUST_LEVEL_TOO_LOW", message: "This prescription does not carry the signature trust level required by policy; it cannot be dispensed", httpStatus: 409, recordStatus: "ACTIVE", withdrawn: false };
    }
    return { allow: true };
  }
  const status = verdict.status ?? "UNKNOWN";
  // REVOKED = the clinic cancelled or replaced it, or the patient withdrew the share: permanent for THIS token (a re-share is a new record and a new order)
  if (status === "REVOKED") return { allow: false, code: "RX_CANCELLED", message: "Kiorly reports this prescription was withdrawn (cancelled, replaced or un-shared); nothing more can be dispensed from it", httpStatus: 409, recordStatus: "REVOKED", withdrawn: true };
  if (status === "EXPIRED") return { allow: false, code: "RX_EXPIRED_AT_KIOREX", message: "Kiorly reports this prescription (or its order token) has expired", httpStatus: 409, recordStatus: "EXPIRED", withdrawn: false };
  return { allow: false, code: "RX_NOT_RECOGNISED", message: "Kiorly does not recognise this prescription token", httpStatus: 409, recordStatus: "UNKNOWN", withdrawn: false };
}

/** A Rx is re-checked only when it came through the marketplace AND the pharmacy still holds its token. Anything else has nothing to ask Kiorex with (e-Rx hand-offs are covered by the signed lifecycle events). */
export function needsRecheck(rx: { source: string }, hasToken: boolean): boolean {
  return rx.source === "KIOREX_UPLOAD" && hasToken;
}
