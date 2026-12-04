import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { Type } from "class-transformer";
import { IsArray, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { Gated } from "../../feature-flags/requires-flag.guard";
import { PrivacyService } from "./privacy.service";

class ReceiveDto { @IsString() patientId!: string; @IsIn(["ACCESS", "PORTABILITY", "CORRECTION", "ERASURE", "OBJECTION"]) kind!: string }
class Withheld { @IsString() recordType!: string; @IsString() @MinLength(3) reason!: string }
class OutcomeDto { @IsArray() @IsString({ each: true }) fulfilled!: string[]; @IsArray() @ValidateNested({ each: true }) @Type(() => Withheld) withheld!: Withheld[] }
class MoveDto { @IsIn(["IDENTITY_VERIFIED", "IN_PROGRESS", "FULFILLED", "PARTIALLY_FULFILLED", "REFUSED", "WITHDRAWN"]) to!: string; @IsOptional() @IsString() @MaxLength(120) identityMethod?: string; @IsOptional() @IsString() @MaxLength(500) note?: string; @IsOptional() @ValidateNested() @Type(() => OutcomeDto) outcome?: OutcomeDto }
class ReasonDto { @IsString() @MinLength(3) @MaxLength(300) reason!: string }
class RuleDto { @IsString() recordType!: string; @ValidateIf((o) => o.months !== null) @IsInt() @Min(1) @Max(1200) months!: number | null; @IsOptional() @IsIn(["CREATED", "LAST_ACTIVITY", "CLOSED"]) anchor?: string; @IsString() @MinLength(3) @MaxLength(200) basis!: string }
class HoldDto { @IsOptional() @IsString() patientId?: string; @IsOptional() @IsString() recordType?: string; @IsString() @MinLength(3) @MaxLength(300) reason!: string }

/** S19 data-subject requests (pharmacy.data_requests). */
@ApiTags("privacy") @ApiBearerAuth()
@Gated("pharmacy.data_requests")
@Controller("data-requests")
export class DataRequestsController {
  constructor(@Inject(PrivacyService) private readonly svc: PrivacyService) {}
  @Get() @Perm("data.export") list(@CurrentUser() u: AuthUser, @Query("state") state?: string) { return this.svc.list(u, state); }
  @Post() @Perm("data.export") @ApiOperation({ summary: "Record a request (deadline from the market policy)" }) receive(@CurrentUser() u: AuthUser, @Body() d: ReceiveDto) { return this.svc.receive(u, d); }
  @Post(":id/move") @HttpCode(200) @Perm("data.export") move(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: MoveDto) { return this.svc.move(u, id, d); }
  @Post(":id/extend") @HttpCode(200) @Perm("data.export") extend(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: ReasonDto) { return this.svc.extend(u, id, d.reason); }
  @Get(":id/export") @Perm("data.export") async export(@CurrentUser() u: AuthUser, @Param("id") id: string, @Res() res: Response) {
    const r = await this.svc.exportBundle(u, id);
    res.setHeader("Content-Type", "application/zip"); res.setHeader("Content-Disposition", `attachment; filename="data-request-${id}.zip"`); res.setHeader("Cache-Control", "no-store"); res.send(r.zip);
  }
  @Get(":id/erasure-plan") @Perm("data.export") plan(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.erasurePlan(u, id); }
  @Post(":id/erase") @HttpCode(200) @Perm("data.export") erase(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.erase(u, id); }
}

/** S19 retention and legal holds: compliance controls, never a flag. */
@ApiTags("privacy") @ApiBearerAuth()
@Controller("retention")
export class RetentionController {
  constructor(@Inject(PrivacyService) private readonly svc: PrivacyService) {}
  @Get() @Perm("settings.read") rules(@CurrentUser() u: AuthUser) { return this.svc.rules(u); }
  @Post("rules") @Perm("settings.write") @ApiOperation({ summary: "A counsel-approved retention period (basis = counsel's reference); none = keep" }) rule(@CurrentUser() u: AuthUser, @Body() d: RuleDto) { return this.svc.setRule(u, d); }
  @Post("holds") @Perm("settings.write") hold(@CurrentUser() u: AuthUser, @Body() d: HoldDto) { return this.svc.placeHold(u, d); }
  @Post("holds/:id/release") @HttpCode(200) @Perm("settings.write") release(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.releaseHold(u, id); }
  @Get("disposal") @Perm("settings.write") preview(@CurrentUser() u: AuthUser) { return this.svc.disposal(u, false); }
  @Post("disposal") @HttpCode(200) @Perm("settings.write") run(@CurrentUser() u: AuthUser) { return this.svc.disposal(u, true); }
}
