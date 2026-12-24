import { Inject, Injectable } from "@nestjs/common";
import { SALE_LINE_ORDER } from "../../common/sale-line-order";
import { ledgerExport } from "@kiorly/engines";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError } from "../../common/errors";
import { resolveBranchId } from "../../common/branch-scope";
import type { AuthUser } from "../../auth/auth-user";
import { orgMoney } from "../../common/org-money";
import { minorOf } from "../intelligence/intelligence.contract";
import { accountingCutover } from "./cutover";
import { buildJournal, type Billed } from "./posting";

const minor = (v: { toString(): string } | number) => Math.round(Number(v.toString()) * 100);
const bps = (rate: { toString(): string } | number | string) => Math.round(Number(rate.toString()) * 10_000);

/**
 * S18 uniform accountant export (engines ledgerExport): the same columns in every Kiorly product, one file per branch and month; sales are invoices,
 * returns are negative credit notes linked to the sale; VAT per configured category with line rounding (prices include VAT); an unknown VAT rate is
 * reported as a problem, never treated as zero. Tax numbers are printed as recorded. Records only: nothing is submitted anywhere (ADR-011).
 */
@Injectable()
export class AccountingService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * ADR-113 journal for a month, derived from sales, payments, returns and claim payments. A sale is delivered when the goods are handed over
   * (soldAt). Off until the organisation has a cut-over date. Organisation-wide: account repayments are not tied to a branch.
   */
  async journal(u: AuthUser, q: { month: string }) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(q.month)) throw new DomainError("VALIDATION_FAILED", "month is YYYY-MM", 400);
    if (u.branchId) throw new DomainError("FORBIDDEN", "The journal covers the whole organisation", 403);
    const cutover = await accountingCutover(this.prisma, u.orgId);
    if (!cutover) return { status: "NOT_ENABLED" as const, month: q.month };
    const money_ = await orgMoney(this.prisma, u.orgId);
    const currency = money_.currency, day = new Intl.DateTimeFormat("en-CA", { timeZone: money_.timeZone });
    const on = (d: Date) => day.format(d);
    const [y, m] = q.month.split("-").map(Number) as [number, number];
    // a day of margin each side; the exact local-day window is applied by the posting map
    const range = { gte: new Date(Date.UTC(y, m - 1, 0)), lt: new Date(Date.UTC(y, m, 2)) };
    const claims = await this.prisma.insurerClaim.findMany({ where: { orgId: u.orgId, saleId: { not: null } }, select: { id: true, saleId: true } });
    const claimPayments = await this.prisma.claimPayment.findMany({ where: { orgId: u.orgId, claimId: { in: claims.map((c) => c.id) } } });
    const saleOfClaim = new Map(claims.map((c) => [c.id, c.saleId!]));
    const paidClaims = claimPayments.filter((p) => p.paidAt >= range.gte && p.paidAt < range.lt).map((p) => saleOfClaim.get(p.claimId)!);
    const sales = await this.prisma.sale.findMany({ where: { orgId: u.orgId, OR: [{ soldAt: range }, { voidedAt: range }, { returns: { some: { createdAt: range } } }, { id: { in: paidClaims } }] }, include: { payments: true, returns: true } });
    const noMoneyYet = new Set(["INSURANCE", "CUSTOMER_CREDIT", "LOYALTY_POINTS", "KIORLY_PREPAID"]);
    const docs: Billed[] = sales.map((s) => {
      const payer = s.payments.filter((p) => p.method === "INSURANCE").reduce((a, p) => a + minorOf(p.amount, currency), 0);
      const account = (method: string) => (method === "CASH" ? ("CASH" as const) : ("BANK" as const));
      return {
        ref: s.id, currency, deliveredOn: on(s.soldAt), voidedOn: s.status === "VOIDED" && s.voidedAt ? on(s.voidedAt) : null,
        patientMinor: minorOf(s.total, currency) - payer, payerMinor: payer, taxMinor: minorOf(s.vatTotal, currency),
        collections: [
          ...s.payments.filter((p) => !noMoneyYet.has(p.method) && p.status === "CAPTURED").map((p) => ({ ref: p.id, on: on(p.paidAt), debtor: "PATIENT" as const, account: account(p.method), amountMinor: minorOf(p.amount, currency) })),
          ...claimPayments.filter((p) => saleOfClaim.get(p.claimId) === s.id).map((p) => ({ ref: p.id, on: on(p.paidAt), debtor: "PAYER" as const, account: "BANK" as const, amountMinor: minorOf(p.amount, currency) })),
        ],
        adjustments: s.payments.filter((p) => p.method === "LOYALTY_POINTS").map((p) => ({ ref: p.id, on: on(p.paidAt), debtor: "PATIENT" as const, amountMinor: minorOf(p.amount, currency) })),
        refunds: s.returns.map((r) => ({ ref: r.id, on: on(r.createdAt), account: r.refundMethod === "CUSTOMER_CREDIT" ? ("PATIENT_RECEIVABLE" as const) : account(r.refundMethod), amountMinor: minorOf(r.refund, currency), requestedBy: r.requestedBy, approvedBy: r.approvedBy })),
      };
    });
    // account repayments; entries written by a return or a void are already covered by the sale itself
    const credit = await this.prisma.customerCreditEntry.findMany({ where: { orgId: u.orgId, kind: { in: ["PAYMENT", "REFUND"] }, createdAt: range } });
    const settlements = credit.filter((e) => !(e.note && /^(return|void)/i.test(e.note))).map((e) => ({ ref: e.id, on: on(e.createdAt), currency, debtor: "PATIENT" as const, account: e.note?.startsWith("cash:") ? ("CASH" as const) : ("BANK" as const), amountMinor: -minorOf(e.amount, currency) }));
    const first = `${q.month}-01`, last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    return { status: "ENABLED" as const, month: q.month, basis: "ACCRUAL (management accounting, ADR-113)", ...buildJournal(docs, { cutover, from: first, to: last }, settlements) };
  }

  async export(u: AuthUser, q: { branchId?: string; month: string }) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(q.month)) throw new DomainError("VALIDATION_FAILED", "month is YYYY-MM", 400);
    const branchId = await resolveBranchId(this.prisma, u, q.branchId);
    const [y, m] = q.month.split("-").map(Number) as [number, number];
    const from = new Date(Date.UTC(y, m - 1, 1)), to = new Date(Date.UTC(y, m, 1));
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: u.orgId }, select: { settings: true, marketCode: true } });
    const s = (tenant.settings ?? {}) as { taxRates?: Array<{ code: string; label: string; rate: string }>; taxNumber?: string; currency?: string };
    const currency = s.currency ?? (tenant.marketCode === "SA" ? "SAR" : "EGP");
    const categories: ledgerExport.VatCategory[] = (s.taxRates ?? []).map((r) => ({ code: r.code, label: r.label, rateBps: bps(r.rate) }));
    if (!categories.some((c) => c.rateBps === 0)) categories.push({ code: "ZERO", label: "Zero rate", rateBps: 0 });
    const cat = (rate: { toString(): string }) => categories.find((c) => c.rateBps === bps(rate))?.code ?? `UNCONFIGURED_${bps(rate)}BPS`;
    const [sales, returns] = await Promise.all([
      this.prisma.sale.findMany({ where: { orgId: u.orgId, branchId, status: { in: ["COMPLETED", "PARTIALLY_RETURNED", "RETURNED"] }, soldAt: { gte: from, lt: to } }, include: { lines: { orderBy: SALE_LINE_ORDER }, payments: true }, orderBy: [{ soldAt: "asc" }, { id: "asc" }] }),
      this.prisma.saleReturn.findMany({ where: { createdAt: { gte: from, lt: to }, sale: { orgId: u.orgId, branchId } }, include: { sale: { select: { receiptNo: true, id: true, lines: { orderBy: SALE_LINE_ORDER } } } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    ]);
    const drugIds = [...new Set([...sales.flatMap((x) => x.lines.map((l) => l.drugId)), ...returns.flatMap((r) => r.sale.lines.map((l) => l.drugId))])];
    const drugs = new Map((await this.prisma.drug.findMany({ where: { id: { in: drugIds } }, select: { id: true, brandName: true, strength: true, gtin: true } })).map((d) => [d.id, d]));
    const desc = (id: string) => { const d = drugs.get(id); return d ? `${d.brandName} ${d.strength}` : id; };
    const docs: ledgerExport.LedgerDoc[] = [
      ...sales.map((x) => ({ product: "PHARMACY" as const, orgRef: u.orgId, branchRef: branchId, docType: "INVOICE" as const, docNo: x.receiptNo ?? x.id, docDate: x.soldAt.toISOString().slice(0, 10), customerRef: x.patientId ?? "walk-in", orgTaxNo: s.taxNumber, currency, exponent: 2, paymentMethod: x.payments.map((p) => p.method).join("+"),
        lines: x.lines.map((l, i) => ({ lineNo: i + 1, itemCode: drugs.get(l.drugId)?.gtin ?? l.drugId, description: desc(l.drugId), quantity: l.quantity, amountMinor: minor(l.unitPrice) * l.quantity - minor(l.discount), vatCategory: cat(l.vatRate) })) })),
      ...returns.map((r, i) => { const line = r.sale.lines.find((l) => l.id === r.saleLineId) ?? r.sale.lines.find((l) => l.lotId === r.lotId); return { product: "PHARMACY" as const, orgRef: u.orgId, branchRef: branchId, docType: "CREDIT_NOTE" as const, docNo: `CN-${r.id.slice(-8).toUpperCase()}`, docDate: r.createdAt.toISOString().slice(0, 10), customerRef: "return", orgTaxNo: s.taxNumber, currency, exponent: 2, paymentMethod: r.refundMethod, relatedDocNo: r.sale.receiptNo ?? r.sale.id,
        lines: [{ lineNo: i + 1, itemCode: line ? drugs.get(line.drugId)?.gtin ?? line.drugId : r.lotId, description: line ? desc(line.drugId) : "return", quantity: r.quantity, amountMinor: minor(r.refund), vatCategory: line ? cat(line.vatRate) : "ZERO" }] }; }),
    ];
    const out = ledgerExport.buildExport(docs, { orgRef: u.orgId, branchRef: branchId, month: q.month }, { categories, pricesIncludeVat: true, rounding: "LINE" });
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "accounting.export", entityType: "Branch", entityId: branchId, meta: { month: q.month, rows: out.rows.length, problems: out.problems.length } } });
    return out;
  }
}
