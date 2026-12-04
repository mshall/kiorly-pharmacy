import { Inject, Injectable } from "@nestjs/common";
import { ledgerExport } from "@kiorex/engines";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError } from "../../common/errors";
import { resolveBranchId } from "../../common/branch-scope";
import type { AuthUser } from "../../auth/auth-user";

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
      this.prisma.sale.findMany({ where: { orgId: u.orgId, branchId, status: { in: ["COMPLETED", "PARTIALLY_RETURNED", "RETURNED"] }, soldAt: { gte: from, lt: to } }, include: { lines: true, payments: true }, orderBy: { soldAt: "asc" } }),
      this.prisma.saleReturn.findMany({ where: { createdAt: { gte: from, lt: to }, sale: { orgId: u.orgId, branchId } }, include: { sale: { select: { receiptNo: true, id: true, lines: true } } }, orderBy: { createdAt: "asc" } }),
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
