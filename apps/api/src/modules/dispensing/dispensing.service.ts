import { assertDispensingPatient, nidHash, validateNationalIdOrThrow } from "../customers/patient-identity";
import { LINE_ORDER } from "../../common/line-order";
import { PRESCRIPTION_LINE_ORDER } from "../../common/sale-line-order";
import { Inject, Injectable } from "@nestjs/common";
import { Prisma, type PaymentMethod } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { CredentialsService } from "../credentials/credentials.service";
import { DomainError, notFound } from "../../common/errors";
import { D, money, sum } from "../../common/money";
import type { AuthUser } from "../../auth/auth-user";
import { StockLedger } from "../inventory/stock-ledger.service";
import { allocateFefo, assertSellable } from "../inventory/lot-guard/lot-guard";
import { PriceService } from "../catalogue/price.service";
import { groupKey } from "../catalogue/normalize";
import { SalesService, type PaymentInput, type PricedLine } from "../pos/sales.service";
import { PspAdapter } from "../../platform/adapters/psp.adapter";
import { KERNEL, type MarketPackPort } from "../../kernel-adapter/ports";
import { DispenseHooks } from "../../common/dispense-hooks";
import { hasUnresolvedBlock, runSafetyChecks, type EngineItem } from "../prescriptions/safety/rx-safety-engine";
import { roleHas } from "../../auth/permissions";
import { renderRxLabelsHtml } from "./rx-label-template";
import { ClinicalKnowledge } from "../clinical/knowledge";
import { lifecycleBlock } from "../prescriptions/erx-lifecycle.core";
import { MarketplaceRxRecheck } from "./kiorly-rx-recheck.service";
import { RECIPIENT_KINDS, collectorViolation, passportLast4, type RecipientKind } from "./collector.core";
import { erxPartialFillOf, partialFillViolation, rxExpired } from "./erx-dispense-policy.core";
import { EntitlementGate, type Committed } from "./entitlement/entitlement.gate";
import { canApproveDispensing } from "./dispense-authority.core";
import { decideSubstitution } from "./substitution.core";
import { policyFromEnv, wp5Flags } from "../../common/erx-policy.core";

/**
 * SAFETY PATH (KPRX03-06, ADR-025: NEVER behind a feature flag and not switchable).
 *  - safety.pharmacy.rx_safety_checks: checks run on every dispensing (create) and are persisted.
 *  - safety.pharmacy.pharmacist_signoff: SIGNED_OFF needs a licensed pharmacist user + timestamp (service AND DB CHECK / triggers).
 *  - safety.pharmacy.controlled_substance_log: controlled lines need ID capture + a log entry (service AND deferred DB trigger).
 * This module must not import FeatureFlagsService / RequiresFlag (enforced by safety-controls.node.test).
 */
export interface DispenseItemInput {
  prescriptionLineId?: string;
  drugId: string;
  quantity: number;
  /** KPRX04: substituting for the prescribed product. Needs pharmacist decision + patient consent. */
  substitution?: { fromDrugId: string; consent: boolean; /** WP5: why (required when ERX_SUBSTITUTION_POLICY is on). */ reason?: string; prescriberApproved?: boolean };
}
export interface CreateDispensingInput {
  branchId: string;
  prescriptionId?: string;
  kiorlyOrderId?: string;
  patientId?: string;
  /** Why less than the prescribed quantity is being dispensed (partial fill). */
  partialReason?: string;
  items: DispenseItemInput[];
}

const isPharmacist = (u: AuthUser) => canApproveDispensing({ kind: "STAFF", role: u.role, pharmacistLicenceNo: u.pharmacistLicenceNo });

