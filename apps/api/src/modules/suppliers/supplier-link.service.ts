import { Inject, Injectable } from "@nestjs/common";
import { LINE_ORDER } from "../../common/line-order";
import {
  SUPPLIER_LINK_TTL_DAYS, newSupplierLinkId, parseSupplierLink, signSupplierLink, supplierLinkExpiry, validateSupplierOrderResponse, validateSupplierOrderView, verifySupplierLink,
} from "@kiorly/contracts";
import { Prisma, type SupplierOrderLink, type SupplierOrderResponse } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, notFound } from "../../common/errors";
import type { AuthUser } from "../../auth/auth-user";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import { NotificationsService } from "../../platform/adapters/notifications.service";
import { KERNEL, type MarketPackPort } from "../../kernel-adapter/ports";

const DEV_SECRET = "dev-only-supplier-link-secret";
const FLAG = "pharmacy.supplier_order_link";
type Tx = Prisma.TransactionClient;
type Db = PrismaService | Tx;
export interface SupplierAnswer { idempotencyKey: string; action: "ACCEPT" | "DECLINE" | "PROPOSE_CHANGES"; reason?: string; proposedDeliveryDate?: string; lines?: Array<{ lineId: string; quantity: number }> }
const isoDate = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : undefined);
const money = (v: Prisma.Decimal | number | string) => new Prisma.Decimal(v).toFixed(2);
const reference = (po: { poNumber: string | null; id: string }) => (po.poNumber ?? po.id).replace(/[^A-Za-z0-9-]/g, "-").slice(0, 40);
const linkError = (code: "LINK_INVALID" | "LINK_EXPIRED" | "LINK_REVOKED" | "LINK_USED" | "FEATURE_DISABLED" | "VALIDATION_FAILED", details?: unknown) => {
  const status = { LINK_INVALID: 404, LINK_EXPIRED: 410, LINK_REVOKED: 410, LINK_USED: 409, FEATURE_DISABLED: 403, VALIDATION_FAILED: 422 }[code];
  const msg = { LINK_INVALID: "This link is not valid", LINK_EXPIRED: "This link has expired", LINK_REVOKED: "This link was withdrawn or replaced", LINK_USED: "An answer was already recorded for this order", FEATURE_DISABLED: "Order links are not enabled", VALIDATION_FAILED: "The answer is not valid" }[code];
  return new DomainError(code, msg, status, details);
};

/**
 * Supplier order link (contracts 1.43.0, flag pharmacy.supplier_order_link, launch-locked OFF). A sent purchase order gets a signed, expiring link
 * (default 7 days, settings.supplierLinkTtlDays 1..30) to a read-only page with business data only. The supplier answers once (unique answer per
 * link; the same idempotencyKey replays the first answer); a change proposal waits for the buyer's approval (po.approve). Issue, reissue, revoke,
 * each view, the answer and the decision are audited. The token is never stored or logged: only its link id is a row key.
 */
