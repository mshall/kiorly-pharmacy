import { Inject, Injectable } from "@nestjs/common";
import { LINE_ORDER } from "../../common/line-order";
import { makerChecker } from "@kiorly/engines";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, notFound } from "../../common/errors";
import type { AuthUser } from "../../auth/auth-user";
import { threeWayMatch } from "./three-way-match";

/** Organisation policy `settings.threeWayMatch`: ADVISORY (default, unchanged: the report never blocks) or ENFORCE. */
export type ThreeWayMatchPolicy = "ADVISORY" | "ENFORCE";
export const threeWayMatchPolicyOf = (settings: unknown): ThreeWayMatchPolicy => ((settings as { threeWayMatch?: unknown } | null)?.threeWayMatch === "ENFORCE" ? "ENFORCE" : "ADVISORY");

/**
 * E27 three-way match (ordered vs received vs invoiced), completed:
 *  - ADVISORY (default): exactly as before, a read-only report;
 *  - ENFORCE: a supplier payment is refused (409 THREE_WAY_MATCH_UNRESOLVED) while any received purchase order of that supplier does not match and has not been
 *    accepted. Acceptance is maker-checker (@kiorly/engines makerChecker): a person with po.approve who neither created the PO nor received any of its goods,
 *    with a written reason; it is audited and kept on the PO. Payments never move money outside this ledger (no PSP call here).
 */
@Injectable()
export class PoMatchService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async report(orgId: string, id: string) {
    const po = await this.prisma.purchaseOrder.findFirst({ where: { id, orgId }, include: { lines: { orderBy: LINE_ORDER } } });
    if (!po) throw notFound("Purchase order", id);
    const receipts = await this.prisma.goodsReceipt.findMany({ where: { orgId, purchaseOrderId: id }, include: { lines: { orderBy: LINE_ORDER } }, orderBy: [{ receivedAt: "asc" }, { id: "asc" }] });
    const result = threeWayMatch(po.lines.map((l) => ({ drugId: l.drugId, qtyOrdered: l.qtyOrdered, unitCost: l.unitCost })), receipts.map((r) => ({ invoiceNo: r.invoiceNo, invoiceTotal: r.invoiceTotal, lines: r.lines.map((l) => ({ drugId: l.drugId, quantity: l.quantity, unitCost: l.unitCost })) })));
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId }, select: { settings: true } });
    return {
      purchaseOrderId: po.id, poNumber: po.poNumber, status: po.status, receipts: receipts.length, policy: threeWayMatchPolicyOf(tenant.settings), ...result,
      accepted: po.matchAcceptedAt ? { by: po.matchAcceptedBy, at: po.matchAcceptedAt, reason: po.matchAcceptReason } : null,
      receivedBy: [...new Set(receipts.map((r) => r.receivedBy).filter((x): x is string => !!x))], createdBy: po.createdBy,
    };
  }

  async accept(u: AuthUser, id: string, reason: string) {
    if (!reason?.trim() || reason.trim().length < 5) throw new DomainError("REASON_REQUIRED", "Say why the variance is accepted", 400);
    const r = await this.report(u.orgId, id);
    if (!r.receipts) throw new DomainError("NOTHING_RECEIVED", "Nothing has been received against this purchase order", 409);
    if (r.ok) throw new DomainError("MATCH_OK", "Ordered, received and invoiced values already match", 409);
    if (r.accepted) return r; // idempotent
    const makers = [r.createdBy, ...r.receivedBy].filter((x): x is string => !!x);
    for (const maker of makers.length ? makers : [""]) {
      const v = makerChecker.decideMakerChecker({ state: "PENDING", makerId: maker }, { id: u.userId, qualified: true }, "PENDING");
      if (!v.ok) throw new DomainError("MAKER_CHECKER", "The person who created the order or received its goods cannot accept its variance", 403, { reason: v.code });
    }
    await this.prisma.$transaction(async (tx) => {
      const n = await tx.purchaseOrder.updateMany({ where: { id, orgId: u.orgId, matchAcceptedAt: null }, data: { matchAcceptedBy: u.userId, matchAcceptedAt: new Date(), matchAcceptReason: reason.trim() } });
      if (n.count) await tx.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "po.match_accept", entityType: "PurchaseOrder", entityId: id, meta: { reason: reason.trim(), problems: r.problems.map((p) => p.kind) } } });
    });
    return this.report(u.orgId, id);
  }

  /** Received POs whose order / receipt / invoice values still disagree and nobody accepted the variance (org-wide ops queue). */
  async listDiscrepancies(orgId: string, branchId?: string): Promise<Array<{ purchaseOrderId: string; poNumber: string | null; branchId: string; problems: string[]; policy: ThreeWayMatchPolicy }>> {
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId }, select: { settings: true } });
    const policy = threeWayMatchPolicyOf(tenant.settings);
    const pos = await this.prisma.purchaseOrder.findMany({
      where: { orgId, matchAcceptedAt: null, status: { in: ["PARTIALLY_RECEIVED", "RECEIVED"] }, ...(branchId ? { branchId } : {}) },
      select: { id: true, branchId: true },
    });
    const out: Array<{ purchaseOrderId: string; poNumber: string | null; branchId: string; problems: string[]; policy: ThreeWayMatchPolicy }> = [];
    for (const p of pos) {
      const r = await this.report(orgId, p.id);
      if (r.receipts && !r.ok) out.push({ purchaseOrderId: p.id, poNumber: r.poNumber, branchId: p.branchId, problems: r.problems.map((x) => x.kind), policy });
    }
    return out;
  }

  async countDiscrepancies(orgId: string, branchId?: string): Promise<number> {
    return (await this.listDiscrepancies(orgId, branchId)).length;
  }

  /** ENFORCE only: purchase orders of this supplier with goods received whose values do not match and that nobody accepted. */
  async unresolved(orgId: string, supplierId: string): Promise<Array<{ purchaseOrderId: string; poNumber: string | null; problems: string[] }>> {
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId }, select: { settings: true } });
    if (threeWayMatchPolicyOf(tenant.settings) !== "ENFORCE") return [];
    const pos = await this.prisma.purchaseOrder.findMany({ where: { orgId, supplierId, matchAcceptedAt: null, status: { in: ["PARTIALLY_RECEIVED", "RECEIVED"] } }, select: { id: true } });
    const out: Array<{ purchaseOrderId: string; poNumber: string | null; problems: string[] }> = [];
    for (const p of pos) {
      const r = await this.report(orgId, p.id);
      if (!r.ok) out.push({ purchaseOrderId: p.id, poNumber: r.poNumber, problems: r.problems.map((x) => x.kind) });
    }
    return out;
  }
}
