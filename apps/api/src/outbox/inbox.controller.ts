import { Body, Controller, Get, Inject, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsString, MinLength } from "class-validator";
import { CurrentUser, Perm } from "../auth/decorators";
import type { AuthUser } from "../auth/auth-user";
import { PrismaService } from "../prisma/prisma.service";
import { InboxService } from "./inbox.service";

class ReplayDto { @IsString() @MinLength(3) consumer!: string; @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @IsString({ each: true }) eventIds!: string[]; }

/** E46: operator view of failed and dead-lettered inbound events of THIS organisation, and a controlled, audited replay. */
@ApiTags("ops")
@ApiBearerAuth()
@Controller("ops/inbox")
export class InboxController {
  constructor(@Inject(InboxService) private readonly inbox: InboxService, @Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Get() @Perm("inbox.replay")
  list(@CurrentUser() u: AuthUser, @Query() q: { state?: string; consumer?: string }) { return this.inbox.list(u.orgId, q); }

  @Post("replay") @Perm("inbox.replay")
  async replay(@CurrentUser() u: AuthUser, @Body() d: ReplayDto) {
    const r = await this.inbox.replayAndApply(u.orgId, d.consumer, d.eventIds);
    await this.prisma.auditLog.create({ data: { orgId: u.orgId, actorId: u.userId, action: "inbox.replay", entityType: "InboxEvent", entityId: d.consumer, meta: { eventIds: d.eventIds, reset: r.reset, results: r.results } as never } });
    return r;
  }
}
