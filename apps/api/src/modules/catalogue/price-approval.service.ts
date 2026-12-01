import { Inject, Injectable } from "@nestjs/common";
import { makerChecker } from "@kiorex/engines";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, notFound } from "../../common/errors";
import type { AuthUser } from "../../auth/auth-user";
import { PriceService, type PriceUpdate } from "./price.service";

/** E24 price-list approval (maker-checker). OFF by default: while off, `POST /catalogue/prices/bulk` applies immediately as before. */
@Injectable()
export class PriceApprovalService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(PriceService) private readonly prices: PriceService) {}

  async policy(orgId: string) { return { enabled: (await this.prisma.priceApprovalPolicy.findUnique({ where: { orgId } }))?.enabled ?? false }; }
  async setPolicy(u: AuthUser, enabled: boolean) {
    await this.prisma.priceApprovalPolicy.upsert({ where: { orgId: u.orgId }, create: { orgId: u.orgId, enabled, updatedBy: u.userId }, update: { enabled, updatedBy: u.userId } });
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "price.approval_policy", entityType: "PriceApprovalPolicy", entityId: u.orgId, meta: { enabled } } });
    return { enabled };
  }
  /** Parks the change for a second person. Items are validated by the same rules when applied. */
  async request(u: AuthUser, effectiveFrom: Date, items: PriceUpdate[]) {
    for (const it of items) if (!(Number(it.price) >= 0)) throw new DomainError("INVALID_PRICE", "Price must be >= 0", 400);
    const r = await this.prisma.priceChangeRequest.create({ data: { orgId: u.orgId, effectiveFrom, items: items as never, requestedBy: u.userId } });
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "price.change_requested", entityType: "PriceChangeRequest", entityId: r.id, meta: { items: items.length } } });
    return r;
  }
  list(orgId: string, state?: string) { return this.prisma.priceChangeRequest.findMany({ where: { orgId, ...(state ? { state } : {}) }, orderBy: { createdAt: "desc" }, take: 200 }); }

  async approve(u: AuthUser, id: string) {
    const r = await this.prisma.priceChangeRequest.findFirst({ where: { id, orgId: u.orgId } }); if (!r) throw notFound("Price change request", id);
    const verdict = makerChecker.decideMakerChecker({ state: r.state, makerId: r.requestedBy }, { id: u.userId, qualified: true }, "PENDING"); // permission price.approve is the qualification
    if (!verdict.ok && verdict.code === "MAKER_CANNOT_CHECK") throw new DomainError("SELF_APPROVAL", "The requester cannot approve their own price change (maker-checker)", 403);
    const won = await this.prisma.priceChangeRequest.updateMany({ where: { id, orgId: u.orgId, state: "PENDING" }, data: { state: "APPROVED", decidedBy: u.userId, decidedAt: new Date() } });
    if (won.count !== 1) throw new DomainError("NOT_PENDING", "Only a pending request can be approved", 409);
    try { await this.prices.bulkUpdate(u.orgId, r.requestedBy, r.effectiveFrom, r.items as unknown as PriceUpdate[]); }
    catch (e) { await this.prisma.priceChangeRequest.update({ where: { id }, data: { state: "PENDING", decidedBy: null, decidedAt: null } }); throw e; } // a refused application leaves it pending
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "price.change_approved", entityType: "PriceChangeRequest", entityId: id, meta: { requestedBy: r.requestedBy } } });
    return this.prisma.priceChangeRequest.findUniqueOrThrow({ where: { id } });
  }
  async reject(u: AuthUser, id: string, note?: string) {
    const won = await this.prisma.priceChangeRequest.updateMany({ where: { id, orgId: u.orgId, state: "PENDING" }, data: { state: "REJECTED", decidedBy: u.userId, decidedAt: new Date(), note } });
    if (won.count !== 1) throw new DomainError("NOT_PENDING", "Only a pending request can be rejected", 409);
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "price.change_rejected", entityType: "PriceChangeRequest", entityId: id, meta: {} } });
    return this.prisma.priceChangeRequest.findUniqueOrThrow({ where: { id } });
  }
}
