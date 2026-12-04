import { insuranceCore } from "@kiorex/engines";

export type Minor = number;
export const toMinor = (v: string | number | { toString(): string }): Minor => Math.round(Number(v.toString()) * 100);
export const fromMinor = (m: Minor): string => (m / 100).toFixed(2);

export interface FormularyRow { drugId: string; planId: string | null; status: string; contractedPrice: string | null; validFrom: string; validTo: string | null }
export interface QuoteLine { drugId: string; quantity: number; /** what the line is sold for at the till (after discounts), minor units */ soldMinor: Minor }
export interface QuotePlan { planRef: string; coverageBps: number; copayMinor: Minor; remainingLimitMinor?: Minor }
export interface QuoteResultLine { drugId: string; quantity: number; soldMinor: Minor; billableMinor: Minor; formulary: "COVERED" | "PREAUTH" | "EXCLUDED" | "NOT_LISTED"; contractedUnitMinor: Minor | null; covered: boolean; problems: string[] }

/** The formulary row in force on a date: a plan row wins over a payer-wide row (same rule as the engine's price lists). */
export function formularyFor(rows: FormularyRow[], drugId: string, planId: string, on: string): FormularyRow | null {
  const live = rows.filter((r) => r.drugId === drugId && r.validFrom <= on && (!r.validTo || r.validTo >= on)).sort((a, b) => b.validFrom.localeCompare(a.validFrom));
  return live.find((r) => r.planId === planId) ?? live.find((r) => r.planId === null) ?? null;
}

/**
 * P07 insured quote (pure). Billable amount per line = the contracted price x quantity when the payer has one (never above what the line is sold for),
 * otherwise the sold amount (flagged NO_CONTRACTED_PRICE). EXCLUDED and unlisted medicines are not covered; PREAUTH ones need an approved
 * pre-authorisation that covers them. The payer share is the engine's splitShare over the covered billable total, with the plan copay once and the
 * remaining annual limit; the patient pays everything else, so payer + patient always equals the sale total exactly.
 */
export function quote(i: { lines: QuoteLine[]; formulary: FormularyRow[]; plan: QuotePlan; payerRef: string; on: string; preauthCovered: (drugId: string) => boolean; eligibilityUsable: boolean }) {
  const registry = new insuranceCore.PayerRegistry();
  registry.addPayer({ orgRef: "o", payerRef: i.payerRef, name: i.payerRef, mode: "MANUAL", currency: "XXX", active: true, plans: [{ planRef: i.plan.planRef, name: i.plan.planRef, coverageBps: i.plan.coverageBps }] });
  const out: QuoteResultLine[] = i.lines.map((l) => {
    const f = formularyFor(i.formulary, l.drugId, i.plan.planRef, i.on);
    const problems: string[] = [];
    const status = (f?.status ?? "NOT_LISTED") as QuoteResultLine["formulary"];
    let contracted: Minor | null = null;
    if (f?.contractedPrice) {
      registry.setPriceList({ orgRef: "o", payerRef: i.payerRef, planRef: f.planId ?? undefined, currency: "XXX", entries: [{ serviceRef: l.drugId, priceMinor: toMinor(f.contractedPrice), validFrom: f.validFrom, validTo: f.validTo ?? undefined }] });
      contracted = registry.contractedPrice({ orgRef: "o", payerRef: i.payerRef, planRef: i.plan.planRef, serviceRef: l.drugId, on: i.on })?.priceMinor ?? null;
    }
    if (contracted === null && status !== "EXCLUDED" && status !== "NOT_LISTED") problems.push("NO_CONTRACTED_PRICE");
    const billable = contracted === null ? l.soldMinor : Math.min(contracted * l.quantity, l.soldMinor);
    if (contracted !== null && contracted * l.quantity < l.soldMinor) problems.push("PATIENT_PAYS_PRICE_DIFFERENCE");
    let covered = status === "COVERED" || status === "PREAUTH";
    if (status === "EXCLUDED") problems.push("SERVICE_EXCLUDED");
    if (status === "NOT_LISTED") problems.push("NOT_ON_FORMULARY");
    if (status === "PREAUTH" && !i.preauthCovered(l.drugId)) { covered = false; problems.push("PREAUTH_MISSING"); }
    return { drugId: l.drugId, quantity: l.quantity, soldMinor: l.soldMinor, billableMinor: billable, formulary: status, contractedUnitMinor: contracted, covered: covered && i.eligibilityUsable, problems: i.eligibilityUsable ? problems : [...problems, "ELIGIBILITY_NOT_USABLE"] };
  });
  const coveredMinor = out.filter((l) => l.covered).reduce((a, l) => a + l.billableMinor, 0);
  const totalMinor = out.reduce((a, l) => a + l.soldMinor, 0);
  const share = coveredMinor > 0 ? insuranceCore.splitShare({ amountMinor: coveredMinor, coverageBps: i.plan.coverageBps, copayMinor: i.plan.copayMinor, remainingLimitMinor: i.plan.remainingLimitMinor }) : { payerMinor: 0, patientMinor: 0 };
  return { lines: out, totalMinor, coveredMinor, payerMinor: share.payerMinor, patientMinor: totalMinor - share.payerMinor, limitedBy: "limitedBy" in share ? share.limitedBy ?? null : null };
}

