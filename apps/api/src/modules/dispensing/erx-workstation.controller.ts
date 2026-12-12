import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { CLARIFICATION_REASONS, ErxWorkstationService } from "./erx-workstation.service";

class ClarifyDto {
  @IsIn(CLARIFICATION_REASONS as unknown as string[]) reasonCode!: (typeof CLARIFICATION_REASONS)[number];
  @IsOptional() @IsString() prescriptionLineId?: string;
  /** Short and non-clinical where possible; it goes to the prescribing doctor. */
  @IsOptional() @IsString() @MinLength(3) @MaxLength(300) note?: string;
}
class ResolveDto { @IsIn(["ANSWERED", "WITHDRAWN"]) outcome!: "ANSWERED" | "WITHDRAWN"; @IsOptional() @IsString() @MaxLength(300) note?: string }

/** e-Prescription workstation (WP5, spec 20). Read: rx.read. Clarification: rx.validate (a pharmacist or manager). */
@ApiTags("erx-workstation") @ApiBearerAuth()
@Controller("erx-workstation")
export class ErxWorkstationController {
  constructor(@Inject(ErxWorkstationService) private readonly svc: ErxWorkstationService) {}
  @Get("lookup") @Perm("rx.read") lookup(@CurrentUser() u: AuthUser, @Query("scan") scan: string) { return this.svc.lookup(u.orgId, scan ?? ""); }
  @Get(":id") @Perm("rx.read") get(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.workstation(u, id); }
  @Post(":id/clarifications") @Perm("rx.validate") request(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: ClarifyDto) { return this.svc.requestClarification(u, id, d); }
  @Post("clarifications/:cid/resolve") @HttpCode(200) @Perm("rx.validate") resolve(@CurrentUser() u: AuthUser, @Param("cid") cid: string, @Body() d: ResolveDto) { return this.svc.resolveClarification(u, cid, d); }
}
