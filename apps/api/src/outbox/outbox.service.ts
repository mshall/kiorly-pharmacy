import { Inject, Injectable } from "@nestjs/common";
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { createId } from "../common/ids";
import { outboxRunner } from "@kiorex/engines";
import { PrismaOutboxStore } from "./prisma-outbox.store";
import { validateEvent } from "@kiorex/contracts";
import { PrismaService } from "../prisma/prisma.service";
import { DomainError } from "../common/errors";

export interface EnqueueInput {
  orgId: string;
  type: "DispenseCompleted" | "OrderReady" | "OrderOutForDelivery" | "OrderRejected" | "ReferralLinkCreated" | "ReferralLinkRevoked" | "PatientIdentityMerged" | "PatientIdentityConflictDetected" | "SerialDispensed" | "InsuranceClaimStateChanged" | "FormSubmitted" | "ProviderCredentialStatusChanged" | "PrescriptionClarificationRequested";
  aggregateId: string;
  /** Defaults to PharmacyOrder; provider-link registry events use ProviderReferralLink (GRW-P4-B1). */
  aggregateType?: string;
  data: Record<string, unknown>;
  /** Same (orgId, dedupeKey) enqueues once. */
  dedupeKey: string;
}

/**
 * Transactional outbox (ADR-006, PH-F08). Call inside the same $transaction as the state change so the event
 * exists iff the change committed. Fails closed: an envelope that does not validate against @kiorex/contracts is never written.
 */
@Injectable()
export class OutboxService {
  private readonly store: PrismaOutboxStore;
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) { this.store = new PrismaOutboxStore(prisma); }

  /** Enqueue-once and the fail-closed contract check are the shared engine's (@kiorex/engines outboxRunner, G-P1-04); this adapter stores the row. */
  async enqueue(input: EnqueueInput, db: PrismaClient | Prisma.TransactionClient = this.prisma): Promise<{ id: string; created: boolean }> {
    const tx = db === this.prisma ? undefined : (db as Prisma.TransactionClient);
    try {
      return await outboxRunner.enqueueOnce(this.store, { orgId: input.orgId, type: input.type, aggregateType: input.aggregateType ?? "PharmacyOrder", aggregateId: input.aggregateId, target: "KIOREX", dedupeKey: input.dedupeKey, data: input.data },
        { validate: (type, envelope) => validateEvent(type, envelope), newId: createId }, tx);
    } catch (e) {
      if (e instanceof outboxRunner.OutboxContractViolation) throw new DomainError("EVENT_CONTRACT_VIOLATION", `Outbound ${input.type} does not match @kiorex/contracts`, 500, e.errors);
      throw e;
    }
  }
}
