import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";

/** Idempotent consumer with retry and dead-letter (ADR-096 G-02; reference contract: platform/engines/event-inbox.ts).
 *  Business effect and inbox row are written in ONE transaction, so a duplicate or a crash never applies an effect twice. Nothing calls this until a flow opts in. */
export type InboxOutcome = "APPLIED" | "DUPLICATE_IGNORED" | "RETRY_SCHEDULED" | "DEAD_LETTERED" | "NOT_DUE";
export interface InboxEventIn { orgId: string; consumer: string; eventId: string; eventType: string; payload: unknown }
export interface InboxRetry { maxAttempts: number; baseMs: number; capMs: number; random: () => number }
export const defaultInboxRetry = (random: () => number = Math.random): InboxRetry => ({ maxAttempts: 5, baseMs: 1000, capMs: 60_000, random });
export const inboxBackoffMs = (attempt: number, p: InboxRetry): number => Math.floor(p.random() * Math.min(p.capMs, p.baseMs * 2 ** (attempt - 1)));

class DuplicateClaim extends Error {}

@Injectable()
export class InboxService {
  private prisma: PrismaService;
  constructor(prisma: PrismaService) { this.prisma = prisma; }

  async deliver(e: InboxEventIn, handler: (tx: any) => Promise<void>, retry: InboxRetry = defaultInboxRetry(), now: () => Date = () => new Date()): Promise<InboxOutcome> {
    const key = { consumer_eventId: { consumer: e.consumer, eventId: e.eventId } };
    const prev = await this.prisma.inboxEvent.findUnique({ where: key });
    if (prev?.state === "PROCESSED") return "DUPLICATE_IGNORED";
    if (prev?.state === "DEAD") return "DEAD_LETTERED";
    if (prev && prev.nextAttemptAt.getTime() > now().getTime()) return "NOT_DUE";
    const attempts = (prev?.attempts ?? 0) + 1;
    try {
      await this.prisma.$transaction(async (tx: any) => {
        // Claim the row FIRST inside the transaction: the unique (consumer, eventId) index serialises concurrent duplicates, so the handler runs for exactly one of them.
        if (prev) {
          const claimed = await tx.inboxEvent.updateMany({ where: { consumer: e.consumer, eventId: e.eventId, state: "FAILED", attempts: prev.attempts }, data: { state: "PROCESSED", attempts, lastError: null } });
          if (claimed.count === 0) throw new DuplicateClaim();
        } else {
          await tx.inboxEvent.create({ data: { orgId: e.orgId, consumer: e.consumer, eventId: e.eventId, eventType: e.eventType, state: "PROCESSED", attempts, payload: e.payload as never } });
        }
        await handler(tx);
      });
      return "APPLIED";
    } catch (err) {
      if (err instanceof DuplicateClaim || (err as { code?: string })?.code === "P2002") return "DUPLICATE_IGNORED";
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      const dead = attempts >= retry.maxAttempts;
      const next = new Date(now().getTime() + inboxBackoffMs(attempts, retry));
      await this.prisma.inboxEvent.upsert({ where: key,
        create: { orgId: e.orgId, consumer: e.consumer, eventId: e.eventId, eventType: e.eventType, state: dead ? "DEAD" : "FAILED", attempts, nextAttemptAt: next, lastError: msg, payload: e.payload as never },
        update: { state: dead ? "DEAD" : "FAILED", attempts, nextAttemptAt: next, lastError: msg } });
      return dead ? "DEAD_LETTERED" : "RETRY_SCHEDULED";
    }
  }

  /** Controlled replay: operator names the event ids; only DEAD rows of that org are reset. The caller records who did it in the audit log. */
  async replay(orgId: string, consumer: string, eventIds: string[]): Promise<number> {
    const r = await this.prisma.inboxEvent.updateMany({ where: { orgId, consumer, eventId: { in: eventIds }, state: "DEAD" }, data: { state: "FAILED", attempts: 0, nextAttemptAt: new Date(), lastError: null } });
    return r.count;
  }
}