@Injectable()
export class SupplierLinkService {
  /** Test seam: the clock used for expiry. */
  static now: () => Date = () => new Date();
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService,
    @Inject(NotificationsService) private readonly notify: NotificationsService,
    @Inject(KERNEL.marketPacks) private readonly packs: MarketPackPort,
  ) {}

  /** Current and previous secret (rotation). Production without a secret fails closed: no link is issued and none verifies. */
  secrets(env: NodeJS.ProcessEnv = process.env): string[] {
    const cur = env.SUPPLIER_LINK_SECRET?.trim() || (env.NODE_ENV === "production" ? "" : DEV_SECRET);
    return [cur, env.SUPPLIER_LINK_SECRET_PREVIOUS?.trim() ?? ""].filter(Boolean);
  }
  publicBase(env: NodeJS.ProcessEnv = process.env) { return (env.PHARMACY_PUBLIC_WEB_URL?.trim() || "http://localhost:5173").replace(/\/+$/, ""); }
  async enabled(orgId: string): Promise<boolean> {
    const t = await this.prisma.tenant.findUnique({ where: { id: orgId }, select: { marketCode: true } });
    return !!t && this.flags.evaluate(FLAG, { orgId, market: t.marketCode }).enabled;
  }
  private async audit(db: Db, orgId: string, actorId: string | null, action: string, entityId: string, meta: Record<string, unknown>) {
    await db.auditLog.create({ data: { orgId, actorId, action, entityType: "SupplierOrderLink", entityId, meta: meta as Prisma.InputJsonValue } });
  }

  // ------------------------------------------------------------------ buyer side
  /** Issue a link for a sent purchase order and send it to the supplier (hub SUPPLIER_ORDER with the `link` variable, or the existing channel). Revokes any active link of the order (reissue). */
  async issue(user: AuthUser, poId: string, via?: "WHATSAPP" | "EMAIL", opts: { reissue?: boolean } = {}) {
    if (!(await this.enabled(user.orgId))) throw linkError("FEATURE_DISABLED");
    const secret = this.secrets()[0]; if (!secret) throw new DomainError("NOT_CONFIGURED", "SUPPLIER_LINK_SECRET is not set", 503);
    const po = await this.prisma.purchaseOrder.findFirst({ where: { id: poId, orgId: user.orgId }, include: { supplier: true } });
    if (!po) throw notFound("Purchase order", poId);
    if (po.status !== "SENT" && po.status !== "PARTIALLY_RECEIVED") throw new DomainError("PO_NOT_SENT", `Purchase order is ${po.status}`, 409);
    const channel = via ?? (po.sentVia === "EMAIL" ? "EMAIL" : po.sentVia === "WHATSAPP" ? "WHATSAPP" : po.supplier.email ? "EMAIL" : "WHATSAPP");
    const recipient = channel === "WHATSAPP" ? po.supplier.phone : po.supplier.email;
    if (!recipient) throw new DomainError("NO_CONTACT", `Supplier has no ${channel === "WHATSAPP" ? "phone" : "email"}`, 409);
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: user.orgId }, select: { name: true, settings: true } });
    const ttl = (tenant.settings as { supplierLinkTtlDays?: number } | null)?.supplierLinkTtlDays ?? SUPPLIER_LINK_TTL_DAYS.default;
    const linkId = newSupplierLinkId(); const expiresAt = supplierLinkExpiry(SupplierLinkService.now(), ttl);
    const replaced = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "PurchaseOrder" WHERE id = ${po.id} FOR UPDATE`;
      const active = await tx.supplierOrderLink.findMany({ where: { orgId: user.orgId, purchaseOrderId: po.id, status: "ACTIVE" }, select: { id: true } });
      await tx.supplierOrderLink.create({ data: { id: linkId, orgId: user.orgId, purchaseOrderId: po.id, expiresAt, createdBy: user.userId, sentVia: channel } });
      if (active.length) await tx.supplierOrderLink.updateMany({ where: { id: { in: active.map((a) => a.id) } }, data: { status: "REVOKED", revokedAt: new Date(), revokedBy: user.userId, revokeReason: "REISSUED", replacedById: linkId } });
      await this.audit(tx, user.orgId, user.userId, opts.reissue || active.length ? "supplier_link.reissue" : "supplier_link.issue", linkId, { purchaseOrderId: po.id, expiresAt: expiresAt.toISOString(), via: channel, replaced: active.map((a) => a.id) });
      return active.length;
    });
    const token = signSupplierLink({ secret, linkId, orgId: user.orgId, documentRef: po.id, expiresAt });
    const url = `${this.publicBase()}/supplier-orders/${token}`;
    const branch = await this.prisma.branch.findUniqueOrThrow({ where: { id: po.branchId }, select: { name: true } });
    const n = await this.notify.send({ orgId: user.orgId, channel, recipient, template: "po.link", locale: "ar", vars: { po: reference(po), pharmacy: tenant.name, branch: branch.name, url, token, until: isoDate(expiresAt)!, date: isoDate(po.expectedAt) ?? "" }, refType: "PurchaseOrder", refId: po.id, recipientRef: `supplier:${po.supplierId}` });
    // the stored message copy never keeps a usable link (the supplier received it; staff reissue instead of copying it)
    if (n?.id && typeof n.body === "string" && n.body.includes(token)) await this.prisma.notification.update({ where: { id: n.id }, data: { body: n.body.split(token).join("[link]") } }).catch(() => undefined);
    return { linkId, expiresAt, via: channel, replaced, notificationId: n?.id ?? null };
  }

  async revoke(user: AuthUser, poId: string, reason: string) {
    const r = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.supplierOrderLink.findMany({ where: { orgId: user.orgId, purchaseOrderId: poId, status: { in: ["ACTIVE", "RESPONDED"] } }, select: { id: true } });
      if (!rows.length) return 0;
      await tx.supplierOrderLink.updateMany({ where: { id: { in: rows.map((x) => x.id) } }, data: { status: "REVOKED", revokedAt: new Date(), revokedBy: user.userId, revokeReason: reason.slice(0, 200) } });
      for (const x of rows) await this.audit(tx, user.orgId, user.userId, "supplier_link.revoke", x.id, { purchaseOrderId: poId, reason: reason.slice(0, 200) });
      return rows.length;
    });
    return { revoked: r };
  }

  /** Used by cancelPo: a cancelled order's links stop at once. */
  async revokeForCancelledPo(db: Db, orgId: string, poId: string, actorId: string | null) {
    const rows = await db.supplierOrderLink.findMany({ where: { orgId, purchaseOrderId: poId, status: { in: ["ACTIVE", "RESPONDED"] } }, select: { id: true } });
    if (!rows.length) return;
    await db.supplierOrderLink.updateMany({ where: { id: { in: rows.map((x) => x.id) } }, data: { status: "REVOKED", revokedAt: new Date(), revokedBy: actorId, revokeReason: "PO_CANCELLED" } });
    for (const x of rows) await this.audit(db, orgId, actorId, "supplier_link.revoke", x.id, { purchaseOrderId: poId, reason: "PO_CANCELLED" });
  }

  async status(orgId: string, poId: string) {
    const po = await this.prisma.purchaseOrder.findFirst({ where: { id: poId, orgId }, select: { id: true, supplierStatus: true, lines: { select: { id: true, drugId: true, qtyOrdered: true } } } });
    if (!po) throw notFound("Purchase order", poId);
    // staff see a supplier's proposed quantities against the product names (the answer itself only carries line ids)
    const drugs = await this.prisma.drug.findMany({ where: { id: { in: po.lines.map((l) => l.drugId) }, OR: [{ orgId }, { orgId: null }] }, select: { id: true, brandName: true, brandNameAr: true, strength: true } });
    const dm = new Map(drugs.map((d) => [d.id, d]));
    const lines = po.lines.map((l) => ({ id: l.id, qtyOrdered: l.qtyOrdered, brandName: dm.get(l.drugId)?.brandName ?? null, brandNameAr: dm.get(l.drugId)?.brandNameAr ?? null, strength: dm.get(l.drugId)?.strength ?? null }));
    const [links, responses] = await Promise.all([
      this.prisma.supplierOrderLink.findMany({ where: { orgId, purchaseOrderId: poId }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, status: true, expiresAt: true, createdAt: true, sentVia: true, revokedAt: true, revokeReason: true, replacedById: true, viewCount: true, firstViewedAt: true, lastViewedAt: true } }),
      this.prisma.supplierOrderResponse.findMany({ where: { orgId, purchaseOrderId: poId }, orderBy: { createdAt: "desc" }, take: 20 }),
    ]);
    return { purchaseOrderId: poId, supplierStatus: po.supplierStatus, enabled: await this.enabled(orgId), lines, links, responses: responses.map((r) => this.responseView(r, true)) };
  }

  /** The buyer approves or rejects a PROPOSE_CHANGES answer (po.approve). Approval applies the quantities and the date to the order. Same decision again = no-op. */
  async decide(user: AuthUser, responseId: string, decision: "APPROVE" | "REJECT", reason?: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "SupplierOrderResponse" WHERE id = ${responseId} AND "orgId" = ${user.orgId} FOR UPDATE`;
      const r = await tx.supplierOrderResponse.findFirst({ where: { id: responseId, orgId: user.orgId } });
      if (!r) throw notFound("Supplier answer", responseId);
      if (r.action !== "PROPOSE_CHANGES") throw new DomainError("NOT_A_PROPOSAL", "Only a change proposal needs a decision", 409);
      const target = decision === "APPROVE" ? "APPROVED" : "REJECTED";
      if (r.decision === target) return { ...this.responseView(r, true), replayed: true };
      if (r.decision !== "PENDING") throw new DomainError("ALREADY_DECIDED", `The proposal was already ${r.decision}`, 409);
      if (target === "APPROVED") {
        const po = await tx.purchaseOrder.findFirstOrThrow({ where: { id: r.purchaseOrderId, orgId: user.orgId }, include: { lines: true } });
        if (po.status !== "SENT" && po.status !== "PARTIALLY_RECEIVED") throw new DomainError("PO_NOT_OPEN", `Purchase order is ${po.status}`, 409);
        for (const l of (r.proposedLines as Array<{ lineId: string; quantity: number }> | null) ?? []) {
          const line = po.lines.find((x) => x.id === l.lineId)!;
          if (l.quantity < line.qtyReceived) throw new DomainError("BELOW_RECEIVED", "A proposed quantity is below what was already received", 409);
          await tx.purchaseOrderLine.update({ where: { id: line.id }, data: { qtyOrdered: l.quantity } });
        }
        const lines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
        const total = lines.reduce((a, l) => a.plus(new Prisma.Decimal(l.unitCost).mul(l.qtyOrdered)), new Prisma.Decimal(0));
        await tx.purchaseOrder.update({ where: { id: po.id }, data: { totalCost: total.toDecimalPlaces(2), supplierStatus: "CHANGES_APPROVED", ...(r.proposedDeliveryDate ? { expectedAt: r.proposedDeliveryDate } : {}) } });
      } else {
        await tx.purchaseOrder.update({ where: { id: r.purchaseOrderId }, data: { supplierStatus: "CHANGES_REJECTED" } });
      }
      const u = await tx.supplierOrderResponse.update({ where: { id: r.id }, data: { decision: target, decidedBy: user.userId, decidedAt: new Date(), decisionReason: reason?.slice(0, 500) ?? null } });
      await this.audit(tx, user.orgId, user.userId, `supplier_link.proposal_${target.toLowerCase()}`, r.linkId, { purchaseOrderId: r.purchaseOrderId, responseId: r.id, reason: reason?.slice(0, 200) ?? null });
      return { ...this.responseView(u, true), replayed: false };
    });
  }

  // ------------------------------------------------------------------ supplier side (public, token only)
  /** Token -> link row, or a link error. Order: format, row, signature, flag, expiry, revocation. Never logs the token. */
  private async resolve(token: string, db: Db = this.prisma): Promise<SupplierOrderLink> {
    const p = parseSupplierLink(token); if (!p) throw linkError("LINK_INVALID");
    const link = await db.supplierOrderLink.findUnique({ where: { id: p.linkId } }); if (!link) throw linkError("LINK_INVALID");
    const v = verifySupplierLink({ token, secrets: this.secrets(), linkId: link.id, orgId: link.orgId, documentRef: link.purchaseOrderId, expiresAt: link.expiresAt, now: SupplierLinkService.now() });
    if (!v.ok && v.code === "LINK_INVALID") throw linkError("LINK_INVALID");
    if (!(await this.enabled(link.orgId))) throw linkError("FEATURE_DISABLED");
    if (link.status === "REVOKED") throw linkError("LINK_REVOKED");
    if (!v.ok) throw linkError("LINK_EXPIRED");
    return link;
  }

  private responseView(r: SupplierOrderResponse, internal = false) {
    return {
      ...(internal ? { id: r.id } : {}),
      action: r.action as SupplierAnswer["action"], at: r.createdAt.toISOString(),
      ...(r.reason ? { reason: r.reason } : {}),
      ...(r.proposedDeliveryDate ? { proposedDeliveryDate: isoDate(r.proposedDeliveryDate)! } : {}),
      ...(r.proposedLines ? { lines: r.proposedLines as Array<{ lineId: string; quantity: number }> } : {}),
      ...(r.decision ? { decision: r.decision as "PENDING" | "APPROVED" | "REJECTED" } : {}),
      ...(internal ? { decidedAt: r.decidedAt, decisionReason: r.decisionReason } : {}),
    };
  }

  /** The order page data: contract-validated (business data only), fail closed if anything else would leave. Each view is audited and counted. */
  async view(token: string) {
    const link = await this.resolve(token);
    const po = await this.prisma.purchaseOrder.findFirstOrThrow({ where: { id: link.purchaseOrderId, orgId: link.orgId }, include: { lines: { orderBy: LINE_ORDER } } });
    const [tenant, branch, drugs, answer] = await Promise.all([
      this.prisma.tenant.findUniqueOrThrow({ where: { id: link.orgId }, select: { name: true, marketCode: true } }),
      this.prisma.branch.findUniqueOrThrow({ where: { id: po.branchId }, select: { name: true, address: true, phone: true } }),
      this.prisma.drug.findMany({ where: { id: { in: po.lines.map((l) => l.drugId) } }, select: { id: true, brandName: true, strength: true, dosageForm: true, packSize: true, baseUnit: true } }),
      this.prisma.supplierOrderResponse.findUnique({ where: { linkId: link.id } }),
    ]);
    const dm = new Map(drugs.map((d) => [d.id, d]));
    const desc = (id: string) => { const d = dm.get(id); return d ? [d.brandName, d.strength, d.dosageForm, d.packSize].filter(Boolean).join(" ").slice(0, 200) : "Item"; };
    const body = {
      reference: reference(po), documentKind: "PURCHASE_ORDER", buyer: { name: tenant.name.slice(0, 120), ...(branch.phone ? { phone: branch.phone.slice(0, 32) } : {}) },
      linkStatus: answer ? "RESPONDED" : "ACTIVE", expiresAt: link.expiresAt.toISOString(), issuedAt: link.createdAt.toISOString(),
      requestedDeliveryDate: isoDate(po.expectedAt) ?? null,
      deliveryAddress: { name: branch.name.slice(0, 120), ...(branch.address ? { line1: branch.address.slice(0, 200) } : {}), ...(branch.phone ? { phone: branch.phone.slice(0, 32) } : {}) },
      currency: this.packs.get(tenant.marketCode).currency, total: money(po.totalCost),
      lines: po.lines.map((l) => ({ lineId: l.id, description: desc(l.drugId), quantity: l.qtyOrdered, unit: (dm.get(l.drugId)?.baseUnit ?? "pack").slice(0, 32), unitPrice: money(l.unitCost) })),
      ...(answer ? { response: this.responseView(answer) } : {}),
    };
    const check = validateSupplierOrderView(body);
    if (!check.valid) throw new DomainError("VIEW_CONTRACT_VIOLATION", "The order page does not match the contract", 500, check.errors);
    const now = new Date();
    await this.prisma.supplierOrderLink.update({ where: { id: link.id }, data: { viewCount: { increment: 1 }, lastViewedAt: now, ...(link.firstViewedAt ? {} : { firstViewedAt: now }) } });
    await this.audit(this.prisma, link.orgId, null, "supplier_link.view", link.id, { purchaseOrderId: po.id, n: link.viewCount + 1 });
    return body;
  }

  /** The supplier's one answer. Same idempotencyKey = the first answer again (DUPLICATE); any other answer after it = LINK_USED. */
  async respond(token: string, body: unknown) {
    const check = validateSupplierOrderResponse(body);
    if (!check.valid) { await this.resolve(token); throw linkError("VALIDATION_FAILED", check.errors); }
    const a = body as SupplierAnswer;
    return this.prisma.$transaction(async (tx) => {
      const link0 = await this.resolve(token, tx);
      await tx.$queryRaw`SELECT id FROM "SupplierOrderLink" WHERE id = ${link0.id} FOR UPDATE`;
      const link = await tx.supplierOrderLink.findUniqueOrThrow({ where: { id: link0.id } });
      if (link.status === "REVOKED") throw linkError("LINK_REVOKED");
      const prior = await tx.supplierOrderResponse.findUnique({ where: { linkId: link.id } });
      if (prior) {
        if (prior.idempotencyKey === a.idempotencyKey) return { status: "DUPLICATE" as const, response: this.responseView(prior) };
        return { used: { orgId: link.orgId, linkId: link.id, purchaseOrderId: link.purchaseOrderId } };
      }
      const po = await tx.purchaseOrder.findFirstOrThrow({ where: { id: link.purchaseOrderId, orgId: link.orgId }, include: { lines: { select: { id: true } } } });
      if (po.status === "CANCELLED") throw linkError("LINK_REVOKED");
      const ids = new Set(po.lines.map((l) => l.id));
      const lines = a.lines ?? [];
      if (lines.some((l) => !ids.has(l.lineId)) || new Set(lines.map((l) => l.lineId)).size !== lines.length) throw linkError("VALIDATION_FAILED", ["/lines lineId not on this order or repeated"]);
      const r = await tx.supplierOrderResponse.create({ data: {
        orgId: link.orgId, linkId: link.id, purchaseOrderId: po.id, action: a.action, reason: a.reason ?? null, idempotencyKey: a.idempotencyKey,
        proposedDeliveryDate: a.proposedDeliveryDate ? new Date(`${a.proposedDeliveryDate}T00:00:00Z`) : null, proposedLines: lines.length ? (lines as Prisma.InputJsonValue) : Prisma.DbNull,
        decision: a.action === "PROPOSE_CHANGES" ? "PENDING" : null,
      } });
      await tx.supplierOrderLink.update({ where: { id: link.id }, data: { status: "RESPONDED" } });
      await tx.purchaseOrder.update({ where: { id: po.id }, data: { supplierStatus: a.action === "ACCEPT" ? "ACCEPTED" : a.action === "DECLINE" ? "DECLINED" : "CHANGES_PROPOSED" } });
      await this.audit(tx, link.orgId, null, `supplier_link.${a.action.toLowerCase()}`, link.id, { purchaseOrderId: po.id, responseId: r.id, lines: lines.length, date: a.proposedDeliveryDate ?? null });
      return { status: "RECORDED" as const, response: this.responseView(r) };
    }).then(async (r) => {
      // single use: a second, different answer is refused; the refusal is audited outside the (rolled back) transaction
      if ("used" in r && r.used) { await this.audit(this.prisma, r.used.orgId, null, "supplier_link.reuse_refused", r.used.linkId, { purchaseOrderId: r.used.purchaseOrderId, action: a.action }); throw linkError("LINK_USED"); }
      return r as { status: "RECORDED" | "DUPLICATE"; response: ReturnType<SupplierLinkService["responseView"]> };
    }, async (e) => {
      // a parallel first answer lost the unique race: answer as the winner would (replay or LINK_USED)
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        const p = parseSupplierLink(token)!; const prior = await this.prisma.supplierOrderResponse.findUnique({ where: { linkId: p.linkId } });
        if (prior?.idempotencyKey === a.idempotencyKey) return { status: "DUPLICATE" as const, response: this.responseView(prior) };
        if (prior) await this.audit(this.prisma, prior.orgId, null, "supplier_link.reuse_refused", prior.linkId, { purchaseOrderId: prior.purchaseOrderId, action: a.action });
        throw linkError("LINK_USED");
      }
      throw e;
    });
  }
}
