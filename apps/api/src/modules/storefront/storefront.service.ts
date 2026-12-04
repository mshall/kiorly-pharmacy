import { Inject, Injectable } from "@nestjs/common";
import { randomInt } from "node:crypto";
import { PrismaService } from "../../prisma/prisma.service";
import { PriceService } from "../catalogue/price.service";
import { FeatureFlagsService } from "../../feature-flags/feature-flags.service";
import { DomainError, conflict, notFound } from "../../common/errors";
import { D, money, sum } from "../../common/money";
import { marketToday } from "../../common/dates";
import type { AuthUser } from "../../auth/auth-user";

const NEXT: Record<string, string[]> = { NEW: ["READY", "CANCELLED"], READY: ["COLLECTED", "CANCELLED"], COLLECTED: [], CANCELLED: [] };

/**
 * P06 the pharmacy's own storefront: non-prescription medicines in stock at one branch, ordered for collection and paid at the counter (no online payment,
 * no delivery here). Launch-locked OFF until the online-ordering rules are settled by counsel (NH-PH-004); every public call checks the flag for the organisation.
 */
@Injectable()
export class StorefrontService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(PriceService) private readonly prices: PriceService, @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService) {}

  private async branch(branchId: string) {
    const b = await this.prisma.branch.findFirst({ where: { id: branchId, active: true }, select: { id: true, orgId: true, name: true, address: true, phone: true } });
    if (!b) throw notFound("Pharmacy");
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: b.orgId }, select: { name: true, marketCode: true } });
    if (!this.flags.isEnabled("pharmacy.storefront", { orgId: b.orgId, market: t.marketCode })) throw new DomainError("FEATURE_DISABLED", "This pharmacy does not take online orders", 403);
    return { ...b, pharmacy: t.name };
  }

  /** Public catalogue: OTC (not prescription-only, not controlled), with a price and sellable stock at the branch. */
  async catalogue(branchId: string, q?: string) {
    const b = await this.branch(branchId);
    const today = marketToday();
    const lots = await this.prisma.stockLot.groupBy({ by: ["drugId"], where: { branchId: b.id, status: { in: ["AVAILABLE", "RESERVED"] }, qtyOnHand: { gt: 0 }, expiryDate: { gte: today } }, _sum: { qtyOnHand: true } });
    const drugs = await this.prisma.drug.findMany({ where: { id: { in: lots.map((l) => l.drugId) }, rxOnly: false, controlledSchedule: "NONE", active: true, ...(q ? { OR: [{ brandName: { contains: q, mode: "insensitive" } }, { brandNameAr: { contains: q } }, { activeIngredient: { contains: q, mode: "insensitive" } }] } : {}) }, select: { id: true, brandName: true, brandNameAr: true, strength: true, dosageForm: true }, take: 200, orderBy: { brandName: "asc" } });
    const items = [];
    for (const d of drugs) { const p = await this.prices.priceAt(b.orgId, b.id, d.id); if (p) items.push({ ...d, price: money(p), available: (lots.find((l) => l.drugId === d.id)?._sum.qtyOnHand ?? 0) > 0 }); }
    return { pharmacy: b.pharmacy, branch: { name: b.name, address: b.address, phone: b.phone }, items };
  }

  async order(branchId: string, d: { customerName: string; phone: string; lines: Array<{ drugId: string; quantity: number }> }) {
    const b = await this.branch(branchId);
    const ids = [...new Set(d.lines.map((l) => l.drugId))];
    const drugs = await this.prisma.drug.findMany({ where: { id: { in: ids }, rxOnly: false, controlledSchedule: "NONE", active: true, OR: [{ orgId: null }, { orgId: b.orgId }] }, select: { id: true } });
    if (drugs.length !== ids.length) throw new DomainError("STOREFRONT_ITEM_NOT_AVAILABLE", "Some items cannot be ordered online", 422);
    const lines = [];
    for (const l of d.lines) { const p = await this.prices.priceAt(b.orgId, b.id, l.drugId); if (!p) throw new DomainError("STOREFRONT_ITEM_NOT_AVAILABLE", "Some items cannot be ordered online", 422); lines.push({ drugId: l.drugId, quantity: l.quantity, unitPrice: money(p) }); }
    const total = sum(lines.map((l) => D(l.unitPrice).mul(l.quantity)));
    const number = `WEB-${Date.now().toString(36).slice(-5).toUpperCase()}${randomInt(0, 1296).toString(36).padStart(2, "0").toUpperCase()}`;
    const o = await this.prisma.storefrontOrder.create({ data: { orgId: b.orgId, branchId: b.id, number, customerName: d.customerName.trim(), phone: d.phone.trim(), lines, total } });
    await this.prisma.alert.createMany({ data: [{ orgId: b.orgId, branchId: b.id, kind: "STOREFRONT_ORDER", severity: "INFO", title: `Online order ${number}`, link: "/storefront", refType: "StorefrontOrder", refId: o.id, dedupeKey: `storefront:${o.id}` }], skipDuplicates: true });
    return { number, total: money(total), status: o.status };
  }

  async list(u: AuthUser, status?: string) {
    const rows = await this.prisma.storefrontOrder.findMany({ where: { orgId: u.orgId, ...(u.branchId ? { branchId: u.branchId } : {}), ...(status ? { status } : { status: { in: ["NEW", "READY"] } }) }, orderBy: { createdAt: "asc" }, take: 200 });
    return rows.map((r) => ({ ...r, total: money(r.total) }));
  }
  async move(u: AuthUser, id: string, to: string) {
    const o = await this.prisma.storefrontOrder.findFirst({ where: { id, orgId: u.orgId } });
    if (!o) throw notFound("Order", id);
    if (!NEXT[o.status]?.includes(to)) throw new DomainError("BAD_TRANSITION", `${o.status} -> ${to} is not allowed`, 409);
    const n = await this.prisma.storefrontOrder.updateMany({ where: { id, status: o.status }, data: { status: to } });
    if (!n.count) throw conflict("STOREFRONT_ORDER_CHANGED", "The order changed meanwhile; reload");
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "storefront.order_moved", entityType: "StorefrontOrder", entityId: id, meta: { from: o.status, to } } });
    return { ...o, status: to, total: money(o.total) };
  }
}
