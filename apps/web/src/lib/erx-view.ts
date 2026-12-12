/** Pure view helpers for the e-Prescription workstation. No React, so they are unit-testable. */
export type Verdict = "PASS" | "FAIL" | "UNKNOWN";
export type Overall = "GREEN" | "AMBER" | "RED";
export const VERDICT_KEYS = ["documentAuthenticity", "cryptographicIntegrity", "certificateValidityAtSigning", "timestampEvidence", "lifecycleStatus", "dispensingEligibility", "regulatoryEligibility", "remainingQuantity"] as const;
export type VerdictKey = (typeof VERDICT_KEYS)[number];

/** Never green unless every one of the eight verdicts is a PASS (the server decides; the screen re-checks). */
export function overallFromVerdicts(v: Partial<Record<VerdictKey, { verdict: Verdict }>>): Overall {
  const all = VERDICT_KEYS.map((k) => v[k]?.verdict ?? "UNKNOWN");
  if (all.includes("FAIL")) return "RED";
  return all.every((x) => x === "PASS") ? "GREEN" : "AMBER";
}
/** Text label first, so the state is never conveyed by colour alone. */
export const verdictTone = (x: Verdict): "good" | "bad" | "warn" => (x === "PASS" ? "good" : x === "FAIL" ? "bad" : "warn");
export const overallTone = (x: Overall): "good" | "bad" | "warn" => (x === "GREEN" ? "good" : x === "RED" ? "bad" : "warn");

/** A scan is a QR payload, a URL or a bare reference; the server extracts the reference. */
export const cleanScan = (raw: string): string => raw.trim().slice(0, 2048);
export const remainingNote = (basis: string): "LEDGER" | "THIS_PHARMACY_ONLY" => (basis === "LEDGER" ? "LEDGER" : "THIS_PHARMACY_ONLY");
