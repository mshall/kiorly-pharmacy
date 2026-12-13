import { evaluateTrust, handoffContentDigest, verifyRxSignature, type JsonWebKeyEs256, type TrustLevel } from "@kiorly/erx-core";

/**
 * eRx signature verification (ADR-066, pure rules, unit tested). What the pharmacy concludes from a `PrescriptionIssued` event:
 * the signature must be valid for the content it RECEIVED (drugs, quantities, validity, prescriber), made with a key from a key set the pharmacy trusts
 * (never one the event merely names), and never a dev key. The level is computed here from the key, not copied from the sender's claim.
 * Fail closed: anything but a clean verification is not L2, and the trust gate (ERX_TRUST_ENFORCE) then refuses sign-off and completion.
 */
export type SigStatus = "VERIFIED" | "UNSIGNED" | "INVALID" | "UNVERIFIABLE";
export interface SigOutcome { status: SigStatus; trustLevel: TrustLevel; kid: string | null; reason: string | null }
export interface EventSignature { jws: string; kid: string; alg: string; digestSha256: string; version: number; issuer: string; signedAt: string; jwksUrl?: string; contentSha256?: string; trustLevel?: string }

const L1: SigOutcome = { status: "UNSIGNED", trustLevel: "L1", kid: null, reason: "NO_SIGNATURE" };

export const sigEnvEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => ["1", "true", "on"].includes((env.ERX_SIGNATURE_VERIFY ?? "").trim().toLowerCase());
/** Exact URLs of the key sets this pharmacy trusts (`ERX_TRUSTED_JWKS_URLS`, comma separated). The URL in an event is only a hint and must be on this list. */
export function trustedJwksUrls(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.ERX_TRUSTED_JWKS_URLS ?? "").split(",").map((u) => u.trim()).filter(Boolean);
}
/** Pins a key set in configuration (`ERX_TRUSTED_JWKS_JSON`), for an air-gapped site or a test. Unreadable means none. */
export function pinnedJwks(env: NodeJS.ProcessEnv = process.env): { keys: JsonWebKeyEs256[] } | null {
  try {
    const j = env.ERX_TRUSTED_JWKS_JSON ? JSON.parse(env.ERX_TRUSTED_JWKS_JSON) : null;
    return j && Array.isArray(j.keys) ? { keys: j.keys } : null;
  } catch { return null; }
}
/** Dev keys are accepted only outside production AND when explicitly allowed (a test stack). */
export const devKeysAllowed = (env: NodeJS.ProcessEnv = process.env): boolean => env.NODE_ENV !== "production" && ["1", "true", "on"].includes((env.ERX_ALLOW_DEV_KEYS ?? "").trim().toLowerCase());

/** Which key set to ask for an event, or why none: the pinned set first, then the event's hint if it is on the trusted list. */
export function chooseKeySet(sig: Pick<EventSignature, "jwksUrl">, env: NodeJS.ProcessEnv = process.env): { kind: "PINNED" } | { kind: "URL"; url: string } | { kind: "NONE"; reason: string } {
  if (pinnedJwks(env)) return { kind: "PINNED" };
  const trusted = trustedJwksUrls(env);
  if (!trusted.length) return { kind: "NONE", reason: "NO_TRUSTED_KEY_SET_CONFIGURED" };
  if (sig.jwksUrl) return trusted.includes(sig.jwksUrl) ? { kind: "URL", url: sig.jwksUrl } : { kind: "NONE", reason: "KEY_SET_NOT_TRUSTED" };
  return trusted.length === 1 ? { kind: "URL", url: trusted[0]! } : { kind: "NONE", reason: "KEY_SET_NOT_NAMED" };
}

/** The check itself, given the key set already fetched. `data` is the whole event data (the content digest is recomputed from it). */
export function judgeSignature(data: Record<string, unknown>, jwks: { keys: JsonWebKeyEs256[] } | null, env: NodeJS.ProcessEnv = process.env): SigOutcome {
  const sig = data.signature as EventSignature | undefined;
  if (!sig || typeof sig !== "object" || typeof sig.jws !== "string") return L1;
  if (!jwks) return { status: "UNVERIFIABLE", trustLevel: "L1", kid: sig.kid ?? null, reason: "KEY_SET_UNAVAILABLE" };
  if (sig.alg !== "ES256") return { status: "INVALID", trustLevel: "L0", kid: sig.kid ?? null, reason: "BAD_ALGORITHM" };
  // the pharmacy's own view of the prescription: the id and issuer in the event, the digest and version the clinic states (signed, so a lie breaks the signature), the content it received
  const r = verifyRxSignature({
    signature: sig.jws, signedAt: sig.signedAt, jwks,
    expect: { rxId: String(data.prescriptionId ?? ""), version: Number(sig.version), digestSha256: String(sig.digestSha256 ?? ""), issuer: String(data.clinicId ?? ""), contentSha256: handoffContentDigest(data) },
    allowDevKeys: devKeysAllowed(env),
  });
  if (!r.ok) return { status: r.reason === "UNKNOWN_KID" ? "UNVERIFIABLE" : "INVALID", trustLevel: "L0", kid: sig.kid ?? null, reason: r.reason };
  return { status: "VERIFIED", trustLevel: r.trust, kid: r.kid, reason: null };
}

/** The gate at sign-off and completion for an e-Rx hand-off. Off unless `enforced`; then the stored level must satisfy the policy for the drug class (controlled never passes). */
export function gateTrust(o: { enforced: boolean; policy?: unknown; market?: string | null; hasControlledLine: boolean; storedLevel: string | null | undefined }): { allow: true } | { allow: false; code: "RX_TRUST_LEVEL_TOO_LOW"; detail: string } {
  if (!o.enforced) return { allow: true };
  const t = evaluateTrust({ policy: o.policy, market: o.market, drugClass: o.hasControlledLine ? "CONTROLLED" : "STANDARD", achieved: o.storedLevel ?? "L1" });
  return t.allowed ? { allow: true } : { allow: false, code: "RX_TRUST_LEVEL_TOO_LOW", detail: t.code };
}
