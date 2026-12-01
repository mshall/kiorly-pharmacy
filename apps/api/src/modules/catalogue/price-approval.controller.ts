import { Body, Controller, Get, Inject, Param, Post, Put, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IsBoolean, IsOptional, IsString } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { PriceApprovalService } from "./price-approval.service";

class PolicyDto { @IsBoolean() enabled!: boolean; }
class RejectDto { @IsOptional() @IsString() note?: string; }

@ApiTags("catalogue")
@ApiBearerAuth()
@Controller("catalogue/price-approvals")
export class PriceApprovalController {
  constructor(@Inject(PriceApprovalService) private readonly svc: PriceApprovalService) {}
  @Get("policy") @Perm("catalogue.read") policy(@CurrentUser() u: AuthUser) { return this.svc.policy(u.orgId); }
  @Put("policy") @Perm("price.approve") setPolicy(@CurrentUser() u: AuthUser, @Body() d: PolicyDto) { return this.svc.setPolicy(u, d.enabled); }
  @Get() @Perm("price.write") list(@CurrentUser() u: AuthUser, @Query("state") state?: string) { return this.svc.list(u.orgId, state); }
  @Post(":id/approve") @Perm("price.approve") approve(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.approve(u, id); }
  @Post(":id/reject") @Perm("price.approve") reject(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: RejectDto) { return this.svc.reject(u, id, d.note); }
}
