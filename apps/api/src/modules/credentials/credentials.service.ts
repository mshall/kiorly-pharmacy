import { Inject, Injectable } from "@nestjs/common";
import { credentialExpiry } from "@kiorex/engines";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, conflict, notFound } from "../../common/errors";
import { marketToday } from "../../common/dates";
import type { AuthUser } from "../../auth/auth-user";
import { TenantModeService } from "../../tenancy/tenant-mode.service";

const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : undefined);
type Row = { id: string; orgId: string; staffId: string; kind: string; issuer: string; number: string; status: string; issuedOn: Date | null; expiresOn: Date | null; verifiedBy: string | null; verifiedAt: Date | null; scope: string | null };
const cred = (r: Row): credentialExpiry.Credential => ({ credentialId: r.id, orgRef: r.orgId, staffRef: r.staffId, kind: r.kind as credentialExpiry.CredentialKind, issuer: r.issuer, number: r.number, status: r.status as credentialExpiry.CredentialStatus, ...(r.issuedOn ? { issuedOn: day(r.issuedOn) } : {}), ...(r.expiresOn ? { expiresOn: day(r.expiresOn) } : {}), ...(r.verifiedBy ? { verifiedBy: r.verifiedBy } : {}), ...(r.verifiedAt ? { verifiedAt: r.verifiedAt.toISOString() } : {}), ...(r.scope ? { scope: r.scope } : {}) });

/** S12: the right a pharmacist's sign-off needs: a VERIFIED, in-date professional licence or syndicate registration. */
export const SIGNOFF_RULE: credentialExpiry.RightRule = { right: "DISPENSE_SIGNOFF", requires: [{ anyOf: ["PROFESSIONAL_LICENCE", "SYNDICATE_REGISTRATION"] }] };
export type Enforcement = "WARN" | "ENFORCE";
/** The pharmacist's own clinical acts that need a verified, in-date licence (a safety control, ADR-025). */
export type PharmacistAct = "SIGN_OFF" | "SAFETY_OVERRIDE" | "SUBSTITUTION" | "COUNSELLING";
const ACT_TEXT: Record<PharmacistAct, string> = { SIGN_OFF: "sign-off", SAFETY_OVERRIDE: "overriding a safety check", SUBSTITUTION: "deciding a substitution", COUNSELLING: "recording counselling" };

/**
 * S12 staff licences and certificates on the shared credentialExpiry rule (fail-safe: unverified, suspended, revoked, expired or missing never grant).
 * The sign-off check is a safety control (never a flag, ADR-025); per organisation it WARNs (audited, alert raised) or ENFORCEs (refused). Expiry
 * alerts at 90/60/30/7/0 days are pharmacy.credential_alerts.
 */
