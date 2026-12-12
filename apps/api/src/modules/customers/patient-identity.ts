import { Inject, Injectable, Optional } from "@nestjs/common";
import { createHmac } from "node:crypto";
import {
  DEFAULT_ONBOARDING_POLICIES, assessCompleteness, decodeEgyptianNationalId, getCountryAdapter, hasArabicLetters, hasSufficientInfo, maskName, maskPhone,
  matchRecords, normalizeArabicName, normalizePhone, tokenizeName, transliterationKeys, rankCandidates,
  isAnonymousRetailEligible, resolveRegistrationPolicy, deriveEligibleRegistrationModes,
  type MatchOutcome, type MatchReason, type PatientRecord, type RequirementField,
} from "@kiorly/patient-identity";
import type { Prisma, PatientRef } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { OutboxService } from "../../outbox/outbox.service";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import type { AuthUser } from "../../auth/auth-user";
import { badRequest, DomainError } from "../../common/errors";

/**
 * Patient identity (ADR: @kiorly/patient-identity 0.1.0). PatientRef is the per-tenant registry; this file is the only place that decides
 * whether an inbound person may be attached to an EXISTING PatientRef.
 *
 * Reuse rule (never weaker):
 *   1. externalId equality                                                    -> reuse
 *   2. nationalIdHash equality and no date-of-birth / sex conflict           -> reuse
 *   3. same phone AND the same full name (engine normalisation) AND no date-of-birth / sex / national-id conflict -> reuse
 *   otherwise a NEW PatientRef is created; if the phone matched someone else the audit row SHARED_PHONE_NEW_RECORD is written.
 * A phone-only or name-only coincidence never attaches (households share phones, twins share everything else).
 */

export const nidHash = (orgId: string, nid: string) => createHmac("sha256", process.env.NATIONAL_ID_PEPPER ?? "dev-only-pepper").update(`${orgId}:${nid}`).digest("hex");

/** Egyptian National ID: format and structure only (NOT government verification). Returns the canonical 14 digits or throws 400 NATIONAL_ID_INVALID. */
export function validateNationalIdOrThrow(raw: string): { nid: string; birthDate: string | null; sex: "M" | "F" | null } {
  const adapter = getCountryAdapter("EG")!;
  const v = adapter.validateDocument("NATIONAL_ID", raw, { now: new Date() });
  if (!v.valid || !v.normalized) throw badRequest("NATIONAL_ID_INVALID", "National ID is not a valid Egyptian National ID", { reasons: v.errors });
  const d = decodeEgyptianNationalId(v.normalized, { now: new Date() });
  return { nid: v.normalized, birthDate: d.birthDate, sex: d.sex === "male" ? "M" : d.sex === "female" ? "F" : null };
}

export interface IdentityQuery {
  externalId?: string | null; passportRef?: string | null; nameAr?: string | null; nameEn?: string | null; nationalId?: string | null; phone?: string | null; name?: string | null; dateOfBirth?: string | null; birthYear?: number | null; gender?: string | null; customerNo?: string | null;
}

/** External id system of the per-provider Kiorly Passport pseudonym (stored in PatientRef.kiorexPassportRef). */
export const PASSPORT_SYSTEM = "kiorex-passport";
const SENTINEL_NID = "99999999999999"; // century digit 9 can never equal a validated Egyptian National ID: forces a "disagree" for a stored hash that differs

const sexOf = (g?: string | null): PatientRecord["sex"] => (g === "M" ? "male" : g === "F" ? "female" : undefined);
const isoDay = (d?: Date | null) => (d ? d.toISOString().slice(0, 10) : undefined);

/** Phone forms a stored `phone` may have (normPhone keeps what the user typed minus spaces). */
export function phoneVariants(raw?: string | null): string[] {
  if (!raw) return [];
  const r = normalizePhone(raw, "EG");
  if (!r.valid || !r.e164) return [];
  const national = r.e164.slice(3); // 1XXXXXXXXX
  return [r.e164, r.e164.slice(1), `0${national}`, `+20${national}`, `0020${national}`];
}

