import { Inject, Injectable } from "@nestjs/common";
import { PriceBookError, nextPrice, resolvePrice, toDecimal, toMinor, type PriceEntry, type PriceList } from "@kiorly/commerce-kernel";
import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { D } from "../../common/money";
import { DomainError } from "../../common/errors";
import { KERNEL, type MarketPackPort } from "../../kernel-adapter/ports";

type Db = PrismaClient | Prisma.TransactionClient;

export interface PriceUpdate { drugId: string; price: string; branchId?: string | null }

/**
 * KPCAT03 price book. Append/close only (DB trigger `price_book_history` enforces it): an update closes the open row
 * (effectiveTo = new effectiveFrom) and inserts a new one. History is never mutated, so the price at any past date is resolvable.
 * Scope: branch-specific row beats the org-wide (central) row.
 */
/** The kernel's price lists for a pharmacy: the central book is the default list, a branch's overrides are its own list (asked for first). */
export const CENTRAL_LIST = "central";
export const branchList = (branchId: string) => `branch:${branchId}`;

@Injectable()
export class PriceService {
  private readonly currencyCache = new Map<string, { currency: string; until: number }>();
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(KERNEL.marketPacks) private readonly packs: MarketPackPort) {}

  /** The organisation's money currency (its market pack); cached for a minute, as prices are resolved on every till line. */
  private async currencyOf(orgId: string, db: Db): Promise<string> {
    const c = this.currencyCache.get(orgId);
    if (c && c.until > Date.now()) return c.currency;
    const t = await db.tenant.findUnique({ where: { id: orgId }, select: { marketCode: true } });
    const currency = this.packs.get(t?.marketCode ?? "EG").currency;
    this.currencyCache.set(orgId, { currency, until: Date.now() + 60_000 });
    return currency;
  }

  /** Price in force at `at` for (branch, drug); null if none. Branch-specific beats central. */
  async priceAt(orgId: string, branchId: string | null, drugId: string, at: Date = new Date(), db: Db = this.prisma): Promise<Prisma.Decimal | null> {
    return (await this.pricesAt(orgId, branchId ?? "", [drugId], at, db)).get(drugId) ?? null;
  }

  /**
   * Prices in force at `at`, resolved by @kiorly/commerce-kernel resolvePrice (E24): the branch's list first, then the central (default) list; within a
   * list the newest version valid at that instant wins; no row = no price (never zero). Rows are versioned in effective-date order per list and drug.
   */
  async pricesAt(orgId: string, branchId: string, drugIds: string[], at: Date = new Date(), db: Db = this.prisma): Promise<Map<string, Prisma.Decimal>> {
    const out = new Map<string, Prisma.Decimal>();
    if (!drugIds.length) return out;
    const [rows, currency] = await Promise.all([
      db.priceBookEntry.findMany({
        where: { orgId, drugId: { in: drugIds }, effectiveFrom: { lte: at }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }], AND: [{ OR: [{ branchId }, { branchId: null }] }] },
        orderBy: [{ effectiveFrom: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      }),
      this.currencyOf(orgId, db),
    ]);
    const lists: PriceList[] = [{ id: CENTRAL_LIST, orgId, isDefault: true, active: true }, ...(branchId ? [{ id: branchList(branchId), orgId, isDefault: false, active: true }] : [])];
    const version = new Map<string, number>();
    const entries: PriceEntry[] = rows.map((r) => {
      const priceListId = r.branchId ? branchList(r.branchId) : CENTRAL_LIST;
      const k = `${priceListId}|${r.drugId}`; const v = (version.get(k) ?? 0) + 1; version.set(k, v);
      return { orgId, priceListId, itemRef: r.drugId, amountMinor: toMinor(r.price.toFixed(2), currency), currency, version: v, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, createdBy: r.createdBy ?? "" };
    });
    for (const id of drugIds) {
      const p = resolvePrice(lists, entries, { orgId, itemRef: id, priceListId: branchId ? branchList(branchId) : null, at });
      if (p) out.set(id, new Prisma.Decimal(toDecimal(p.amountMinor, currency)));
    }
    return out;
  }

  /**
   * One new price version for (scope, drug) through @kiorly/commerce-kernel nextPrice (E24): append-only (a new version starts strictly after the newest
   * one: PRICE_NOT_AFTER_LATEST), closes the open row at its start, refuses a negative price. `skipUnchanged`: the same price as the open row writes nothing.
   * Returns false when nothing was written. The caller's transaction holds the write.
   */
  async writeVersion(tx: Prisma.TransactionClient, i: { orgId: string; drugId: string; branchId: string | null; price: string; at: Date; actorId: string }, opts: { skipUnchanged?: boolean } = {}): Promise<boolean> {
    const currency = await this.currencyOf(i.orgId, tx);
    const priceListId = i.branchId ? branchList(i.branchId) : CENTRAL_LIST;
    const rows = await tx.priceBookEntry.findMany({ where: { orgId: i.orgId, drugId: i.drugId, branchId: i.branchId }, orderBy: [{ effectiveFrom: "asc" }, { createdAt: "asc" }, { id: "asc" }] });
    const entries: PriceEntry[] = rows.map((r, n) => ({ orgId: i.orgId, priceListId, itemRef: i.drugId, amountMinor: toMinor(r.price.toFixed(2), currency), currency, version: n + 1, effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, createdBy: r.createdBy ?? "" }));
    const amountMinor = toMinor(D(i.price).toFixed(2), currency);
    const next = opts.skipUnchanged
      ? nextPrice(entries, { orgId: i.orgId, priceListId, itemRef: i.drugId, amountMinor, currency, actorId: i.actorId, at: i.at }, { skipUnchanged: true })
      : nextPrice(entries, { orgId: i.orgId, priceListId, itemRef: i.drugId, amountMinor, currency, actorId: i.actorId, at: i.at });
    if (next.unchanged) return false;
    if (next.close) {
      const open = rows[next.close.version - 1]!;
      await tx.priceBookEntry.update({ where: { id: open.id }, data: { effectiveTo: next.close.effectiveTo } });
    }
    await tx.priceBookEntry.create({ data: { orgId: i.orgId, drugId: i.drugId, branchId: i.branchId, price: toDecimal(next.open!.amountMinor, currency), effectiveFrom: next.open!.effectiveFrom, createdBy: i.actorId } });
    return true;
  }

  async bulkUpdate(orgId: string, actorId: string, effectiveFrom: Date, items: PriceUpdate[]): Promise<{ updated: number }> {
    if (!items.length) return { updated: 0 };
    return this.prisma.$transaction(async (tx) => {
      let updated = 0;
      for (const it of items) {
        const drug = await tx.drug.findFirst({ where: { id: it.drugId, OR: [{ orgId: null }, { orgId }] }, select: { id: true } });
        if (!drug) throw new DomainError("DRUG_NOT_FOUND", `Drug ${it.drugId} not found`, 404);
        try {
          if (await this.writeVersion(tx, { orgId, drugId: it.drugId, branchId: it.branchId ?? null, price: it.price, at: effectiveFrom, actorId }, { skipUnchanged: true })) updated++;
        } catch (e) {
          if (e instanceof PriceBookError && e.code === "PRICE_NOT_AFTER_LATEST") throw new DomainError("PRICE_CONFLICT", `A price effective ${String(e.details?.newestEffectiveFrom)} already exists; choose a later effective date`, 409, { drugId: it.drugId });
          if (e instanceof PriceBookError && e.code === "PRICE_NEGATIVE") throw new DomainError("INVALID_PRICE", "Price must be >= 0", 400);
          throw e;
        }
      }
      await tx.auditLog.create({ data: { orgId, actorId, action: "price.bulk_update", entityType: "PriceBookEntry", entityId: "bulk", meta: { count: updated, effectiveFrom: effectiveFrom.toISOString() } } });
      return { updated };
    });
  }

  history(orgId: string, drugId: string) {
    return this.prisma.priceBookEntry.findMany({ where: { orgId, drugId }, orderBy: [{ effectiveFrom: "desc" }] });
  }
}
