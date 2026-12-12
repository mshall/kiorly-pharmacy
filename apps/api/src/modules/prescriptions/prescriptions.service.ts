import { UploadScanService, dataUrlBytes } from "../../providers/host/upload-scan.service";
import { PatientIdentityService } from "../customers/patient-identity";
import { Inject, Injectable, Optional } from "@nestjs/common";
import { PushService } from "../mobile/push.service";
import { createHash } from "node:crypto";
import { Prisma, type RxStatus } from "../../generated/prisma/client";
import { validateEvent } from "@kiorex/contracts";
import { assessControlled } from "@kiorex/erx-core";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, notFound } from "../../common/errors";
import type { AuthUser } from "../../auth/auth-user";
import { ConsentVerifier } from "../../platform/adapters/consent.adapter";
import { StorageAdapter } from "../../platform/adapters/storage.adapter";
import { ConsentService } from "../../platform/adapters/consent.service";
import { roleHas } from "../../auth/permissions";
import { groupKey } from "../catalogue/normalize";
import { PriceService } from "../catalogue/price.service";
import { PrescribersService } from "./prescribers.service";
import { nextCustomerNo, normPhone } from "../customers/customer-registry.service";

import { decideLifecycle, lifecycleBlock, type LifecycleKind } from "./erx-lifecycle.core";
import { ErxSignatureService } from "./erx-signature.service";
import { DEFAULT_RX_VALIDITY_DAYS, directionsOf, mapPrescriber, wp5LineFacts, mapQuantity, mapValidity, rxValidityDaysFor, type ErxPrescriberIn } from "./erx-intake.core";
import { assertRegistrationName } from "../customers/patient-identity.contract";
/** NEEDS_HUMAN default: an Rx is valid for 30 days from issue only when the prescription states no validity (kept exported for the callers that import it from here). */
export { DEFAULT_RX_VALIDITY_DAYS };

export interface PaperRxInput {
  branchId: string;
  /** Existing customer (preferred) or details for a new / matched-by-phone one. */
  patientId?: string;
  patient?: { displayName: string; phone?: string; allergies?: string[]; birthYear?: number; externalId?: string };
  /** Prescriber directory entry, or name + licence (added to the directory automatically). */
  prescriberId?: string;
  prescriberName?: string;
  prescriberLicenceNo?: string;
  issuedAt?: string;
  validDays?: number;
  scanDataUrl?: string;
  scanFileName?: string;
  source?: "PAPER_SCAN" | "MANUAL_ENTRY";
  refillsAllowed?: number;
  refillIntervalDays?: number;
  priority?: "NORMAL" | "URGENT";
  lines: Array<{ drugId?: string; activeIngredient?: string; drugName?: string; strength?: string; dosageForm?: string; quantity: number; directions?: string }>;
}

export interface ValidationIssue { code: string; severity: "ERROR" | "WARN"; message: string; lineId?: string }

