import type { outboxRunner } from "@kiorly/engines";
import { Prisma, type PrismaClient } from "../generated/prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;
const due = (now: Date) => ({ OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] });

/**
 * Prisma adapter for the shared E39/E46 `OutboxStore` port (@kiorly/engines outboxRunner, G-P1-04). Storage only: enqueue-once, claim lease,
 * backoff, dead-lettering and scoped replay are the engine's. `tx` is the caller's business transaction, so the event exists iff the change committed.
 */
export class PrismaOutboxStore implements outboxRunner.OutboxStore<Prisma.TransactionClient> {
  /** `bound`: run every call in this transaction (the operator replay writes its audit row in the same one). */
  constructor(private readonly prisma: PrismaClient, private readonly bound?: Prisma.TransactionClient) {}
  private db(tx?: Db): Db { return tx ?? this.bound ?? this.prisma; }

  async findByDedupe(orgId: string, dedupeKey: string, tx?: Prisma.TransactionClient) {
    const r = await this.db(tx).outboxEvent.findUnique({ where: { orgId_dedupeKey: { orgId, dedupeKey } }, select: { id: true } });
    return r ? { id: r.id } : null;
  }
  async insert(row: outboxRunner.OutboxInsert, tx?: Prisma.TransactionClient) {
    await this.db(tx).outboxEvent.create({ data: { id: row.id, orgId: row.orgId, type: row.type, aggregateType: row.aggregateType, aggregateId: row.aggregateId, payload: row.payload as unknown as Prisma.InputJsonValue, dedupeKey: row.dedupeKey, target: row.target } });
  }
  isDuplicateError(err: unknown) { return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"; }
  async findDue(now: Date, limit: number) {
    const rows = await this.db().outboxEvent.findMany({ where: { status: "PENDING", ...due(now) }, orderBy: { occurredAt: "asc" }, take: limit, select: { id: true, orgId: true, type: true, payload: true, attempts: true } });
    return rows.map((r) => ({ id: r.id, orgId: r.orgId, type: r.type, payload: r.payload, attempts: r.attempts }));
  }
  async claim(id: string, now: Date, leaseUntil: Date) {
    const r = await this.db().outboxEvent.updateMany({ where: { id, status: "PENDING", ...due(now) }, data: { nextAttemptAt: leaseUntil } });
    return r.count === 1;
  }
  async markSent(id: string, at: Date, attempts: number) {
    await this.db().outboxEvent.update({ where: { id }, data: { status: "SENT", sentAt: at, attempts, lastError: null } });
  }
  async markFailed(id: string, attempts: number, nextAttemptAt: Date, error: string, dead: boolean) {
    await this.db().outboxEvent.update({ where: { id }, data: { attempts, lastError: error, status: dead ? "FAILED" : "PENDING", nextAttemptAt } });
  }
  /**
   * F-03 delivery selection: due PENDING rows, oldest first, leaving out a row while an earlier PENDING row of the same aggregate (organisation, aggregateType,
   * aggregateId, target) exists, so a later event never overtakes a failing earlier one. Checked in the database, so it also holds across workers.
   */
  async findDueOrdered(now: Date, limit: number) {
    const ids = (await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT e.id FROM "OutboxEvent" e
      WHERE e.status = 'PENDING' AND (e."nextAttemptAt" IS NULL OR e."nextAttemptAt" <= ${now})
        AND NOT EXISTS (SELECT 1 FROM "OutboxEvent" p WHERE p."orgId" = e."orgId" AND p."aggregateType" = e."aggregateType" AND p."aggregateId" = e."aggregateId" AND p."target" = e."target"
          AND p.status = 'PENDING' AND p.id <> e.id AND (p."occurredAt" < e."occurredAt" OR (p."occurredAt" = e."occurredAt" AND p.id < e.id)))
      ORDER BY e."occurredAt" ASC, e.id ASC LIMIT ${limit}`).map((r) => r.id);
    if (!ids.length) return [];
    const rows = await this.prisma.outboxEvent.findMany({ where: { id: { in: ids } }, select: { id: true, orgId: true, type: true, payload: true, attempts: true, target: true, occurredAt: true, horizonStartedAt: true } });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => byId.get(id)!).filter(Boolean);
  }
  /** F-03: what the outbox holds for one organisation (no payloads). */
  async pendingAndFailed(orgId: string) {
    return this.prisma.outboxEvent.findMany({ where: { orgId, status: { in: ["PENDING", "FAILED"] } }, select: { status: true, attempts: true, occurredAt: true, target: true } });
  }
  async resetFailed(orgId: string, ids: string[], now: Date) {
    // F-03: a replay starts a fresh horizon (horizonStartedAt), so a replayed row is not FAILED again on its first failure just because it happened long ago
    const r = await this.db().outboxEvent.updateMany({ where: { orgId, id: { in: ids }, status: "FAILED" }, data: { status: "PENDING", attempts: 0, nextAttemptAt: now, lastError: null, horizonStartedAt: now } });
    return r.count;
  }
}
