import { Inject, Injectable } from "@nestjs/common";
import { LINE_ORDER } from "../../common/line-order";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, notFound } from "../../common/errors";
import type { AuthUser } from "../../auth/auth-user";
import { policyFromEnv } from "../../common/erx-policy.core";
import { EntitlementGate } from "./entitlement/entitlement.gate";
import type { EntitlementView } from "./entitlement/entitlement-ledger.port";
import { DUPLICATE_DISPENSING_DISCLOSURE } from "./entitlement/entitlement.core";
import { buildVerdictPanel, referenceFromScan } from "./rx-verdict-panel.core";
import { OutboxService } from "../../outbox/outbox.service";
import { RxClarificationGate } from "../../feature-flags/rx-clarification-gate";
import { canSend, isOutcome, requestedData } from "./rx-clarification.core";

export const CLARIFICATION_REASONS = ["UNCLEAR_DOSE", "UNCLEAR_QUANTITY", "INTERACTION_CONCERN", "ALLERGY_CONCERN", "SUBSTITUTION_REQUEST", "LEGIBILITY", "OTHER"] as const;

/**
 * The e-Prescription workstation (spec 20): everything a pharmacist needs on one screen, assembled server-side so the eight verdicts, the remaining quantity and the
 * disclosure cannot differ between the web and the staff app. Read-only apart from clarification requests; dispensing itself stays in DispensingService.
 */