export function queryRecord(q: IdentityQuery, nid?: { nid: string }): PatientRecord {
  const name = q.name?.trim();
  const phone = q.phone ? normalizePhone(q.phone, "EG") : null;
  return {
    id: "query",
    ...(name ? (hasArabicLetters(name) ? { nameAr: name } : { nameEn: name }) : {}),
    ...(q.nameAr?.trim() ? { nameAr: q.nameAr.trim() } : {}), ...(q.nameEn?.trim() ? { nameEn: q.nameEn.trim() } : {}),
    ...(phone?.valid && phone.e164 ? { mobileE164: phone.e164 } : {}),
    ...(q.dateOfBirth ? { dob: q.dateOfBirth.slice(0, 10) } : q.birthYear ? { dob: String(q.birthYear) } : {}),
    ...(sexOf(q.gender) ? { sex: sexOf(q.gender) } : {}),
    ...(nid ? { nationalId: nid.nid, nationalIdCountry: "EG" } : {}),
    ...(q.externalId || q.passportRef ? { externalIds: [...(q.externalId ? [{ system: "kiorex", value: q.externalId }] : []), ...(q.passportRef ? [{ system: PASSPORT_SYSTEM, value: q.passportRef }] : [])] } : {}),
    ...(q.customerNo ? { mrn: q.customerNo.trim().toUpperCase() } : {}),
  };
}

export function candidateRecord(p: PatientRef, probe?: { nid: string; hash: string }): PatientRecord {
  const phone = p.phone ? normalizePhone(p.phone, "EG") : null;
  return {
    id: p.id,
    ...(p.displayName ? (hasArabicLetters(p.displayName) ? { nameAr: p.displayName } : { nameEn: p.displayName }) : {}),
    ...(phone?.valid && phone.e164 ? { mobileE164: phone.e164 } : {}),
    ...(p.dateOfBirth ? { dob: isoDay(p.dateOfBirth) } : p.birthYear ? { dob: String(p.birthYear) } : {}),
    ...(sexOf(p.gender) ? { sex: sexOf(p.gender) } : {}),
    // the registry keeps only a hash: when it equals the hash of the query's number the numbers are equal; otherwise they differ
    ...(p.nationalIdHash ? { nationalId: probe && probe.hash === p.nationalIdHash ? probe.nid : SENTINEL_NID, nationalIdCountry: "EG" } : {}),
    ...(p.externalId || p.kiorexPassportRef ? { externalIds: [...(p.externalId ? [{ system: "kiorex", value: p.externalId }] : []), ...(p.kiorexPassportRef ? [{ system: PASSPORT_SYSTEM, value: p.kiorexPassportRef }] : [])] } : {}),
    mrn: p.customerNo ?? undefined,
  };
}

/** True when stored and incoming demographics contradict each other (date of birth, birth year or sex). Missing data never conflicts. */
export function demographicsConflict(p: PatientRef, q: IdentityQuery, nidDecoded?: { birthDate: string | null; sex: "M" | "F" | null }): boolean {
  const qDob = q.dateOfBirth?.slice(0, 10) ?? nidDecoded?.birthDate ?? undefined;
  const qSex = q.gender ?? nidDecoded?.sex ?? undefined;
  if (qDob && p.dateOfBirth && isoDay(p.dateOfBirth) !== qDob) return true;
  const qYear = qDob ? Number(qDob.slice(0, 4)) : q.birthYear ?? undefined;
  if (qYear && p.birthYear && p.birthYear !== qYear) return true;
  if (qSex && p.gender && p.gender !== qSex) return true;
  return false;
}

/**
 * "Agreeing full name" for reuse is stricter than the ranking score: at least two name tokens, same script, and every token equal after the engine's
 * normalisation (Arabic letter folding / Latin phonetic keys). A near miss (Omar vs Amr, twins and siblings) is NOT the same name.
 */
export function sameFullName(a?: string | null, b?: string | null): boolean {
  if (!a?.trim() || !b?.trim()) return false;
  const ar = hasArabicLetters(a), br = hasArabicLetters(b);
  if (ar !== br) return false;
  const ta = ar ? tokenizeName(normalizeArabicName(a, { stripPrefixes: true })) : transliterationKeys(a);
  const tb = br ? tokenizeName(normalizeArabicName(b, { stripPrefixes: true })) : transliterationKeys(b);
  return ta.length >= 2 && ta.length === tb.length && ta.every((x, i) => x === tb[i]);
}

export interface ResolveResult { patient: PatientRef | null; reusedBy?: "EXTERNAL_ID" | "NATIONAL_ID" | "PHONE_AND_NAME"; sharedPhoneWith: string[] }

