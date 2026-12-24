import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError, conflict, notFound } from "../../common/errors";
import { decideCountLines, type CountLineWrite } from "./count-cas";
import { StockLedger } from "./stock-ledger.service";
import type { AuthUser } from "../../auth/auth-user";

/** KPINV05 stock counts (cycle / full) with variance approval. Variance = counted - expected (snapshot at count start). */
@Injectable()
export class CountsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(StockLedger) private readonly ledger: StockLedger) {}

  async start(user: AuthUser, branchId: string, type: "CYCLE" | "FULL", drugIds?: string[]) {
    if (type === "CYCLE" && !drugIds?.length) throw new DomainError("SCOPE_REQUIRED", "A cycle count needs at least one drug", 400);
    const open = await this.prisma.stockCount.findFirst({ where: { orgId: user.orgId, branchId, status: { in: ["OPEN", "PENDING_APPROVAL"] } } });
    if (open) throw new DomainError("COUNT_IN_PROGRESS", "Another count is open for this branch", 409, { countId: open.id });
    const lots = await this.prisma.stockLot.findMany({ where: { orgId: user.orgId, branchId, ...(type === "CYCLE" ? { drugId: { in: drugIds } } : {}), OR: [{ qtyOnHand: { not: 0 } }, { status: { in: ["AVAILABLE", "QUARANTINE"] } }] } });
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.stockCount.create({ data: { orgId: user.orgId, branchId, type, startedBy: user.userId, lines: { create: lots.map((l) => ({ lotId: l.id, qtyExpected: l.qtyOnHand })) } }, include: { lines: true } });
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "count.start", entityType: "StockCount", entityId: c.id, meta: { type, lots: lots.length } } });
      return c;
    });
  }

  async get(orgId: string, id: string) {
    const c = await this.prisma.stockCount.findFirst({ where: { id, orgId }, include: { lines: true } });
    if (!c) throw notFound("Stock count", id);
    const lots = await this.prisma.stockLot.findMany({ where: { id: { in: c.lines.map((l) => l.lotId) } }, include: { drug: { select: { brandName: true, brandNameAr: true } } } });
    const lm = new Map(lots.map((l) => [l.id, l]));
    // a stable counting sheet: product, then lot number (row order from the database changes after every save, which reshuffled the sheet mid-count)
    const lines = c.lines.map((l) => ({ ...l, lotNumber: lm.get(l.lotId)?.lotNumber, brandName: lm.get(l.lotId)?.drug.brandName, brandNameAr: lm.get(l.lotId)?.drug.brandNameAr, expiryDate: lm.get(l.lotId)?.expiryDate, variance: l.qtyCounted == null ? null : l.qtyCounted - l.qtyExpected }));
    lines.sort((x, y) => (x.brandName ?? "").localeCompare(y.brandName ?? "", "en") || (x.lotNumber ?? "").localeCompare(y.lotNumber ?? "", "en") || x.id.localeCompare(y.id));
    return { ...c, lines };
  }

  list(orgId: string, branchId?: string) {
    return this.prisma.stockCount.findMany({ where: { orgId, ...(branchId ? { branchId } : {}) }, orderBy: { startedAt: "desc" }, take: 50 });
  }

  /**
   * KUXF-05b POLICY-02: compare-and-set, never last-write-wins. Each line names the counted value the writer saw (`baseQtyCounted`, absent = uncounted).
   * If another counter changed the lot since, the whole request is refused with 409 STOCK_COUNT_CONFLICT (current value included) and nothing is written;
   * the client parks it for a person. A replay of an already applied line is a no-op, so a lost response can be retried safely.
   */
  async record(user: AuthUser, id: string, lines: CountLineWrite[]) {
    const c = await this.prisma.stockCount.findFirst({ where: { id, orgId: user.orgId } });
    if (!c) throw notFound("Stock count", id);
    if (c.status !== "OPEN") throw new DomainError("COUNT_NOT_OPEN", "Count is not open", 409);
    for (const l of lines) if (!Number.isInteger(l.qtyCounted) || l.qtyCounted < 0) throw new DomainError("INVALID_QUANTITY", "Counted quantity must be >= 0", 400);
    try {
      await this.prisma.$transaction(async (tx) => {
        const rows = await tx.stockCountLine.findMany({ where: { stockCountId: id, lotId: { in: lines.map((l) => l.lotId) } }, select: { lotId: true, qtyCounted: true } });
        const d = decideCountLines(new Map(rows.map((r) => [r.lotId, r.qtyCounted])), lines);
        if (d.missing.length) throw new DomainError("LOT_NOT_IN_COUNT", `Lot ${d.missing[0]} is not part of this count`, 409);
        if (d.conflicts.length) throw conflict("STOCK_COUNT_CONFLICT", "A counted value changed since you started; recount or review before saving", { conflicts: d.conflicts });
        for (const a of d.apply) {
          const r = await tx.stockCountLine.updateMany({ where: { stockCountId: id, lotId: a.lotId, qtyCounted: a.base }, data: { qtyCounted: a.qtyCounted } });
          if (r.count !== 1) { // lost a race with another counter between the read and the conditional write
            const now = await tx.stockCountLine.findMany({ where: { stockCountId: id, lotId: a.lotId }, select: { qtyCounted: true } });
            throw conflict("STOCK_COUNT_CONFLICT", "A counted value changed since you started; recount or review before saving", { conflicts: [{ lotId: a.lotId, base: a.base, current: now[0]?.qtyCounted ?? null, mine: a.qtyCounted }] });
          }
        }
      });
    } catch (e) {
      if (e instanceof DomainError && e.code === "STOCK_COUNT_CONFLICT") {
        await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "count.line_conflict", entityType: "StockCount", entityId: id, meta: { lots: ((e.details as { conflicts: Array<{ lotId: string }> }).conflicts).map((x) => x.lotId) } } });
      }
      throw e;
    }
    return this.get(user.orgId, id);
  }

  async submit(user: AuthUser, id: string) {
    const c = await this.get(user.orgId, id);
    if (c.status !== "OPEN") throw new DomainError("COUNT_NOT_OPEN", "Count is not open", 409);
    const missing = c.lines.filter((l) => l.qtyCounted == null).length;
    if (missing && c.type === "FULL") throw new DomainError("UNCOUNTED_LINES", `${missing} lot(s) have not been counted`, 409, { missing });
    await this.prisma.stockCount.update({ where: { id }, data: { status: "PENDING_APPROVAL" } });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "count.submit", entityType: "StockCount", entityId: id } });
    return this.get(user.orgId, id);
  }

  /** Approval posts COUNT_VARIANCE movements. The approver must differ from the counter unless they are the owner. */
  async approve(user: AuthUser, id: string, witness?: { id: string; name: string }) {
    const c = await this.get(user.orgId, id);
    if (c.status !== "PENDING_APPROVAL") throw new DomainError("COUNT_NOT_PENDING", "Count is not awaiting approval", 409);
    if (c.startedBy === user.userId && user.role !== "OWNER") throw new DomainError("SELF_APPROVAL", "Variance must be approved by someone other than the counter", 403);
    await this.prisma.$transaction(async (tx) => {
      let posted = 0;
      for (const l of c.lines) {
        if (l.qtyCounted == null) continue;
        const variance = l.qtyCounted - l.qtyExpected;
        if (variance === 0) continue;
        const lot = await this.ledger.lockLot(tx, l.lotId, user.orgId);
        await this.ledger.post(tx, { orgId: user.orgId, branchId: lot.branchId, lotId: l.lotId, type: "COUNT_VARIANCE", quantity: variance, performedBy: user.userId, approvedBy: user.userId, reason: `Count ${c.type} variance`, witness, refType: "StockCount", refId: id });
        posted++;
      }
      await tx.stockCount.update({ where: { id }, data: { status: "APPROVED", approvedBy: user.userId, closedAt: new Date() } });
      await tx.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "count.approve", entityType: "StockCount", entityId: id, meta: { variancesPosted: posted } } });
    });
    return this.get(user.orgId, id);
  }

  async reject(user: AuthUser, id: string) {
    const c = await this.prisma.stockCount.findFirst({ where: { id, orgId: user.orgId } });
    if (!c) throw notFound("Stock count", id);
    if (c.status !== "PENDING_APPROVAL" && c.status !== "OPEN") throw new DomainError("COUNT_NOT_PENDING", "Count cannot be rejected", 409);
    await this.prisma.stockCount.update({ where: { id }, data: { status: "REJECTED", closedAt: new Date(), approvedBy: user.userId } });
    await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "count.reject", entityType: "StockCount", entityId: id } });
    return this.get(user.orgId, id);
  }
}