@Injectable()
export class DispensingService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StockLedger) private readonly ledger: StockLedger,
    @Inject(PriceService) private readonly prices: PriceService,
    @Inject(SalesService) private readonly sales: SalesService,
    @Inject(PspAdapter) private readonly psp: PspAdapter,
    @Inject(KERNEL.marketPacks) private readonly packs: MarketPackPort,
    @Inject(DispenseHooks) private readonly hooks: DispenseHooks,
    @Inject(ClinicalKnowledge) private readonly kb: ClinicalKnowledge,
    @Inject(CredentialsService) private readonly credentials: CredentialsService,
    @Inject(MarketplaceRxRecheck) private readonly recheck: MarketplaceRxRecheck,
    @Inject(EntitlementGate) private readonly entitlement: EntitlementGate,
  ) {}

  // ----------------------------------------------------------------------------------------------- create (validate, check, reserve)
  async create(user: AuthUser, input: CreateDispensingInput) {
    if (!input.items.length) throw new DomainError("NO_ITEMS", "Nothing to dispense", 400);
    const orgId = user.orgId;
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId } });
    const pack = this.packs.get(tenant.marketCode);

    const rx = input.prescriptionId
      ? await this.prisma.prescription.findFirst({ where: { id: input.prescriptionId, orgId }, include: { lines: { orderBy: PRESCRIPTION_LINE_ORDER } } })
      : null;
    if (input.prescriptionId && !rx) throw notFound("Prescription", input.prescriptionId);
    if (rx) {
      const withdrawn = lifecycleBlock(rx);
      if (withdrawn) throw new DomainError(withdrawn.code, withdrawn.message, 409, { erxState: rx.erxState, supersededByRef: rx.supersededByRef });
      if (!["VALIDATED", "PARTIALLY_DISPENSED"].includes(rx.status)) throw new DomainError("RX_NOT_VALIDATED", `Prescription must be validated by a pharmacist first (status ${rx.status})`, 409);
      if (rx.source === "KIORLY_E_RX" && (!rx.consentVerifiedAt || (rx.consentExpiresAt && rx.consentExpiresAt < new Date()))) throw new DomainError("CONSENT_INVALID", "Patient consent for this e-Rx is missing or expired", 409);
      // E16 identity: the dispensing is for the prescription's patient; naming someone else is refused before anything is stored
      if (rx.patientId && input.patientId && input.patientId !== rx.patientId) throw new DomainError("PATIENT_MISMATCH", "This prescription belongs to another patient", 409);
    }

    const rxDrugIds = (rx?.lines ?? []).map((l) => l.drugId).filter((x): x is string => !!x);
    const drugs = await this.prisma.drug.findMany({ where: { id: { in: [...new Set([...input.items.map((i) => i.drugId), ...rxDrugIds])] }, active: true, OR: [{ orgId: null }, { orgId }] } });
    const dm = new Map(drugs.map((d) => [d.id, d]));
    for (const it of input.items) {
      const d = dm.get(it.drugId);
      if (!d) throw notFound("Drug", it.drugId);
      if (rx?.source === "KIORLY_E_RX" && (d.controlledSchedule !== "NONE" || rx.lines.some((l) => l.controlled))) throw new DomainError("CONTROLLED_NOT_PERMITTED", "Controlled medicines cannot be dispensed from an electronic prescription; nothing was stored", 422, { drugId: d.id });
      if ((d.rxOnly || d.controlledSchedule !== "NONE") && !rx) throw new DomainError("RX_REQUIRED", `${d.brandName} requires a validated prescription`, 409, { drugId: d.id });
      if (!Number.isInteger(it.quantity) || it.quantity <= 0) throw new DomainError("INVALID_QUANTITY", "Quantity must be a positive whole number", 400);
    }

    // KPRX04 substitution rules + Rx line binding
    const bound = input.items.map((it) => {
      const drug = dm.get(it.drugId)!;
      let line = it.prescriptionLineId ? rx?.lines.find((l) => l.id === it.prescriptionLineId) : undefined;
      if (it.prescriptionLineId && !line) throw new DomainError("LINE_NOT_IN_RX", "Prescription line not found on this prescription", 409);
      if (rx && !line) {
        // bind to: the same prescribed product; else a prescribed product in the same substitution group (a substitution); else an ingredient-only line
        line = rx.lines.find((l) => l.drugId === it.drugId)
          ?? rx.lines.find((l) => l.drugId && drugs.find((d) => d.id === l.drugId)?.substitutionGroupId && drugs.find((d) => d.id === l.drugId)!.substitutionGroupId === drug.substitutionGroupId && (!it.substitution || it.substitution.fromDrugId === l.drugId))
          ?? rx.lines.find((l) => !l.drugId && l.activeIngredient && groupKey({ activeIngredient: l.activeIngredient, strength: drug.strength, dosageForm: drug.dosageForm }).activeIngredient === groupKey(drug).activeIngredient);
      }
      if (rx && !line) throw new DomainError("DRUG_NOT_PRESCRIBED", `${drug.brandName} does not match any prescription line`, 409, { drugId: drug.id });
      let substitution = null as { fromDrugId: string; consent: boolean; decidedBy: string; reason?: string; authority?: string[] } | null;
      if (line) {
        if (line.needsIdentification && !line.drugId) throw new DomainError("MEDICINE_NOT_IDENTIFIED", "The prescriber sent a free-text medicine with no ingredient: a pharmacist must identify the medicine on this line first", 409, { lineId: line.id });
        if (line.quantitySource === "UNSPECIFIED" && !line.quantityConfirmedAt) throw new DomainError("QUANTITY_UNCONFIRMED", "The prescriber stated no quantity on this line; a pharmacist must confirm it first", 409, { lineId: line.id });
        if (line.quantity - line.qtyDispensed < it.quantity) throw new DomainError("EXCEEDS_PRESCRIBED", `Only ${line.quantity - line.qtyDispensed} remaining on the prescription line`, 409, { lineId: line.id });
        if (line.activeIngredient && groupKey({ activeIngredient: drug.activeIngredient, strength: drug.strength, dosageForm: drug.dosageForm }).activeIngredient !== groupKey({ activeIngredient: line.activeIngredient, strength: drug.strength, dosageForm: drug.dosageForm }).activeIngredient)
          throw new DomainError("INGREDIENT_MISMATCH", `${drug.brandName} does not contain the prescribed ingredient`, 409);
      }
      const prescribedDrugId = line?.drugId ?? undefined;
      if (prescribedDrugId && prescribedDrugId !== it.drugId) {
        const prescribed = drugs.find((d) => d.id === prescribedDrugId);
        const sameGroup = prescribed && prescribed.substitutionGroupId && prescribed.substitutionGroupId === drug.substitutionGroupId;
        if (!sameGroup) throw new DomainError("SUBSTITUTION_NOT_EQUIVALENT", "Substitute must have the same active ingredient, strength and form", 409);
        if (!isPharmacist(user)) throw new DomainError("SUBSTITUTION_REQUIRES_PHARMACIST", "Only a pharmacist can decide a substitution", 403);
        if (!it.substitution?.consent) throw new DomainError("SUBSTITUTION_CONSENT_REQUIRED", "Patient consent for the substitution is required", 422);
        let authority: string[] | undefined;
        if (wp5Flags().substitutionPolicy) {
          // WP5 (scenario 23): the signed line's permission AND the country policy AND equivalence AND class AND a pharmacist AND consent AND a reason. Unknown anywhere = refused.
          const ln = line as typeof line & { substitutionPermission?: string | null; medicationClass?: string | null };
          const g = (a: string | null | undefined, b: string | null | undefined) => (a && b ? a.trim().toLowerCase() === b.trim().toLowerCase() : null);
          const dec = decideSubstitution({
            actor: isPharmacist(user) ? "PHARMACIST" : "OTHER_STAFF", pharmacistId: user.userId, linePermission: ln?.substitutionPermission, policy: policyFromEnv(user.market),
            equivalence: { ingredient: g(drug.activeIngredient, prescribed?.activeIngredient), strength: g(drug.strength, prescribed?.strength), form: g(drug.dosageForm, prescribed?.dosageForm), route: g((drug as { route?: string | null }).route ?? null, (prescribed as { route?: string | null } | undefined)?.route ?? null) ?? (drug.dosageForm && prescribed?.dosageForm && drug.dosageForm.toLowerCase() === prescribed.dosageForm.toLowerCase() ? true : null) },
            medicationClass: ln?.medicationClass, patientConsent: !!it.substitution?.consent, prescriberApproved: it.substitution?.prescriberApproved, reason: it.substitution?.reason,
          });
          if (!dec.allow) throw new DomainError(dec.code, "This substitution is not permitted by the prescription, the country policy or the product's class; nothing was stored", 409, { drugId: drug.id });
          authority = dec.authority;
        }
        substitution = { fromDrugId: prescribedDrugId, consent: true, decidedBy: user.userId, ...(authority ? { reason: it.substitution?.reason?.trim(), authority } : {}) };
      }
      return { it, drug, line, substitution };
    });
    if (bound.some((b) => b.substitution)) await this.credentials.assertPharmacistRight(user, "SUBSTITUTION"); // OB-26: only this pharmacist's own licence counts

    // E16 partial fulfilment of an eRx only per the organisation policy (settings.erxPartialFill, default ALLOW = unchanged)
    if (rx?.source === "KIORLY_E_RX") {
      const requested = new Map<string, number>();
      for (const b of bound) if (b.line) requested.set(b.line.id, (requested.get(b.line.id) ?? 0) + b.it.quantity);
      // quantities already held by open dispensings of this Rx count as covered (a second draft for the rest is not a partial fill)
      const open = await this.prisma.dispensingLine.groupBy({ by: ["prescriptionLineId"], where: { prescriptionLineId: { in: rx.lines.map((l) => l.id) }, dispensing: { orgId, status: { in: ["VALIDATED", "RESERVED", "SIGNED_OFF"] } } }, _sum: { quantity: true } });
      const held = new Map(open.map((o) => [o.prescriptionLineId!, o._sum.quantity ?? 0]));
      const v = partialFillViolation(erxPartialFillOf(tenant.settings), rx.lines.map((l) => ({ id: l.id, quantity: l.quantity, qtyDispensed: l.qtyDispensed + (held.get(l.id) ?? 0) })), requested, input.partialReason);
      if (v) throw new DomainError(v, v === "PARTIAL_NOT_PERMITTED" ? "This pharmacy dispenses electronic prescriptions in full only" : "Record why less than the prescribed quantity is dispensed", 409);
    }

    // WP5 (ERX_ENTITLEMENT_LEDGER on, e-prescriptions): reserve the prescription's remaining quantity BEFORE anything else is stored or held. A no or an unreachable ledger stops here.
    const ent = rx && this.entitlement.appliesTo(rx)
      ? await this.entitlement.reserve(rx, tenant.marketCode, { pharmacyRef: `${orgId}:${input.branchId}`, pharmacistRef: user.userId }, bound.filter((b) => b.line).map((b) => ({ lineId: b.line!.id, quantity: b.it.quantity })))
      : null;
    try {
    const patientId = rx?.patientId ?? input.patientId ?? undefined;
    const patient = patientId ? await this.prisma.patientRef.findFirst({ where: { id: patientId, orgId } }) : null;
    if (patientId && !patient) throw notFound("Patient", patientId);
    // V4.1 B3/B4: a prescription or controlled/Rx-only dispensing is never anonymous (Mode G / retail_otc is OTC only);
    // the patient must satisfy the shared pharmacy policy. Pure OTC orders (marketplace counter orders) stay patient-optional.
    if (rx || bound.some((b) => b.drug.rxOnly || b.drug.controlledSchedule !== "NONE")) assertDispensingPatient(patient, "prescription_dispense");
    const recentRows = patient
      ? await this.prisma.dispensingLine.findMany({ where: { dispensing: { orgId, patientId: patient.id, status: "DISPENSED", dispensedAt: { gte: new Date(Date.now() - 30 * 86_400_000) } } }, include: { dispensing: { select: { dispensedAt: true } } } })
      : [];
    const recentDrugs = recentRows.length ? await this.prisma.drug.findMany({ where: { id: { in: recentRows.map((r) => r.drugId) } }, select: { id: true, activeIngredient: true } }) : [];
    const rd = new Map(recentDrugs.map((d) => [d.id, d.activeIngredient]));
    const engineItems: EngineItem[] = bound.map((b) => ({ drugId: b.drug.id, activeIngredient: b.drug.activeIngredient, quantity: b.it.quantity, controlledSchedule: b.drug.controlledSchedule, label: b.drug.brandName, strength: b.drug.strength, directions: b.line?.directions ?? null }));
    const snapshot = await this.kb.snapshot(orgId);
    const ageYears = patient?.dateOfBirth ? Math.floor((Date.now() - patient.dateOfBirth.getTime()) / 31_557_600_000) : patient?.birthYear ? new Date().getUTCFullYear() - patient.birthYear : null;
    const results = runSafetyChecks(
      engineItems,
      { allergies: patient?.allergies ?? [], pregnant: patient?.pregnant, lactating: patient?.lactating, renalImpairment: patient?.renalImpairment, hepaticImpairment: patient?.hepaticImpairment, ageYears, weightKg: patient?.weightKg ? Number(patient.weightKg) : null, recent: recentRows.map((r) => ({ ingredient: rd.get(r.drugId) ?? "", dispensedAt: r.dispensing.dispensedAt ?? new Date() })).filter((r) => r.ingredient) },
      { hasRx: !!rx, prescriberName: rx?.prescriberName, prescriberLicenceNo: rx?.prescriberLicenceNo, prescriberVerifiedBadge: rx?.prescriberVerifiedBadge, validUntil: rx?.validUntil },
      { controlledQuantityLimit: pack.controlledQuantityLimit, kb: snapshot },
    );

    const at = new Date();
    return this.prisma.$transaction(async (tx) => {
      // P0-3: re-check the remaining balance under a row lock on the Rx lines, summed per line (two items bound to one line count together)
      await this.assertBalanceLocked(tx, bound.filter((b) => b.line).map((b) => ({ lineId: b.line!.id, quantity: b.it.quantity })));
      const disp = await tx.dispensing.create({ data: { orgId, branchId: input.branchId, entitlementReservationId: ent?.reservationId, prescriptionId: rx?.id, patientId: patient?.id, status: "VALIDATED", createdBy: user.userId, kiorlyOrderRef: input.kiorlyOrderId, safetyChecksRunAt: at, partialReason: input.partialReason } });
      await tx.safetyCheckResult.createMany({ data: results.map((r) => ({ dispensingId: disp.id, kind: r.kind, outcome: r.outcome, detail: r.detail, overridable: r.overridable })) });
      // KPINV02 FEFO reservation across lots (all-or-nothing)
      const takenByLot = new Map<string, number>();
      let lineNo = 0;
      for (const b of bound) {
        const lots = (await tx.stockLot.findMany({ where: { orgId, branchId: input.branchId, drugId: b.drug.id, status: { in: ["AVAILABLE", "RESERVED"] }, qtyOnHand: { gt: 0 } } })).map((l) => ({ ...l, qtyReserved: l.qtyReserved + (takenByLot.get(l.id) ?? 0) }));
        const { picks, shortage } = allocateFefo(lots, b.it.quantity);
        if (shortage > 0) throw new DomainError("INSUFFICIENT_STOCK", `Not enough sellable stock for ${b.drug.brandName} (short by ${shortage})`, 409, { drugId: b.drug.id, shortage });
        const price = (await this.prices.priceAt(orgId, input.branchId, b.drug.id, at, tx)) ?? D(0);
        const vatRate = await this.sales.vatRateFor(orgId, b.drug, tx);
        for (const p of picks) {
          takenByLot.set(p.lotId, (takenByLot.get(p.lotId) ?? 0) + p.quantity);
          await this.ledger.post(tx, { orgId, branchId: input.branchId, lotId: p.lotId, type: "RESERVE", quantity: p.quantity, performedBy: user.userId, refType: "Dispensing", refId: disp.id });
          await tx.dispensingLine.create({
            data: {
              dispensingId: disp.id, lineNo: lineNo++, drugId: b.drug.id, lotId: p.lotId, quantity: p.quantity, prescriptionLineId: b.line?.id, unitPrice: price, vatRate,
              substitutedFromDrugId: b.substitution?.fromDrugId, substitutionConsent: !!b.substitution, substitutionDecidedBy: b.substitution?.decidedBy, substitutionReason: b.substitution?.reason, substitutionAuthority: b.substitution?.authority ?? [],
            },
          });
        }
      }
      await tx.dispensing.update({ where: { id: disp.id }, data: { status: "RESERVED" } });
      await tx.auditLog.create({ data: { orgId, actorId: user.userId, action: "dispense.create", entityType: "Dispensing", entityId: disp.id, meta: { prescriptionId: rx?.id ?? null, items: bound.length, blocks: results.filter((r) => r.outcome === "BLOCK").length, substitutions: bound.filter((b) => b.substitution).length } } });
      return disp.id;
    }, { timeout: 30_000 }).then((id) => this.get(orgId, id));
    } catch (e) { if (ent) await this.entitlement.release(ent.reservationId, "OTHER"); throw e; }
  }

  async get(orgId: string, id: string) {
    const d = await this.prisma.dispensing.findFirst({ where: { id, orgId }, include: { lines: { orderBy: LINE_ORDER, include: { lot: { select: { lotNumber: true, expiryDate: true, status: true } } } }, safetyChecks: { orderBy: { checkedAt: "asc" } }, controlledLog: true, prescription: { include: { patient: { select: { id: true, displayName: true } } } } } });
    if (!d) throw notFound("Dispensing", id);
    const drugs = await this.prisma.drug.findMany({ where: { id: { in: d.lines.map((l) => l.drugId) } }, select: { id: true, brandName: true, brandNameAr: true, strength: true, controlledSchedule: true, rxOnly: true } });
    const dm = new Map(drugs.map((x) => [x.id, x]));
    return { ...d, lines: d.lines.map((l) => ({ ...l, drug: dm.get(l.drugId) })), unresolvedBlocks: d.safetyChecks.filter((c) => c.outcome === "BLOCK").length };
  }

  async list(orgId: string, q: { branchId?: string; status?: string; skip: number; take: number }) {
    const where: Prisma.DispensingWhereInput = { orgId, ...(q.branchId ? { branchId: q.branchId } : {}), ...(q.status ? { status: q.status as never } : {}) };
    const [items, total] = await Promise.all([this.prisma.dispensing.findMany({ where, include: { lines: { orderBy: LINE_ORDER }, safetyChecks: true, prescription: { select: { id: true, source: true } } }, orderBy: { createdAt: "desc" }, skip: q.skip, take: q.take }), this.prisma.dispensing.count({ where })]);
    return { items, total };
  }

  // ----------------------------------------------------------------------------------------------- override a safety BLOCK (pharmacist only, attributed)
  async override(user: AuthUser, id: string, checkId: string, reason: string) {
    if (!isPharmacist(user)) throw new DomainError("PHARMACIST_REQUIRED", "Only a licensed pharmacist can override a safety check", 403);
    await this.credentials.assertPharmacistRight(user, "SAFETY_OVERRIDE"); // OB-26
    const d = await this.get(user.orgId, id);
    if (!["RESERVED", "VALIDATED"].includes(d.status)) throw new DomainError("BAD_STATE", `Dispensing is ${d.status}`, 409);
    const c = d.safetyChecks.find((x) => x.id === checkId);
    if (!c) throw notFound("Safety check", checkId);
    if (c.outcome !== "BLOCK") throw new DomainError("NOT_BLOCKED", "Only BLOCK results are overridden", 409);
    if (c.kind === "CONTROLLED_LIMIT" || c.kind === "PRESCRIBER" || c.kind === "DOSE_QUANTITY" || !c.overridable) throw new DomainError("NOT_OVERRIDABLE", `${c.kind} blocks are regulatory hard stops and cannot be overridden`, 403);
    await this.prisma.safetyCheckResult.update({ where: { id: checkId }, data: { outcome: "OVERRIDDEN_BY_PHARMACIST", overriddenBy: user.userId, overrideReason: reason } });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "dispense.safety_override", entityType: "Dispensing", entityId: id, meta: { kind: c.kind, reason, detail: c.detail ?? null } } });
    return this.get(user.orgId, id);
  }

  // ----------------------------------------------------------------------------------------------- controlled ID capture (KPRX05)
  async captureControlledId(user: AuthUser, id: string, input: { nationalId: string; patientName: string }) {
    input = { ...input, nationalId: validateNationalIdOrThrow(input.nationalId).nid };
    const d = await this.get(user.orgId, id);
    if (!["RESERVED", "VALIDATED", "SIGNED_OFF"].includes(d.status)) throw new DomainError("BAD_STATE", `Dispensing is ${d.status}`, 409);
    const patientId = d.patientId;
    if (!patientId) throw new DomainError("PATIENT_REQUIRED", "A controlled dispensing needs a patient record", 409);
    await this.prisma.$transaction(async (tx) => {
      await tx.patientRef.update({ where: { id: patientId }, data: { nationalIdHash: nidHash(user.orgId, input.nationalId), nationalIdLast4: input.nationalId.slice(-4), displayName: input.patientName } });
      await tx.dispensing.update({ where: { id }, data: { controlledIdCaptured: true } });
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "dispense.controlled_id", entityType: "Dispensing", entityId: id } });
    });
    return this.get(user.orgId, id);
  }

  // ----------------------------------------------------------------------------------------------- collector / representative at hand-over
  /** Records who receives the medicine. PATIENT clears any collector. A collector's identity document is stored as its last 4 characters only. */
  async setRecipient(user: AuthUser, id: string, input: { recipientKind: RecipientKind; collectorName?: string; collectorRelationship?: string; collectorIdType?: "NATIONAL_ID" | "PASSPORT"; collectorIdNumber?: string }) {
    if (!(RECIPIENT_KINDS as readonly string[]).includes(input.recipientKind)) throw new DomainError("RECIPIENT_KIND_INVALID", "recipientKind must be PATIENT, COLLECTOR or DELIVERY_RECIPIENT", 400);
    const d = await this.get(user.orgId, id);
    if (!["RESERVED", "VALIDATED", "SIGNED_OFF"].includes(d.status)) throw new DomainError("BAD_STATE", `Dispensing is ${d.status}`, 409);
    let data: Prisma.DispensingUncheckedUpdateInput;
    if (input.recipientKind === "PATIENT") data = { recipientKind: "PATIENT", collectorName: null, collectorRelationship: null, collectorIdLast4: null };
    else {
      let last4 = d.collectorIdLast4;
      if (input.collectorIdNumber?.trim()) {
        if (input.collectorIdType === "PASSPORT") { last4 = passportLast4(input.collectorIdNumber); if (!last4) throw new DomainError("COLLECTOR_ID_INVALID", "The collector's passport number is not valid", 400); }
        else last4 = validateNationalIdOrThrow(input.collectorIdNumber).nid.slice(-4);
      }
      data = { recipientKind: input.recipientKind, collectorName: input.collectorName?.trim() || d.collectorName, collectorRelationship: input.collectorRelationship?.trim() || d.collectorRelationship, collectorIdLast4: last4 };
    }
    // a pharmacist may have signed off before the collector was recorded: the rule is re-checked at complete(), so no sign-off is invalidated here
    await this.prisma.$transaction(async (tx) => {
      await tx.dispensing.update({ where: { id }, data });
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "dispense.recipient", entityType: "Dispensing", entityId: id, meta: { recipientKind: input.recipientKind, idCaptured: input.recipientKind !== "PATIENT" && !!(data as { collectorIdLast4?: string | null }).collectorIdLast4 } } });
    });
    return this.get(user.orgId, id);
  }

  private assertCollector(d: { recipientKind: string | null; collectorName: string | null; collectorRelationship: string | null; collectorIdLast4: string | null }, controlled: boolean) {
    const v = collectorViolation(controlled, d);
    if (v) throw new DomainError(v, v === "COLLECTOR_ID_REQUIRED" ? "Controlled medicine handed to someone other than the patient: capture the collector's ID" : "Record the collector's name and relationship to the patient", 409);
  }

  // ----------------------------------------------------------------------------------------------- pharmacist sign-off (KPRX06)
  async signOff(user: AuthUser, id: string, counsellingNotes?: string) {
    if (!isPharmacist(user)) throw new DomainError("PHARMACIST_REQUIRED", "Only a licensed pharmacist can sign off a dispensing", 403);
    // S12 safety control: a verified, in-date licence (ENFORCE refuses; WARN records it and raises an alert)
    const right = await this.credentials.assertPharmacistRight(user, "SIGN_OFF");
    const d = await this.get(user.orgId, id);
    if (d.prescriptionId) await this.assertRxNotWithdrawn(this.prisma, user.orgId, d.prescriptionId);
    if (d.prescriptionId) await this.recheck.check(user.orgId, d.prescriptionId, "SIGN_OFF"); // P3-2: marketplace orders ask Kiorly again (withdrawn since validation?)
    if (d.status !== "RESERVED") throw new DomainError("BAD_STATE", `Dispensing must be RESERVED to sign off (is ${d.status})`, 409);
    if (d.prescription && rxExpired(d.prescription.validUntil)) throw new DomainError("RX_EXPIRED", "The prescription has expired", 409, { validUntil: d.prescription.validUntil });
    if (!d.safetyChecksRunAt) throw new DomainError("SAFETY_CHECKS_NOT_RUN", "Safety checks have not run", 409);
    const kinds = new Set(d.safetyChecks.map((c) => c.kind));
    for (const k of ["INTERACTION", "ALLERGY", "DUPLICATE_THERAPY", "DOSE_QUANTITY", "PRESCRIBER", "CONTROLLED_LIMIT", "DOSE_RANGE", "PREGNANCY_LACTATION", "RENAL_HEPATIC"] as const) if (!kinds.has(k)) throw new DomainError("SAFETY_CHECKS_INCOMPLETE", `Safety check ${k} is missing`, 409);
    if (hasUnresolvedBlock(d.safetyChecks)) throw new DomainError("SAFETY_BLOCK_UNRESOLVED", "Resolve or override every BLOCK before sign-off", 409, { blocks: d.safetyChecks.filter((c) => c.outcome === "BLOCK").map((c) => ({ id: c.id, kind: c.kind, detail: c.detail })) });
    const controlled = d.lines.some((l) => l.drug && l.drug.controlledSchedule !== "NONE");
    if (controlled && !d.controlledIdCaptured) throw new DomainError("CONTROLLED_ID_REQUIRED", "Capture the patient ID before signing off a controlled medicine", 409);
    this.assertCollector(d, controlled);
    // the lots reserved earlier must still be sellable (recall / quarantine / expiry may have happened since)
    const blocked: Array<{ lotId: string; reason: string }> = [];
    for (const l of d.lines) { try { assertSellable({ id: l.lotId, status: l.lot.status, expiryDate: l.lot.expiryDate }); } catch (e) { blocked.push({ lotId: l.lotId, reason: (e as DomainError).message }); } }
    if (blocked.length) throw new DomainError("LOT_BLOCKED", "A reserved lot has been blocked since reservation; re-pick the lots", 409, { blocked, repick: true });
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.dispensing.update({ where: { id }, data: { status: "SIGNED_OFF", pharmacistId: user.userId, signedOffAt: now, counsellingNotes } });
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "dispense.signoff", entityType: "Dispensing", entityId: id, meta: { signedOffAt: now.toISOString(), ...(right.allowed ? {} : { credentialWarning: right.reasons }) } } });
    });
    return this.get(user.orgId, id);
  }

  /** Releases the current reservations and re-picks FEFO lots (after a recall/quarantine hit a reserved lot). Clears any sign-off. */
  async repick(user: AuthUser, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const d = await tx.dispensing.findFirst({ where: { id, orgId: user.orgId }, include: { lines: { orderBy: LINE_ORDER } } });
      if (!d) throw notFound("Dispensing", id);
      if (!["RESERVED", "SIGNED_OFF"].includes(d.status)) throw new DomainError("BAD_STATE", `Dispensing is ${d.status}`, 409);
      const byDrug = new Map<string, { qty: number; lines: typeof d.lines }>();
      for (const l of d.lines) {
        await this.releaseReservation(tx, user, d.branchId, l.lotId, l.quantity, id);
        const e = byDrug.get(l.drugId) ?? { qty: 0, lines: [] };
        e.qty += l.quantity; e.lines.push(l); byDrug.set(l.drugId, e);
      }
      await tx.dispensing.update({ where: { id }, data: { status: "VALIDATED", pharmacistId: null, signedOffAt: null } });
      await tx.dispensingLine.deleteMany({ where: { dispensingId: id } });
      let nextLineNo = 0;
      for (const [drugId, e] of byDrug) {
        const lots = await tx.stockLot.findMany({ where: { orgId: user.orgId, branchId: d.branchId, drugId, status: { in: ["AVAILABLE", "RESERVED"] }, qtyOnHand: { gt: 0 } } });
        const { picks, shortage } = allocateFefo(lots, e.qty);
        if (shortage > 0) throw new DomainError("INSUFFICIENT_STOCK", `Not enough sellable stock after re-pick (short by ${shortage})`, 409, { drugId });
        const template = e.lines[0]!;
        for (const p of picks) {
          await this.ledger.post(tx, { orgId: user.orgId, branchId: d.branchId, lotId: p.lotId, type: "RESERVE", quantity: p.quantity, performedBy: user.userId, refType: "Dispensing", refId: id });
          await tx.dispensingLine.create({ data: { dispensingId: id, lineNo: nextLineNo++, drugId, lotId: p.lotId, quantity: p.quantity, prescriptionLineId: template.prescriptionLineId, unitPrice: template.unitPrice, vatRate: template.vatRate, substitutedFromDrugId: template.substitutedFromDrugId, substitutionConsent: template.substitutionConsent, substitutionDecidedBy: template.substitutionDecidedBy } });
        }
      }
      await tx.dispensing.update({ where: { id }, data: { status: "RESERVED" } });
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "dispense.repick", entityType: "Dispensing", entityId: id } });
    });
    return this.get(user.orgId, id);
  }

  /** eRx P3-1: the issuing clinic cancelled or replaced the prescription (PrescriptionCancelled / PrescriptionSuperseded): no further sign-off or completion. */
  private async assertRxNotWithdrawn(db: Pick<Prisma.TransactionClient, "prescription">, orgId: string, prescriptionId: string) {
    const rx = await db.prescription.findFirst({ where: { id: prescriptionId, orgId }, select: { erxState: true, status: true, supersededByRef: true, validUntil: true } });
    const withdrawn = rx ? lifecycleBlock(rx) : null;
    if (withdrawn) throw new DomainError(withdrawn.code, withdrawn.message, 409, { erxState: rx!.erxState, supersededByRef: rx!.supersededByRef });
    if (rx && rxExpired(rx.validUntil)) throw new DomainError("RX_EXPIRED", "The prescription has expired", 409, { validUntil: rx.validUntil });
  }

  private async releaseReservation(tx: Prisma.TransactionClient, user: AuthUser, branchId: string, lotId: string, quantity: number, dispensingId: string) {
    // releasing a reservation is always allowed (even on a now-blocked lot): it only frees quantity
    await this.ledger.post(tx, { orgId: user.orgId, branchId, lotId, type: "RELEASE_RESERVATION", quantity, performedBy: user.userId, refType: "Dispensing", refId: dispensingId });
  }

  async cancel(user: AuthUser, id: string, reason: string) {
    await this.prisma.$transaction(async (tx) => {
      // K2: serialise cancels of one dispensing. Two parallel cancels (a marketplace retry) both read RESERVED and both released the same lots; the second hit the
      // reservation-underflow guard and surfaced as a 500. The loser now waits, sees CANCELLED and gets the normal BAD_STATE.
      await tx.$queryRaw`SELECT id FROM "Dispensing" WHERE id = ${id} AND "orgId" = ${user.orgId} FOR UPDATE`;
      const d = await tx.dispensing.findFirst({ where: { id, orgId: user.orgId }, include: { lines: true } });
      if (!d) throw notFound("Dispensing", id);
      if (!["VALIDATED", "RESERVED", "SIGNED_OFF", "DRAFT"].includes(d.status)) throw new DomainError("BAD_STATE", `Dispensing is ${d.status}`, 409);
      if (d.status !== "VALIDATED" && d.status !== "DRAFT") for (const l of d.lines) await this.releaseReservation(tx, user, d.branchId, l.lotId, l.quantity, id);
      await tx.dispensing.update({ where: { id }, data: { status: "CANCELLED", counsellingNotes: d.counsellingNotes } });
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "dispense.cancel", entityType: "Dispensing", entityId: id, meta: { reason } } });
    });
    // WP5: the held entitlement goes back to remaining at once (otherwise it would only return when the reservation expires)
    const held = await this.prisma.dispensing.findFirst({ where: { id, orgId: user.orgId }, select: { entitlementReservationId: true } });
    if (held?.entitlementReservationId) await this.entitlement.release(held.entitlementReservationId, "PHARMACIST_CANCELLED");
    return this.get(user.orgId, id);
  }

  // ----------------------------------------------------------------------------------------------- dispense & pay
  async complete(user: AuthUser, id: string, input: { idempotencyKey: string; payments?: PaymentInput[]; customerAccountId?: string; prepaid?: boolean }) {
    // WP5: the entitlement is committed after every check and BEFORE any payment is captured (payment never authorises dispensing). If anything fails afterwards the quantity is put back.
    let committed: Committed | null = null;
    try {
      return await this.completeCore(user, id, input, async (d) => { committed = await this.entitlement.commit(d as never); });
    } catch (e) {
      if (committed) await this.entitlement.compensate(committed, user.userId).catch(() => undefined);
      throw e;
    }
  }

  private async completeCore(user: AuthUser, id: string, input: { idempotencyKey: string; payments?: PaymentInput[]; customerAccountId?: string; prepaid?: boolean }, beforeMoney: (d: Awaited<ReturnType<DispensingService["get"]>>) => Promise<void>) {
    const d = await this.get(user.orgId, id);
    if (d.status === "DISPENSED") {
      const sale = d.saleId ? await this.sales.getSale(user.orgId, d.saleId) : null;
      return { dispensing: d, sale, replayed: true };
    }
    if (d.status !== "SIGNED_OFF" || !d.pharmacistId || !d.signedOffAt) throw new DomainError("SIGNOFF_REQUIRED", "A pharmacist must sign off before dispensing", 409);
    if (d.prescription && rxExpired(d.prescription.validUntil)) throw new DomainError("RX_EXPIRED", "The prescription expired after sign-off; it cannot be dispensed", 409, { validUntil: d.prescription.validUntil });
    if (d.prescriptionId) await this.recheck.check(user.orgId, d.prescriptionId, "COMPLETE"); // P3-2: before any payment is captured or stock leaves
    const controlledLines = d.lines.filter((l) => l.drug && l.drug.controlledSchedule !== "NONE");
    if (controlledLines.length && !d.controlledIdCaptured) throw new DomainError("CONTROLLED_ID_REQUIRED", "Controlled medicine: patient ID capture required", 409);
    this.assertCollector(d, controlledLines.length > 0);

    await beforeMoney(d);
    const priced: PricedLine[] = d.lines.map((l) => ({ drugId: l.drugId, lotId: l.lotId, quantity: l.quantity, unitPrice: l.unitPrice, discount: D(0), vatRate: l.vatRate, vatAmount: this.vat(l.unitPrice.mul(l.quantity), l.vatRate), negative: false }));
    const totals = this.sales.totals(priced);
    const prepaid = !!input.prepaid || !!d.kiorlyOrderRef;
    let payments: Array<{ method: PaymentMethod; amount: Prisma.Decimal; reference?: string; status: string }>;
    let change = D(0);
    if (prepaid) payments = [{ method: "KIORLY_PREPAID", amount: totals.total, status: "CAPTURED" }];
    else {
      if (!input.payments?.length) throw new DomainError("PAYMENT_REQUIRED", "Payment is required to complete a dispensing", 402);
      const cap = await this.sales.capturePayments(user, `${input.idempotencyKey}`, totals.total, input.payments, input.customerAccountId, false, d.patientId ?? undefined);
      payments = cap.payments; change = cap.change;
    }
    const shift = await this.prisma.shift.findFirst({ where: { orgId: user.orgId, branchId: d.branchId, status: "OPEN" } });
    const credit = sum(payments.filter((p) => p.method === "CUSTOMER_CREDIT").map((p) => p.amount));

    try {
      const out = await this.prisma.$transaction(async (tx) => {
        // P0-3: serialise completions per prescription before anything else is touched (also gives a stable lock order: Rx, then lots)
        if (d.prescriptionId) {
          await tx.$queryRaw`SELECT id FROM "Prescription" WHERE id = ${d.prescriptionId} FOR UPDATE`;
          // P3-1: re-read AFTER the lock: a cancellation or replacement that committed first wins, nothing leaves the shop
          await this.assertRxNotWithdrawn(tx, user.orgId, d.prescriptionId);
        }
        const fresh = await tx.dispensing.findUniqueOrThrow({ where: { id } });
        if (fresh.status !== "SIGNED_OFF") throw new DomainError("BAD_STATE", `Dispensing is ${fresh.status}`, 409);
        // stock: free the reservation then post DISPENSE (the DB trigger re-checks lot status/expiry and the pharmacist sign-off)
        for (const l of d.lines) {
          await this.releaseReservation(tx, user, d.branchId, l.lotId, l.quantity, id);
          await this.ledger.post(tx, { orgId: user.orgId, branchId: d.branchId, lotId: l.lotId, type: "DISPENSE", quantity: l.quantity, performedBy: user.userId, refType: "Dispensing", refId: id });
        }
        if (credit.gt(0)) {
          const [acct] = await tx.$queryRaw<Array<{ balance: Prisma.Decimal; creditLimit: Prisma.Decimal }>>`SELECT balance, "creditLimit" FROM "CustomerAccount" WHERE id = ${input.customerAccountId} AND "orgId" = ${user.orgId} FOR UPDATE`;
          if (!acct || D(acct.balance).plus(credit).gt(acct.creditLimit)) throw new DomainError("CREDIT_LIMIT_EXCEEDED", "Customer credit limit would be exceeded", 402);
        }
        const sale = await this.sales.persist(tx, { user, branchId: d.branchId, shiftId: shift?.id ?? null, idempotencyKey: `rx:${id}`, lines: priced, payments, customerAccountId: input.customerAccountId, patientId: d.patientId ?? undefined, dispensingId: id, stockAlreadyPosted: true, channel: d.kiorlyOrderRef ? "KIORLY_ORDER" : "POS" });
        if (credit.gt(0)) {
          await tx.customerCreditEntry.create({ data: { orgId: user.orgId, accountId: input.customerAccountId!, kind: "CHARGE", amount: credit, saleId: sale.id, createdBy: user.userId } });
          await tx.customerAccount.update({ where: { id: input.customerAccountId! }, data: { balance: { increment: credit } } });
        }
        // controlled-substance log (append-only; the deferred DB trigger refuses DISPENSED without it)
        if (controlledLines.length) {
          const patient = await tx.patientRef.findUniqueOrThrow({ where: { id: d.patientId! } });
          if (!patient.nationalIdLast4) throw new DomainError("CONTROLLED_ID_REQUIRED", "Patient ID not on file", 409);
          for (const l of controlledLines) {
            await tx.controlledRegisterEntry.updateMany({ where: { refType: "Dispensing", refId: id, lotId: l.lotId, kind: "DISPENSE" }, data: { patientName: patient.displayName, patientIdLast4: patient.nationalIdLast4, prescriptionId: d.prescriptionId, prescriberLicenceNo: d.prescription?.prescriberLicenceNo } });
            await tx.controlledSubstanceLogEntry.create({
              data: { orgId: user.orgId, branchId: d.branchId, dispensingId: id, drugId: l.drugId, lotId: l.lotId, quantity: l.quantity, patientNationalIdLast4: patient.nationalIdLast4, patientNationalIdHash: patient.nationalIdHash, patientName: patient.displayName, prescriptionId: d.prescriptionId, prescriberLicenceNo: d.prescription?.prescriberLicenceNo, pharmacistId: d.pharmacistId! },
            });
          }
        }
        // Rx progress
        if (d.prescriptionId) {
          // P0-3: atomic conditional increment (never exceeds the authorised quantity; the DB CHECK is the last line of defence)
          const perLine = new Map<string, number>();
          for (const l of d.lines) if (l.prescriptionLineId) perLine.set(l.prescriptionLineId, (perLine.get(l.prescriptionLineId) ?? 0) + l.quantity);
          for (const [lineId, qty] of perLine) {
            const n = await tx.$executeRaw`UPDATE "PrescriptionLine" SET "qtyDispensed" = "qtyDispensed" + ${qty} WHERE id = ${lineId} AND "qtyDispensed" + ${qty} <= quantity`;
            if (n !== 1) throw new DomainError("EXCEEDS_PRESCRIBED", "The prescription line no longer has this quantity remaining (it was dispensed in the meantime)", 409, { lineId });
          }
          const lines = await tx.prescriptionLine.findMany({ where: { prescriptionId: d.prescriptionId } });
          const done = lines.every((x) => x.qtyDispensed >= x.quantity);
          const rxNow = await tx.prescription.findUniqueOrThrow({ where: { id: d.prescriptionId }, select: { refillsAllowed: true, refillsUsed: true, refillIntervalDays: true } });
          await tx.prescription.update({ where: { id: d.prescriptionId }, data: { status: done ? "DISPENSED" : "PARTIALLY_DISPENSED", ...(done && rxNow.refillsUsed < rxNow.refillsAllowed ? { nextRefillDueAt: new Date(Date.now() + (rxNow.refillIntervalDays ?? 30) * 86_400_000) } : {}) } });
        }
        const dispensedAt = new Date();
        await tx.dispensing.update({ where: { id }, data: { status: "DISPENSED", dispensedAt, saleId: sale.id } });
        await this.hooks.run(tx, { orgId: user.orgId, branchId: d.branchId, dispensingId: id, kiorlyOrderRef: d.kiorlyOrderRef, pharmacistId: d.pharmacistId!, signedOffAt: d.signedOffAt!, dispensedAt, saleId: sale.id, saleTotal: money(totals.total) });
        await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "dispense.complete", entityType: "Dispensing", entityId: id, meta: { saleId: sale.id, controlled: controlledLines.length, total: money(totals.total) } } });
        return sale.id;
      }, { timeout: 30_000 });
      return { dispensing: await this.get(user.orgId, id), sale: await this.sales.getSale(user.orgId, out), change: money(change), replayed: false };
    } catch (e) {
      for (const p of payments) if (p.reference && p.method !== "CASH") await this.psp.refund({ orgId: user.orgId, reference: p.reference, amount: money(p.amount), idempotencyKey: `${input.idempotencyKey}:compensate` }).catch(() => undefined);
      throw e;
    }
  }

  /** P0-3: lock the Rx lines (FOR UPDATE) and refuse when the committed remaining balance cannot cover the requested quantities. */
  private async assertBalanceLocked(tx: Prisma.TransactionClient, wanted: Array<{ lineId: string; quantity: number }>) {
    if (!wanted.length) return;
    const perLine = new Map<string, number>();
    for (const w of wanted) perLine.set(w.lineId, (perLine.get(w.lineId) ?? 0) + w.quantity);
    const ids = [...perLine.keys()].sort();
    const rows = await tx.$queryRaw<Array<{ id: string; quantity: number; qtyDispensed: number }>>`SELECT id, quantity, "qtyDispensed" FROM "PrescriptionLine" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
    for (const r of rows) {
      const remaining = r.quantity - r.qtyDispensed;
      if (remaining < (perLine.get(r.id) ?? 0)) throw new DomainError("EXCEEDS_PRESCRIBED", `Only ${Math.max(remaining, 0)} remaining on the prescription line`, 409, { lineId: r.id });
    }
  }

  private vat(gross: Prisma.Decimal, rate: Prisma.Decimal) {
    return rate.isZero() ? D(0) : gross.mul(rate).div(rate.plus(1)).toDecimalPlaces(2);
  }

  /** Counselling record (topics + notes) by the pharmacist; kept on the dispensing and on the customer's notes. Allowed until dispensed and as an addendum after. */
  async setCounselling(user: AuthUser, id: string, d: { notes: string; topics?: string[] }) {
    if (!isPharmacist(user)) throw new DomainError("PHARMACIST_REQUIRED", "Only a licensed pharmacist records counselling", 403);
    await this.credentials.assertPharmacistRight(user, "COUNSELLING"); // OB-26
    const disp = await this.get(user.orgId, id);
    if (disp.status === "CANCELLED") throw new DomainError("BAD_STATE", "Dispensing is cancelled", 409);
    await this.prisma.$transaction(async (tx) => {
      await tx.dispensing.update({ where: { id }, data: { counsellingNotes: d.notes, counsellingTopics: d.topics ?? [] } });
      if (disp.patientId) await tx.customerNote.create({ data: { orgId: user.orgId, patientId: disp.patientId, kind: "COUNSELLING", body: d.notes, refType: "Dispensing", refId: id, createdBy: user.userId } });
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "dispense.counselling", entityType: "Dispensing", entityId: id, meta: { topics: d.topics ?? [] } } });
    });
    return this.get(user.orgId, id);
  }

  /** Printable medication labels for a signed-off / dispensed dispensing (AR/EN). */
  async labelsHtml(orgId: string, id: string, lang: "ar" | "en") {
    const d = await this.get(orgId, id);
    if (!["SIGNED_OFF", "DISPENSED"].includes(d.status)) throw new DomainError("LABELS_NOT_READY", "Labels print after the pharmacist signs off", 409);
    const [tenant, branch, pharm, rx, rxLines, drugs] = await Promise.all([
      this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId } }), this.prisma.branch.findUnique({ where: { id: d.branchId } }), d.pharmacistId ? this.prisma.staffUser.findUnique({ where: { id: d.pharmacistId } }) : null,
      d.prescriptionId ? this.prisma.prescription.findUnique({ where: { id: d.prescriptionId }, include: { patient: { select: { displayName: true } } } }) : null,
      this.prisma.prescriptionLine.findMany({ where: { id: { in: d.lines.map((l) => l.prescriptionLineId).filter((x): x is string => !!x) } } }),
      this.prisma.drug.findMany({ where: { id: { in: d.lines.map((l) => l.drugId) } } }),
    ]);
    const patient = rx?.patient?.displayName ?? (d.patientId ? (await this.prisma.patientRef.findUnique({ where: { id: d.patientId } }))?.displayName : null) ?? "—";
    const dm = new Map(drugs.map((x) => [x.id, x])), rl = new Map(rxLines.map((x) => [x.id, x]));
    return renderRxLabelsHtml({
      pharmacy: tenant.name, branch: branch?.name ?? "", branchPhone: branch?.phone ?? null, licenceNo: branch?.licenceNo ?? null, rxNo: (d.prescriptionId ?? d.id).slice(-8).toUpperCase(), dispensedAt: d.dispensedAt ?? d.signedOffAt ?? new Date(),
      patient, refillsLeft: rx ? rx.refillsAllowed - rx.refillsUsed : null, prescriber: rx?.prescriberName ?? null, pharmacist: pharm?.displayName ?? null, pharmacistLicence: pharm?.pharmacistLicenceNo ?? null, counselling: d.counsellingNotes ?? null,
      lines: d.lines.map((l) => { const dr = dm.get(l.drugId); return { name: dr?.brandName ?? "", nameAr: dr?.brandNameAr ?? null, strength: dr?.strength ?? null, quantity: l.quantity, directions: l.prescriptionLineId ? rl.get(l.prescriptionLineId)?.directions ?? null : null, lotNumber: l.lot.lotNumber, expiryDate: l.lot.expiryDate, coldChain: !!dr?.coldChain, controlled: dr?.controlledSchedule !== "NONE", substituted: !!l.substitutedFromDrugId }; }),
    }, lang);
  }

  /** KPRX05 controlled-substance register for an auditor (never exposed to Kiorly). */
  async controlledRegister(orgId: string, q: { branchId?: string; from?: Date; to?: Date; skip: number; take: number }) {
    const where: Prisma.ControlledSubstanceLogEntryWhereInput = { orgId, ...(q.branchId ? { branchId: q.branchId } : {}), ...(q.from || q.to ? { loggedAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}) };
    const [items, total] = await Promise.all([this.prisma.controlledSubstanceLogEntry.findMany({ where, orderBy: { loggedAt: "desc" }, skip: q.skip, take: q.take }), this.prisma.controlledSubstanceLogEntry.count({ where })]);
    const drugs = await this.prisma.drug.findMany({ where: { id: { in: items.map((i) => i.drugId) } }, select: { id: true, brandName: true, controlledSchedule: true } });
    const dm = new Map(drugs.map((x) => [x.id, x]));
    return { total, items: items.map((i) => ({ ...i, drug: dm.get(i.drugId) })) };
  }
}

