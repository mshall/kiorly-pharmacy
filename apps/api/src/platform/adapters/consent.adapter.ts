import { Inject, Injectable, Optional } from "@nestjs/common";
import { kiorlyPeerBase } from "../../common/kiorly-peer";
import { PrismaService } from "../../prisma/prisma.service";
import { open } from "../../common/secret-box";
import type { MarketplaceConn } from "../../providers/kiorly-consent-registry";
import { ProviderError, type FetchLike } from "../../providers/http";
import { consentRegistry } from "../../providers/consent-provider";

export interface ConsentCheck { valid: boolean; reason?: "MISSING" | "MALFORMED" | "REVOKED" | "EXPIRED" | "REGISTRY_UNAVAILABLE"; expiresAt?: Date }

/**
 * Verifies the patient consent token delivered with a PrescriptionIssued event (KPRX01, safety.pharmacy.consent_enforcement). CONSENT_MODE=mock|real.
 * Mock: tokens look like `ct_<id>`; `ct_revoked*` are revoked and `ct_expired*` are expired. Real: introspects with the consent registry
 * (CONSENT_API_URL / CONSENT_API_KEY; src/providers/mapping/consent.mapping.ts). Registry outage FAILS CLOSED (REGISTRY_UNAVAILABLE): no consent proof => nothing is stored.
 */
@Injectable()
export class ConsentVerifier {
  /** Test seam for the real HTTP registry. */
  static fetchImpl?: FetchLike;
  constructor(@Optional() @Inject(PrismaService) private readonly prisma?: PrismaService) {}

  /** CONSENT_REGISTRY=kiorly: this organisation's own Kiorly integration client (the credentials that sign the outbox). */
  private kiorlyConn = async (orgId: string | undefined): Promise<MarketplaceConn | null> => {
    if (!orgId || !this.prisma) return null;
    const c = await this.prisma.integrationClient.findFirst({ where: { orgId, active: true }, orderBy: { createdAt: "asc" } });
    if (!c?.webhookSecretEnc) return null;
    const baseUrl = kiorlyPeerBase("passport", c.kiorlyBaseUrl); // W484: null in production with no host configured (no loopback)
    if (!baseUrl) return null;
    return { baseUrl, clientKey: c.key, clientSecret: open(c.webhookSecretEnc) };
  };

  async verify(token: string | undefined | null, ctx: { patientRef: string; clinicId?: string; orgId?: string }): Promise<ConsentCheck> {
    try {
      const r = await consentRegistry(process.env, ConsentVerifier.fetchImpl, { kiorlyConn: this.kiorlyConn }).introspect(token, ctx);
      return { valid: r.valid, reason: r.reason, expiresAt: r.expiresAt ? new Date(r.expiresAt) : undefined };
    } catch (e) {
      if (e instanceof ProviderError) return { valid: false, reason: "REGISTRY_UNAVAILABLE" };
      throw e;
    }
  }
}
export const consentProvider = ConsentVerifier;
