/**
 * WP5 (spec 18 and 20, QR-04, PH-03): the pharmacist's verification panel. Pure, unit tested.
 * Eight INDEPENDENT verdicts (never one "valid" boolean) and an overall colour that is GREEN only when every verdict is PASS.
 * UNKNOWN is never PASS: anything this pharmacy cannot establish stays UNKNOWN and keeps the panel AMBER. FAIL on any verdict is RED.
 * Verdict names match the verification result the Platform gateway (WP4) will return; until then the Pharmacy fills what it can establish itself.
 */
export const VERDICT_KEYS = ["documentAuthenticity", "cryptographicIntegrity", "certificateValidityAtSigning", "timestampEvidence", "lifecycleStatus", "dispensingEligibility", "regulatoryEligibility", "remainingQuantity"] as const;
export type VerdictKey = (typeof VERDICT_KEYS)[number];
export type Verdict = "PASS" | "FAIL" | "UNKNOWN";
export interface VerdictEntry { verdict: Verdict; reason: string }
export type VerdictPanel = { verdicts: Record<VerdictKey, VerdictEntry>; overall: "GREEN" | "AMBER" | "RED"; /** True only when nothing FAILS; the workstation still needs a pharmacist for every step. */ blocked: boolean };

/** GREEN only when ALL eight are PASS; any FAIL is RED; otherwise AMBER. */
export function overallOf(v: Record<VerdictKey, VerdictEntry>): VerdictPanel["overall"] {
  const all = VERDICT_KEYS.map((k) => v[k]?.verdict);
  return all.includes("FAIL") ? "RED" : all.every((x) => x === "PASS") ? "GREEN" : "AMBER";
}

export interface PanelInput {
  source: string; consentVerified: boolean;
  /** VERIFIED | UNSIGNED | INVALID | UNVERIFIABLE | null (not checked) */
  sigStatus: string | null | undefined;
  trustLevel: string | null | undefined;
  status: string; erxState: string | null | undefined; validUntil: Date | null | undefined; now: Date;
  controlled: boolean;
  /** Whether the country policy for this market is known (fail closed when not). */
  policyKnown: boolean;
  /** null = no ledger answer (flag off or unreachable). */
  entitlement: { status: string; remainingQty: number } | null;
  /** Remaining quantity from this pharmacy's own copy of the prescription (never the whole network). */
  localRemainingQty: number;
}
const e = (verdict: Verdict, reason: string): VerdictEntry => ({ verdict, reason });

export function buildVerdictPanel(i: PanelInput): VerdictPanel {
  const sig = i.sigStatus ?? null;
  const documentAuthenticity = i.source === "KIORLY_E_RX" && i.consentVerified ? e("PASS", "ISSUER_AND_CONSENT_CONFIRMED") : i.source === "KIORLY_E_RX" ? e("FAIL", "CONSENT_NOT_CONFIRMED") : e("UNKNOWN", "NOT_AN_ELECTRONIC_PRESCRIPTION");
  const cryptographicIntegrity = sig === "VERIFIED" ? e("PASS", "SIGNATURE_MATCHES_CONTENT") : sig === "INVALID" ? e("FAIL", "SIGNATURE_DOES_NOT_MATCH") : e("UNKNOWN", sig === "UNSIGNED" ? "NO_SIGNATURE" : sig === "UNVERIFIABLE" ? "KEY_NOT_TRUSTED_OR_UNREACHABLE" : "NOT_CHECKED");
  // No personal certificate or trusted timestamp exists yet (Digital Trust WP1 is a mock); these cannot be PASS from what the pharmacy holds.
  const certificateValidityAtSigning = e("UNKNOWN", "NOT_EVALUATED");
  const timestampEvidence = e("UNKNOWN", "NOT_EVALUATED");
  const expired = !!i.validUntil && i.validUntil.getTime() < i.now.getTime();
  const lifecycleStatus = i.erxState === "CANCELLED" || i.erxState === "SUPERSEDED" || i.status === "CANCELLED" ? e("FAIL", i.erxState === "SUPERSEDED" ? "REPLACED" : "WITHDRAWN") : expired ? e("FAIL", "EXPIRED") : i.status === "REJECTED" ? e("FAIL", "REJECTED") : e("PASS", "ACTIVE");
  const dispensingEligibility = !i.entitlement ? e("UNKNOWN", "LEDGER_NOT_AVAILABLE") : i.entitlement.status === "ACTIVE" ? e("PASS", "ENTITLEMENT_ACTIVE") : e("FAIL", i.entitlement.status);
  const regulatoryEligibility = i.controlled ? e("FAIL", "CONTROLLED_NOT_PERMITTED_FOR_E_RX") : i.policyKnown ? e("PASS", "COUNTRY_POLICY_KNOWN") : e("UNKNOWN", "COUNTRY_POLICY_UNKNOWN");
  const remainingQuantity = i.entitlement ? (i.entitlement.remainingQty > 0 ? e("PASS", "REMAINING_ON_LEDGER") : e("FAIL", "NOTHING_REMAINING")) : i.localRemainingQty > 0 ? e("UNKNOWN", "LOCAL_COPY_ONLY") : e("FAIL", "NOTHING_REMAINING");
  const verdicts = { documentAuthenticity, cryptographicIntegrity, certificateValidityAtSigning, timestampEvidence, lifecycleStatus, dispensingEligibility, regulatoryEligibility, remainingQuantity };
  const overall = overallOf(verdicts);
  return { verdicts, overall, blocked: overall === "RED" };
}

/** Pulls a prescription reference out of what a QR scan or a typed value contains: a bare reference, or a verification link whose last path segment or `ref`/`rx`/`token` parameter is the reference. */
export function referenceFromScan(raw: string): string | null {
  const v = raw.trim();
  if (!v || v.length > 600) return null;
  try {
    const u = new URL(v);
    const p = u.searchParams.get("ref") ?? u.searchParams.get("rx") ?? u.searchParams.get("token") ?? u.pathname.split("/").filter(Boolean).pop() ?? null;
    return p && /^[A-Za-z0-9._~:-]{6,200}$/.test(p) ? p : null;
  } catch { return /^[A-Za-z0-9._~:-]{6,200}$/.test(v) ? v : null; }
}
