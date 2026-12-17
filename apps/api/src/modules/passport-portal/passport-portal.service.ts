import { Inject, Injectable } from "@nestjs/common";
import type { AuthUser } from "../../auth/auth-user";
import { AuditService } from "../../audit/audit.service";
import { DomainError, conflict, notFound } from "../../common/errors";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import { PrismaService } from "../../prisma/prisma.service";
import QRCode from "qrcode";
import { isHexColor, isHttpsOrigin, isPortalLogoPath, publicProjection, publicQrUrl, publicWebBase, validateSlug, type PortalRow, type PortalService } from "./portal-profile.core";

export const PASSPORT_PORTAL_FLAG = "pharmacy.passport_portal";

export interface PortalInput { slug: string; displayName: string; primaryColor?: string; logoAssetPath?: string | null; hours?: string | null; directions?: string | null; publicContact?: string | null; services?: PortalService[]; allowedWidgetOrigins?: string[]; returnHosts?: string[] }

/**
 * PASSPORT_SCALE_01 ps-09 (Pharmacy). Same contract as the Clinic portal (kiorly-clinic#299): a first save creates an unpublished DRAFT, the public projection exists
 * only for PUBLISHED, and a draft, an unpublished page, an unknown slug and flag OFF all look the same. Behind pharmacy.passport_portal (launch-locked, OFF).
 * The slug lives on the profile: Pharmacy has no other slug store, and the identity is the existing organisation (no second identity store).
 */
@Injectable()
export class PassportPortalService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService, @Inject(AuditService) private readonly audit: AuditService) {}

  async enabledFor(orgId: string): Promise<boolean> {
    const t = await this.prisma.tenant.findUnique({ where: { id: orgId }, select: { marketCode: true } });
    return !!t && this.flags.isEnabled(PASSPORT_PORTAL_FLAG, { orgId, market: t.marketCode });
  }

  get(orgId: string) { return this.prisma.passportPortalProfile.findUnique({ where: { orgId } }); }

  async upsert(u: AuthUser, input: PortalInput) {
    const orgId = u.orgId;
    const slug = String(input.slug ?? "").toLowerCase();
    const v = validateSlug(slug);
    if (!v.ok) throw new DomainError(`PORTAL_SLUG_${v.reason}`, "Invalid slug", 400);
    if (input.primaryColor && !isHexColor(input.primaryColor)) throw new DomainError("PORTAL_COLOR_INVALID", "Invalid colour", 400);
    if (input.logoAssetPath && !isPortalLogoPath(input.logoAssetPath)) throw new DomainError("PORTAL_LOGO_INVALID", "Logo must be an uploaded asset path", 400);
    for (const o of input.allowedWidgetOrigins ?? []) if (!isHttpsOrigin(o)) throw new DomainError("PORTAL_ORIGIN_INVALID", "Origins must be https origins", 400);
    const taken = await this.prisma.passportPortalProfile.findUnique({ where: { slug }, select: { orgId: true } });
    if (taken && taken.orgId !== orgId) throw conflict("PORTAL_SLUG_TAKEN", "Slug unavailable");
    const data = {
      slug, displayName: input.displayName, primaryColor: input.primaryColor ?? "#4338CA", logoAssetPath: input.logoAssetPath ?? null, hours: input.hours ?? null,
      directions: input.directions ?? null, publicContact: input.publicContact ?? null, services: (input.services ?? []) as object, allowedWidgetOrigins: input.allowedWidgetOrigins ?? [], returnHosts: input.returnHosts ?? [],
    };
    const row = await this.prisma.passportPortalProfile.upsert({ where: { orgId }, create: { orgId, ...data }, update: data });
    await this.audit.record({ orgId, actorId: u.userId, action: "passport_portal.upsert", entityType: "PassportPortalProfile", entityId: row.id, meta: { status: row.status } });
    return row;
  }

  async setStatus(u: AuthUser, status: "PUBLISHED" | "UNPUBLISHED", now = new Date()) {
    const p = await this.prisma.passportPortalProfile.findUnique({ where: { orgId: u.orgId } });
    if (!p) throw notFound("Portal draft");
    if (status === "PUBLISHED" && (!p.displayName || (p.services as unknown[]).length === 0)) throw new DomainError("PORTAL_NOT_READY", "Add a name and at least one public service before publishing", 400);
    const row = await this.prisma.passportPortalProfile.update({ where: { orgId: u.orgId }, data: { status, publishedAt: status === "PUBLISHED" ? now : p.publishedAt } });
    await this.audit.record({ orgId: u.orgId, actorId: u.userId, action: `passport_portal.${status.toLowerCase()}`, entityType: "PassportPortalProfile", entityId: row.id, meta: {} });
    return row;
  }

  /** Public read by slug. Null (the caller answers 404) for unknown slug, draft, unpublished and flag OFF alike, so nothing can be discovered. */
  async publicPortal(slug: string) {
    const p = await this.prisma.passportPortalProfile.findUnique({ where: { slug } });
    if (!p || p.status !== "PUBLISHED") return null;
    if (!(await this.enabledFor(p.orgId))) return null;
    return publicProjection({ ...p, services: p.services as unknown as PortalRow["services"], status: p.status });
  }

  /** Print-ready QR for a PUBLISHED page (same visibility rule as the page). The payload is the slug and the source label only. */
  async publicQr(slug: string, env: Record<string, string | undefined> = process.env): Promise<string | null> {
    const p = await this.publicPortal(slug);
    const base = publicWebBase(env);
    if (!p || !base) return null;
    return QRCode.toString(publicQrUrl(base, slug, "qr"), { type: "svg", errorCorrectionLevel: "M", margin: 4 });
  }
}