type Db = Prisma.TransactionClient | PrismaService;

export interface IdentityMatchResponse {
  outcome: MatchOutcome;
  candidates: Array<{ id: string; customerNo: string | null; outcome: MatchOutcome; score: number; reasons: MatchReason[]; birthYear: number | null; masked: { name: string | null; phone: string | null; nationalId: string | null } }>;
  completeness: { level: string; blocking: boolean; provisional: boolean; missingRequired: RequirementField[] };
  registration?: {
    workflow: string;
    anonymousRetailEligible: boolean;
    allowedModes: string[];
    policyVersion: string;
  };
}

@Injectable()
export class PatientIdentityService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Optional() @Inject(OutboxService) private readonly outbox?: OutboxService, @Optional() @Inject(FeatureFlagsService) private readonly flags?: FeatureFlagsService) {}

  /** G-P1-07: identity events leave only with `pharmacy.identity_events` ON (launch-locked, OFF). Same transaction as the decision; opaque ids and closed codes only. */
  private async identityEventsOn(db: Db, orgId: string): Promise<boolean> {
    if (!this.outbox || !this.flags) return false;
    const t = await db.tenant.findUnique({ where: { id: orgId }, select: { marketCode: true } });
    return this.flags.evaluate("pharmacy.identity_events", { orgId, market: t?.marketCode ?? undefined }).enabled;
  }

  /** A pharmacist merged `mergedId` into `survivorId` (the merge itself is the human review: permission customer.merge, audited). Unmerge does not exist: the source is kept, deactivated. */
  async emitMerged(db: Db, orgId: string, survivorId: string, mergedId: string, correlationId: string) {
    if (!(await this.identityEventsOn(db, orgId))) return;
    await this.outbox!.enqueue({ orgId, type: "PatientIdentityMerged", aggregateType: "PatientIdentity", aggregateId: survivorId, dedupeKey: `identity.merged:${mergedId}`,
      data: { survivorPatientId: survivorId, mergedPatientId: mergedId, mergeId: `${survivorId}:${mergedId}`, eventVersion: 1, tenantId: orgId, correlationId } }, db as never);
  }

  /** Decides whether an inbound person may reuse an existing PatientRef (see the rule at the top of this file). Org scoped. */
  async resolveExisting(db: Db, orgId: string, q: IdentityQuery): Promise<ResolveResult> {
    const live = { orgId, active: true, mergedIntoId: null } as const;
    if (q.externalId) {
      const byExt = await db.patientRef.findFirst({ where: { orgId, externalId: q.externalId }, orderBy: { createdAt: "asc" } });
      if (byExt) return { patient: byExt, reusedBy: "EXTERNAL_ID", sharedPhoneWith: [] };
    }
    const nidInfo = q.nationalId ? validateNationalIdOrThrow(q.nationalId) : null;
    if (nidInfo) {
      const rows = await db.patientRef.findMany({ where: { ...live, nationalIdHash: nidHash(orgId, nidInfo.nid) }, orderBy: { createdAt: "asc" }, take: 5 });
      const ok = rows.find((r) => !demographicsConflict(r, q, nidInfo));
      if (ok) return { patient: ok, reusedBy: "NATIONAL_ID", sharedPhoneWith: [] };
    }
    const variants = phoneVariants(q.phone);
    if (!variants.length) return { patient: null, sharedPhoneWith: [] };
    const samePhone = await db.patientRef.findMany({ where: { ...live, phone: { in: variants } }, orderBy: { createdAt: "asc" }, take: 50 });
    const probe = nidInfo ? { nid: nidInfo.nid, hash: nidHash(orgId, nidInfo.nid) } : undefined;
    const qr = queryRecord(q, nidInfo ?? undefined);
    for (const c of samePhone) {
      if (!hasSufficientInfo(qr)) break;
      const m = matchRecords(qr, candidateRecord(c, probe));
      const r = (a: string) => m.reasons.find((x) => x.attribute === a)?.result;
      const noConflict = r("dob") !== "disagree" && r("sex") !== "disagree" && r("nationalId") !== "disagree" && !demographicsConflict(c, q, nidInfo ?? undefined);
      if (r("mobile") === "agree" && sameFullName(q.name, c.displayName) && noConflict) return { patient: c, reusedBy: "PHONE_AND_NAME", sharedPhoneWith: [] };
    }
    return { patient: null, sharedPhoneWith: samePhone.map((c) => c.id) };
  }

  /** Writes the SHARED_PHONE_NEW_RECORD audit row (ids only, no phone or name). */
  async auditSharedPhone(db: Db, orgId: string, actorId: string | null, newId: string, sharedWith: string[], via: string) {
    if (!sharedWith.length) return;
    await db.auditLog.create({ data: { orgId, actorId, action: "SHARED_PHONE_NEW_RECORD", entityType: "Customer", entityId: newId, meta: { via, sharedWithCount: sharedWith.length, sharedWith: sharedWith.slice(0, 10) } } });
    // G-P1-07: the possible duplicate is a conflict for review (merge screen), never an automatic merge
    if (await this.identityEventsOn(db, orgId)) for (const other of sharedWith.slice(0, 10))
      await this.outbox!.enqueue({ orgId, type: "PatientIdentityConflictDetected", aggregateType: "PatientIdentity", aggregateId: newId, dedupeKey: `identity.conflict:${newId}:${other}`,
        data: { patientId: newId, otherPatientId: other, conflictCodes: ["SHARED_PHONE_NEW_RECORD"], eventVersion: 1, tenantId: orgId, correlationId: `${via}:${newId}` } }, db as never);
  }

  /** Indexed, org-scoped candidate retrieval (phone, national-id hash, customer number / external id, name prefix), at most 50 rows. */
  async retrieve(orgId: string, q: IdentityQuery, nid: { nid: string } | null): Promise<PatientRef[]> {
    const or: Prisma.PatientRefWhereInput[] = [];
    if (nid) or.push({ nationalIdHash: nidHash(orgId, nid.nid) });
    const variants = phoneVariants(q.phone);
    if (variants.length) or.push({ phone: { in: variants } });
    if (q.customerNo) or.push({ customerNo: q.customerNo.trim().toUpperCase() });
    if (q.externalId) or.push({ externalId: q.externalId });
    if (q.passportRef) or.push({ kiorexPassportRef: q.passportRef });
    for (const n of new Set([q.name, q.nameAr, q.nameEn])) { const first = n?.trim().split(/\s+/)[0]; if (first && first.length >= 2) or.push({ displayName: { startsWith: first, mode: "insensitive" } }); }
    if (!or.length) return [];
    return this.prisma.patientRef.findMany({ where: { orgId, active: true, mergedIntoId: null, OR: or }, orderBy: { createdAt: "asc" }, take: 50 });
  }

  async match(u: AuthUser, q: IdentityQuery & { workflow?: string }): Promise<IdentityMatchResponse> {
    const out = await this.evaluate(u.orgId, q);
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "customer.identity_match", entityType: "Customer", entityId: "match", meta: { outcome: out.outcome, candidates: out.candidates.length } } });
    return out;
  }

  /** Ranked, masked candidates for a query (no audit row: the caller writes its own). Org scoped. */
  async evaluate(orgId: string, q: IdentityQuery & { workflow?: string }): Promise<IdentityMatchResponse> {
    const nid = q.nationalId ? validateNationalIdOrThrow(q.nationalId) : null;
    const rec = queryRecord(q, nid ?? undefined);
    const sufficient = hasSufficientInfo(rec);
    const rows = sufficient ? await this.retrieve(orgId, q, nid) : [];
    const probe = nid ? { nid: nid.nid, hash: nidHash(orgId, nid.nid) } : undefined;
    const ranked = rankCandidates(rec, rows.map((r) => candidateRecord(r, probe)), undefined, { now: new Date() }).filter((r) => r.outcome !== "NO_MATCH");
    const byId = new Map(rows.map((r) => [r.id, r]));
    const candidates = ranked.slice(0, 50).map((r) => {
      const p = byId.get(r.candidateId)!;
      return {
        id: p.id, customerNo: p.customerNo, outcome: r.outcome, score: r.score, reasons: r.reasons, birthYear: p.birthYear,
        masked: { name: maskName(p.displayName), phone: maskPhone(p.phone ? normalizePhone(p.phone, "EG").e164 ?? p.phone : null), nationalId: p.nationalIdLast4 ? `${"*".repeat(10)}${p.nationalIdLast4}` : null },
      };
    });
    const outcome = !sufficient ? "INSUFFICIENT_INFO" : candidates[0]?.outcome ?? "NO_MATCH";
    const workflow = q.workflow ?? "prescription_dispense";
    const completeness = assessCompleteness(rec, DEFAULT_ONBOARDING_POLICIES.pharmacy, workflow);
    // Server-derived registration modes — Mode G only when pharmacy OTC workflow.
    const policy = resolveRegistrationPolicy({
      vertical: "pharmacy",
      workflow,
      asOf: new Date().toISOString(), // server clock, never client supplied
      slices: [
        {
          version: "pharm-1",
          effectiveFrom: "2026-01-01",
          layer: "VERTICAL",
          allowedModes: ["A_QUICK_LOCAL", "B_STANDARD", "C_HIGH_ASSURANCE", "D_TEMPORARY_UNKNOWN", "G_ANONYMOUS_RETAIL"],
          requiredFields: workflow === "prescription_dispense" ? ["legalName"] : [],
        },
      ],
    });
    const modes = deriveEligibleRegistrationModes({ vertical: "pharmacy", workflow, policy });
    return {
      outcome,
      candidates,
      completeness: {
        level: completeness.level,
        blocking: completeness.blocking,
        provisional: completeness.provisional,
        missingRequired: completeness.missingRequired,
      },
      registration: {
        workflow,
        anonymousRetailEligible: isAnonymousRetailEligible("pharmacy", workflow),
        allowedModes: modes.eligible,
        policyVersion: policy.version,
      },
    };
  }
}

