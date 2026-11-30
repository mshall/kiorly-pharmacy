import { Inject, Injectable, Logger } from "@nestjs/common";
import { JwksCache, type JsonWebKeyEs256 } from "@kiorex/erx-core";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError } from "../../common/errors";
import { chooseKeySet, gateTrust, judgeSignature, pinnedJwks, sigEnvEnabled, type EventSignature, type SigOutcome } from "./erx-signature.core";

/**
 * eRx signature verification at intake and the trust gate (ADR-066). Verification is off unless `ERX_SIGNATURE_VERIFY` is on (the live pharmacy fetches nothing and stores nothing new);
 * enforcement is off unless `ERX_TRUST_ENFORCE` is on. Key sets come only from `ERX_TRUSTED_JWKS_URLS` (exact URLs) or `ERX_TRUSTED_JWKS_JSON` (pinned), cached by erx-core `JwksCache`
 * (an unknown kid refetches once, rate limited; the stale copy serves when the issuer is down, so old prescriptions keep verifying).
 */
@Injectable()
export class ErxSignatureService {
  private readonly log = new Logger(ErxSignatureService.name);
  /** Test seam for the key set fetch. */
  static fetchImpl: typeof fetch | undefined;
  private cache = this.newCache();
  private newCache() { return new JwksCache(async (url) => {
    const res = await (ErxSignatureService.fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`key set answered ${res.status}`);
    return (await res.json()) as { keys: unknown };
  }); }
  /** Drops every cached key set (an operator action after a key rotation, and tests). */
  clearCache(): void { this.cache = this.newCache(); }
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Never throws: an unreachable key set is UNVERIFIABLE (fail closed through the gate), not a failed intake. Null while verification is off. */
  async evaluate(data: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): Promise<SigOutcome | null> {
    if (!sigEnvEnabled(env)) return null;
    const sig = data.signature as EventSignature | undefined;
    if (!sig || typeof sig !== "object" || typeof sig.jws !== "string") return judgeSignature(data, null, env);
    const pick = chooseKeySet(sig, env);
    let jwks: { keys: JsonWebKeyEs256[] } | null = null;
    if (pick.kind === "PINNED") jwks = pinnedJwks(env);
    else if (pick.kind === "URL") {
      try { jwks = await this.cache.get(pick.url, sig.kid); } catch (e) { this.log.warn(`key set not reachable: ${e instanceof Error ? e.message.slice(0, 80) : "error"}`); }
    } else return { status: "UNVERIFIABLE", trustLevel: "L1", kid: sig.kid ?? null, reason: pick.reason };
    return judgeSignature(data, jwks, env);
  }

  /** Columns to store on the Prescription at intake. */
  static columns(data: Record<string, unknown>, o: SigOutcome | null) {
    if (!o) return {};
    const sig = data.signature as EventSignature | undefined;
    return {
      erxSigStatus: o.status, erxSigReason: o.reason, erxTrustLevel: o.trustLevel, erxSigKid: o.kid, erxSigCheckedAt: new Date(),
      ...(sig && typeof sig === "object" ? { erxSigJws: String(sig.jws ?? "").slice(0, 2048), erxSigDigest: String(sig.digestSha256 ?? ""), erxSigContent: sig.contentSha256 ? String(sig.contentSha256) : null, erxSigIssuer: String(sig.issuer ?? ""), erxSigVersion: Number.isInteger(sig.version) ? sig.version : null } : {}),
    };
  }

  /**
   * The gate for an e-Rx hand-off (source KIORLY_E_RX) at sign-off and completion. Marketplace prescriptions are covered by the Kiorex re-check. Throws 409 RX_TRUST_LEVEL_TOO_LOW (fail closed)
   * when enforcement is on and the stored level does not satisfy the policy. A prescription taken before verification existed has no level (= L1) and is refused under an L2 policy: turning enforcement on is a decision, see ERX_BACKLOG.
   */
  async assertTrust(orgId: string, prescriptionId: string, stage: "SIGN_OFF" | "COMPLETE", env: NodeJS.ProcessEnv = process.env): Promise<void> {
    if (!["1", "true", "on"].includes((env.ERX_TRUST_ENFORCE ?? "").trim().toLowerCase())) return;
    const rx = await this.prisma.prescription.findFirst({ where: { id: prescriptionId, orgId }, select: { source: true, erxTrustLevel: true, erxSigStatus: true, lines: { select: { controlled: true } } } });
    if (!rx || rx.source !== "KIORLY_E_RX") return;
    let policy: unknown;
    try { policy = env.ERX_TRUST_POLICY ? JSON.parse(env.ERX_TRUST_POLICY) : undefined; } catch { policy = undefined; }
    const t = await this.prisma.tenant.findUnique({ where: { id: orgId }, select: { marketCode: true } });
    const g = gateTrust({ enforced: true, policy, market: t?.marketCode ?? null, hasControlledLine: rx.lines.some((l) => l.controlled), storedLevel: rx.erxSigStatus === "VERIFIED" ? rx.erxTrustLevel : rx.erxTrustLevel === "L0" ? "L0" : "L1" });
    if (!g.allow) throw new DomainError(g.code, "This prescription does not carry the signature trust level required by policy; it cannot be dispensed", 409, { stage, reason: g.detail, signature: rx.erxSigStatus ?? "NOT_CHECKED" });
  }
}
