/**
 * WP5: the slice of the country policy (WP7 `CountryPolicy.regulatory`) that Pharmacy consults. Pure.
 * Source today: ops-managed deploy config `ERX_COUNTRY_POLICY` (JSON, one object per market code). Anything missing, unreadable or malformed means
 * "unknown", and unknown is a refusal (fail closed). WP7's `decidePolicy` replaces this reader when Pharmacy consumes the workspace engine; the shapes match.
 */
export interface PharmacyPolicy {
  substitution: { allowed: boolean; requiresPrescriberConsent: boolean };
  delivery: { allowed: boolean; /** Medication classes the delivery policy lists; anything else is refused. */ classes: string[] };
}
const bool = (v: unknown): v is boolean => typeof v === "boolean";
export function policyFor(raw: string | undefined | null, market: string | null | undefined): PharmacyPolicy | null {
  if (!raw || !market) return null;
  let all: unknown;
  try { all = JSON.parse(raw); } catch { return null; }
  const p = (all as Record<string, any> | null)?.[market];
  if (!p || typeof p !== "object") return null;
  const s = p.substitution, d = p.delivery;
  if (!s || !d || !bool(s.allowed) || !bool(s.requiresPrescriberConsent) || !bool(d.allowed)) return null;
  const classes = Array.isArray(d.classes) ? d.classes.filter((c: unknown): c is string => typeof c === "string") : [];
  return { substitution: { allowed: s.allowed, requiresPrescriberConsent: s.requiresPrescriberConsent }, delivery: { allowed: d.allowed, classes } };
}
export const policyFromEnv = (market: string | null | undefined) => policyFor(process.env.ERX_COUNTRY_POLICY, market);
const on = (v: string | undefined) => ["1", "true", "on"].includes((v ?? "").trim().toLowerCase());
/** All WP5 behaviour is OFF unless the deploy sets these (default OFF; nothing changes for the live pilot). */
export const wp5Flags = () => ({
  /** Reserve, commit and release dispensing entitlement for e-prescriptions; refuse when the ledger cannot be reached. */
  entitlement: on(process.env.ERX_ENTITLEMENT_LEDGER),
  /** Substitution needs the signed line's permission and the country policy. */
  substitutionPolicy: on(process.env.ERX_SUBSTITUTION_POLICY),
  /** Delivery of e-prescription medicines needs the country policy, OTP handover and a minimal courier view. */
  deliveryPolicy: on(process.env.ERX_DELIVERY_POLICY),
});
