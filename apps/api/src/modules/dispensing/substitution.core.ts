/**
 * WP5 (spec 22, scenario 23): may a pharmacist dispense something other than the prescribed product? Pure.
 * Needs ALL of: the signed line allows substitution, the country policy allows it, the product is equivalent, the medicine class is not excluded,
 * a licensed pharmacist decides (never AI), the patient consents. Unknown anywhere = refuse. Sharing an active ingredient is not enough.
 * The decision is a record: the prescribed product and the dispensed product are kept separately, with reason, authority and pharmacist.
 */
import type { PharmacyPolicy } from "../../common/erx-policy.core";

export type LineSubstitutionPermission = "ALLOWED" | "NOT_ALLOWED";
export interface SubstitutionRequest {
  actor: "PHARMACIST" | "AI" | "OTHER_STAFF";
  pharmacistId?: string;
  /** From the signed line (`substitutionPermission`). null/undefined = the prescription does not say (v1 prescriptions) = refuse. */
  linePermission: string | null | undefined;
  policy: PharmacyPolicy | null;
  /** null = could not be established. */
  equivalence: { ingredient: boolean | null; strength: boolean | null; form: boolean | null; route: boolean | null };
  /** Medication class (ORDINARY, RESTRICTED, CONTROLLED, ...). Anything but ORDINARY is excluded from substitution. */
  medicationClass: string | null | undefined;
  patientConsent: boolean;
  prescriberApproved?: boolean;
  reason?: string;
}
export type SubstitutionCode =
  | "SUBSTITUTION_AI_NOT_PERMITTED" | "SUBSTITUTION_REQUIRES_PHARMACIST" | "SUBSTITUTION_NOT_PERMITTED_BY_PRESCRIBER" | "SUBSTITUTION_PERMISSION_UNKNOWN" | "SUBSTITUTION_POLICY_UNKNOWN"
  | "SUBSTITUTION_POLICY_DENIED" | "SUBSTITUTION_NOT_EQUIVALENT" | "SUBSTITUTION_EXCLUDED_CLASS" | "SUBSTITUTION_CONSENT_REQUIRED" | "SUBSTITUTION_PRESCRIBER_APPROVAL_REQUIRED" | "SUBSTITUTION_REASON_REQUIRED";
export type SubstitutionDecision = { allow: true; authority: string[] } | { allow: false; code: SubstitutionCode };

export function decideSubstitution(r: SubstitutionRequest): SubstitutionDecision {
  const no = (code: SubstitutionCode): SubstitutionDecision => ({ allow: false, code });
  if (r.actor === "AI") return no("SUBSTITUTION_AI_NOT_PERMITTED");
  if (r.actor !== "PHARMACIST" || !r.pharmacistId) return no("SUBSTITUTION_REQUIRES_PHARMACIST");
  if (r.linePermission === "NOT_ALLOWED") return no("SUBSTITUTION_NOT_PERMITTED_BY_PRESCRIBER");
  if (r.linePermission !== "ALLOWED") return no("SUBSTITUTION_PERMISSION_UNKNOWN");
  if (!r.policy) return no("SUBSTITUTION_POLICY_UNKNOWN");
  if (!r.policy.substitution.allowed) return no("SUBSTITUTION_POLICY_DENIED");
  const e = r.equivalence;
  if (e.ingredient !== true || e.strength !== true || e.form !== true || e.route !== true) return no("SUBSTITUTION_NOT_EQUIVALENT");
  if (r.medicationClass !== "ORDINARY") return no("SUBSTITUTION_EXCLUDED_CLASS");
  if (r.policy.substitution.requiresPrescriberConsent && !r.prescriberApproved) return no("SUBSTITUTION_PRESCRIBER_APPROVAL_REQUIRED");
  if (!r.patientConsent) return no("SUBSTITUTION_CONSENT_REQUIRED");
  if (!r.reason?.trim()) return no("SUBSTITUTION_REASON_REQUIRED");
  return { allow: true, authority: ["SIGNED_LINE_ALLOWED", "COUNTRY_POLICY_ALLOWED", ...(r.policy.substitution.requiresPrescriberConsent ? ["PRESCRIBER_APPROVED"] : []), "PHARMACIST_DECIDED", "PATIENT_CONSENTED"] };
}
