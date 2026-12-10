import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { DomainError } from "../../common/errors";
import { D, money } from "../../common/money";
import { marketDayStart, marketToday } from "../../common/dates";
import { allocate, fromMinor, quote, toMinor, type FormularyRow } from "./insurance.core";

type Db = PrismaClient | Prisma.TransactionClient;
export interface InsuranceTender { payerId: string; planId: string; memberRef: string }
export interface SoldLine { drugId: string; quantity: number; unitPrice: { toString(): string }; discount: { toString(): string } }

const day = (d: Date) => d.toISOString().slice(0, 10);
const USABLE = ["ELIGIBLE", "PARTIAL"];

/** P07 quote for a cart (shared by the till preview and the sale): payer and patient shares, per line, with the reasons a line is not covered. */
export async function insuredQuote(db: Db, orgId: string, a: InsuranceTender & { patientId: string; lines: SoldLine[] }) {
  const payer = await db.payer.findFirst({ where: { id: a.payerId, orgId, active: true } });
  const plan = payer ? await db.payerPlan.findFirst({ where: { id: a.planId, payerId: payer.id, orgId, active: true } }) : null;
  if (!payer || !plan) throw new DomainError("INSURANCE_PAYER_UNKNOWN", "This insurer or plan is not set up (or is inactive) for this pharmacy", 422);
  const today = day(marketToday());
  const byDrug = new Map<string, { quantity: number; sold: number }>();
  for (const l of a.lines) { const c = byDrug.get(l.drugId) ?? { quantity: 0, sold: 0 }; c.quantity += l.quantity; c.sold += toMinor(D(l.unitPrice.toString()).mul(l.quantity).minus(l.discount.toString())); byDrug.set(l.drugId, c); }
  const drugIds = [...byDrug.keys()];
  const [formulary, elig, preauths, used] = await Promise.all([
    db.formularyEntry.findMany({ where: { orgId, payerId: payer.id, drugId: { in: drugIds } } }),
    db.insuranceEligibility.findFirst({ where: { orgId, patientId: a.patientId, payerId: payer.id, planId: plan.id }, orderBy: { checkedAt: "desc" } }),
    db.insurancePreauth.findMany({ where: { orgId, patientId: a.patientId, payerId: payer.id, planId: plan.id, status: { in: ["APPROVED", "PARTIALLY_APPROVED"] } } }),
    plan.annualLimit ? db.insurerClaim.aggregate({ where: { orgId, patientId: a.patientId, planId: plan.id, status: { notIn: ["REJECTED", "CANCELLED"] }, createdAt: { gte: marketDayStart(`${today.slice(0, 4)}-01-01`) } }, _sum: { amountClaimed: true } }) : null,
  ]);
  const eligibilityUsable = !!elig && USABLE.includes(elig.status) && elig.memberRef === a.memberRef && (!elig.validUntil || day(elig.validUntil) >= today);
  const covered = (drugId: string) => preauths.some((p) => (!p.validUntil || day(p.validUntil) >= today) && (p.items as Array<{ drugId: string; approvedMinor?: number }>).some((i) => i.drugId === drugId && (i.approvedMinor ?? 1) > 0));
  const rows: FormularyRow[] = formulary.map((f) => ({ drugId: f.drugId, planId: f.planId, status: f.status, contractedPrice: f.contractedPrice?.toString() ?? null, validFrom: day(f.validFrom), validTo: f.validTo ? day(f.validTo) : null }));
  const remaining = plan.annualLimit ? Math.max(0, toMinor(plan.annualLimit) - toMinor(used?._sum.amountClaimed ?? 0)) : undefined;
  // eligibility PARTIAL with a coverage percent narrows the plan coverage for this answer
  const coverageBps = elig && elig.status === "PARTIAL" && elig.coveragePercent != null ? Math.min(plan.coverageBps, elig.coveragePercent * 100) : plan.coverageBps;
  const q = quote({ lines: drugIds.map((d) => ({ drugId: d, quantity: byDrug.get(d)!.quantity, soldMinor: byDrug.get(d)!.sold })), formulary: rows, plan: { planRef: plan.id, coverageBps, copayMinor: toMinor(plan.copay), remainingLimitMinor: remaining }, payerRef: payer.id, on: today, preauthCovered: covered, eligibilityUsable });
  return { payer, plan, eligibility: elig, eligibilityUsable, quote: q, payerShare: fromMinor(q.payerMinor), patientShare: fromMinor(q.patientMinor), total: fromMinor(q.totalMinor) };
}

/**
 * Called by the sale (till or dispensing) inside its transaction when an INSURANCE tender is present: the tender must equal the payer share the server
 * computes, and a DRAFT claim for that share is created for the sale (one per sale and payer). The patient paid the rest at the till.
 */
export async function claimForInsuredSale(tx: Prisma.TransactionClient, a: { orgId: string; userId: string; saleId: string; branchId: string; patientId?: string | null; amount: { toString(): string }; tender: InsuranceTender; lines: SoldLine[] }) {
  if (!a.patientId) throw new DomainError("INSURANCE_PATIENT_REQUIRED", "An insured sale needs the customer", 400);
  const r = await insuredQuote(tx, a.orgId, { ...a.tender, patientId: a.patientId, lines: a.lines });
  const tender = toMinor(a.amount);
  if (tender !== r.quote.payerMinor) throw new DomainError("INSURANCE_SHARE_MISMATCH", `The insurer's share for this sale is ${r.payerShare}; the customer pays ${r.patientShare}`, 409, { payerShare: r.payerShare, patientShare: r.patientShare, problems: r.quote.lines.filter((l) => l.problems.length).map((l) => ({ drugId: l.drugId, problems: l.problems })) });
  const items = allocate(r.quote.payerMinor, r.quote.lines);
  const now = new Date().toISOString();
  const claim = await tx.insurerClaim.create({ data: { orgId: a.orgId, branchId: a.branchId, saleId: a.saleId, insurerName: r.payer.name, memberRef: a.tender.memberRef, amountClaimed: money(fromMinor(tender)), patientCopay: money(fromMinor(r.quote.patientMinor)), payerId: r.payer.id, planId: r.plan.id, patientId: a.patientId, eligibilityId: r.eligibility?.id ?? null, items, history: [{ status: "DRAFT", at: now, byRef: a.userId }], createdBy: a.userId } });
  await tx.auditLog.create({ data: { orgId: a.orgId, actorId: a.userId, action: "claim.create", entityType: "InsurerClaim", entityId: claim.id, meta: { amount: money(claim.amountClaimed), saleId: a.saleId, payerId: r.payer.id } } });
  return claim;
}
