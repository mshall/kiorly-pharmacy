/**
 * WP5 (spec 21, PH-06): a national or cross-network registry that could show dispensing outside the Kiorly network. None exists today.
 * The port NEVER answers CLEAR unless a registry actually said so; the disabled default answers UNAVAILABLE. UNAVAILABLE is not CLEAR and the workstation says so.
 */
export type DuplicateCheckResult =
  | { status: "CLEAR"; source: string }
  | { status: "DUPLICATE_FOUND"; source: string }
  | { status: "UNAVAILABLE"; reason: "NO_REGISTRY_CONFIGURED" | "REGISTRY_ERROR" };
export interface NationalDuplicateCheck { check(entitlementRef: string, country: string): Promise<DuplicateCheckResult> }
export class DisabledNationalDuplicateCheck implements NationalDuplicateCheck {
  async check(): Promise<DuplicateCheckResult> { return { status: "UNAVAILABLE", reason: "NO_REGISTRY_CONFIGURED" }; }
}
/** Wraps any registry: a thrown error or a malformed answer is UNAVAILABLE, never CLEAR. */
export async function safeDuplicateCheck(reg: NationalDuplicateCheck, ref: string, country: string): Promise<DuplicateCheckResult> {
  try {
    const r = await reg.check(ref, country);
    if (r && (r.status === "CLEAR" || r.status === "DUPLICATE_FOUND") && typeof r.source === "string" && r.source) return r;
    if (r && r.status === "UNAVAILABLE") return r;
  } catch { /* fall through */ }
  return { status: "UNAVAILABLE", reason: "REGISTRY_ERROR" };
}
