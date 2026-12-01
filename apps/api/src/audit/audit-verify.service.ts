import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { DomainError } from "../common/errors";
import type { AuthUser } from "../auth/auth-user";
import { GENESIS, chainStep, type ChainRow } from "./audit-chain";

export type VerifyFailure = { seq: number; reason: "HASH_MISMATCH" | "ROW_COUNT_MISMATCH" | "CHECKPOINT_CHAIN_BROKEN" | "SEQ_GAP" };
const BATCH = 2000;

/**
 * E48 tamper-evidence over the append-only AuditLog (which already refuses UPDATE and DELETE through a trigger; this detects what a
 * superuser or a restored backup could still change). The write path is untouched: `seal` commits a checkpoint to the hash chain of
 * every audit row of the org up to a cutoff; `verify` recomputes every sealed segment and compares. Rows newer than the last seal are
 * reported as unsealed, never as valid. Per organisation.
 */
@Injectable()
export class AuditVerifyService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Streams rows of a segment in (at, id) order: after (exclusive) .. upTo (inclusive). */
  private async *rows(orgId: string, after: { at: Date; id: string } | null, upTo: { at: Date; id: string } | null): AsyncGenerator<ChainRow> {
    let cursor = after;
    for (;;) {
      const batch = await this.prisma.auditLog.findMany({
        where: { orgId, ...(cursor ? { OR: [{ at: { gt: cursor.at } }, { at: cursor.at, id: { gt: cursor.id } }] } : {}), ...(upTo ? { AND: [{ OR: [{ at: { lt: upTo.at } }, { at: upTo.at, id: { lte: upTo.id } }] }] } : {}) },
        orderBy: [{ at: "asc" }, { id: "asc" }], take: BATCH,
      });
      for (const r of batch) yield r as unknown as ChainRow;
      if (batch.length < BATCH) return;
      const last = batch[batch.length - 1]!; cursor = { at: last.at, id: last.id };
    }
  }

  /** Seals every audit row older than `marginMinutes` (a transaction that started before the cutoff but commits after it would otherwise land inside a sealed range). */
  async seal(user: AuthUser, marginMinutes = 10) {
    if (!Number.isFinite(marginMinutes) || marginMinutes < 0) throw new DomainError("INVALID_MARGIN", "marginMinutes must be >= 0", 400);
    const orgId = user.orgId;
    for (let attempt = 0; attempt < 3; attempt++) {
      const prev = await this.prisma.auditChainCheckpoint.findFirst({ where: { orgId }, orderBy: { seq: "desc" } });
      const cutoff = new Date(Date.now() - marginMinutes * 60_000);
      let h = prev?.chainHash ?? GENESIS, n = 0; let last: ChainRow | null = null;
      for await (const r of this.rows(orgId, prev ? { at: prev.upToAt, id: prev.upToId } : null, null)) {
        if (r.at > cutoff) break;
        h = chainStep(h, r); n++; last = r;
      }
      if (!last) return { sealed: false, reason: "NOTHING_TO_SEAL", seq: prev?.seq ?? 0 };
      try {
        const cp = await this.prisma.auditChainCheckpoint.create({ data: { orgId, seq: (prev?.seq ?? 0) + 1, upToAt: last.at, upToId: last.id, rowCount: n, chainHash: h, prevChainHash: prev?.chainHash ?? GENESIS, createdBy: user.userId } });
        await this.prisma.auditLog.create({ data: { orgId, actorId: user.userId, action: "audit.seal", entityType: "AuditChainCheckpoint", entityId: cp.id, meta: { seq: cp.seq, rows: n } } });
        return { sealed: true, seq: cp.seq, rows: n, upTo: last.at, chainHash: h };
      } catch (e) { if ((e as { code?: string }).code !== "P2002") throw e; /* a concurrent seal took this seq: recompute from the new tip */ }
    }
    throw new DomainError("SEAL_CONFLICT", "Another seal is in progress; retry", 409);
  }

  async verify(orgId: string) {
    const cps = await this.prisma.auditChainCheckpoint.findMany({ where: { orgId }, orderBy: { seq: "asc" } });
    const failures: VerifyFailure[] = []; let sealedRows = 0;
    let prev: { seq: number; chainHash: string; upToAt: Date; upToId: string } | null = null;
    for (const cp of cps) {
      if (cp.seq !== (prev?.seq ?? 0) + 1) failures.push({ seq: cp.seq, reason: "SEQ_GAP" });
      if (cp.prevChainHash !== (prev?.chainHash ?? GENESIS)) failures.push({ seq: cp.seq, reason: "CHECKPOINT_CHAIN_BROKEN" });
      let h = cp.prevChainHash, n = 0;
      for await (const r of this.rows(orgId, prev ? { at: prev.upToAt, id: prev.upToId } : null, { at: cp.upToAt, id: cp.upToId })) { h = chainStep(h, r); n++; }
      if (n !== cp.rowCount) failures.push({ seq: cp.seq, reason: "ROW_COUNT_MISMATCH" });
      else if (h !== cp.chainHash) failures.push({ seq: cp.seq, reason: "HASH_MISMATCH" });
      sealedRows += cp.rowCount; prev = cp;
    }
    let unsealed = 0;
    for await (const _ of this.rows(orgId, prev ? { at: prev.upToAt, id: prev.upToId } : null, null)) unsealed++;
    return { ok: failures.length === 0, checkpoints: cps.length, sealedRows, unsealedRows: unsealed, failures, lastSealedAt: prev?.upToAt ?? null, verifiedAt: new Date().toISOString(), note: "Rows newer than the last seal are not covered; run POST /audit/seal regularly." };
  }
}
