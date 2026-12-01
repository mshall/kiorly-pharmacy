import { Inject, Injectable } from "@nestjs/common";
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
  constructor(@Inject(PrismaService) prisma: PrismaService) { this.prisma = prisma; }
  private readonly consumers = new Map<string, (orgId: string, payload: unknown) => Promise<unknown>>();
  /** A flow registers how its dead-lettered events are re-applied by an operator replay (the effect must be idempotent by its natural key). */
  register(consumer: string, effect: (orgId: string, payload: unknown) => Promise<unknown>) { this.consumers.set(consumer, effect); }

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

  /**
   * Retry bookkeeping for a flow whose effect is ALREADY idempotent by its own natural key (e.g. the Kiorex order, unique on (orgId, externalOrderId)) and
   * runs in its own transactions, so it cannot join the inbox transaction. The effect runs outside; the outcome is recorded after. Business rejections
   * (`passThrough`, e.g. HTTP 4xx) are NOT failures: they propagate untouched and leave no trace, so the sender's corrected retry is evaluated afresh.
   */
  async run<T>(e: InboxEventIn, effect: () => Promise<T>, opts: { retry?: InboxRetry; now?: () => Date; passThrough?: (err: unknown) => boolean } = {}): Promise<{ outcome: InboxOutcome; value?: T; retryAfterMs?: number }> {
    const retry = opts.retry ?? defaultInboxRetry(); const now = opts.now ?? (() => new Date());
    const key = { consumer_eventId: { consumer: e.consumer, eventId: e.eventId } };
    const prev = await this.prisma.inboxEvent.findUnique({ where: key });
    if (prev && prev.orgId !== e.orgId) return { outcome: "DUPLICATE_IGNORED" }; // an event id never crosses organisations
    if (prev?.state === "DEAD") return { outcome: "DEAD_LETTERED" };
    if (prev?.state === "FAILED" && prev.nextAttemptAt.getTime() > now().getTime()) return { outcome: "NOT_DUE", retryAfterMs: prev.nextAttemptAt.getTime() - now().getTime() };
    const attempts = (prev?.attempts ?? 0) + 1;
    try {
      const value = await effect();
      await this.prisma.inboxEvent.upsert({ where: key, create: { orgId: e.orgId, consumer: e.consumer, eventId: e.eventId, eventType: e.eventType, state: "PROCESSED", attempts, payload: e.payload as never }, update: { state: "PROCESSED", attempts, lastError: null } });
      return { outcome: prev?.state === "PROCESSED" ? "DUPLICATE_IGNORED" : "APPLIED", value };
    } catch (err) {
      if (opts.passThrough?.(err)) throw err;
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      const dead = attempts >= retry.maxAttempts;
      const backoff = inboxBackoffMs(attempts, retry); const next = new Date(now().getTime() + backoff);
      await this.prisma.inboxEvent.upsert({ where: key,
        create: { orgId: e.orgId, consumer: e.consumer, eventId: e.eventId, eventType: e.eventType, state: dead ? "DEAD" : "FAILED", attempts, nextAttemptAt: next, lastError: msg, payload: e.payload as never },
        update: { state: dead ? "DEAD" : "FAILED", attempts, nextAttemptAt: next, lastError: msg } });
      return { outcome: dead ? "DEAD_LETTERED" : "RETRY_SCHEDULED", retryAfterMs: backoff };
    }
  }

  list(orgId: string, q: { state?: string; consumer?: string }) {
    return this.prisma.inboxEvent.findMany({ where: { orgId, ...(q.state ? { state: q.state } : { state: { in: ["FAILED", "DEAD"] } }), ...(q.consumer ? { consumer: q.consumer } : {}) }, select: { id: true, consumer: true, eventId: true, eventType: true, state: true, attempts: true, nextAttemptAt: true, lastError: true, createdAt: true, updatedAt: true }, orderBy: { updatedAt: "desc" }, take: 200 });
  }

  /** Operator replay: resets the named DEAD events of THIS org and re-applies each through its registered consumer; a failure counts as a fresh attempt. */
  async replayAndApply(orgId: string, consumer: string, eventIds: string[]): Promise<{ reset: number; results: Array<{ eventId: string; outcome: InboxOutcome | "NO_CONSUMER" }> }> {
    const effect = this.consumers.get(consumer);
    const reset = await this.replay(orgId, consumer, eventIds);
    const results: Array<{ eventId: string; outcome: InboxOutcome | "NO_CONSUMER" }> = [];
    if (!effect) return { reset, results: eventIds.map((eventId) => ({ eventId, outcome: "NO_CONSUMER" as const })) };
    for (const eventId of eventIds) {
      const row = await this.prisma.inboxEvent.findUnique({ where: { consumer_eventId: { consumer, eventId } } });
      if (!row || row.orgId !== orgId || row.state !== "FAILED") continue;
      const r = await this.run({ orgId, consumer, eventId, eventType: row.eventType, payload: row.payload }, () => effect(orgId, row.payload), { now: () => new Date(Date.now() + 86_400_000) });
      results.push({ eventId, outcome: r.outcome });
    }
    return { reset, results };
  }

  /** Controlled replay: operator names the event ids; only DEAD rows of that org are reset. The caller records who did it in the audit log. */
  async replay(orgId: string, consumer: string, eventIds: string[]): Promise<number> {
    const r = await this.prisma.inboxEvent.updateMany({ where: { orgId, consumer, eventId: { in: eventIds }, state: "DEAD" }, data: { state: "FAILED", attempts: 0, nextAttemptAt: new Date(), lastError: null } });
    return r.count;
  }
}
