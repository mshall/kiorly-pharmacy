import { csvWriter } from "@kiorex/engines";
import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "../../../generated/prisma/client";
import { PrismaService } from "../../../prisma/prisma.service";
import { DomainError } from "../../../common/errors";
import { PgRateLimiter, type RawSql } from "../../../common/pg-rate-limit";
import { PriceService } from "../price.service";
import { confirmMatches, protectedDrugs, resetsPerHour, retentionDays } from "./catalogue-guard";

/**
 * Reset of ONE pharmacy's own medicine catalogue (soft delete, undo window). Scope is the rows with `Drug.orgId = <this pharmacy>`: shared seed rows (orgId null), the national list mirror (ADR-063),
 * other pharmacies and platform data are never read or written here. Archiving sets active=false + archivedAt + archiveBatchId and frees the unique keys (sourceKey), nothing is deleted:
 * stock lots, the append-only stock ledger, sales, dispensings, purchase orders and price history keep pointing at the archived rows.
 */
@Injectable()
export class CatalogueResetService {
  private limiter?: PgRateLimiter;
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(PriceService) private readonly prices: PriceService) {}
  private get lim() { return (this.limiter ??= new PgRateLimiter(this.prisma as unknown as RawSql)); }

  /** What a reset would archive and what it keeps. Read only, tenant scoped. */
  async summary(orgId: string) {
    await this.expireBatches(orgId);
    const [tenant, byOrigin, prot] = await Promise.all([
      this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId }, select: { name: true } }),
      this.prisma.drug.groupBy({ by: ["origin"], where: { orgId, active: true, archivedAt: null }, _count: true }),
      protectedDrugs(this.prisma, orgId),
    ]);
    const ids = (await this.prisma.drug.findMany({ where: { orgId, active: true, archivedAt: null }, select: { id: true } })).map((d) => d.id);
    const eligible = ids.filter((id) => !prot.has(id));
    const [priced, priceRows, uoms, policies, lots, movements, sales, dispensings, purchaseOrders, refCount, sharedDemo, batches] = await Promise.all([
      this.prisma.priceBookEntry.groupBy({ by: ["drugId"], where: { orgId, drugId: { in: eligible }, effectiveTo: null } }).then((r) => r.length),
      this.prisma.priceBookEntry.count({ where: { orgId, drugId: { in: eligible } } }),
      this.prisma.uomConversion.count({ where: { orgId, drugId: { in: eligible } } }),
      this.prisma.reorderPolicy.count({ where: { orgId, drugId: { in: eligible } } }),
      this.prisma.stockLot.count({ where: { orgId } }), this.prisma.stockMovement.count({ where: { orgId } }), this.prisma.sale.count({ where: { orgId } }),
      this.prisma.dispensing.count({ where: { orgId } }), this.prisma.purchaseOrder.count({ where: { orgId } }),
      this.prisma.referenceDrug.count({ where: { status: "ACTIVE" } }),
      this.prisma.drug.count({ where: { orgId: null, active: true } }),
      this.batches(orgId),
    ]);
    const by = { stock: 0, orders: 0, purchaseOrders: 0, prescriptions: 0 };
    for (const r of prot.values()) { if (r.stock) by.stock++; if (r.orders) by.orders++; if (r.purchaseOrders) by.purchaseOrders++; if (r.prescriptions) by.prescriptions++; }
    return {
      pharmacyName: tenant.name, retentionDays: retentionDays(), resetsPerHour: resetsPerHour(),
      remove: { items: eligible.length, own: byOrigin.find((o) => o.origin === "OWN")?._count ?? 0, adopted: byOrigin.find((o) => o.origin === "REFERENCE")?._count ?? 0, pricedItems: priced, priceEntries: priceRows, packUnits: uoms, reorderPolicies: policies },
      protected: { items: prot.size, ...by },
      kept: { stockLots: lots, stockMovements: movements, sales, dispensings, purchaseOrders, nationalListItems: refCount, sharedDemoItems: sharedDemo },
      canReset: eligible.length > 0, batches,
    };
  }

  async batches(orgId: string) {
    await this.expireBatches(orgId);
    const rows = await this.prisma.catalogueResetBatch.findMany({ where: { orgId }, orderBy: { createdAt: "desc" }, take: 10 });
    return rows.map((b) => ({ id: b.id, status: b.status, itemCount: b.itemCount, priceCount: b.priceCount, protectedCount: b.protectedCount, reason: b.reason, createdAt: b.createdAt, expiresAt: b.expiresAt, restoredAt: b.restoredAt, restoredCount: b.restoredCount, canUndo: b.status === "ACTIVE" && b.expiresAt > new Date() }));
  }

  private async expireBatches(orgId: string) { await this.prisma.catalogueResetBatch.updateMany({ where: { orgId, status: "ACTIVE", expiresAt: { lt: new Date() } }, data: { status: "EXPIRED" } }); }

  /** Archives every eligible own item in one transaction. `reason` IMPORT_REPLACE is used by the importer's replace mode (same guards, same undo). */
  async reset(orgId: string, actorId: string, typed: string, reason: "RESET" | "IMPORT_REPLACE" = "RESET", skipConfirm = false) {
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId }, select: { name: true } });
    if (!skipConfirm && !confirmMatches(typed, tenant.name)) throw new DomainError("CONFIRMATION_MISMATCH", "Type the pharmacy name or the confirmation word exactly", 400);
    const hit = await this.lim.hit(`catalogue-reset:${orgId}`, resetsPerHour(), 3_600_000);
    if (!hit.ok) throw new DomainError("RATE_LIMITED", `Too many resets in the last hour; try again in ${Math.ceil(hit.retryAfterSec / 60)} min`, 429, { retryAfterSec: hit.retryAfterSec });
    const res = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`catalogue:${orgId}`}))`;
      const prot = await protectedDrugs(tx, orgId);
      const mine = await tx.drug.findMany({ where: { orgId, active: true, archivedAt: null }, select: { id: true } });
      const ids = mine.map((d) => d.id).filter((id) => !prot.has(id));
      if (!ids.length) throw new DomainError("NOTHING_TO_RESET", prot.size ? "Every item still has stock or open work; nothing can be reset yet" : "The catalogue has no items of your own", 409, { protectedItems: prot.size });
      const priceCount = await tx.priceBookEntry.count({ where: { orgId, drugId: { in: ids }, effectiveTo: null } });
      const expiresAt = new Date(Date.now() + retentionDays() * 86_400_000);
      const batch = await tx.catalogueResetBatch.create({ data: { orgId, actorId, itemCount: ids.length, priceCount, protectedCount: prot.size, reason, expiresAt } });
      // org and id are both in the WHERE: even a forged id list could never touch another pharmacy's row
      await tx.$executeRaw`UPDATE "Drug" SET active = false, "archivedAt" = now(), "archiveBatchId" = ${batch.id}, "archivedSourceKey" = "sourceKey", "sourceKey" = NULL WHERE "orgId" = ${orgId} AND id IN (${Prisma.join(ids)}) AND "archivedAt" IS NULL`;
      await tx.auditLog.create({ data: { orgId, actorId, action: "catalogue.reset", entityType: "Drug", entityId: batch.id, meta: { batchId: batch.id, items: ids.length, prices: priceCount, protectedItems: prot.size, reason, undoUntil: expiresAt.toISOString() } } });
      return { batchId: batch.id, archived: ids.length, priceEntries: priceCount, protectedItems: prot.size, undoUntil: expiresAt };
    }, { timeout: 120_000, maxWait: 20_000 });
    return res;
  }

  /** Undo: restores the batch's items unless a live item has taken their key meanwhile (those stay archived and are reported). */
  async restore(orgId: string, actorId: string, batchId: string) {
    await this.expireBatches(orgId);
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`catalogue:${orgId}`}))`;
      const b = await tx.catalogueResetBatch.findFirst({ where: { id: batchId, orgId } });
      if (!b) throw new DomainError("NOT_FOUND", "Reset not found", 404);
      if (b.status === "RESTORED") throw new DomainError("ALREADY_RESTORED", "This reset was already undone", 409);
      if (b.status !== "ACTIVE" || b.expiresAt < new Date()) throw new DomainError("UNDO_EXPIRED", "The undo window of this reset is over", 409);
      const conflicts = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT a.id FROM "Drug" a WHERE a."orgId" = ${orgId} AND a."archiveBatchId" = ${batchId} AND a."archivedAt" IS NOT NULL AND (
          (a."archivedSourceKey" IS NOT NULL AND EXISTS (SELECT 1 FROM "Drug" l WHERE l."sourceKey" = a."archivedSourceKey"))
          OR (a."edaRegNo" IS NOT NULL AND EXISTS (SELECT 1 FROM "Drug" l WHERE l."orgId" = ${orgId} AND l."archivedAt" IS NULL AND l."edaRegNo" = a."edaRegNo"))
          OR (a."referenceItemId" IS NOT NULL AND EXISTS (SELECT 1 FROM "Drug" l WHERE l."orgId" = ${orgId} AND l."archivedAt" IS NULL AND l."referenceItemId" = a."referenceItemId")))`);
      const skip = new Set(conflicts.map((c) => c.id));
      const all = await tx.drug.findMany({ where: { orgId, archiveBatchId: batchId, archivedAt: { not: null } }, select: { id: true } });
      const ids = all.map((d) => d.id).filter((id) => !skip.has(id));
      let restored = 0;
      if (ids.length) restored = await tx.$executeRaw`UPDATE "Drug" SET active = true, "archivedAt" = NULL, "archiveBatchId" = NULL, "sourceKey" = "archivedSourceKey", "archivedSourceKey" = NULL WHERE "orgId" = ${orgId} AND id IN (${Prisma.join(ids)})`;
      await tx.catalogueResetBatch.update({ where: { id: batchId }, data: { status: "RESTORED", restoredAt: new Date(), restoredBy: actorId, restoredCount: restored } });
      await tx.auditLog.create({ data: { orgId, actorId, action: "catalogue.reset_undo", entityType: "Drug", entityId: batchId, meta: { batchId, restored, conflicts: skip.size } } });
      return { restored, conflicts: skip.size };
    }, { timeout: 120_000, maxWait: 20_000 });
  }

  /** The catalogue as a CSV in the import template's columns (so a backup can be imported back). Own active items only. */
  async backupCsv(orgId: string, actorId: string): Promise<string> {
    const drugs = await this.prisma.drug.findMany({ where: { orgId, active: true, archivedAt: null }, orderBy: [{ brandName: "asc" }, { id: "asc" }] });
    const price = await this.prices.pricesAt(orgId, "", drugs.map((d) => d.id));
    await this.prisma.auditLog.create({ data: { orgId, actorId, action: "catalogue.backup_download", entityType: "Drug", entityId: "bulk", meta: { items: drugs.length } } });
    const prefix = `${orgId}:`;
    return csvWriter.toCsv([BACKUP_HEADERS, ...drugs.map((d) => [d.brandName, d.brandNameAr, d.activeIngredient, d.strength, d.dosageForm, d.packSize, d.gtin, d.manufacturer, price.get(d.id)?.toFixed(2) ?? "", d.category, d.edaRegNo ?? "", d.sourceKey?.startsWith(`${prefix}supplier:`) ? d.sourceKey.slice(prefix.length + 9) : "", d.rxOnly ? "yes" : "no", d.otc ? "yes" : "no", d.coldChain ? "yes" : "no", d.controlledSchedule, d.baseUnit])]);
  }
}

export const BACKUP_HEADERS = ["name", "arabic name", "active ingredient", "strength", "dosage form", "pack size", "barcode", "manufacturer", "price", "category", "eda reg no", "supplier code", "rx only", "otc", "cold chain", "controlled schedule", "base unit"];
