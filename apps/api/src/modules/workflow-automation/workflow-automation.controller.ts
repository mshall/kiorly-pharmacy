import { Body, Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IsBoolean, IsInt, IsNumberString, IsOptional, IsString, Matches, Max, Min } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { RequiresFlag, RequiresFlagGuard } from "../../feature-flags/requires-flag.guard";
import { WORKFLOW_FLAG, WorkflowAutomationService } from "./workflow-automation.service";

class StartDto {
  @IsString() @Matches(/^[A-Za-z0-9:_-]{3,80}$/) eventId!: string;
  @IsString() branchId!: string; @IsString() supplierId!: string; @IsString() drugId!: string;
  @IsInt() @Min(1) @Max(100000) qty!: number; @IsNumberString() unitCost!: string; @IsOptional() @IsBoolean() dryRun?: boolean;
}

/** Workflow automation for the pharmacy: reads are always available; every write needs the flag pharmacy.procurement_draft (OFF => 403 FEATURE_DISABLED). */
@ApiTags("workflow-automation")
@ApiBearerAuth()
@Controller("automation")
export class WorkflowAutomationController {
  constructor(@Inject(WorkflowAutomationService) private readonly svc: WorkflowAutomationService) {}
  @Get("status") @Perm("reports.read") status(@CurrentUser() u: AuthUser) { return this.svc.status(u); }
  @Get("executions") @Perm("reports.read") executions(@CurrentUser() u: AuthUser) { return this.svc.executions(u); }
  @Get("center") @Perm("reports.read") center(@CurrentUser() u: AuthUser) { return this.svc.center(u); }
  @Post("executions") @HttpCode(200) @UseGuards(RequiresFlagGuard) @RequiresFlag(WORKFLOW_FLAG) @Perm("po.write") start(@CurrentUser() u: AuthUser, @Body() b: StartDto) { return this.svc.start(u, b); }
  @Post("executions/:id/approve") @HttpCode(200) @UseGuards(RequiresFlagGuard) @RequiresFlag(WORKFLOW_FLAG) @Perm("po.approve") approve(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.approve(u, id); }
  @Post("executions/:id/cancel") @HttpCode(200) @UseGuards(RequiresFlagGuard) @RequiresFlag(WORKFLOW_FLAG) @Perm("po.write") cancel(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.cancel(u, id); }
}
