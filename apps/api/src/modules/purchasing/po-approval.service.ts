import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, notFound } from "../../common/errors";
import type { AuthUser } from "../../auth/auth-user";
import { DEFAULT_TIERS, canApprove, describe, validateTiers, type Tier } from "./po-approval";

/** PO approval tiers. Off until an org turns it on; when on, a PO cannot be sent to the supplier before enough different people approved it. */
@Injectable()
export class PoApprovalService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async getPolicy(orgId: string): Promise<{ enabled: boolean; tiers: Tier[] }> {
    const row = await this.prisma.poApprovalPolicy.findUnique({ where: { orgId } });
    return { enabled: row?.enabled ?? false, tiers: (row?.tiers as unknown as Tier[] | undefined) ?? DEFAULT_TIERS };
  }
  async setPolicy(user: AuthUser, input: { enabled: boolean; tiers?: Tier[] }) {
    const tiers = input.tiers ?? (await this.getPolicy(user.orgId)).tiers;
    const errs = validateTiers(tiers); if (errs.length) throw new DomainError("INVALID_TIERS", errs.join("; "), 400);
    const row = await this.prisma.poApprovalPolicy.upsert({ where: { orgId: user.orgId }, create: { orgId: user.orgId, enabled: input.enabled, tiers: tiers as never, updatedBy: user.userId }, update: { enabled: input.enabled, tiers: tiers as never, updatedBy: user.userId } });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "po.approval_policy", entityType: "PoApprovalPolicy", entityId: user.orgId, meta: { enabled: input.enabled, tiers: tiers as never } } });
    return { enabled: row.enabled, tiers };
  }
  async status(orgId: string, poId: string) {
    const po = await this.prisma.purchaseOrder.findFirst({ where: { id: poId, orgId } }); if (!po) throw notFound("Purchase order", poId);
    const [policy, approvals] = await Promise.all([this.getPolicy(orgId), this.prisma.purchaseOrderApproval.findMany({ where: { orgId, purchaseOrderId: poId }, orderBy: { approvedAt: "asc" } })]);
    return { policyEnabled: policy.enabled, ...describe(po.totalCost, approvals.length, policy.tiers), approvals: approvals.map((a) => ({ approverId: a.approverId, approvedAt: a.approvedAt })) };
  }
  async approve(user: AuthUser, poId: string) {
    const po = await this.prisma.purchaseOrder.findFirst({ where: { id: poId, orgId: user.orgId } }); if (!po) throw notFound("Purchase order", poId);
    const existing = await this.prisma.purchaseOrderApproval.findMany({ where: { orgId: user.orgId, purchaseOrderId: poId }, select: { approverId: true } });
    const c = canApprove(po, user.userId, existing.map((e) => e.approverId));
    if (!c.ok) throw new DomainError(c.code, c.message, 409);
    try { await this.prisma.purchaseOrderApproval.create({ data: { orgId: user.orgId, purchaseOrderId: poId, approverId: user.userId } }); }
    catch (e) { if ((e as { code?: string }).code === "P2002") throw new DomainError("ALREADY_APPROVED", "You already approved this purchase order", 409); throw e; }
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "po.approve", entityType: "PurchaseOrder", entityId: poId, meta: {} } });
    return this.status(user.orgId, poId);
  }
  /** Called before a PO is sent to the supplier. A no-op while the policy is off, so existing orgs behave exactly as before. */
  async assertSendable(orgId: string, poId: string, total: unknown): Promise<void> {
    const policy = await this.getPolicy(orgId); if (!policy.enabled) return;
    const n = await this.prisma.purchaseOrderApproval.count({ where: { orgId, purchaseOrderId: poId } });
    const d = describe(total as never, n, policy.tiers);
    if (!d.satisfied) throw new DomainError("PO_APPROVAL_REQUIRED", `This purchase order needs ${d.required} approval(s); it has ${n}`, 409);
  }
  /** Editing a PO voids earlier approvals: nobody approved the new lines or total. */
  async clearApprovals(orgId: string, poId: string): Promise<number> { return (await this.prisma.purchaseOrderApproval.deleteMany({ where: { orgId, purchaseOrderId: poId } })).count; }
}
