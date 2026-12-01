import { Inject, Injectable } from "@nestjs/common";
import { eventInbox, inboxRunner } from "@kiorex/engines";
import { PrismaService } from "../prisma/prisma.service";

/**
 * E46 idempotent consumer with retry and dead-letter. The state machine, backoff and replay are @kiorex/engines inboxRunner (ADR-096 G-02, ADR-100); this file is the
 * Prisma adapter for its `InboxStore` port plus the operator list query. Business effect and inbox row are written in ONE transaction (`deliver`), so a duplicate or a
 * crash never applies an effect twice. Nothing calls `deliver` until a flow opts in; the Kiorex order intake uses `run` (its effect is idempotent by its own key).
 */
export class PrismaInboxStore implements inboxRunner.InboxStore<any> {
  constructor(private readonly prisma: PrismaService) {}
  isDuplicateError(err: unknown) { return (err as { code?: string })?.code === "P2002"; }
  async find(_orgId: string, consumer: string, eventId: string) { return ((await this.prisma.inboxEvent.findUnique({ where: { consumer_eventId: { consumer, eventId } } })) as inboxRunner.InboxRecord | null) ?? null; }
  async save(r: inboxRunner.InboxRecord) {
    await this.prisma.inboxEvent.upsert({ where: { consumer_eventId: { consumer: r.consumer, eventId: r.eventId } },
      create: { orgId: r.orgId, consumer: r.consumer, eventId: r.eventId, eventType: r.eventType, state: r.state, attempts: r.attempts, nextAttemptAt: r.nextAttemptAt, lastError: r.lastError, payload: r.payload as never },
      update: { state: r.state, attempts: r.attempts, nextAttemptAt: r.nextAttemptAt, lastError: r.lastError } });
  }
  async applyOnce(e: inboxRunner.InboxEventIn, prev: inboxRunner.InboxRecord | null, attempts: number, handler: (tx: any) => Promise<unknown>) {
    return this.prisma.$transaction(async (tx: any) => {
      // Claim the row FIRST inside the transaction: the unique (consumer, eventId) index serialises concurrent duplicates, so the handler runs for exactly one of them.
      if (prev) {
        const claimed = await tx.inboxEvent.updateMany({ where: { consumer: e.consumer, eventId: e.eventId, state: "FAILED", attempts: prev.attempts }, data: { state: "PROCESSED", attempts, lastError: null } });
        if (claimed.count === 0) return { status: "DUPLICATE" as const };
      } else {
        await tx.inboxEvent.create({ data: { orgId: e.orgId, consumer: e.consumer, eventId: e.eventId, eventType: e.eventType, state: "PROCESSED", attempts, payload: e.payload as never } });
      }
      return { status: "APPLIED" as const, result: await handler(tx) };
    });
  }
  async resetDead(orgId: string, consumer: string, eventIds: string[]) {
    const r = await this.prisma.inboxEvent.updateMany({ where: { orgId, consumer, eventId: { in: eventIds }, state: "DEAD" }, data: { state: "FAILED", attempts: 0, nextAttemptAt: new Date(), lastError: null } });
    return r.count;
  }
}

@Injectable()
export class InboxService {
  private readonly runner: inboxRunner.InboxRunner<any>;
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) { this.runner = new inboxRunner.InboxRunner(new PrismaInboxStore(prisma)); }

  /** A flow registers how its dead-lettered events are re-applied by an operator replay (the effect must be idempotent by its natural key). */
  register(consumer: string, effect: (orgId: string, payload: unknown) => Promise<unknown>) { this.runner.register(consumer, effect); }
  deliver(e: inboxRunner.InboxEventIn, handler: (tx: any) => Promise<unknown>, retry: eventInbox.RetryPolicy = eventInbox.defaultRetry(), now: () => Date = () => new Date()) { return this.runner.deliver(e, handler, { retry, now }); }
  run<T>(e: inboxRunner.InboxEventIn, effect: () => Promise<T>, opts: inboxRunner.RunOptions = {}) { return this.runner.run(e, effect, opts); }
  replay(orgId: string, consumer: string, eventIds: string[]) { return this.runner.replay(orgId, consumer, eventIds); }
  replayAndApply(orgId: string, consumer: string, eventIds: string[]) { return this.runner.replayAndApply(orgId, consumer, eventIds); }

  list(orgId: string, q: { state?: string; consumer?: string }) {
    return this.prisma.inboxEvent.findMany({ where: { orgId, ...(q.state ? { state: q.state } : { state: { in: ["FAILED", "DEAD"] } }), ...(q.consumer ? { consumer: q.consumer } : {}) }, select: { id: true, consumer: true, eventId: true, eventType: true, state: true, attempts: true, nextAttemptAt: true, lastError: true, createdAt: true, updatedAt: true }, orderBy: { updatedAt: "desc" }, take: 200 });
  }
}