/** Written by Kiorly order intake when the order carries no name. It stands for "unknown", so it never counts as a name. */
export const UNNAMED_ORDER_PATIENT = "Kiorly marketplace patient";
/** Rows already stored carry the earlier placeholder, so it stays recognised. */
const UNNAMED = [UNNAMED_ORDER_PATIENT.toLowerCase(), "kiorex patient"];
const realName = (name: string | null | undefined): string | undefined => {
  const n = name?.trim();
  return n && !UNNAMED.includes(n.toLowerCase()) ? n : undefined;
};

/**
 * Server-side registration policy for dispensing (V4.1 B3/B4). A dispensing is a clinical workflow: it is never
 * anonymous (Mode G / retail_otc), the workflow must be a known patient-requiring one, and the patient record must
 * satisfy the shared policy. This does not rely on the identity-match response.
 */
export function assertDispensingPatient(patient: { displayName?: string | null; phone?: string | null; gender?: string | null; dateOfBirth?: Date | null; birthYear?: number | null } | null | undefined, workflow: string): void {
  if (!patient) throw new DomainError("PATIENT_REQUIRED_FOR_DISPENSING", "A dispensing needs a patient record; anonymous retail is for over-the-counter sales only", 409);
  const policy = DEFAULT_ONBOARDING_POLICIES.pharmacy;
  const rule = Object.prototype.hasOwnProperty.call(policy.workflows, workflow) ? policy.workflows[workflow] : undefined;
  if (!rule || !rule.patientRequired) throw new DomainError("DISPENSING_WORKFLOW_INVALID", "This workflow cannot be used for a dispensing", 409);
  const rec: PatientRecord = { nameEn: realName(patient.displayName), ...(patient.phone ? { mobileE164: patient.phone } : {}), ...(patient.dateOfBirth ? { dob: patient.dateOfBirth.toISOString().slice(0, 10) } : {}), ...(patient.gender === "M" ? { sex: "male" as const } : patient.gender === "F" ? { sex: "female" as const } : {}) } as PatientRecord;
  const a = assessCompleteness(rec, policy, workflow);
  if (a.blocking) throw new DomainError("PATIENT_INCOMPLETE_FOR_DISPENSING", "The patient record is missing required details for this dispensing", 409, { missing: a.missingRequired });
}

/**
 * Registration policy for a person written at the counter (create, update, import): the shared pharmacy policy's name requirement.
 * A phone or national ID is never mandatory here, and nothing is filled in for the caller.
 */
export function assertRegistrationName(displayName: string): void {
  const a = assessCompleteness({ nameEn: realName(displayName) } as PatientRecord, DEFAULT_ONBOARDING_POLICIES.pharmacy, "prescription_dispense");
  if (a.blocking) throw new DomainError("PATIENT_NAME_REQUIRED", "A customer record needs the person's name", 400, { missing: a.missingRequired });
}