@Injectable()
export class CredentialsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(TenantModeService) private readonly modes: TenantModeService) {}

  async list(u: AuthUser) {
    const [staff, rows] = await Promise.all([
      this.prisma.staffUser.findMany({ where: { orgId: u.orgId, active: true }, select: { id: true, displayName: true, role: true, pharmacistLicenceNo: true, branchId: true }, orderBy: { displayName: "asc" } }),
      this.prisma.staffCredential.findMany({ where: { orgId: u.orgId }, orderBy: { createdAt: "desc" } }),
    ]);
    const on = day(marketToday())!;
    const enforcement = await this.enforcement(u.orgId);
    return { enforcement, staff: staff.map((s) => { const mine = rows.filter((r) => r.staffId === s.id); const d = credentialExpiry.decideRight(SIGNOFF_RULE, mine.map(cred), { orgRef: u.orgId, staffRef: s.id, on }); return { ...s, signoff: s.role === "PHARMACIST" || s.role === "OWNER" ? { allowed: d.allowed, reasons: d.reasons, expiresOn: d.expiresOn ?? null } : null, credentials: mine.map((r) => ({ ...r, issuedOn: day(r.issuedOn) ?? null, expiresOn: day(r.expiresOn) ?? null, effectiveStatus: credentialExpiry.effectiveStatus(cred(r), on) })) }; }) };
  }

  async create(u: AuthUser, d: { staffId: string; kind: string; issuer: string; number: string; issuedOn?: string; expiresOn?: string; scope?: string; note?: string }) {
    if (!(credentialExpiry.CREDENTIAL_KINDS as readonly string[]).includes(d.kind)) throw new DomainError("VALIDATION_FAILED", "Unknown credential kind", 400);
    if (!(await this.prisma.staffUser.findFirst({ where: { id: d.staffId, orgId: u.orgId }, select: { id: true } }))) throw notFound("Staff member", d.staffId);
    if (d.issuedOn && d.expiresOn && d.issuedOn > d.expiresOn) throw new DomainError("CREDENTIAL_DATES_INVALID", "The expiry date is before the issue date", 422);
    const r = await this.prisma.staffCredential.create({ data: { orgId: u.orgId, staffId: d.staffId, kind: d.kind, issuer: d.issuer.trim(), number: d.number.trim(), issuedOn: d.issuedOn ? new Date(`${d.issuedOn}T00:00:00Z`) : null, expiresOn: d.expiresOn ? new Date(`${d.expiresOn}T00:00:00Z`) : null, scope: d.scope, note: d.note, createdBy: u.userId } });
    await this.audit(u, "credential.recorded", r.id, { kind: d.kind, staffId: d.staffId });
    return r;
  }

  /** Verification by a person other than the holder, against the issuer (engine verify refuses self-verification and expired documents). */
  async verify(u: AuthUser, id: string) {
    const r = await this.row(u, id);
    let v: credentialExpiry.Credential;
    try { v = credentialExpiry.verify(cred(r), { verifierRef: u.userId, at: new Date().toISOString(), on: day(marketToday())! }); } catch (e) { throw new DomainError("CREDENTIAL_VERIFY_REFUSED", (e as Error).message, 409); }
    const n = await this.prisma.staffCredential.updateMany({ where: { id, status: r.status }, data: { status: v.status, verifiedBy: u.userId, verifiedAt: new Date() } });
    if (!n.count) throw conflict("CREDENTIAL_CHANGED", "The credential changed meanwhile; reload");
    await this.audit(u, "credential.verified", id, { staffId: r.staffId });
    return this.prisma.staffCredential.findUniqueOrThrow({ where: { id } });
  }

  async setStatus(u: AuthUser, id: string, status: "SUSPENDED" | "REVOKED", reason: string) {
    const r = await this.row(u, id);
    await this.prisma.staffCredential.update({ where: { id }, data: { status, note: reason } });
    await this.audit(u, `credential.${status.toLowerCase()}`, id, { staffId: r.staffId, reason });
    return { ok: true };
  }

  async enforcement(orgId: string): Promise<Enforcement> { return (await this.modes.settings(orgId)).credentialEnforcement === "ENFORCE" ? "ENFORCE" : "WARN"; }

  /**
   * Safety control for a pharmacist's own clinical acts (called by dispensing): sign-off, safety override, substitution decision and counselling. It reads
   * only THIS pharmacist's credentials, so a lapsed licence restricts that pharmacist alone (OB-26); other pharmacists and non-clinical work are unaffected.
   * ENFORCE: refused without a valid credential. WARN (default until the organisation has recorded its licences): allowed, audited and one CRITICAL alert
   * per pharmacist and day.
   */
  async assertPharmacistRight(u: AuthUser, act: PharmacistAct = "SIGN_OFF"): Promise<{ allowed: boolean; mode: Enforcement; reasons: string[] }> {
    const rows = await this.prisma.staffCredential.findMany({ where: { orgId: u.orgId, staffId: u.userId } });
    const on = day(marketToday())!;
    const d = credentialExpiry.decideRight(SIGNOFF_RULE, rows.map(cred), { orgRef: u.orgId, staffRef: u.userId, on });
    const mode = await this.enforcement(u.orgId);
    if (d.allowed) return { allowed: true, mode, reasons: [] };
    if (mode === "ENFORCE") throw new DomainError("CREDENTIAL_NOT_VALID", `Your pharmacist licence is not recorded, verified and in date; ${ACT_TEXT[act]} is refused`, 403, { reasons: d.reasons, act });
    await this.prisma.alert.createMany({ data: [{ orgId: u.orgId, kind: "CREDENTIAL_MISSING", severity: "CRITICAL", title: `Sign-off without a verified licence: ${u.displayName}`, body: d.reasons.join("; ").slice(0, 300), link: "/credentials", refType: "StaffUser", refId: u.userId, dedupeKey: `cred-missing:${u.userId}:${on}` }], skipDuplicates: true });
    return { allowed: false, mode, reasons: d.reasons };
  }

  /** Kept for callers of the S12 name. */
  assertSignoffRight(u: AuthUser) { return this.assertPharmacistRight(u, "SIGN_OFF"); }

  /** Daily: expiry alerts from the engine (each threshold once per credential and expiry date). Returns how many were raised. */
  async scanExpiry(orgId: string) {
    const rows = await this.prisma.staffCredential.findMany({ where: { orgId, status: { in: ["VERIFIED", "UNVERIFIED"] }, expiresOn: { not: null } } });
    const alerts = credentialExpiry.expiryAlerts(rows.map(cred), orgId, day(marketToday())!);
    if (!alerts.length) return 0;
    const staff = new Map((await this.prisma.staffUser.findMany({ where: { id: { in: alerts.map((a) => a.staffRef) } }, select: { id: true, displayName: true } })).map((s) => [s.id, s.displayName]));
    const r = await this.prisma.alert.createMany({ data: alerts.map((a) => ({ orgId, kind: "CREDENTIAL_EXPIRY", severity: a.level === "NOTICE" ? "INFO" : a.level === "WARNING" ? "WARN" : "CRITICAL", title: `${staff.get(a.staffRef) ?? "Staff"}: ${a.kind.replace(/_/g, " ").toLowerCase()} ${a.daysLeft < 0 ? "expired" : `expires in ${a.daysLeft} days`}`, body: `Expiry date ${a.expiresOn}`, link: "/credentials", refType: "StaffCredential", refId: a.credentialId, dedupeKey: a.dedupeKey })), skipDuplicates: true });
    return r.count;
  }

  private async row(u: AuthUser, id: string) { const r = await this.prisma.staffCredential.findFirst({ where: { id, orgId: u.orgId } }); if (!r) throw notFound("Credential", id); return r; }
  private async audit(u: AuthUser, action: string, id: string, meta: Record<string, unknown>) { await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action, entityType: "StaffCredential", entityId: id, meta: meta as never } }); }
}
