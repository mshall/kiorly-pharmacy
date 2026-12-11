import { createHash } from "node:crypto";
import { KIORLY_HEADERS, signKiorlyRequest } from "@kiorex/contracts";
import { ProviderError } from "./http";
import type { CanonicalEvent, ConsentGrantRequest, ConsentGrantResult, ConsentIntrospection, ConsentPurpose, ConsentQueryResult, ConsentRevokeRequest, ConsentRevokeResult } from "./provider-types";
import type { ConsentRegistry } from "./consent-provider";

/**
 * Real-mode consent registry that is Kiorex itself (item 9, 30 Nov 2026). The consent token on a PrescriptionIssued (`rsc_...`) is derived by the Clinic from the patient's record-share grant, so no
 * generic third-party registry can recognise it; the party that relayed it and holds the patient's vault consent is Kiorex. `introspect` asks Kiorex (`POST /api/v1/partner/erx/consent/introspect`,
 * signed with this organisation's own integration client, the same credentials that sign the outbox). Everything else (grant, query, revoke) stays local: the local `ConsentRecord` is the truth the
 * pharmacy enforces and Kiorex has no grant API for it.
 *
 * Select with `CONSENT_MODE=real` and `CONSENT_REGISTRY=kiorex`. Fail closed: no integration client, an unreachable Kiorex, a 4xx/5xx or a malformed answer all throw a ProviderError, which the
 * ConsentVerifier maps to REGISTRY_UNAVAILABLE (503, nothing stored, the Clinic's relay retries).
 */
export interface MarketplaceConn { baseUrl: string; clientKey: string; clientSecret: string }
export const MARKETPLACE_CONSENT_PATH = "/api/v1/partner/erx/consent/introspect";
const h = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

export class MarketplaceConsentRegistry implements ConsentRegistry {
  readonly mode = "real" as const;
  readonly name = "kiorex";
  /** Test seam (the test double is a real HTTP server standing in for Kiorex, or this fetch). */
  static fetchImpl: typeof fetch | undefined;
  constructor(private readonly connFor: (orgId: string | undefined) => Promise<MarketplaceConn | null>, private readonly timeoutMs = 5000) {}

  async grant(r: ConsentGrantRequest): Promise<ConsentGrantResult> { return { providerRef: `kiorexconsent_${h(r.idempotencyKey)}`, status: "ACTIVE", expiresAt: r.expiresAt }; }
  async query(subjectRef: string, purpose: ConsentPurpose): Promise<ConsentQueryResult> { return { subjectRef, purpose, consents: [] }; }
  async revoke(r: ConsentRevokeRequest): Promise<ConsentRevokeResult> { return { providerRef: r.providerRef, status: "REVOKED" }; }
  parseWebhook(_json: unknown): CanonicalEvent[] { return []; }

  async introspect(token: string | undefined | null, ctx: { patientRef: string; clinicId?: string; orgId?: string }): Promise<ConsentIntrospection> {
    if (!token) return { valid: false, reason: "MISSING" };
    const conn = await this.connFor(ctx.orgId);
    if (!conn) throw new ProviderError("NOT_CONFIGURED", "this pharmacy has no Kiorly integration client");
    const raw = JSON.stringify({ token, patientRef: ctx.patientRef, ...(ctx.clinicId ? { clinicId: ctx.clinicId } : {}) });
    const signed = signKiorlyRequest({ clientKey: conn.clientKey, clientSecret: conn.clientSecret, method: "POST", path: MARKETPLACE_CONSENT_PATH, body: raw });
    const { [KIORLY_HEADERS.clientSecret]: _never, ...headers } = signed.headers as Record<string, string>; // the secret only signs; it is never sent
    void _never;
    let res: Response;
    try {
      res = await (MarketplaceConsentRegistry.fetchImpl ?? fetch)(`${conn.baseUrl.replace(/\/+$/, "")}${MARKETPLACE_CONSENT_PATH}`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: raw, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch { throw new ProviderError("NETWORK", "Kiorly could not be reached", undefined, true); }
    if (res.status === 401 || res.status === 403) throw new ProviderError("AUTH", "Kiorly refused this pharmacy's credentials", res.status);
    if (res.status >= 500 || res.status === 429) throw new ProviderError("PROVIDER_5XX", `Kiorly answered ${res.status}`, res.status, true);
    if (res.status !== 200) throw new ProviderError("REJECTED", `Kiorly answered ${res.status}`, res.status); // includes 404 while the capability is off at Kiorly
    const j = (await res.json().catch(() => null)) as { active?: unknown; reason?: unknown } | null;
    if (!j || typeof j.active !== "boolean") throw new ProviderError("BAD_RESPONSE", "Kiorly consent answer has no `active`");
    if (j.active) return { valid: true };
    const r = String(j.reason ?? "").toLowerCase();
    return { valid: false, reason: r === "expired" ? "EXPIRED" : r === "malformed" ? "MALFORMED" : r === "missing" ? "MISSING" : "REVOKED" };
  }
}