@Injectable()
export class ErxWorkstationService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(EntitlementGate) private readonly gate: EntitlementGate, @Inject(OutboxService) private readonly outbox: OutboxService, @Inject(RxClarificationGate) private readonly clarificationGate: RxClarificationGate) {}

  /** A QR scan or typed reference to a prescription this organisation holds. Never searches other organisations. */
  async lookup(orgId: string, scan: string) {
    const ref = referenceFromScan(scan);
    if (!ref) throw new DomainError("SCAN_NOT_RECOGNISED", "This does not look like a prescription reference", 422);
    const rx = await this.prisma.prescription.findFirst({ where: { orgId, OR: [{ id: ref }, { sourceRxRef: ref }] }, select: { id: true } });
    if (!rx) throw notFound("Prescription", ref);
    return { prescriptionId: rx.id };
  }

  async workstation(user: AuthUser, id: string) {
    const now = new Date();
    const rx = await this.prisma.prescription.findFirst({ where: { id, orgId: user.orgId }, include: { lines: { orderBy: [{ lineNo: "asc" }, { id: "asc" }], include: { drug: { select: { brandName: true, brandNameAr: true } } } } } });
    if (!rx) throw notFound("Prescription", id);
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: user.orgId }, select: { marketCode: true } });

    let entitlement: EntitlementView | null = null;
    let entitlementState: "OFF" | "NOT_REGISTERED" | "UNAVAILABLE" | "OK" = "OFF";
    if (this.gate.appliesTo(rx) && rx.sourceRxRef) {
      const g = await this.gate.ledger().get(rx.sourceRxRef).catch(() => ({ outcome: "UNAVAILABLE" as const }));
      if (g.outcome === "FOUND") { entitlement = g.state; entitlementState = "OK"; } else entitlementState = g.outcome === "REJECTED" ? "NOT_REGISTERED" : "UNAVAILABLE";
    }
    const localRemaining = rx.lines.reduce((n, l) => n + Math.max(l.quantity - l.qtyDispensed, 0), 0);
    const panel = buildVerdictPanel({
      source: rx.source, consentVerified: !!rx.consentVerifiedAt && (!rx.consentExpiresAt || rx.consentExpiresAt > now), sigStatus: rx.erxSigStatus, trustLevel: rx.erxTrustLevel, status: rx.status, erxState: rx.erxState, validUntil: rx.validUntil, now,
      controlled: rx.lines.some((l) => l.controlled), policyKnown: !!policyFromEnv(tenant.marketCode), entitlement: entitlement ? { status: entitlement.status, remainingQty: entitlement.totals.remainingQty } : null, localRemainingQty: localRemaining,
    });
    const dispensings = await this.prisma.dispensing.findMany({ where: { prescriptionId: id, orgId: user.orgId }, orderBy: { createdAt: "desc" }, take: 20, include: { lines: { orderBy: LINE_ORDER, select: { prescriptionLineId: true, drugId: true, quantity: true, substitutedFromDrugId: true } }, safetyChecks: { select: { id: true, kind: true, outcome: true, detail: true } } } });
    const latestOpen = dispensings.find((d) => ["VALIDATED", "RESERVED", "SIGNED_OFF"].includes(d.status)) ?? dispensings[0];
    const clarifications = await this.prisma.rxClarification.findMany({ where: { orgId: user.orgId, prescriptionId: id }, orderBy: { requestedAt: "desc" }, take: 50 });
    const meta = (rx.prescriberMeta ?? {}) as { facility?: unknown; facilityNameAr?: unknown; licenceVerified?: unknown; specialty?: unknown };
    const ledgerLine = (no: number | null) => (no == null ? undefined : entitlement?.lines.find((l) => l.lineNo === no));
    return {
      prescription: { id: rx.id, source: rx.source, status: rx.status, issuedAt: rx.issuedAt, validUntil: rx.validUntil, erxState: rx.erxState, supersededByRef: rx.supersededByRef, trustLevel: rx.erxTrustLevel, signatureStatus: rx.erxSigStatus },
      prescriber: { name: rx.prescriberName, licenceNo: rx.prescriberLicenceNo, verifiedBadge: rx.prescriberVerifiedBadge, facility: rx.prescriberFacility, licenceVerified: typeof meta.licenceVerified === "boolean" ? meta.licenceVerified : null, specialty: typeof meta.specialty === "string" ? meta.specialty : null },
      panel,
      lines: rx.lines.map((l) => {
        const led = ledgerLine(l.lineNo);
        return { id: l.id, lineNo: l.lineNo, name: l.drug?.brandName ?? l.drugName, nameAr: l.drug?.brandNameAr ?? null, activeIngredient: l.activeIngredient, strength: l.strength, dosageForm: l.dosageForm, directions: l.directions, controlled: l.controlled,
          substitutionPermission: l.substitutionPermission, medicationClass: l.medicationClass, authorisedQty: led?.authorisedQty ?? l.quantity, dispensedQty: led?.dispensedQty ?? l.qtyDispensed, reservedQty: led?.reservedQty ?? 0, remainingQty: led?.remainingQty ?? Math.max(l.quantity - l.qtyDispensed, 0), remainingBasis: led ? "LEDGER" : "THIS_PHARMACY_ONLY" };
      }),
      entitlement, entitlementState,
      history: dispensings.map((d) => ({ id: d.id, status: d.status, at: d.dispensedAt ?? d.createdAt, partialReason: d.partialReason, lines: d.lines })),
      alerts: (latestOpen?.safetyChecks ?? []).filter((c) => c.outcome !== "PASS").map((c) => ({ id: c.id, kind: c.kind, outcome: c.outcome, detail: c.detail })),
      clarifications,
      duplicateCheck: rx.sourceRxRef ? await this.gate.duplicateCheck(rx.sourceRxRef, tenant.marketCode) : { status: "UNAVAILABLE" as const, reason: "NO_REGISTRY_CONFIGURED" as const },
      disclosure: DUPLICATE_DISPENSING_DISCLOSURE,
    };
  }

  async requestClarification(user: AuthUser, id: string, d: { reasonCode: (typeof CLARIFICATION_REASONS)[number]; prescriptionLineId?: string; note?: string }) {
    const rx = await this.prisma.prescription.findFirst({ where: { id, orgId: user.orgId }, select: { id: true, branchId: true, status: true, erxState: true, clinicRef: true, sourceRxRef: true, lines: { select: { id: true } } } });
    if (!rx) throw notFound("Prescription", id);
    if (d.prescriptionLineId && !rx.lines.some((l) => l.id === d.prescriptionLineId)) throw new DomainError("LINE_NOT_IN_RX", "Prescription line not found on this prescription", 409);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.rxClarification.create({ data: { orgId: user.orgId, branchId: user.branchId ?? rx.branchId, prescriptionId: id, prescriptionLineId: d.prescriptionLineId, reasonCode: d.reasonCode, note: d.note?.trim() || null, requestedBy: user.userId } });
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "rx.clarification_requested", entityType: "Prescription", entityId: id, meta: { clarificationId: row.id, reasonCode: d.reasonCode } } });
      // Depth Master 06.06: with pharmacy.rx_clarification ON (launch-locked, default OFF) a Clinic-issued prescription's request reaches the prescriber as a closed event (ids and a closed
      // reason; the note never leaves). OFF: the request is stored exactly as before and nothing is sent.
      if (this.clarificationGate.open(user.orgId, user.market) && canSend(rx)) {
        await this.outbox.enqueue({ orgId: user.orgId, type: "PrescriptionClarificationRequested", aggregateType: "Prescription", aggregateId: rx.sourceRxRef!, dedupeKey: `rxclr:${row.id}`, data: requestedData({ clarificationId: row.id, prescriptionId: rx.sourceRxRef!, clinicId: rx.clinicRef!, pharmacyRef: user.orgId, reasonCode: d.reasonCode, requestedAt: row.requestedAt }) }, tx);
      }
      return row;
    });
  }

  async resolveClarification(user: AuthUser, clarificationId: string, d: { outcome: "ANSWERED" | "WITHDRAWN"; note?: string }) {
    const c = await this.prisma.rxClarification.findFirst({ where: { id: clarificationId, orgId: user.orgId } });
    if (!c) throw notFound("Clarification", clarificationId);
    const n = await this.prisma.rxClarification.updateMany({ where: { id: clarificationId, orgId: user.orgId, status: "OPEN" }, data: { status: d.outcome, resolvedBy: user.userId, resolvedAt: new Date(), resolutionNote: d.note?.trim() || null } });
    if (n.count !== 1) throw new DomainError("CLARIFICATION_NOT_OPEN", "This clarification was already closed", 409);
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "rx.clarification_resolved", entityType: "Prescription", entityId: c.prescriptionId, meta: { clarificationId, outcome: d.outcome } } });
    return this.prisma.rxClarification.findUniqueOrThrow({ where: { id: clarificationId } });
  }

  /**
   * Inbound PrescriptionClarificationAnswered from the issuing Clinic (relayed by the Platform). OFF (pharmacy.rx_clarification) is handled by the caller. Idempotent: the first answer stands;
   * an unknown, foreign or already closed clarification is acknowledged and ignored. The outcome is recorded; nothing is changed, substituted or dispensed by it.
   */
  async onClarificationAnswered(orgId: string, body: Record<string, unknown>): Promise<{ accepted: true; applied: boolean; duplicate?: boolean }> {
    const d = (body.data ?? {}) as Record<string, unknown>;
    const id = typeof d.clarificationId === "string" ? d.clarificationId : "";
    if (!id || !isOutcome(d.outcome)) return { accepted: true, applied: false };
    const row = await this.prisma.rxClarification.findFirst({ where: { id, orgId } });
    if (!row) return { accepted: true, applied: false };
    if (row.status !== "OPEN") return { accepted: true, applied: false, duplicate: true };
    const r = await this.prisma.rxClarification.updateMany({ where: { id, orgId, status: "OPEN" }, data: { status: "ANSWERED", resolvedBy: "prescriber", resolvedAt: new Date(), resolutionNote: d.outcome } });
    if (r.count !== 1) return { accepted: true, applied: false, duplicate: true };
    await this.prisma.auditLog.create({ data: { orgId, actorId: "kiorly", action: "rx.clarification_answered", entityType: "Prescription", entityId: row.prescriptionId, meta: { clarificationId: id, outcome: d.outcome } } });
    return { accepted: true, applied: true };
  }
}
