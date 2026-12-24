import { Body, Controller, Get, Inject, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsString } from "class-validator";
import { CurrentUser, Perm } from "../auth/decorators";
import type { AuthUser } from "../auth/auth-user";
import { outboxRunner } from "@kiorly/engines";
import { PrismaService } from "../prisma/prisma.service";
import { PrismaOutboxStore } from "./prisma-outbox.store";

class OutboxReplayDto { @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @IsString({ each: true }) eventIds!: string[]; }

/**
 * E46 (G-P1-05) outbound dead-letter queue: an outbox event that kept failing past the retry horizon (OUTBOX_DEAD_AFTER_MS, default 72 h, F-03) or was refused for good (4xx) is FAILED and is never retried on its own. An operator of THIS
 * organisation lists them and replays named ones: only FAILED rows of the caller's organisation are reset to PENDING (attempts 0, due now, a fresh horizon); Kiorly de-duplicates
 * on eventId, so a replay never applies twice. Every replay is audited with the ids and how many were reset. Payloads are not returned (they carry no PHI, but the
 * list is an operations view, not a data export).
 */
@ApiTags("ops")
@ApiBearerAuth()
@Controller("ops/outbox")
export class OutboxOpsController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Get() @Perm("inbox.replay")
  list(@CurrentUser() u: AuthUser, @Query() q: { status?: string }) {
    const status = q.status === "PENDING" || q.status === "SENT" ? q.status : "FAILED";
    return this.prisma.outboxEvent.findMany({ where: { orgId: u.orgId, status }, select: { id: true, type: true, aggregateId: true, status: true, attempts: true, lastError: true, occurredAt: true, nextAttemptAt: true, sentAt: true }, orderBy: { occurredAt: "desc" }, take: 200 });
  }

  @Post("replay") @Perm("inbox.replay")
  async replay(@CurrentUser() u: AuthUser, @Body() d: OutboxReplayDto) {
    return this.prisma.$transaction(async (tx) => {
      // Scope (this organisation, FAILED only) is the shared engine's replay over the store; the reset and its audit row commit together.
      const r = await outboxRunner.replayFailed(new PrismaOutboxStore(this.prisma, tx), u.orgId, d.eventIds);
      await tx.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "outbox.replay", entityType: "OutboxEvent", entityId: d.eventIds[0]!, meta: { eventIds: d.eventIds, reset: r.reset } } });
      return r;
    });
  }
}
