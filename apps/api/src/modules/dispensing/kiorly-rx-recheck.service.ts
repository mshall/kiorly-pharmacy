import { Inject, Injectable } from "@nestjs/common";
import { kiorlyPeerBase } from "../../common/kiorly-peer";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { DomainError } from "../../common/errors";
import { open, seal } from "../../common/secret-box";
import { ErxSignatureService } from "../prescriptions/erx-signature.service";
import { decideLifecycle } from "../prescriptions/erx-lifecycle.core";
import { decideRecheck, needsRecheck, type MarketplaceVerdict, type RecheckStage, type TrustCheck } from "./kiorly-rx-recheck.core";
import { guardedFetch } from "../../common/outbound-breaker";

/**
 * eRx P3-2: claim-before-dispense for marketplace orders, first half. The Kiorly verification token that arrived with the order is kept (sealed) and presented to Kiorly again at
 * pharmacist sign-off and again right before completion, so a prescription the clinic cancelled or replaced (or the patient un-shared) after the order was validated can no longer
 * be signed off or dispensed. Fail closed. A withdrawn answer is recorded on the Rx exactly like a signed PrescriptionCancelled (same `erxState`, same guards, same needs-review flag
 * when something was already dispensed), so every later step refuses without asking Kiorly again.
 */
@Injectable()
export class MarketplaceRxRecheck {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(ErxSignatureService) private readonly signatures: ErxSignatureService) {}

  /** Remember the token of a marketplace prescription (idempotent; keeps the newest token). */
  async remember(db: Pick<Prisma.TransactionClient, "kiorlyRxToken">, orgId: string, prescriptionId: string, token: string | undefined | null) {
    if (!token) return;
    const tokenEnc = seal(token);
    await db.kiorlyRxToken.upsert({ where: { prescriptionId }, create: { orgId, prescriptionId, tokenEnc }, update: { tokenEnc } });
  }

  /** Throws a DomainError when the step must not proceed. Resolves silently when the Rx is not a marketplace one, has no stored token, or Kiorly says ACTIVE. */
  async check(orgId: string, prescriptionId: string, stage: RecheckStage): Promise<void> {
    const rx = await this.prisma.prescription.findFirst({ where: { id: prescriptionId, orgId }, select: { id: true, source: true, erxState: true } });
    if (!rx) return;
    // ADR-066: an e-Rx hand-off (not a marketplace order) is checked against the signature trust level its intake recorded. Off unless ERX_TRUST_ENFORCE is on.
    await this.signatures.assertTrust(orgId, prescriptionId, stage);
    const row = await this.prisma.kiorlyRxToken.findUnique({ where: { prescriptionId } });
    if (!needsRecheck(rx, !!row)) return;
    const verdict = await this.ask(orgId, open(row!.tokenEnc));
    const decision = decideRecheck(verdict, await this.trustCheck(orgId));
    await this.prisma.kiorlyRxToken.update({ where: { id: row!.id }, data: { checks: { increment: 1 }, lastStatus: decision.allow ? "ACTIVE" : decision.recordStatus, lastCheckedAt: new Date() } }).catch(() => undefined);
    if (decision.allow) return;
    if (decision.withdrawn) await this.recordWithdrawn(orgId, rx.id, stage);
    throw new DomainError(decision.code, decision.message, decision.httpStatus, { stage });
  }

  /** D-1: off unless `ERX_TRUST_ENFORCE` is set. The policy is ops-managed deploy config (`ERX_TRUST_POLICY`, JSON); an unreadable value means the product default, never a weaker rule. */
  private async trustCheck(orgId: string): Promise<TrustCheck> {
    const enforced = ["1", "true", "on"].includes((process.env.ERX_TRUST_ENFORCE ?? "").trim().toLowerCase());
    if (!enforced) return { enforced: false };
    let policy: unknown;
    try { policy = process.env.ERX_TRUST_POLICY ? JSON.parse(process.env.ERX_TRUST_POLICY) : undefined; } catch { policy = undefined; }
    const t = await this.prisma.tenant.findUnique({ where: { id: orgId }, select: { marketCode: true } });
    return { enforced: true, policy, market: t?.marketCode ?? null, drugClass: "STANDARD" };
  }

  /** Same effect as a signed PrescriptionCancelled for this Rx (row-locked, a completed dispense is never rewritten and is flagged for review). */
  private async recordWithdrawn(orgId: string, id: string, stage: RecheckStage) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Prescription" WHERE id = ${id} AND "orgId" = ${orgId} FOR UPDATE`;
      const rx = await tx.prescription.findFirstOrThrow({ where: { id, orgId }, include: { lines: { select: { qtyDispensed: true } } } });
      const [done, open_] = await Promise.all([
        tx.dispensing.count({ where: { orgId, prescriptionId: id, status: "DISPENSED" } }),
        tx.dispensing.count({ where: { orgId, prescriptionId: id, status: { in: ["DRAFT", "VALIDATED", "RESERVED", "SIGNED_OFF"] } } }),
      ]);
      const d = decideLifecycle({ status: rx.status, erxState: rx.erxState, anyDispensed: done > 0 || rx.lines.some((l) => l.qtyDispensed > 0), openDispensings: open_ }, "CANCELLED");
      if (d.action === "NOOP") return;
      await tx.prescription.update({ where: { id }, data: { erxState: d.erxState, erxStateAt: new Date(), erxStateEventId: `kiorly-recheck:${stage}`, erxReasonCode: "KIORLY_TOKEN_REVOKED", ...(d.status ? { status: d.status } : {}), ...(d.needsReview ? { needsReview: true, reviewReason: d.reviewReason } : { needsReview: true, reviewReason: "ERX_KIORLY_WITHDRAWN_AT_" + stage }) } });
      await tx.auditLog.create({ data: { orgId, action: "rx.kiorly_recheck_withdrawn", entityType: "Prescription", entityId: id, meta: { stage, openDispensings: open_, statusKept: !d.status } } });
    });
  }

  private async ask(orgId: string, token: string): Promise<MarketplaceVerdict | null> {
    try {
      const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: orgId } });
      const client = await this.prisma.integrationClient.findFirst({ where: { orgId, active: true }, orderBy: { createdAt: "asc" } });
      const base = kiorlyPeerBase("rx-verify", client?.kiorlyBaseUrl); // W484: null in production with no host configured: no verdict (fail closed as before), nothing is sent
      if (!base) return null;
      const res = await guardedFetch("marketplace.rx-verify", `${base}/api/v1/rx/verify?t=${encodeURIComponent(token)}&p=${encodeURIComponent(tenant.externalOrgId ?? tenant.id)}`, { signal: AbortSignal.timeout(5000) });
      return res.ok ? ((await res.json()) as MarketplaceVerdict) : null;
    } catch {
      return null;
    }
  }
}