@Injectable()
export class PrescriptionsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ConsentVerifier) private readonly consent: ConsentVerifier,
    @Inject(StorageAdapter) private readonly storage: StorageAdapter,
    @Inject(ConsentService) private readonly consents: ConsentService,
    @Inject(PrescribersService) private readonly prescribers: PrescribersService,
    @Inject(PriceService) private readonly prices: PriceService,
    @Inject(PatientIdentityService) private readonly identity: PatientIdentityService,
    @Optional() @Inject(PushService) private readonly push?: PushService,
    @Optional() @Inject(ErxSignatureService) private readonly signatures?: ErxSignatureService,
    @Optional() @Inject(UploadScanService) private readonly scanner?: UploadScanService,
  ) {}

  /** Kiorly: mock push to pharmacists/managers (fire-and-forget; never affects intake). */
  private notifyRxWaiting(orgId: string, rxId: string, branchId?: string | null) {
    void this.push?.sendTemplate(orgId, "rx.awaiting", {}, { roles: ["PHARMACIST", "OWNER", "BRANCH_MANAGER"], branchId }, { rxId });
  }

  /** Reuses an existing customer only on externalId, national-id equality or phone AND the same full name (never phone or name alone); else a new record. */
  private async upsertPatient(tx: Prisma.TransactionClient, orgId: string, p: NonNullable<PaperRxInput["patient"]>) {
    const phone = normPhone(p.phone);
    const r = await this.identity.resolveExisting(tx, orgId, { externalId: p.externalId, phone: p.phone, name: p.displayName, birthYear: p.birthYear });
    const existing = r.patient;
    if (existing) {
      const allergies = [...new Set([...existing.allergies, ...(p.allergies ?? []).map((a) => a.toLowerCase().trim())])];
      return tx.patientRef.update({ where: { id: existing.id }, data: { allergies } });
    }
    assertRegistrationName(p.displayName);
    const created = await tx.patientRef.create({ data: { orgId, customerNo: await nextCustomerNo(tx, orgId), externalId: p.externalId, displayName: p.displayName, phone, allergies: (p.allergies ?? []).map((a) => a.toLowerCase().trim()), birthYear: p.birthYear } });
    await this.identity.auditSharedPhone(tx, orgId, null, created.id, r.sharedPhoneWith, "rx_intake");
    return created;
  }

  private async resolveDrug(tx: Prisma.TransactionClient, orgId: string, l: { activeIngredient?: string; strength?: string; dosageForm?: string; drugId?: string }) {
    if (l.drugId) {
      const d = await tx.drug.findFirst({ where: { id: l.drugId, OR: [{ orgId: null }, { orgId }] } });
      if (!d) throw notFound("Drug", l.drugId);
      return d;
    }
    return null;
  }

  /**
   * KPRX01 paper / manual Rx capture (standalone-first: no Kiorly needed). The pharmacist or assistant keys the Rx lines; an optional scan image is stored
   * via the storage adapter. Customers are matched by phone, prescribers by licence (directory grows automatically). Always lands in the verification queue.
   */
  async intakePaper(user: AuthUser, input: PaperRxInput) {
    if (!input.lines.length) throw new DomainError("NO_LINES", "A prescription needs at least one line", 400);
    if (!input.patientId && !input.patient) throw new DomainError("PATIENT_REQUIRED", "Choose or enter a patient", 400);
    if (!input.prescriberId && !input.prescriberName) throw new DomainError("PRESCRIBER_REQUIRED", "Choose a prescriber or enter the prescriber name", 400);
    const issued = input.issuedAt ? new Date(input.issuedAt) : new Date();
    if (issued.getTime() > Date.now() + 86_400_000) throw new DomainError("ISSUED_IN_FUTURE", "Issue date cannot be in the future", 400);
    if ((input.refillsAllowed ?? 0) < 0 || (input.refillsAllowed ?? 0) > 12) throw new DomainError("INVALID_REFILLS", "Refills must be between 0 and 12", 400);
    // E47: when upload scanning is on for this organisation, a scan that is not CLEAN stops the intake before anything is stored (fail closed)
    if (input.scanDataUrl && this.scanner) await this.scanner.assertClean(user.orgId, "rx-scan", dataUrlBytes(input.scanDataUrl));
    return this.prisma.$transaction(async (tx) => {
      const patient = input.patientId
        ? await tx.patientRef.findFirst({ where: { id: input.patientId, orgId: user.orgId, active: true } })
        : await this.upsertPatient(tx, user.orgId, input.patient!);
      if (!patient) throw notFound("Customer", input.patientId);
      // licence missing is allowed at intake (the pharmacist verification step flags it, PRESCRIBER_MISSING); no directory entry without a licence
      const prescriber = input.prescriberId
        ? await tx.prescriber.findFirst({ where: { id: input.prescriberId, orgId: user.orgId, active: true } })
        : input.prescriberLicenceNo ? await this.prescribers.ensure(tx, user.orgId, { name: input.prescriberName!, licenceNo: input.prescriberLicenceNo }) : null;
      if (input.prescriberId && !prescriber) throw notFound("Prescriber", input.prescriberId);
      const orgSettings = (await tx.tenant.findUnique({ where: { id: user.orgId }, select: { settings: true } }))?.settings;
      const rx = await tx.prescription.create({
        data: {
          orgId: user.orgId, branchId: input.branchId, source: input.source ?? (input.scanDataUrl ? "PAPER_SCAN" : "MANUAL_ENTRY"), patientId: patient.id, prescriberId: prescriber?.id, prescriberName: prescriber?.name ?? input.prescriberName, prescriberLicenceNo: prescriber?.licenceNo,
          prescriberVerifiedBadge: prescriber?.verified ?? false, issuedAt: issued, validUntil: new Date(issued.getTime() + (input.validDays ?? rxValidityDaysFor(orgSettings)) * 86_400_000), receivedBy: user.userId,
          refillsAllowed: input.refillsAllowed ?? 0, refillIntervalDays: input.refillIntervalDays ?? ((input.refillsAllowed ?? 0) > 0 ? 30 : null), priority: input.priority ?? "NORMAL",
        },
      });
      for (const l of input.lines) {
        const d = await this.resolveDrug(tx, user.orgId, l);
        await tx.prescriptionLine.create({
          data: { prescriptionId: rx.id, drugId: d?.id, activeIngredient: l.activeIngredient ?? d?.activeIngredient, strength: l.strength ?? d?.strength, dosageForm: l.dosageForm ?? d?.dosageForm, drugName: l.drugName ?? d?.brandName, quantity: l.quantity, directions: l.directions, controlled: d ? d.controlledSchedule !== "NONE" : false },
        });
      }
      if (input.scanDataUrl) {
        const { key } = await this.storage.putDataUrl(`rx-scans/${user.orgId}/${rx.id}`, input.scanDataUrl);
        await tx.prescription.update({ where: { id: rx.id }, data: { scanStorageKey: key } });
      }
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "rx.intake", entityType: "Prescription", entityId: rx.id, meta: { source: rx.source, lines: input.lines.length, refills: rx.refillsAllowed } } });
      return rx;
    }).then((rx) => { this.notifyRxWaiting(user.orgId, rx.id, rx.branchId); return this.get(user.orgId, rx.id); });
  }

  /**
   * KPRX01 inbound e-Rx: PrescriptionIssued envelope (already HMAC-verified by the webhook controller).
   * Safety control `consent_enforcement`: no valid patient consent token => nothing is stored. Idempotent on eventId and (orgId, sourceEventId).
   */
  async intakeEvent(orgId: string, branchId: string, envelope: unknown): Promise<{ status: "created" | "duplicate"; prescriptionId: string }> {
    const v = validateEvent("PrescriptionIssued", envelope);
    if (!v.valid) throw new DomainError("EVENT_CONTRACT_VIOLATION", "PrescriptionIssued does not match @kiorex/contracts", 422, v.errors);
    const ev = v.event as { eventId: string; data: { prescriptionId: string; clinicId: string; patientRef: string; prescriberId: string; consentToken: string; issuedAt: string; validUntil?: string; validityDays?: number; prescriber?: ErxPrescriberIn; items: Array<{ activeIngredient: string; drugName?: string; strength?: string; dose?: string; quantity: number; controlled?: boolean; form?: string; route?: string; frequency?: string; durationDays?: number; quantitySource?: string }> } };

    const dup = await this.prisma.prescription.findUnique({ where: { orgId_sourceEventId: { orgId, sourceEventId: ev.eventId } } });
    if (dup) return { status: "duplicate", prescriptionId: dup.id };

    // E16 safety P0: a controlled medicine is never an electronic prescription. Not configurable and not behind ERX_TRUST_ENFORCE: refused before anything is stored.
    for (const it of ev.data.items as Array<{ activeIngredient?: string; strength?: string; controlled?: boolean }>) {
      if (assessControlled({ controlled: it.controlled === true ? true : undefined }).blocked || (await this.catalogueSaysControlled(orgId, it.activeIngredient, it.strength))) {
        throw new DomainError("CONTROLLED_NOT_PERMITTED", "Controlled medicines cannot be prescribed or dispensed electronically; nothing was stored", 422, { prescriptionId: ev.data.prescriptionId });
      }
    }

    const consent = await this.consent.verify(ev.data.consentToken, { patientRef: ev.data.patientRef, clinicId: ev.data.clinicId, orgId });
    if (!consent.valid && consent.reason === "REGISTRY_UNAVAILABLE") throw new DomainError("CONSENT_REGISTRY_UNAVAILABLE", "Consent registry unreachable: the e-Rx is not stored without verified consent; the clinic will retry", 503, { reason: consent.reason });
    if (!consent.valid) throw new DomainError("CONSENT_INVALID", `Patient consent token rejected: ${consent.reason}`, 422, { reason: consent.reason });

    // ADR-066: verify the Clinic's detached signature against the content received (off unless ERX_SIGNATURE_VERIFY is on; never fails the intake, the trust gate decides at sign-off and completion).
    const sigData = ev.data as unknown as Record<string, unknown>;
    const sigOutcome = this.signatures ? await this.signatures.evaluate(sigData) : null;
    try {
      const rx = await this.prisma.$transaction(async (tx) => {
        await tx.inboundEvent.create({ data: { eventId: ev.eventId, type: "PrescriptionIssued", orgId } });
        const patient = await this.upsertPatient(tx, orgId, { displayName: `Patient ${ev.data.patientRef.slice(-6)}`, externalId: ev.data.patientRef });
        const issuedAt = new Date(ev.data.issuedAt);
        const created = await tx.prescription.create({
          data: {
            orgId, branchId, source: "KIORLY_E_RX", patientId: patient.id, sourceEventId: ev.eventId, sourceRxRef: ev.data.prescriptionId, clinicRef: ev.data.clinicId, prescriberRef: ev.data.prescriberId,
            consentTokenHash: createHash("sha256").update(ev.data.consentToken).digest("hex"), consentVerifiedAt: new Date(), consentExpiresAt: consent.expiresAt,
            // P0-5: the prescriber identity, facility and validity are the issuer's own (contracts 1.15.0). Events without a prescriber block (older Clinics) keep the labelled placeholder.
            ...(({ prescriberMeta, ...h }) => ({ ...h, prescriberMeta: (prescriberMeta ?? undefined) as Prisma.InputJsonValue | undefined }))(mapPrescriber(ev.data.prescriber, { name: `Clinic prescriber ${ev.data.prescriberId.slice(-6)}`, licenceNo: `KIORLY:${ev.data.prescriberId}`, badge: true })),
            issuedAt, ...mapValidity(ev.data, issuedAt, rxValidityDaysFor((await tx.tenant.findUnique({ where: { id: orgId }, select: { settings: true } }))?.settings)),
            ...ErxSignatureService.columns(sigData, sigOutcome),
          },
        });
        for (const [idx, it] of ev.data.items.entries()) {
          // Fail-safe: an EMPTY ingredient means the issuer had no catalogue ingredient (free-text drug). Never guess one: the line keeps the text (drugName) and needs a pharmacist to identify the medicine.
          const unidentified = !it.activeIngredient?.trim();
          const match = unidentified ? null : await tx.drug.findFirst({ where: { OR: [{ orgId: null }, { orgId }], activeIngredient: { equals: it.activeIngredient, mode: "insensitive" }, ...(it.strength ? { strength: { equals: it.strength, mode: "insensitive" } } : {}), active: true }, orderBy: { brandName: "asc" } });
          const q = mapQuantity(it.quantity, it.quantitySource);
          await tx.prescriptionLine.create({ data: { prescriptionId: created.id, drugId: null, activeIngredient: unidentified ? null : it.activeIngredient, needsIdentification: unidentified, strength: it.strength ?? match?.strength, dosageForm: it.form ?? match?.dosageForm, drugName: it.drugName, ...q, directions: directionsOf(it), controlled: it.controlled ?? false, ...wp5LineFacts(it, idx) } });
        }
        await tx.auditLog.create({ data: { orgId, action: "rx.intake", entityType: "Prescription", entityId: created.id, meta: { source: "KIORLY_E_RX", eventId: ev.eventId, items: ev.data.items.length } } });
        // P3-1: its cancellation or replacement may have arrived first (events are at-least-once and unordered): it is born withdrawn, never validatable.
        const earlier = await tx.erxLifecycleEvent.findMany({ where: { orgId, sourceRxRef: ev.data.prescriptionId }, orderBy: { occurredAt: "asc" } });
        if (earlier.length) {
          const kind: LifecycleKind = earlier.some((e) => e.kind === "CANCELLED") ? "CANCELLED" : "SUPERSEDED";
          const e = earlier.filter((x) => x.kind === kind).at(-1)!;
          return tx.prescription.update({ where: { id: created.id }, data: { status: kind, erxState: kind, erxStateAt: e.occurredAt, erxStateEventId: e.eventId, erxReasonCode: e.reasonCode, supersededByRef: e.supersededByRef } });
        }
        return created;
      });
      await this.consents.recordErxConsent(orgId, { patientRef: ev.data.patientRef, patientId: rx.patientId ?? undefined, token: ev.data.consentToken, expiresAt: consent.expiresAt });
      this.notifyRxWaiting(orgId, rx.id, branchId);
      return { status: "created", prescriptionId: rx.id };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        const again = await this.prisma.prescription.findUnique({ where: { orgId_sourceEventId: { orgId, sourceEventId: ev.eventId } } });
        if (again) return { status: "duplicate", prescriptionId: again.id };
      }
      throw e;
    }
  }

  /**
   * eRx P3-1: PrescriptionCancelled / PrescriptionSuperseded from the issuing clinic (envelope already HMAC-verified by the webhook controller).
   * - duplicate protection: `InboundEvent` (orgId, eventId) is inserted inside the same transaction, so a replay or a race is a no-op;
   * - idempotent: the same state twice changes nothing, CANCELLED is never downgraded to SUPERSEDED (see `decideLifecycle`);
   * - row locking: every matching Rx is locked FOR UPDATE, the same lock `DispensingService.complete` takes, so a completion either lands before this
   *   (and is then flagged for review, never rewritten) or after it (and is refused);
   * - a completed dispense is never rewritten: status and quantities of an Rx with anything dispensed stay as they were, `needsReview` is raised;
   * - an event for an Rx that has not arrived yet is remembered and applied when `PrescriptionIssued` shows up.
   * No consent token is needed: the event only ever removes the right to dispense.
   */
  async applyLifecycleEvent(orgId: string, type: "PrescriptionCancelled" | "PrescriptionSuperseded", envelope: unknown): Promise<{ status: "applied" | "duplicate" | "stored"; matched: number; changed: number }> {
    const v = validateEvent(type, envelope);
    if (!v.valid) throw new DomainError("EVENT_CONTRACT_VIOLATION", `${type} does not match @kiorex/contracts`, 422, v.errors);
    const ev = v.event as { eventId: string; data: { prescriptionId: string; supersededBy?: string; reasonCode?: string; cancelledAt?: string; supersededAt?: string } };
    const kind: LifecycleKind = type === "PrescriptionCancelled" ? "CANCELLED" : "SUPERSEDED";
    const occurredAt = new Date((kind === "CANCELLED" ? ev.data.cancelledAt : ev.data.supersededAt) ?? Date.now());
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.inboundEvent.create({ data: { eventId: ev.eventId, type, orgId } });
        const ids = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Prescription" WHERE "orgId" = ${orgId} AND "sourceRxRef" = ${ev.data.prescriptionId} AND source::text = 'KIORLY_E_RX' ORDER BY id FOR UPDATE`;
        let changed = 0;
        for (const { id } of ids) {
          const rx = await tx.prescription.findUniqueOrThrow({ where: { id }, include: { lines: { select: { qtyDispensed: true } } } });
          const [done, open] = await Promise.all([
            tx.dispensing.count({ where: { orgId, prescriptionId: id, status: "DISPENSED" } }),
            tx.dispensing.count({ where: { orgId, prescriptionId: id, status: { in: ["DRAFT", "VALIDATED", "RESERVED", "SIGNED_OFF"] } } }),
          ]);
          const decision = decideLifecycle({ status: rx.status, erxState: rx.erxState, anyDispensed: done > 0 || rx.lines.some((l) => l.qtyDispensed > 0), openDispensings: open }, kind);
          if (decision.action === "NOOP") continue;
          await tx.prescription.update({
            where: { id },
            data: {
              erxState: decision.erxState, erxStateAt: occurredAt, erxStateEventId: ev.eventId, erxReasonCode: ev.data.reasonCode ?? null, supersededByRef: ev.data.supersededBy ?? rx.supersededByRef,
              ...(decision.status ? { status: decision.status } : {}),
              ...(decision.needsReview ? { needsReview: true, reviewReason: decision.reviewReason } : {}),
            },
          });
          await tx.auditLog.create({ data: { orgId, action: `rx.erx_${kind.toLowerCase()}`, entityType: "Prescription", entityId: id, meta: { eventId: ev.eventId, reasonCode: ev.data.reasonCode ?? null, statusKept: !decision.status, needsReview: !!decision.needsReview, openDispensings: open } } });
          changed++;
        }
        await tx.erxLifecycleEvent.create({ data: { orgId, eventId: ev.eventId, kind, sourceRxRef: ev.data.prescriptionId, supersededByRef: ev.data.supersededBy ?? null, reasonCode: ev.data.reasonCode ?? null, occurredAt, matched: ids.length } });
        return { status: ids.length ? ("applied" as const) : ("stored" as const), matched: ids.length, changed };
      }, { timeout: 30_000 });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { status: "duplicate", matched: 0, changed: 0 };
      throw e;
    }
  }

  /**
   * eRx needs-review queue (pharmacist screen). `open` = flagged and not yet resolved; `resolved` = flag cleared by a pharmacist (history).
   * Each row says why, what was dispensed (completed dispensings, quantities against the Rx lines) and what is still open (drafted, reserved or signed-off
   * dispensings whose reservations a pharmacist must release explicitly with the existing cancel route). No clinical content beyond what the Rx screen shows.
   */
  async needsReviewQueue(orgId: string, q: { branchId?: string; resolved?: boolean; skip: number; take: number }) {
    const where: Prisma.PrescriptionWhereInput = q.resolved
      ? { orgId, needsReview: false, reviewResolvedAt: { not: null }, ...(q.branchId ? { branchId: q.branchId } : {}) }
      : { orgId, needsReview: true, ...(q.branchId ? { branchId: q.branchId } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.prescription.findMany({
        where,
        orderBy: q.resolved ? { reviewResolvedAt: "desc" } : { erxStateAt: "desc" },
        skip: q.skip, take: q.take,
        include: {
          patient: { select: { id: true, displayName: true, customerNo: true } },
          lines: { select: { id: true, activeIngredient: true, strength: true, dosageForm: true, quantity: true, qtyDispensed: true, drug: { select: { brandName: true, brandNameAr: true } } } },
          dispensings: { where: { status: { in: ["DRAFT", "VALIDATED", "RESERVED", "SIGNED_OFF", "DISPENSED"] } }, select: { id: true, status: true, dispensedAt: true, createdAt: true, lines: { select: { quantity: true, prescriptionLineId: true } } }, orderBy: { createdAt: "asc" } },
        },
      }),
      this.prisma.prescription.count({ where }),
    ]);
    const items = rows.map((r) => {
      const dispensed = r.dispensings.filter((d) => d.status === "DISPENSED");
      const open = r.dispensings.filter((d) => d.status !== "DISPENSED");
      return {
        id: r.id, branchId: r.branchId, status: r.status, source: r.source, patient: r.patient,
        erxState: r.erxState, erxStateAt: r.erxStateAt, erxReasonCode: r.erxReasonCode, supersededByRef: r.supersededByRef,
        needsReview: r.needsReview, reviewReason: r.reviewReason,
        reviewNote: r.reviewNote, reviewResolvedAt: r.reviewResolvedAt, reviewResolvedBy: r.reviewResolvedBy,
        lines: r.lines,
        dispensed: dispensed.map((d) => ({ id: d.id, dispensedAt: d.dispensedAt, quantity: d.lines.reduce((n, l) => n + l.quantity, 0) })),
        openDispensings: open.map((d) => ({ id: d.id, status: d.status, quantity: d.lines.reduce((n, l) => n + l.quantity, 0) })),
      };
    });
    return { items, total };
  }

  /**
   * A pharmacist clears the needs-review flag with a note. It never touches stock and never rewrites a dispense. While an open dispensing still holds
   * a reservation the answer is 409 REVIEW_OPEN_DISPENSINGS: the pharmacist cancels each one first (the existing `dispensings/:id/cancel` route, which
   * releases the reservation and is audited). Idempotent: resolving an already resolved Rx changes nothing.
   */
  async resolveReview(user: AuthUser, id: string, note: string) {
    const text = (note ?? "").trim();
    if (text.length < 3 || text.length > 500) throw new DomainError("REVIEW_NOTE_REQUIRED", "A note of 3 to 500 characters is required to resolve a review", 400);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Prescription" WHERE id = ${id} AND "orgId" = ${user.orgId} FOR UPDATE`;
      const rx = await tx.prescription.findFirst({ where: { id, orgId: user.orgId }, select: { id: true, needsReview: true, reviewReason: true } });
      if (!rx) throw notFound("Prescription", id);
      if (!rx.needsReview) return { resolved: true, already: true, id };
      const open = await tx.dispensing.findMany({ where: { orgId: user.orgId, prescriptionId: id, status: { in: ["DRAFT", "VALIDATED", "RESERVED", "SIGNED_OFF"] } }, select: { id: true, status: true } });
      if (open.length > 0) throw new DomainError("REVIEW_OPEN_DISPENSINGS", "Cancel the open dispensings first so their reservations are released", 409, { openDispensings: open });
      await tx.prescription.update({ where: { id }, data: { needsReview: false, reviewNote: text, reviewResolvedAt: new Date(), reviewResolvedBy: user.userId } });
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "rx.review_resolved", entityType: "Prescription", entityId: id, meta: { reviewReason: rx.reviewReason, note: text } } });
      return { resolved: true, already: false, id };
    });
  }

  async list(orgId: string, q: { branchId?: string; status?: RxStatus; source?: string; prescriberId?: string; patientId?: string; q?: string; skip: number; take: number }) {
    const where: Prisma.PrescriptionWhereInput = {
      orgId, ...(q.branchId ? { branchId: q.branchId } : {}), ...(q.status ? { status: q.status } : {}), ...(q.source ? { source: q.source as never } : {}), ...(q.prescriberId ? { prescriberId: q.prescriberId } : {}), ...(q.patientId ? { patientId: q.patientId } : {}),
      ...(q.q ? { OR: [{ patient: { displayName: { contains: q.q, mode: "insensitive" } } }, { patient: { phone: { contains: q.q } } }, { prescriberName: { contains: q.q, mode: "insensitive" } }, { id: { startsWith: q.q } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.prescription.findMany({ where, include: { lines: true, patient: { select: { id: true, displayName: true, customerNo: true } } }, orderBy: { receivedAt: "desc" }, skip: q.skip, take: q.take }),
      this.prisma.prescription.count({ where }),
    ]);
    return { items, total };
  }

  /** KPRX02 verification workflow: everything awaiting a pharmacist (RECEIVED / VALIDATING), urgent and oldest first, with issue hints. */
  async verificationQueue(orgId: string, branchId?: string) {
    const rows = await this.prisma.prescription.findMany({
      where: { orgId, status: { in: ["RECEIVED", "VALIDATING"] }, ...(branchId ? { branchId } : {}) },
      include: { lines: true, patient: { select: { id: true, displayName: true, allergies: true } } }, orderBy: { receivedAt: "asc" }, take: 200,
    });
    const now = Date.now();
    const items = rows.map((r) => ({
      id: r.id, status: r.status, priority: r.priority, source: r.source, receivedAt: r.receivedAt, ageMinutes: Math.floor((now - r.receivedAt.getTime()) / 60_000), patient: r.patient, prescriberName: r.prescriberName,
      prescriberVerified: r.prescriberVerifiedBadge, lines: r.lines.length, controlled: r.lines.some((l) => l.controlled), hasAllergyOnFile: !!r.patient?.allergies.length, refillsAllowed: r.refillsAllowed, verificationNotes: r.verificationNotes,
      expiresInDays: r.validUntil ? Math.floor((r.validUntil.getTime() - now) / 86_400_000) : null,
    })).sort((a, b) => Number(b.priority === "URGENT") - Number(a.priority === "URGENT") || b.ageMinutes - a.ageMinutes);
    return { total: items.length, urgent: items.filter((i) => i.priority === "URGENT").length, items };
  }

  async annotate(user: AuthUser, id: string, d: { priority?: "NORMAL" | "URGENT"; verificationNotes?: string; prescriberLicenceNo?: string }) {
    const rx = await this.get(user.orgId, id);
    if (d.prescriberLicenceNo !== undefined && ["DISPENSED", "PARTIALLY_DISPENSED", "CANCELLED", "REJECTED"].includes(rx.status)) throw new DomainError("RX_CLOSED", `Prescription is ${rx.status}`, 409);
    const r = await this.prisma.prescription.update({ where: { id }, data: { ...(d.priority ? { priority: d.priority } : {}), ...(d.verificationNotes !== undefined ? { verificationNotes: d.verificationNotes } : {}), ...(d.prescriberLicenceNo !== undefined ? { prescriberLicenceNo: d.prescriberLicenceNo.trim() || null } : {}) } });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "rx.annotate", entityType: "Prescription", entityId: id, meta: { fields: Object.keys(d) } } });
    return r;
  }

  /** P0-5: a pharmacist confirms (or corrects) the quantity of a line whose quantity the prescriber did not state. Never below what was already dispensed. */
  async confirmLineQuantity(user: AuthUser, id: string, lineId: string, quantity: number) {
    const rx = await this.get(user.orgId, id);
    if (["DISPENSED", "CANCELLED", "SUPERSEDED", "REJECTED", "TRANSFERRED_OUT"].includes(rx.status)) throw new DomainError("RX_CLOSED", `Prescription is ${rx.status}`, 409);
    const line = rx.lines.find((l) => l.id === lineId);
    if (!line) throw notFound("Prescription line", lineId);
    if (!Number.isInteger(quantity) || quantity < 1) throw new DomainError("INVALID_QUANTITY", "Quantity must be a positive whole number", 400);
    if (line.quantitySource && line.quantitySource !== "UNSPECIFIED" && line.quantitySource !== "LEGACY") throw new DomainError("QUANTITY_FROM_PRESCRIBER", "The prescriber stated this quantity; it cannot be changed here", 409);
    if (quantity < line.qtyDispensed) throw new DomainError("BELOW_DISPENSED", `${line.qtyDispensed} already dispensed on this line`, 409);
    const out = await this.prisma.prescriptionLine.update({ where: { id: lineId }, data: { quantity, quantityConfirmedAt: new Date(), quantityConfirmedBy: user.userId } });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "rx.line_quantity_confirm", entityType: "Prescription", entityId: id, meta: { lineId, from: line.quantity, to: quantity, source: line.quantitySource } } });
    return out;
  }

  /** Partial fills: what has been dispensed and what is still owed per line. */
  async balance(orgId: string, id: string) {
    const rx = await this.get(orgId, id);
    const lines = rx.lines.map((l) => ({ lineId: l.id, drugName: l.drug?.brandName ?? l.drugName ?? l.activeIngredient, prescribed: l.quantity, dispensed: l.qtyDispensed, remaining: Math.max(l.quantity - l.qtyDispensed, 0) }));
    return { prescriptionId: id, status: rx.status, lines, owed: lines.reduce((a, l) => a + l.remaining, 0), complete: lines.every((l) => l.remaining === 0), refillsAllowed: rx.refillsAllowed, refillsUsed: rx.refillsUsed, nextRefillDueAt: rx.nextRefillDueAt };
  }

  /** Partially dispensed prescriptions with quantity still owed to the patient. */
  async partialFills(orgId: string, branchId?: string) {
    const rows = await this.prisma.prescription.findMany({ where: { orgId, status: "PARTIALLY_DISPENSED", ...(branchId ? { branchId } : {}) }, include: { lines: true, patient: { select: { id: true, displayName: true, phone: true } } }, orderBy: { receivedAt: "asc" }, take: 200 });
    return rows.map((r) => ({ id: r.id, patient: r.patient, receivedAt: r.receivedAt, validUntil: r.validUntil, owed: r.lines.reduce((a, l) => a + Math.max(l.quantity - l.qtyDispensed, 0), 0) }));
  }

  /** KPRX04: substitution candidates for a prescription line (same ingredient + strength + form), with stock, price and savings vs the prescribed product. */
  async lineSubstitutes(user: AuthUser, id: string, lineId: string, branchId: string) {
    const rx = await this.get(user.orgId, id);
    const line = rx.lines.find((l) => l.id === lineId);
    if (!line) throw notFound("Prescription line", lineId);
    const base = line.drug;
    const ingredient = (base?.activeIngredient ?? line.activeIngredient ?? "").trim();
    if (!ingredient) return [];
    const strength = base?.strength ?? line.strength;
    const form = base?.dosageForm ?? line.dosageForm;
    const drugs = await this.prisma.drug.findMany({ where: { active: true, OR: [{ orgId: null }, { orgId: user.orgId }], activeIngredient: { equals: ingredient, mode: "insensitive" }, ...(strength ? { strength: { equals: strength, mode: "insensitive" } } : {}), ...(form ? { dosageForm: { equals: form, mode: "insensitive" } } : {}) }, take: 40 });
    const stock = await this.prisma.stockLot.groupBy({ by: ["drugId"], where: { orgId: user.orgId, branchId, drugId: { in: drugs.map((d) => d.id) }, status: { in: ["AVAILABLE", "RESERVED"] }, qtyOnHand: { gt: 0 } }, _sum: { qtyOnHand: true, qtyReserved: true } });
    const sm = new Map(stock.map((x) => [x.drugId, (x._sum.qtyOnHand ?? 0) - (x._sum.qtyReserved ?? 0)]));
    const prices = await this.prices.pricesAt(user.orgId, branchId, drugs.map((d) => d.id));
    const basePrice = base ? prices.get(base.id) : undefined;
    return drugs.map((d) => {
      const price = prices.get(d.id);
      return { drugId: d.id, brandName: d.brandName, brandNameAr: d.brandNameAr, strength: d.strength, dosageForm: d.dosageForm, available: Math.max(sm.get(d.id) ?? 0, 0), price: price?.toFixed(2) ?? null, isPrescribed: d.id === base?.id, saving: price && basePrice && d.id !== base?.id ? basePrice.minus(price).toFixed(2) : null };
    }).sort((a, b) => Number(b.available > 0) - Number(a.available > 0) || Number(a.price ?? 1e9) - Number(b.price ?? 1e9));
  }

  async get(orgId: string, id: string) {
    const rx = await this.prisma.prescription.findFirst({ where: { id, orgId }, include: { lines: { include: { drug: true } }, patient: true } });
    if (!rx) throw notFound("Prescription", id);
    return rx;
  }

  /** Signed, expiring download URL for the scan / attachment of an Rx (never a public or permanent link). */
  async scanUrl(orgId: string, id: string, ttlSec?: number) {
    const rx = await this.get(orgId, id);
    if (!rx.scanStorageKey) throw notFound("Prescription scan", id);
    const u = this.storage.signedUrl(rx.scanStorageKey, ttlSec);
    return { url: u.path, expiresAt: u.expiresAt };
  }

  /** KPRX02: prescriber, patient, dose and quantity validation. Pharmacist marks VALIDATED only when there are no ERROR issues. */
  /** True when this pharmacy's (or the shared) catalogue lists an active scheduled product with this ingredient (and strength when given). Conservative by design. */
  private async catalogueSaysControlled(orgId: string, activeIngredient?: string | null, strength?: string | null): Promise<boolean> {
    if (!activeIngredient?.trim()) return false;
    const hit = await this.prisma.drug.findFirst({ where: { OR: [{ orgId: null }, { orgId }], active: true, controlledSchedule: { not: "NONE" }, activeIngredient: { equals: activeIngredient, mode: "insensitive" }, ...(strength ? { strength: { equals: strength, mode: "insensitive" } } : {}) }, select: { id: true } });
    return !!hit;
  }

  async validate(user: AuthUser, id: string) {
    const rx = await this.get(user.orgId, id);
    const withdrawn = lifecycleBlock(rx);
    if (withdrawn) throw new DomainError(withdrawn.code, withdrawn.message, 409);
    if (rx.status === "DISPENSED" || rx.status === "CANCELLED") throw new DomainError("RX_CLOSED", `Prescription is ${rx.status}`, 409);
    const issues: ValidationIssue[] = [];
    if (!rx.prescriberName || !rx.prescriberLicenceNo) issues.push({ code: "PRESCRIBER_MISSING", severity: "ERROR", message: "Prescriber name and licence number are required" });
    else if (!rx.prescriberVerifiedBadge) issues.push({ code: "PRESCRIBER_UNVERIFIED", severity: "WARN", message: "Prescriber has no Kiorly-verified badge; verify the licence manually" });
    if (!rx.patientId) issues.push({ code: "PATIENT_MISSING", severity: "ERROR", message: "Patient is required" });
    if (rx.validUntil && rx.validUntil < new Date()) issues.push({ code: "RX_EXPIRED", severity: "ERROR", message: "Prescription validity has passed" });
    if (rx.source === "KIORLY_E_RX" && (!rx.consentVerifiedAt || (rx.consentExpiresAt && rx.consentExpiresAt < new Date()))) issues.push({ code: "CONSENT_INVALID", severity: "ERROR", message: "Patient consent token missing or expired" });
    if (!rx.lines.length) issues.push({ code: "NO_LINES", severity: "ERROR", message: "No prescription lines" });
    if (rx.source === "KIORLY_E_RX") {
      for (const l of rx.lines) {
        const d = l.drugId ? await this.prisma.drug.findFirst({ where: { id: l.drugId }, select: { controlledSchedule: true } }) : null;
        if (l.controlled || (d && d.controlledSchedule !== "NONE") || (await this.catalogueSaysControlled(user.orgId, l.activeIngredient, l.strength))) {
          issues.push({ code: "CONTROLLED_NOT_PERMITTED", severity: "ERROR", message: "Controlled medicines cannot be dispensed from an electronic prescription", lineId: l.id });
        }
      }
    }
    for (const l of rx.lines) {
      if (!Number.isInteger(l.quantity) || l.quantity <= 0) issues.push({ code: "QUANTITY_INVALID", severity: "ERROR", message: "Quantity must be a positive whole number", lineId: l.id });
      if (l.quantitySource === "UNSPECIFIED" && !l.quantityConfirmedAt) issues.push({ code: "QUANTITY_UNCONFIRMED", severity: "ERROR", message: "The prescriber did not state a quantity; confirm the quantity to dispense before validating", lineId: l.id });
      else if (l.quantitySource === "LEGACY" && l.quantity === 1 && !l.quantityConfirmedAt) issues.push({ code: "QUANTITY_LEGACY_PLACEHOLDER", severity: "WARN", message: "Quantity 1 may be the old Clinic placeholder; check it against the prescription", lineId: l.id });
      if (!l.directions) issues.push({ code: "DOSE_MISSING", severity: "WARN", message: "Directions (dose/frequency/duration) not stated", lineId: l.id });
      if (!l.drugId && l.needsIdentification) issues.push({ code: "MEDICINE_NOT_IDENTIFIED", severity: "ERROR", message: "The prescriber sent a free-text medicine with no ingredient: a pharmacist must identify the medicine first", lineId: l.id });
      else if (!l.drugId && !l.activeIngredient) issues.push({ code: "DRUG_MISSING", severity: "ERROR", message: "Drug or active ingredient required", lineId: l.id });
    }
    const hasError = issues.some((i) => i.severity === "ERROR");
    const status: RxStatus = hasError ? "VALIDATING" : "VALIDATED";
    const updated = await this.prisma.prescription.update({ where: { id }, data: hasError ? { status } : { status, validatedBy: user.userId, validatedAt: new Date() } });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "rx.validate", entityType: "Prescription", entityId: id, meta: { errors: issues.filter((i) => i.severity === "ERROR").length, warnings: issues.filter((i) => i.severity === "WARN").length } } });
    return { prescription: updated, issues, validated: !hasError };
  }

  async reject(user: AuthUser, id: string, reason: string) {
    const rx = await this.get(user.orgId, id);
    if (["DISPENSED", "PARTIALLY_DISPENSED", "CANCELLED"].includes(rx.status)) throw new DomainError("RX_CLOSED", `Prescription is ${rx.status}`, 409);
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "rx.reject", entityType: "Prescription", entityId: id, meta: { reason } } });
    return this.prisma.prescription.update({ where: { id }, data: { status: "REJECTED", rejectionReason: reason } });
  }

  /** Line drug choice at dispensing time (e-Rx lines carry an ingredient only). */
  async setLineDrug(user: AuthUser, id: string, lineId: string, drugId: string) {
    const rx = await this.get(user.orgId, id);
    const line = rx.lines.find((l) => l.id === lineId);
    if (!line) throw notFound("Prescription line", lineId);
    const d = await this.prisma.drug.findFirst({ where: { id: drugId, OR: [{ orgId: null }, { orgId: user.orgId }] } });
    if (!d) throw notFound("Drug", drugId);
    const withdrawn = lifecycleBlock(rx);
    if (withdrawn) throw new DomainError(withdrawn.code, withdrawn.message, 409);
    if (line.needsIdentification) {
      // Identifying a free-text medicine is a clinical decision: licensed pharmacist only, never a controlled product, never after a dispense, audited.
      if (!roleHas(user.role, "dispense.signoff") || !user.pharmacistLicenceNo) throw new DomainError("PHARMACIST_REQUIRED", "Only a licensed pharmacist can identify the medicine of a free-text prescription line", 403);
      if (["DISPENSED", "CANCELLED", "REJECTED", "EXPIRED", "SUPERSEDED", "TRANSFERRED_OUT"].includes(rx.status) || line.qtyDispensed > 0) throw new DomainError("RX_CLOSED", "The medicine cannot be changed once the prescription is closed or anything was dispensed", 409);
      if (d.controlledSchedule !== "NONE" || line.controlled) throw new DomainError("CONTROLLED_NOT_ALLOWED", "A free-text line cannot be identified as a controlled medicine", 409);
      const updated = await this.prisma.$transaction(async (tx) => {
        const u = await tx.prescriptionLine.update({ where: { id: lineId }, data: { drugId, identifiedAt: new Date(), identifiedBy: user.userId, strength: line.strength ?? d.strength, dosageForm: line.dosageForm ?? d.dosageForm } });
        await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "rx.line_identified", entityType: "Prescription", entityId: id, meta: { lineId, drugId, previousDrugId: line.drugId ?? null } } });
        return u;
      });
      return updated;
    }
    if (line.activeIngredient && groupKey({ activeIngredient: d.activeIngredient, strength: d.strength, dosageForm: d.dosageForm }).activeIngredient !== groupKey({ activeIngredient: line.activeIngredient, strength: d.strength, dosageForm: d.dosageForm }).activeIngredient) {
      throw new DomainError("INGREDIENT_MISMATCH", "Chosen product does not contain the prescribed active ingredient", 409);
    }
    if (rx.source === "KIORLY_E_RX" && d.controlledSchedule !== "NONE") throw new DomainError("CONTROLLED_NOT_PERMITTED", "Controlled medicines cannot be dispensed from an electronic prescription", 409);
    return this.prisma.prescriptionLine.update({ where: { id: lineId }, data: { drugId, controlled: d.controlledSchedule !== "NONE", strength: line.strength ?? d.strength, dosageForm: line.dosageForm ?? d.dosageForm } });
  }
}
