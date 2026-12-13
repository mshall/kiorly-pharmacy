import { Inject, Injectable } from "@nestjs/common";
import { auditChain } from "@kiorly/engines";
import { PrismaService } from "../prisma/prisma.service";
import { DomainError } from "../common/errors";
import type { AuthUser } from "../auth/auth-user";

export type VerifyFailure = auditChain.VerifyFailure;
const BATCH = 2000;

/** Prisma adapter for the E48 `AuditStore` port (@kiorly/engines auditChain). Storage only: the chain, seal and verify logic live in the engine. */
export class PrismaAuditStore implements auditChain.AuditStore {
  constructor(private readonly prisma: PrismaService, private readonly createdBy?: string) {}
  checkpoints(orgId: string) { return this.prisma.auditChainCheckpoint.findMany({ where: { orgId }, orderBy: { seq: "asc" } }); }
  async latestCheckpoint(orgId: string) { return (await this.prisma.auditChainCheckpoint.findFirst({ where: { orgId }, orderBy: { seq: "desc" } })) ?? null; }
  /** Streams rows of a segment in (at, id) order: after (exclusive) .. upTo (inclusive). */
  async *rows(orgId: string, after: auditChain.Cursor | null, upTo: auditChain.Cursor | null): AsyncGenerator<auditChain.ChainRow> {
    let cursor = after;
    for (;;) {
      const batch = await this.prisma.auditLog.findMany({
        where: { orgId, ...(cursor ? { OR: [{ at: { gt: cursor.at } }, { at: cursor.at, id: { gt: cursor.id } }] } : {}), ...(upTo ? { AND: [{ OR: [{ at: { lt: upTo.at } }, { at: upTo.at, id: { lte: upTo.id } }] }] } : {}) },
        orderBy: [{ at: "asc" }, { id: "asc" }], take: BATCH,
      });
      for (const r of batch) yield r as unknown as auditChain.ChainRow;
      if (batch.length < BATCH) return;
      const last = batch[batch.length - 1]!; cursor = { at: last.at, id: last.id };
    }
  }
  async insertCheckpoint(orgId: string, cp: auditChain.Checkpoint) {
    try { await this.prisma.auditChainCheckpoint.create({ data: { orgId, ...cp, createdBy: this.createdBy ?? null } }); return "CREATED" as const; }
    catch (e) { if ((e as { code?: string }).code === "P2002") return "CONFLICT" as const; throw e; }
  }
}

/**
 * E48 tamper-evidence over the append-only AuditLog (which already refuses UPDATE and DELETE through a trigger; this detects what a
 * superuser or a restored backup could still change). The write path is untouched: `seal` commits a checkpoint to the hash chain of
 * every audit row of the org up to a cutoff; `verify` recomputes every sealed segment and compares. Rows newer than the last seal are
 * reported as unsealed, never as valid. Per organisation.
 */
@Injectable()
export class AuditVerifyService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async seal(user: AuthUser, marginMinutes = 10) {
    if (!Number.isFinite(marginMinutes) || marginMinutes < 0) throw new DomainError("INVALID_MARGIN", "marginMinutes must be >= 0", 400);
    const r = await auditChain.sealAudit(new PrismaAuditStore(this.prisma, user.userId), user.orgId, { marginMs: marginMinutes * 60_000 });
    if (r.sealed) {
      const cp = await this.prisma.auditChainCheckpoint.findFirstOrThrow({ where: { orgId: user.orgId, seq: r.seq } });
      await this.prisma.auditLog.create({ data: { orgId: user.orgId, actorId: user.userId, action: "audit.seal", entityType: "AuditChainCheckpoint", entityId: cp.id, meta: { seq: r.seq, rows: r.rows } } });
      return { sealed: true, seq: r.seq, rows: r.rows, upTo: r.upTo, chainHash: r.chainHash };
    }
    if (r.reason === "CONFLICT") throw new DomainError("SEAL_CONFLICT", "Another seal is in progress; retry", 409);
    return { sealed: false, reason: r.reason, seq: r.seq };
  }

  async verify(orgId: string) {
    const r = await auditChain.verifyAudit(new PrismaAuditStore(this.prisma), orgId);
    return { ...r, note: "Rows newer than the last seal are not covered; run POST /audit/seal regularly." };
  }
}
