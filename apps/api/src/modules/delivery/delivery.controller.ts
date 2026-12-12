import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsLatitude, IsLongitude, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { Gated } from "../../feature-flags/requires-flag.guard";
import { DeliveryService } from "./delivery.service";

const MONEY = /^\d{1,9}(\.\d{1,2})?$/;
class CreateDto {
  @IsOptional() @IsString() branchId?: string;
  @IsOptional() @IsString() patientId?: string;
  @IsString() @MinLength(2) @MaxLength(120) recipientName!: string;
  @IsString() @Matches(/^\+?[0-9 ]{7,20}$/) phone!: string;
  @IsString() @MinLength(5) @MaxLength(400) address!: string;
  @IsOptional() @IsString() @MaxLength(80) area?: string;
  @IsOptional() @IsLatitude() lat?: number;
  @IsOptional() @IsLongitude() lng?: number;
  @IsOptional() @IsString() @MaxLength(400) notes?: string;
  @IsOptional() @IsString() saleId?: string;
  @IsOptional() @Matches(MONEY) codAmount?: string;
  @IsOptional() @IsInt() @Min(0) @Max(1440) windowFrom?: number;
  @IsOptional() @IsInt() @Min(0) @Max(1440) windowTo?: number;
  @IsOptional() @IsInt() @Min(0) @Max(9) priority?: number;
  @IsOptional() @IsBoolean() requireCode?: boolean;
}
class RunDto { @IsString() driverId!: string; @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @IsString({ each: true }) orderIds!: string[]; @IsOptional() @IsString() branchId?: string }
class DeliverDto { @IsString() @MinLength(2) @MaxLength(120) receivedBy!: string; @IsOptional() @Matches(/^(\d{4}|\d{6})$/) code?: string; @IsOptional() @Matches(MONEY) codCollected?: string }
class ReasonDto { @IsString() @MinLength(3) @MaxLength(300) reason!: string }
class ReconcileDto { @Matches(MONEY) countedCash!: string; @IsOptional() @IsString() @MaxLength(300) note?: string }
class LocationDto { @IsLatitude() lat!: number; @IsLongitude() lng!: number }

/** P02 home delivery (pharmacy.delivery) with S25 sequencing (pharmacy.route_planning). */
@ApiTags("delivery") @ApiBearerAuth()
@Gated("pharmacy.delivery")
@Controller("delivery")
export class DeliveryController {
  constructor(@Inject(DeliveryService) private readonly svc: DeliveryService) {}

  @Get("orders") @Perm("delivery.manage") list(@CurrentUser() u: AuthUser, @Query("status") status?: string, @Query("branchId") branchId?: string, @Query("runId") runId?: string) { return this.svc.list(u, { status, branchId, runId }); }
  @Post("orders") @Perm("delivery.manage") @ApiOperation({ summary: "New delivery order (optionally a 4-digit handover code, returned once)" })
  create(@CurrentUser() u: AuthUser, @Body() d: CreateDto) { return this.svc.create(u, d); }
  @Post("orders/:id/deliver") @HttpCode(200) @Perm("delivery.drive") deliver(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: DeliverDto) { return this.svc.deliver(u, id, d); }
  @Post("orders/:id/fail") @HttpCode(200) @Perm("delivery.drive") fail(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: ReasonDto) { return this.svc.fail(u, id, d.reason); }
  @Post("orders/:id/cancel") @HttpCode(200) @Perm("delivery.manage") cancel(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: ReasonDto) { return this.svc.cancel(u, id, d.reason); }
  @Post("orders/:id/retry") @HttpCode(200) @Perm("delivery.manage") retry(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.retry(u, id); }

  @Get("drivers") @Perm("delivery.manage") drivers(@CurrentUser() u: AuthUser, @Query("branchId") branchId?: string) { return this.svc.drivers(u, branchId); }
  @Get("runs") @Perm("delivery.manage") runs(@CurrentUser() u: AuthUser, @Query("status") status?: string, @Query("branchId") branchId?: string) { return this.svc.runs(u, { status, branchId }); }
  @Get("my-run") @Perm("delivery.drive") @ApiOperation({ summary: "The signed-in driver's current run, in delivery order" }) myRun(@CurrentUser() u: AuthUser) { return this.svc.myRun(u); }
  @Post("runs") @Perm("delivery.manage") @ApiOperation({ summary: "Put new orders on a driver's run; sequenced by the route planner when pharmacy.route_planning is ON (ESTIMATED)" })
  createRun(@CurrentUser() u: AuthUser, @Body() d: RunDto) { return this.svc.createRun(u, d); }
  @Get("runs/:id") @Perm("delivery.drive") run(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.runView(u, id); }
  @Post("runs/:id/replan") @HttpCode(200) @Perm("delivery.manage") replan(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.replan(u, id); }
  @Post("runs/:id/start") @HttpCode(200) @Perm("delivery.drive") start(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.start(u, id); }
  @Post("runs/:id/reconcile") @HttpCode(200) @Perm("delivery.manage", "pos.cash_drawer") @ApiOperation({ summary: "Close the run: counted cash vs collected; counted cash goes into the open shift as DELIVERY_COD" })
  reconcile(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: ReconcileDto) { return this.svc.reconcile(u, id, d); }
  @Put("branches/:id/location") @Perm("settings.write") setLocation(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: LocationDto) { return this.svc.setBranchLocation(u, id, d); }
}
