import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IsIn, IsObject, IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import { CurrentUser, Perm, Public } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { Gated } from "../../feature-flags/requires-flag.guard";
import { FeedbackService } from "./feedback.service";

class DirectDto { @IsString() patientId!: string; @IsString() @MinLength(3) @MaxLength(1000) summary!: string; @IsOptional() @IsString() saleId?: string }
class MoveDto { @IsIn(["ACKNOWLEDGED", "RESOLVED", "CLOSED", "OPEN"]) to!: string; @IsOptional() @IsString() @MaxLength(1000) note?: string }
class AnswersDto { @IsObject() answers!: Record<string, number | boolean | string> }

/** S08 feedback and complaints (pharmacy.feedback). */
@ApiTags("feedback") @ApiBearerAuth()
@Gated("pharmacy.feedback")
@Controller("feedback")
export class FeedbackController {
  constructor(@Inject(FeedbackService) private readonly svc: FeedbackService) {}
  @Get("summary") @Perm("reports.read") summary(@CurrentUser() u: AuthUser, @Query("days") days?: string) { return this.svc.summary(u, Math.min(Math.max(Number(days) || 90, 7), 365)); }
  @Post("invite") @HttpCode(200) @Perm("customer.write") invite(@CurrentUser() u: AuthUser) { return this.svc.inviteRecent(u.orgId); }
  @Get("complaints") @Perm("customer.read") tickets(@CurrentUser() u: AuthUser, @Query("state") state?: string) { return this.svc.tickets(u, state); }
  @Post("complaints") @Perm("customer.write") direct(@CurrentUser() u: AuthUser, @Body() d: DirectDto) { return this.svc.direct(u, d); }
  @Post("complaints/:id/move") @HttpCode(200) @Perm("customer.write") move(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: MoveDto) { return this.svc.move(u, id, d.to, d.note); }
}

/** S08 public survey behind the invitation link (the flag is checked per organisation inside). */
@ApiTags("feedback")
@Controller("public/feedback")
export class PublicFeedbackController {
  constructor(@Inject(FeedbackService) private readonly svc: FeedbackService) {}
  @Public() @Get(":token") survey(@Param("token") token: string) { return this.svc.publicSurvey(token); }
  @Public() @Post(":token") @HttpCode(200) respond(@Param("token") token: string, @Body() d: AnswersDto) { return this.svc.respond(token, d.answers); }
}
