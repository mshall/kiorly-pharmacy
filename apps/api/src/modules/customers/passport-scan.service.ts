import { Inject, Injectable } from "@nestjs/common";
import { kiorlyPeerBase } from "../../common/kiorly-peer";
import { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import type { AuthUser } from "../../auth/auth-user";
import { DomainError, conflict, notFound } from "../../common/errors";
import { open } from "../../common/secret-box";
import { CustomerRegistryService } from "./customer-registry.service";
import { PatientIdentityService, PASSPORT_SYSTEM, type IdentityMatchResponse } from "./patient-identity";
import {
  MockMarketplacePassportClient, PASSPORT_REQUEST_FIELDS, PassportClientError, RealMarketplacePassportClient, passportMode,
  type MarketplacePassportClient, type PassportConn, type PassportFields, type PassportResult,
} from "./kiorly-passport.client";

export const PASSPORT_REF_RE = /^kxpr_[A-Za-z0-9_-]{8,64}$/;

/** The staff-facing meaning of a Kiorly refusal. Closed codes only: nothing from the token or the person is ever echoed. */
const REFUSAL: Record<string, [number, string]> = {
  PASSPORT_TOKEN_INVALID: [400, "PASSPORT_TOKEN_INVALID"], PASSPORT_TOKEN_EXPIRED: [410, "PASSPORT_TOKEN_EXPIRED"], PASSPORT_TOKEN_REPLAYED: [409, "PASSPORT_TOKEN_REPLAYED"],
  PASSPORT_TOKEN_REVOKED: [403, "PASSPORT_TOKEN_REVOKED"], PASSPORT_WRONG_SCOPE: [403, "PASSPORT_WRONG_SCOPE"], PASSPORT_WRONG_PURPOSE: [403, "PASSPORT_WRONG_PURPOSE"],
  PASSPORT_GRANT_REQUIRED: [403, "PASSPORT_GRANT_REQUIRED"], PASSPORT_SUBJECT_UNAVAILABLE: [403, "PASSPORT_SUBJECT_UNAVAILABLE"], PASSPORT_APPROVAL_NOT_FOUND: [404, "PASSPORT_APPROVAL_NOT_FOUND"],
  FEATURE_DISABLED: [409, "PASSPORT_DISABLED"], HEALTH_PASSPORT_KEYS_NOT_CONFIGURED: [503, "PASSPORT_NOT_AVAILABLE"], PARTNER_RATE_LIMITED: [429, "PASSPORT_RATE_LIMITED"],
  PASSPORT_UNREACHABLE: [503, "PASSPORT_UNREACHABLE"], PASSPORT_NOT_CONNECTED: [503, "PASSPORT_NOT_CONNECTED"],
};
export const mapPassportError = (e: unknown): never => {
  if (e instanceof PassportClientError) { const [status, code] = REFUSAL[e.code] ?? [e.status >= 500 ? 502 : 400, "PASSPORT_REFUSED"]; throw new DomainError(code, "The Kiorly Passport request was refused", status); }
  throw e;
};

export type PassportDraft = { displayName: string; nameAr?: string; nameEn?: string; phone?: string; dateOfBirth?: string; gender?: "F" | "M"; nationalIdLast4?: string };

/** Granted fields -> a prefilled draft for the new-customer form. Only what was granted; nothing is guessed (no age -> birth date, no full national id). */
export function draftFromFields(f: PassportFields): PassportDraft | null {
  const nameAr = f.name?.ar?.trim() || undefined, nameEn = f.name?.en?.trim() || undefined;
  const displayName = nameAr ?? nameEn;
  if (!displayName) return null;
  const sex = f.sex?.toUpperCase();
  return { displayName, ...(nameAr ? { nameAr } : {}), ...(nameEn ? { nameEn } : {}), ...(f.phone ? { phone: f.phone } : {}), ...(f.dob ? { dateOfBirth: f.dob } : {}), ...(sex === "FEMALE" || sex === "F" ? { gender: "F" as const } : sex === "MALE" || sex === "M" ? { gender: "M" as const } : {}), ...(f.nationalIdLast4 ? { nationalIdLast4: f.nationalIdLast4 } : {}) };
}

export const PASSPORT_CLIENT = Symbol("PASSPORT_CLIENT");
export const passportClientFactory = (): MarketplacePassportClient => (passportMode() === "real" ? new RealMarketplacePassportClient() : new MockMarketplacePassportClient());

@Injectable()
export class PassportScanService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService, @Inject(PASSPORT_CLIENT) private readonly client: MarketplacePassportClient,
    @Inject(PatientIdentityService) private readonly identity: PatientIdentityService, @Inject(CustomerRegistryService) private readonly registry: CustomerRegistryService,
  ) {}

  private audit(u: AuthUser, action: string, entityId: string, meta: Prisma.InputJsonValue, db: Pick<Prisma.TransactionClient, "auditLog"> = this.prisma) { return db.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action, entityType: "Customer", entityId, meta } }); }

  /** This tenant's Kiorly integration client (the same credentials that sign the outbox). Mock mode needs none. */
  private async conn(orgId: string): Promise<PassportConn | null> {
    if (passportMode() === "mock") return null;
    const c = await this.prisma.integrationClient.findFirst({ where: { orgId, active: true }, orderBy: { createdAt: "asc" } });
    if (!c?.webhookSecretEnc) return null;
    const baseUrl = kiorlyPeerBase("passport", c.kiorlyBaseUrl); // W484: null in production with no host configured: PASSPORT_NOT_CONNECTED, never a loopback call
    if (!baseUrl) return null;
    return { baseUrl, clientKey: c.key, clientSecret: open(c.webhookSecretEnc) };
  }

  private async providerName(orgId: string): Promise<string | undefined> {
    const t = await this.prisma.tenant.findUnique({ where: { id: orgId }, select: { name: true } }).catch(() => null);
    return t?.name?.slice(0, 80);
  }

  /** Candidates (ranked, masked, with reasons) for the granted fields. A customer already linked to this ref comes first as VERIFIED_EXISTING. */
  async matchFields(orgId: string, ref: string, f: PassportFields): Promise<{ match: IdentityMatchResponse; linkedCustomerId: string | null }> {
    const draft = draftFromFields(f);
    const match = await this.identity.evaluate(orgId, {
      passportRef: ref, nameAr: f.name?.ar ?? null, nameEn: f.name?.en ?? null, phone: f.phone ?? null, dateOfBirth: f.dob ?? null,
      gender: f.sex?.toUpperCase().startsWith("F") ? "F" : f.sex?.toUpperCase().startsWith("M") ? "M" : null, workflow: "prescription_dispense",
    });
    void draft;
    const linked = await this.prisma.patientRef.findFirst({ where: { orgId, kiorlyPassportRef: ref, active: true, mergedIntoId: null }, select: { id: true } });
    return { match, linkedCustomerId: linked?.id ?? null };
  }

  private async present(u: AuthUser, r: PassportResult) {
    if (r.kind === "PENDING") return { status: "PENDING_PATIENT_APPROVAL" as const, approvalId: r.approvalId, pollAfterSeconds: r.pollAfterSeconds, expiresAt: r.expiresAt ?? null };
    if (r.kind !== "GRANTED") { await this.audit(u, "passport.scan_outcome", "scan", { outcome: r.kind }); return { status: r.kind }; }
    const { match, linkedCustomerId } = await this.matchFields(u.orgId, r.kiorlyPatientRef, r.fields);
    await this.audit(u, "passport.scan_outcome", "scan", { outcome: "GRANTED", fields: r.grantedFields, candidates: match.candidates.length, linked: !!linkedCustomerId });
    return {
      status: "GRANTED" as const, kiorlyPatientRef: r.kiorlyPatientRef, subjectKind: r.subjectKind, contactIsGuardian: r.contactIsGuardian,
      grantedFields: r.grantedFields, notGrantedFields: r.notGrantedFields, fields: r.fields, draft: draftFromFields(r.fields), linkedCustomerId, match,
    };
  }

  async redeem(u: AuthUser, token: string, requestedFields?: string[]) {
    const fields = (requestedFields?.length ? requestedFields : [...PASSPORT_REQUEST_FIELDS]).filter((f) => (PASSPORT_REQUEST_FIELDS as readonly string[]).includes(f));
    let r: PassportResult;
    try { r = await this.client.redeem(u.orgId, await this.conn(u.orgId), { token, requestedFields: fields, providerName: await this.providerName(u.orgId) }); }
    catch (e) { await this.audit(u, "passport.scan_refused", "scan", { code: e instanceof PassportClientError ? e.code : "ERROR" }); return mapPassportError(e); }
    return this.present(u, r);
  }

  async approval(u: AuthUser, id: string) {
    let r: PassportResult;
    try { r = await this.client.approval(u.orgId, await this.conn(u.orgId), id); }
    catch (e) { return mapPassportError(e); }
    return this.present(u, r);
  }

  /** Staff decision after reviewing the candidates: LINK a customer or CREATE a new one. Never automatic, never a merge. */
  async confirm(u: AuthUser, d: { action: "LINK" | "CREATE"; kiorlyPatientRef: string; customerId?: string; draft?: Parameters<CustomerRegistryService["create"]>[1]; force?: boolean }) {
    if (!PASSPORT_REF_RE.test(d.kiorlyPatientRef)) throw new DomainError("PASSPORT_REF_INVALID", "kiorlyPatientRef is not valid", 400);
    const taken = await this.prisma.patientRef.findFirst({ where: { orgId: u.orgId, kiorlyPassportRef: d.kiorlyPatientRef }, select: { id: true } });
    if (d.action === "LINK") {
      if (!d.customerId) throw new DomainError("CUSTOMER_REQUIRED", "customerId is required to link", 400);
      const c = await this.prisma.patientRef.findFirst({ where: { id: d.customerId, orgId: u.orgId, active: true, mergedIntoId: null } });
      if (!c) throw notFound("Customer", d.customerId);
      if (taken && taken.id !== c.id) throw conflict("PASSPORT_REF_ALREADY_LINKED", "This Kiorly marketplace patient is already linked to another customer", { customerId: taken.id });
      if (c.kiorlyPassportRef && c.kiorlyPassportRef !== d.kiorlyPatientRef) throw conflict("CUSTOMER_LINKED_TO_OTHER_PASSPORT", "This customer is already linked to a different Kiorly marketplace patient");
      if (!c.kiorlyPassportRef) { await this.prisma.$transaction(async (tx) => { await tx.patientRef.update({ where: { id: c.id }, data: { kiorlyPassportRef: d.kiorlyPatientRef } }); await this.audit(u, "customer.passport_link", c.id, { via: "passport" }, tx); }); }
      return { action: "LINK", customerId: c.id, customerNo: c.customerNo, alreadyLinked: !!c.kiorlyPassportRef };
    }
    if (taken) throw conflict("PASSPORT_REF_ALREADY_LINKED", "This Kiorly marketplace patient is already a customer here: open the existing record", { customerId: taken.id });
    if (!d.draft?.displayName) throw new DomainError("DRAFT_REQUIRED", "A name is required to create a customer", 400);
    const created = await this.registry.create(u, { ...d.draft, consentDataProcessing: true }, { force: d.force, passportRef: d.kiorlyPatientRef });
    await this.audit(u, "customer.passport_create", created.id, { via: "passport" });
    return { action: "CREATE", customerId: created.id, customerNo: created.customerNo };
  }
}
export { PASSPORT_SYSTEM };
