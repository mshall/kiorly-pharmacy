import { Inject, Injectable } from "@nestjs/common";
import { orgMoney } from "../../common/org-money";
import { APPEALABLE, workQueues } from "./insurance-queues";
import { insuranceCore } from "@kiorex/engines";
import { PrismaService } from "../../prisma/prisma.service";
import { OutboxService } from "../../outbox/outbox.service";
import { DomainError, conflict, notFound } from "../../common/errors";
import { D, money } from "../../common/money";
import { addDays, marketDay, marketDayStart, marketToday } from "../../common/dates";
import { emitVerticalEvents } from "../../common/vertical-events";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import type { Prisma } from "../../generated/prisma/client";
import type { AuthUser } from "../../auth/auth-user";
import { adjudicationState, engineClaim, fromMinor, toMinor } from "./insurance.core";
import { insuredQuote, type InsuranceTender } from "./insured-sale";

const day = (d: Date) => d.toISOString().slice(0, 10);
const asDate = (s: string) => new Date(`${s}T00:00:00.000Z`);
type Item = { drugId: string; quantity: number; amountMinor: number; approvedMinor?: number };
const ins = <T>(fn: () => T): T => { try { return fn(); } catch (e) { if (e instanceof insuranceCore.InsuranceError) throw new DomainError(e.code, e.message, 422); throw e; } };

/**
 * S06 insurance core on the Pharmacy side and P07 formularies, contracted prices and TPA batches. Payers are MANUAL or MOCK only (REAL is refused by the
 * engine). Claims from insured sales are created by the sale itself (INSURANCE tender); this service batches, adjudicates (MOCK automatically, MANUAL
 * from the payer's answer), records remittance through the existing claim payments, and reports denials. No tax-authority content (ADR-011).
 */