/** Engine claim view of a stored claim (for checks, mock adjudication, denial summary and the event). */
export function engineClaim(c: { id: string; orgId: string; patientId: string | null; payerId: string | null; status: string; items: unknown; amountClaimed: { toString(): string }; approvedAmount: { toString(): string } | null; paidAmount: { toString(): string }; rejectionCode: string | null; memberRef: string; createdAt: Date; resubmissionOf: string | null }, payerMode: string, currency: string, updatedAt = new Date()): insuranceCore.InsuranceClaim {
  const items = (Array.isArray(c.items) ? c.items : []) as Array<{ drugId: string; quantity: number; amountMinor: number; approvedMinor?: number }>;
  return {
    claimId: c.id, product: "PHARMACY", orgRef: c.orgId, patientRef: c.patientId ?? "unknown", payer: { payerRef: c.payerId ?? "legacy", mode: payerMode as insuranceCore.PayerMode, memberRef: c.memberRef },
    items: items.map((x) => ({ serviceRef: x.drugId, quantity: x.quantity, amountMinor: x.amountMinor, ...(x.approvedMinor !== undefined ? { approvedMinor: x.approvedMinor } : {}) })),
    currency, totalMinor: toMinor(c.amountClaimed), ...(c.approvedAmount ? { approvedMinor: toMinor(c.approvedAmount) } : {}), paidMinor: toMinor(c.paidAmount),
    status: c.status as insuranceCore.ClaimStatus, ...(c.rejectionCode ? { rejectionCode: c.rejectionCode } : {}), history: [], updatedAt: updatedAt.toISOString(), ...(c.resubmissionOf ? { resubmissionOf: c.resubmissionOf } : {}),
  };
}

/** Approved amounts per item (capped at the claimed amount) -> the claim state the engine uses: all = APPROVED, some = PARTIALLY_APPROVED, none = REJECTED. */
export function adjudicationState(items: Array<{ amountMinor: number }>, approved: number[]): { status: "APPROVED" | "PARTIALLY_APPROVED" | "REJECTED"; approvedMinor: number[]; total: number } {
  if (approved.length !== items.length) throw new insuranceCore.InsuranceError("INSURANCE_ITEMS_MISMATCH", "One approved amount per item is required");
  const capped = approved.map((a, k) => Math.max(0, Math.min(Math.round(a), items[k]!.amountMinor)));
  const total = capped.reduce((a, b) => a + b, 0), claimed = items.reduce((a, b) => a + b.amountMinor, 0);
  return { status: total === 0 ? "REJECTED" : total === claimed ? "APPROVED" : "PARTIALLY_APPROVED", approvedMinor: capped, total };
}

/** Splits a payer share over the covered lines in proportion to their billable amounts (exact sum, remainder on the last line). */
export function allocate(payerMinor: number, lines: Array<{ drugId: string; quantity: number; billableMinor: number; covered: boolean }>) {
  const covered = lines.filter((l) => l.covered);
  const base = covered.reduce((a, l) => a + l.billableMinor, 0);
  let left = payerMinor;
  return covered.map((l, k) => { const a = k === covered.length - 1 ? left : Math.floor((payerMinor * l.billableMinor) / base); left -= a; return { drugId: l.drugId, quantity: l.quantity, amountMinor: a }; });
}