@Injectable()
export class InsuranceService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(OutboxService) private readonly outbox: OutboxService, @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService) {}

  // ---------- registry
  async createPayer(u: AuthUser, d: { code: string; name: string; kind?: string; mode: string }) {
    ins(() => insuranceCore.assertPayerMode(d.mode as insuranceCore.PayerMode));
    const currency = (await this.prisma.tenant.findUniqueOrThrow({ where: { id: u.orgId }, select: { marketCode: true } })).marketCode === "SA" ? "SAR" : "EGP";
    try {
      const p = await this.prisma.payer.create({ data: { orgId: u.orgId, code: d.code.trim().toUpperCase(), name: d.name.trim(), kind: d.kind ?? "INSURER", mode: d.mode, currency } });
      await this.audit(u, "insurance.payer_created", "Payer", p.id, { mode: d.mode });
      return p;
    } catch (e) { if ((e as { code?: string }).code === "P2002") throw conflict("PAYER_EXISTS", "A payer with this code already exists"); throw e; }
  }
  async createPlan(u: AuthUser, payerId: string, d: { code: string; name: string; coverageBps: number; copay?: string; annualLimit?: string }) {
    await this.payer(u, payerId);
    try {
      const p = await this.prisma.payerPlan.create({ data: { orgId: u.orgId, payerId, code: d.code.trim().toUpperCase(), name: d.name.trim(), coverageBps: d.coverageBps, copay: d.copay ?? "0", annualLimit: d.annualLimit } });
      await this.audit(u, "insurance.plan_created", "PayerPlan", p.id, { coverageBps: d.coverageBps });
      return { ...p, copay: money(p.copay), annualLimit: p.annualLimit == null ? null : money(p.annualLimit) };
    } catch (e) { if ((e as { code?: string }).code === "P2002") throw conflict("PLAN_EXISTS", "This payer already has a plan with this code"); throw e; }
  }
  async setActive(u: AuthUser, kind: "payer" | "plan", id: string, active: boolean) {
    const n = kind === "payer" ? await this.prisma.payer.updateMany({ where: { id, orgId: u.orgId }, data: { active } }) : await this.prisma.payerPlan.updateMany({ where: { id, orgId: u.orgId }, data: { active } });
    if (!n.count) throw notFound(kind === "payer" ? "Payer" : "Plan", id);
    await this.audit(u, `insurance.${kind}_${active ? "activated" : "deactivated"}`, kind === "payer" ? "Payer" : "PayerPlan", id);
    return { ok: true };
  }
  async registry(u: AuthUser) {
    const [payers, plans] = await Promise.all([this.prisma.payer.findMany({ where: { orgId: u.orgId }, orderBy: { name: "asc" } }), this.prisma.payerPlan.findMany({ where: { orgId: u.orgId }, orderBy: { name: "asc" } })]);
    return payers.map((p) => ({ ...p, plans: plans.filter((x) => x.payerId === p.id).map((x) => ({ ...x, copay: money(x.copay), annualLimit: x.annualLimit == null ? null : money(x.annualLimit) })) }));
  }
  private async payer(u: AuthUser, id: string) {
    const p = await this.prisma.payer.findFirst({ where: { id, orgId: u.orgId } });
    if (!p) throw notFound("Payer", id);
    return p;
  }

  /** P07 formulary row: coverage status and contracted price for a medicine, payer-wide or for one plan, valid from a date. A new row for the same scope closes the previous one. */
  async setFormulary(u: AuthUser, payerId: string, d: { drugId: string; planId?: string; status: string; contractedPrice?: string; validFrom?: string }) {
    await this.payer(u, payerId);
    if (d.planId && !(await this.prisma.payerPlan.findFirst({ where: { id: d.planId, payerId, orgId: u.orgId } }))) throw notFound("Plan", d.planId);
    if (!(await this.prisma.drug.findFirst({ where: { id: d.drugId, OR: [{ orgId: u.orgId }, { orgId: null }] }, select: { id: true } }))) throw notFound("Drug", d.drugId);
    if (d.status !== "EXCLUDED" && !d.contractedPrice) throw new DomainError("CONTRACTED_PRICE_REQUIRED", "A covered medicine needs the contracted price (never assumed zero)", 422);
    const from = d.validFrom ?? day(marketToday());
    return this.prisma.$transaction(async (tx) => {
      const prev = new Date(asDate(from).getTime() - 86_400_000);
      await tx.formularyEntry.updateMany({ where: { orgId: u.orgId, payerId, drugId: d.drugId, planId: d.planId ?? null, validFrom: { lt: asDate(from) }, OR: [{ validTo: null }, { validTo: { gte: asDate(from) } }] }, data: { validTo: prev } });
      await tx.formularyEntry.deleteMany({ where: { orgId: u.orgId, payerId, drugId: d.drugId, planId: d.planId ?? null, validFrom: asDate(from) } });
      const r = await tx.formularyEntry.create({ data: { orgId: u.orgId, payerId, planId: d.planId ?? null, drugId: d.drugId, status: d.status, contractedPrice: d.status === "EXCLUDED" ? null : d.contractedPrice, validFrom: asDate(from), createdBy: u.userId } });
      await tx.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "insurance.formulary_set", entityType: "FormularyEntry", entityId: r.id, meta: { status: d.status, price: d.contractedPrice ?? null, from } } });
      return { ...r, contractedPrice: r.contractedPrice == null ? null : money(r.contractedPrice) };
    });
  }
  async formulary(u: AuthUser, payerId: string) {
    await this.payer(u, payerId);
    const rows = await this.prisma.formularyEntry.findMany({ where: { orgId: u.orgId, payerId }, orderBy: [{ drugId: "asc" }, { validFrom: "desc" }], take: 1000 });
    const drugs = await this.prisma.drug.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.drugId))] } }, select: { id: true, brandName: true, brandNameAr: true, strength: true } });
    return rows.map((r) => ({ ...r, contractedPrice: r.contractedPrice == null ? null : money(r.contractedPrice), validFrom: day(r.validFrom), validTo: r.validTo ? day(r.validTo) : null, drug: drugs.find((x) => x.id === r.drugId) ?? null }));
  }

  // ---------- eligibility and pre-authorisation
  async eligibility(u: AuthUser, d: { patientId: string; payerId: string; planId: string; memberRef: string; manual?: { status: string; coveragePercent?: number; copay?: string }; validUntil?: string }) {
    const payer = await this.payer(u, d.payerId);
    const plan = await this.prisma.payerPlan.findFirst({ where: { id: d.planId, payerId: payer.id, orgId: u.orgId } });
    if (!plan) throw notFound("Plan", d.planId);
    if (!(await this.prisma.patientRef.findFirst({ where: { id: d.patientId, orgId: u.orgId }, select: { id: true } }))) throw notFound("Customer", d.patientId);
    const r = ins(() => insuranceCore.recordEligibility({ checkId: "c", product: "PHARMACY", orgRef: u.orgId, patientRef: d.patientId, payer: { payerRef: payer.id, mode: payer.mode as insuranceCore.PayerMode, planRef: plan.id, memberRef: d.memberRef }, checkedAt: new Date().toISOString(),
      ...(payer.mode === "MANUAL" ? { manual: d.manual ? { status: d.manual.status as insuranceCore.EligibilityStatus, coveragePercent: d.manual.coveragePercent, copayMinor: d.manual.copay ? toMinor(d.manual.copay) : undefined } : undefined } : {}),
      plan: { planRef: plan.id, name: plan.name, coverageBps: plan.coverageBps, copayMinor: toMinor(plan.copay) } }));
    const row = await this.prisma.insuranceEligibility.create({ data: { orgId: u.orgId, patientId: d.patientId, payerId: payer.id, planId: plan.id, memberRef: d.memberRef, status: r.status, coveragePercent: r.coveragePercent ?? null, copay: r.copayMinor != null ? fromMinor(r.copayMinor) : null, validUntil: d.validUntil ? asDate(d.validUntil) : asDate(day(marketToday())), mode: payer.mode, checkedBy: u.userId } });
    await this.audit(u, "insurance.eligibility", "InsuranceEligibility", row.id, { status: r.status, mode: payer.mode });
    return { ...row, copay: row.copay == null ? null : money(row.copay), usable: ["ELIGIBLE", "PARTIAL"].includes(r.status) };
  }

  async createPreauth(u: AuthUser, d: { patientId: string; payerId: string; planId: string; memberRef: string; items: Array<{ drugId: string; quantity: number; amount: string }> }) {
    await this.payer(u, d.payerId);
    if (!(await this.prisma.payerPlan.findFirst({ where: { id: d.planId, payerId: d.payerId, orgId: u.orgId } }))) throw notFound("Plan", d.planId);
    if (!(await this.prisma.patientRef.findFirst({ where: { id: d.patientId, orgId: u.orgId }, select: { id: true } }))) throw notFound("Customer", d.patientId);
    const items: Item[] = d.items.map((i) => ({ drugId: i.drugId, quantity: i.quantity, amountMinor: toMinor(i.amount) }));
    const p = await this.prisma.insurancePreauth.create({ data: { orgId: u.orgId, patientId: d.patientId, payerId: d.payerId, planId: d.planId, memberRef: d.memberRef, items, history: [{ status: "DRAFT", at: new Date().toISOString(), byRef: u.userId }], createdBy: u.userId } });
    await this.audit(u, "insurance.preauth_created", "InsurancePreauth", p.id);
    return p;
  }

  /** Moves a pre-authorisation with the engine's state machine (submit, review, the payer's answer per item, cancel). */
  async movePreauth(u: AuthUser, id: string, d: { to: string; payerReference?: string; approved?: string[]; validUntil?: string }) {
    const p = await this.prisma.insurancePreauth.findFirst({ where: { id, orgId: u.orgId } });
    if (!p) throw notFound("Pre-authorisation", id);
    const payer = await this.payer(u, p.payerId);
    const items = p.items as Item[];
    const engine = ins(() => insuranceCore.movePreauth({ preauthId: p.id, product: "PHARMACY", orgRef: u.orgId, patientRef: p.patientId, payer: { payerRef: payer.id, mode: payer.mode as insuranceCore.PayerMode }, items: items.map((i) => ({ serviceRef: i.drugId, quantity: i.quantity, amountMinor: i.amountMinor })), currency: payer.currency, status: p.status as insuranceCore.PreauthStatus, updatedAt: p.updatedAt.toISOString(), history: p.history as never },
      d.to as insuranceCore.PreauthStatus, new Date().toISOString(), { byRef: u.userId, payerReference: d.payerReference, approvedMinor: d.approved?.map(toMinor), validUntil: d.validUntil }));
    const next: Item[] = items.map((i, k) => ({ ...i, ...(engine.items[k]?.approvedMinor !== undefined ? { approvedMinor: engine.items[k]!.approvedMinor } : {}) }));
    const n = await this.prisma.insurancePreauth.updateMany({ where: { id, status: p.status }, data: { status: engine.status, items: next, history: engine.history as never, payerReference: engine.payerReference ?? p.payerReference, validUntil: engine.validUntil ? asDate(engine.validUntil.slice(0, 10)) : p.validUntil } });
    if (!n.count) throw conflict("PREAUTH_CHANGED", "The pre-authorisation changed meanwhile; reload");
    await this.audit(u, "insurance.preauth_moved", "InsurancePreauth", id, { from: p.status, to: engine.status });
    await this.event(u.orgId, "PREAUTHORISATION", engine as never, id);
    return this.prisma.insurancePreauth.findUniqueOrThrow({ where: { id } });
  }
  async preauths(u: AuthUser, q: { patientId?: string; status?: string }) {
    return this.prisma.insurancePreauth.findMany({ where: { orgId: u.orgId, ...(q.patientId ? { patientId: q.patientId } : {}), ...(q.status ? { status: q.status } : {}) }, orderBy: { updatedAt: "desc" }, take: 200 });
  }

  /** Till preview: payer and patient share for a cart at shelf prices (the sale recomputes it and refuses a different INSURANCE tender). */
  async quote(u: AuthUser, d: InsuranceTender & { patientId: string; branchId: string; lines: Array<{ drugId: string; quantity: number; unitPrice: string; discount?: string }> }) {
    const r = await insuredQuote(this.prisma, u.orgId, { ...d, lines: d.lines.map((l) => ({ drugId: l.drugId, quantity: l.quantity, unitPrice: l.unitPrice, discount: l.discount ?? "0" })) });
    return { payer: { id: r.payer.id, name: r.payer.name, mode: r.payer.mode }, plan: { id: r.plan.id, name: r.plan.name }, eligibilityUsable: r.eligibilityUsable, eligibility: r.eligibility ? { status: r.eligibility.status, checkedAt: r.eligibility.checkedAt } : null, total: r.total, payerShare: r.payerShare, patientShare: r.patientShare, limitedBy: r.quote.limitedBy, lines: r.quote.lines.map((l) => ({ drugId: l.drugId, quantity: l.quantity, sold: fromMinor(l.soldMinor), billable: fromMinor(l.billableMinor), contractedUnit: l.contractedUnitMinor == null ? null : fromMinor(l.contractedUnitMinor), formulary: l.formulary, covered: l.covered, problems: l.problems })) };
  }

  // ---------- claims, batches, adjudication, denials
  async claims(u: AuthUser, q: { payerId?: string; status?: string; batchId?: string }) {
    const rows = await this.prisma.insurerClaim.findMany({ where: { orgId: u.orgId, payerId: q.payerId ?? { not: null }, ...(q.status ? { status: q.status as never } : {}), ...(q.batchId ? { batchId: q.batchId } : {}) }, orderBy: { createdAt: "desc" }, take: 500 });
    return rows.map((c) => ({ ...c, amountClaimed: money(c.amountClaimed), patientCopay: money(c.patientCopay), approvedAmount: c.approvedAmount == null ? null : money(c.approvedAmount), paidAmount: money(c.paidAmount) }));
  }

  /** P07 TPA batch: every DRAFT claim of the payer created in the period is SUBMITTED together under one reference. Idempotent on the reference. */
  async createBatch(u: AuthUser, d: { payerId: string; periodFrom: string; periodTo: string; reference: string }) {
    const payer = await this.payer(u, d.payerId);
    if (d.periodFrom > d.periodTo) throw new DomainError("PERIOD_INVALID", "The period starts after it ends", 422);
    const existing = await this.prisma.claimBatch.findUnique({ where: { orgId_payerId_reference: { orgId: u.orgId, payerId: payer.id, reference: d.reference } } });
    if (existing) return { batch: { ...existing, total: money(existing.total) }, replayed: true };
    const at = new Date().toISOString();
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Payer" WHERE id = ${payer.id} FOR UPDATE`;
      const claims = await tx.insurerClaim.findMany({ where: { orgId: u.orgId, payerId: payer.id, status: "DRAFT", batchId: null, createdAt: { gte: marketDayStart(d.periodFrom), lt: marketDayStart(day(addDays(asDate(d.periodTo), 1))) } } });
      if (!claims.length) throw new DomainError("BATCH_EMPTY", "No draft claims for this payer in the period", 422);
      const total = claims.reduce((a, c) => a.plus(c.amountClaimed), D(0));
      const batch = await tx.claimBatch.create({ data: { orgId: u.orgId, payerId: payer.id, periodFrom: asDate(d.periodFrom), periodTo: asDate(d.periodTo), reference: d.reference, claimCount: claims.length, total, createdBy: u.userId } });
      for (const c of claims) {
        if (!insuranceCore.canMoveClaim(c.status as insuranceCore.ClaimStatus, "SUBMITTED")) continue;
        await tx.insurerClaim.update({ where: { id: c.id }, data: { status: "SUBMITTED", submittedAt: new Date(at), submissionRef: d.reference, batchId: batch.id, history: [...(c.history as unknown[]), { status: "SUBMITTED", at, byRef: u.userId }] as never } });
        await this.event(u.orgId, "CLAIM", engineClaim({ ...c, status: "SUBMITTED" }, payer.mode, payer.currency), c.id, tx);
      }
      await tx.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "insurance.batch_submitted", entityType: "ClaimBatch", entityId: batch.id, meta: { claims: claims.length, total: money(total), reference: d.reference } } });
      return { batch: { ...batch, total: money(batch.total) }, replayed: false };
    });
    return result;
  }
  async batches(u: AuthUser, payerId?: string) {
    const rows = await this.prisma.claimBatch.findMany({ where: { orgId: u.orgId, ...(payerId ? { payerId } : {}) }, orderBy: { createdAt: "desc" }, take: 100 });
    return rows.map((b) => ({ ...b, total: money(b.total), periodFrom: day(b.periodFrom), periodTo: day(b.periodTo) }));
  }

  /** Batch file for the TPA (CSV, formula-safe): one row per claim item with member number, medicine and amounts. Staff upload or send it; nothing is transmitted. */
  async batchCsv(u: AuthUser, batchId: string) {
    const b = await this.prisma.claimBatch.findFirst({ where: { id: batchId, orgId: u.orgId } });
    if (!b) throw notFound("Batch", batchId);
    const claims = await this.prisma.insurerClaim.findMany({ where: { batchId, orgId: u.orgId }, orderBy: { createdAt: "asc" } });
    const drugIds = [...new Set(claims.flatMap((c) => ((c.items ?? []) as Item[]).map((i) => i.drugId)))];
    const drugs = new Map((await this.prisma.drug.findMany({ where: { id: { in: drugIds } }, select: { id: true, brandName: true, gtin: true } })).map((d) => [d.id, d]));
    const cell = (v: unknown) => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rows = [["batch", "claim", "date", "member", "medicine", "gtin", "quantity", "claimed"]];
    for (const c of claims) for (const i of (c.items ?? []) as Item[]) rows.push([b.reference, c.id, marketDay(c.createdAt), c.memberRef, drugs.get(i.drugId)?.brandName ?? i.drugId, drugs.get(i.drugId)?.gtin ?? "", String(i.quantity), fromMinor(i.amountMinor)]);
    return "﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
  }

  /** The payer's answer per claim item (MANUAL payers): all approved, some (PARTIALLY_APPROVED) or none (REJECTED, with the payer's code). */
  async adjudicate(u: AuthUser, claimId: string, d: { approved: string[]; rejectionCode?: string; note?: string }) {
    const c = await this.claim(u, claimId);
    const payer = await this.payer(u, c.payerId!);
    return this.applyAdjudication(u, c, payer, d.approved.map(toMinor), d.rejectionCode, d.note);
  }

  /** MOCK payers only: the engine's deterministic decision for every SUBMITTED claim of a batch. */
  async mockAdjudicate(u: AuthUser, batchId: string) {
    const b = await this.prisma.claimBatch.findFirst({ where: { id: batchId, orgId: u.orgId } });
    if (!b) throw notFound("Batch", batchId);
    const payer = await this.payer(u, b.payerId);
    if (payer.mode !== "MOCK") throw new DomainError("PAYER_NOT_MOCK", "Only a MOCK payer answers automatically; record a real payer's answer by hand", 409);
    const claims = await this.prisma.insurerClaim.findMany({ where: { batchId, orgId: u.orgId, status: { in: ["SUBMITTED", "IN_REVIEW"] } } });
    let n = 0;
    for (const c of claims) { const m = insuranceCore.mockAdjudication(engineClaim(c, payer.mode, payer.currency)); await this.applyAdjudication(u, c, payer, m.approvedMinor, m.rejectionCode, "mock payer decision (not a real payer)"); n++; }
    return { adjudicated: n };
  }

  private async applyAdjudication(u: AuthUser, c: Awaited<ReturnType<InsuranceService["claim"]>>, payer: { mode: string; currency: string }, approvedMinor: number[], rejectionCode?: string, note?: string) {
    const items = (c.items ?? []) as Item[];
    const s = ins(() => adjudicationState(items, approvedMinor));
    // Prefer the specific rejection-code error over a generic transition refusal when the payer
    // answer is a full denial without a code (test + desk both expect REJECTION_CODE_REQUIRED).
    if (s.status === "REJECTED" && !rejectionCode) throw new DomainError("REJECTION_CODE_REQUIRED", "Record the payer's rejection code", 422);
    if (!insuranceCore.canMoveClaim(c.status as insuranceCore.ClaimStatus, s.status)) throw conflict("BAD_TRANSITION", `${c.status} -> ${s.status} is not allowed`);
    const at = new Date().toISOString();
    const n = await this.prisma.insurerClaim.updateMany({ where: { id: c.id, status: c.status }, data: { status: s.status, approvedAmount: money(fromMinor(s.total)), items: items.map((i, k) => ({ ...i, approvedMinor: s.approvedMinor[k] })), rejectionCode: s.status === "REJECTED" ? rejectionCode : null, rejectionReason: s.status === "REJECTED" ? note ?? rejectionCode : null, responseNote: note, dueAt: s.status === "REJECTED" ? null : new Date(Date.now() + 30 * 86_400_000), resolvedAt: s.status === "REJECTED" ? new Date() : null, history: [...(c.history as unknown[]), { status: s.status, at, byRef: u.userId }] as never } });
    if (!n.count) throw conflict("CLAIM_CHANGED", "The claim changed meanwhile; reload");
    await this.audit(u, `claim.${s.status.toLowerCase()}`, "InsurerClaim", c.id, { approved: fromMinor(s.total), code: rejectionCode ?? null });
    const fresh = await this.prisma.insurerClaim.findUniqueOrThrow({ where: { id: c.id } });
    await this.event(u.orgId, "CLAIM", engineClaim(fresh, payer.mode, payer.currency), c.id);
    return { ...fresh, amountClaimed: money(fresh.amountClaimed), approvedAmount: fresh.approvedAmount == null ? null : money(fresh.approvedAmount), paidAmount: money(fresh.paidAmount) };
  }

  appeals(u: AuthUser, claimId: string) { return this.prisma.claimAppeal.findMany({ where: { orgId: u.orgId, claimId }, orderBy: { filedAt: "desc" } }); }

  /** Records that the payer's answer is disputed. No amount changes: what the payer then decides is recorded on the claim as usual. */
  async fileAppeal(u: AuthUser, claimId: string, reason: string) {
    const c = await this.claim(u, claimId);
    if (!APPEALABLE.includes(c.status)) throw conflict("CLAIM_NOT_APPEALABLE", "Only a rejected or partly approved claim can be appealed");
    if (await this.prisma.claimAppeal.findFirst({ where: { orgId: u.orgId, claimId: c.id, outcome: null } })) throw conflict("APPEAL_ALREADY_OPEN", "An appeal for this claim is already open");
    // the unique index on open appeals settles two filings at the same moment
    const a = await this.prisma.claimAppeal.create({ data: { orgId: u.orgId, claimId: c.id, reason, filedBy: u.userId } }).catch(() => { throw conflict("APPEAL_ALREADY_OPEN", "An appeal for this claim is already open"); });
    await this.audit(u, "claim.appeal_filed", "InsurerClaim", c.id, { appealId: a.id });
    return a;
  }

  async decideAppeal(u: AuthUser, id: string, outcome: "UPHELD" | "OVERTURNED" | "WITHDRAWN", note?: string) {
    const done = await this.prisma.claimAppeal.updateMany({ where: { id, orgId: u.orgId, outcome: null }, data: { outcome, outcomeNote: note ?? null, decidedBy: u.userId, decidedAt: new Date() } });
    if (!done.count) throw conflict("APPEAL_NOT_OPEN", "This appeal is not open");
    const a = await this.prisma.claimAppeal.findFirstOrThrow({ where: { id, orgId: u.orgId } });
    await this.audit(u, "claim.appeal_decided", "InsurerClaim", a.claimId, { appealId: id, outcome });
    return a;
  }

  /** A corrected claim for a rejected one: new DRAFT linked to the original (which stays REJECTED). */
  async resubmit(u: AuthUser, claimId: string, d: { items?: Array<{ drugId: string; quantity: number; amount: string }>; note?: string }) {
    const c = await this.claim(u, claimId);
    if (c.status !== "REJECTED") throw conflict("BAD_TRANSITION", "Only a rejected claim can be corrected and sent again");
    if (await this.prisma.insurerClaim.findFirst({ where: { orgId: u.orgId, resubmissionOf: c.id }, select: { id: true } })) throw conflict("ALREADY_RESUBMITTED", "A corrected claim already exists for this one");
    const items: Item[] = d.items ? d.items.map((i) => ({ drugId: i.drugId, quantity: i.quantity, amountMinor: toMinor(i.amount) })) : ((c.items ?? []) as Item[]).map(({ approvedMinor: _a, ...i }) => i);
    const total = items.reduce((a, i) => a + i.amountMinor, 0);
    if (total <= 0 || total > toMinor(c.amountClaimed)) throw new DomainError("INVALID_AMOUNT", "A corrected claim must be positive and not above the original claim", 422);
    const fresh = await this.prisma.insurerClaim.create({ data: { orgId: u.orgId, branchId: c.branchId, insurerName: c.insurerName, memberRef: c.memberRef, policyNo: c.policyNo, amountClaimed: money(fromMinor(total)), patientCopay: c.patientCopay, payerId: c.payerId, planId: c.planId, patientId: c.patientId, eligibilityId: c.eligibilityId, items, resubmissionOf: c.id, responseNote: d.note, history: [{ status: "DRAFT", at: new Date().toISOString(), byRef: u.userId }], createdBy: u.userId } });
    await this.audit(u, "claim.resubmitted", "InsurerClaim", fresh.id, { of: c.id });
    return fresh;
  }

  /** Denials and remittance per payer currency (engine denialSummary): rejected by code, partial denials, short payments, outstanding. */
  /** What the claims desk has to act on, oldest first. */
  async queues(u: AuthUser) {
    const branch = u.branchId ? { branchId: u.branchId } : {};
    // ponytail: newest 5000 claims; page when a pharmacy outgrows it
    const appeals = await this.prisma.claimAppeal.findMany({ where: { orgId: u.orgId, outcome: null } });
    const [payers, claims, preauths, { currency }] = await Promise.all([this.prisma.payer.findMany({ where: { orgId: u.orgId } }), this.prisma.insurerClaim.findMany({ where: { orgId: u.orgId, ...branch }, orderBy: { createdAt: "desc" }, take: 5000 }), this.prisma.insurancePreauth.findMany({ where: { orgId: u.orgId }, orderBy: { createdAt: "desc" }, take: 2000 }), orgMoney(this.prisma, u.orgId)]);
    const payer = new Map(payers.map((p) => [p.id, p]));
    const minor = (v: Parameters<typeof money>[0] | null) => (v == null ? null : Math.round(Number(money(v)) * 100));
    return workQueues(claims.map((c) => ({ claimId: c.id, payerRef: payer.get(c.payerId ?? "")?.name ?? c.insurerName, currency: payer.get(c.payerId ?? "")?.currency ?? currency, status: c.status, totalMinor: minor(c.amountClaimed)!, approvedMinor: minor(c.approvedAmount), paidMinor: minor(c.paidAmount), since: (c.status === "DRAFT" ? c.createdAt : c.resolvedAt ?? c.submittedAt ?? c.createdAt).toISOString() })),
      preauths.map((r) => ({ id: r.id, payerRef: payer.get(r.payerId)?.name ?? r.payerId, status: r.status, since: r.createdAt.toISOString() })), marketToday().toISOString().slice(0, 10),
      appeals.flatMap((a) => { const c = claims.find((x) => x.id === a.claimId); return c ? [{ id: c.id, payerRef: payer.get(c.payerId ?? "")?.name ?? c.insurerName, status: c.status, since: a.filedAt.toISOString() }] : []; }));
  }

  async denials(u: AuthUser, payerId?: string) {
    const payers = await this.prisma.payer.findMany({ where: { orgId: u.orgId, ...(payerId ? { id: payerId } : {}) } });
    const rows = await this.prisma.insurerClaim.findMany({ where: { orgId: u.orgId, payerId: { in: payers.map((p) => p.id) } }, take: 5000 });
    return payers.map((p) => { const s = insuranceCore.denialSummary(rows.filter((c) => c.payerId === p.id).map((c) => engineClaim(c, p.mode, p.currency)), p.currency); return { payerId: p.id, payer: p.name, currency: p.currency, rejected: { count: s.rejected.count, amount: fromMinor(s.rejected.amountMinor), byCode: Object.fromEntries(Object.entries(s.rejected.byCode).map(([k, v]) => [k, { count: v.count, amount: fromMinor(v.amountMinor) }])) }, partial: { count: s.partial.count, denied: fromMinor(s.partial.deniedMinor) }, shortPaid: { count: s.shortPaid.count, short: fromMinor(s.shortPaid.shortMinor) }, outstanding: fromMinor(s.outstandingMinor) }; });
  }

  private async claim(u: AuthUser, id: string) {
    const c = await this.prisma.insurerClaim.findFirst({ where: { id, orgId: u.orgId } });
    if (!c) throw notFound("Claim", id);
    if (!c.payerId) throw new DomainError("CLAIM_NOT_STRUCTURED", "This claim was recorded before the payer registry; use the basic claim actions", 409);
    return c;
  }
  private async audit(u: AuthUser, action: string, entityType: string, entityId: string, meta?: Record<string, unknown>) { await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action, entityType, entityId, meta: (meta ?? {}) as never } }); }
  private async event(orgId: string, stage: "PREAUTHORISATION" | "CLAIM", r: insuranceCore.InsuranceClaim | insuranceCore.Preauthorisation, id: string, tx?: Prisma.TransactionClient) {
    if (!emitVerticalEvents(this.flags, { orgId })) return;
    const data = insuranceCore.claimStateChangedData(stage, r);
    await this.outbox.enqueue({ orgId, type: "InsuranceClaimStateChanged", aggregateType: "InsuranceClaim", aggregateId: id, dedupeKey: `ins:${id}:${String(data.status)}:${String(data.changedAt)}`, data }, tx);
  }
}
