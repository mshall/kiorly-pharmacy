import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { Gated } from "../../feature-flags/requires-flag.guard";
import { SerialsService } from "./serials.service";

class ScanDto {
  @IsString() @MinLength(4) @MaxLength(200) scan!: string;
  @IsOptional() @IsString() branchId?: string;
  @IsOptional() @IsString() drugId?: string;
}
class DispenseScanDto {
  @IsString() @MinLength(4) @MaxLength(200) scan!: string;
  @IsOptional() @IsString() branchId?: string;
  @IsOptional() @IsIn(["SALE", "DISPENSING", "DELIVERY"]) refType?: "SALE" | "DISPENSING" | "DELIVERY";
  @IsOptional() @IsString() @MaxLength(64) refId?: string;
}
class TransitionDto { @IsString() @MinLength(3) @MaxLength(300) reason!: string }

/** P01 GS1 serial scanning (flag pharmacy.serial_scan; national adapters behind KX_WIRE_TRACK_TRACE, OFF). */
@ApiTags("serials") @ApiBearerAuth()
@Gated("pharmacy.serial_scan")
@Controller("serials")
export class SerialsController {
  constructor(@Inject(SerialsService) private readonly svc: SerialsService) {}

  @Get() @Perm("inventory.read") @ApiOperation({ summary: "Serialised packs with counts per state" })
  list(@CurrentUser() u: AuthUser, @Query("state") state?: string, @Query("branchId") branchId?: string, @Query("q") q?: string) { return this.svc.list(u, { state, branchId, q }); }

  @Post("preview") @HttpCode(200) @Perm("inventory.read") @ApiOperation({ summary: "Read a GS1 DataMatrix scan without saving (matched medicine, existing record)" })
  preview(@CurrentUser() u: AuthUser, @Body() d: ScanDto) { return this.svc.preview(u, d.scan); }

  @Post("receive") @Perm("inventory.receive") @ApiOperation({ summary: "Scan a serialised pack in at receipt (a duplicate serial is refused and raises a CRITICAL alert)" })
  receive(@CurrentUser() u: AuthUser, @Body() d: ScanDto) { return this.svc.receive(u, d); }

  @Post("dispense") @HttpCode(200) @Perm("dispense.create") @ApiOperation({ summary: "Scan a serialised pack out at dispensing (refused when already dispensed, expired, quarantined, returned or failed)" })
  dispense(@CurrentUser() u: AuthUser, @Body() d: DispenseScanDto) { return this.svc.dispense(u, d); }

  @Post(":id/return") @Perm("pos.refund_approve") return(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: TransitionDto) { return this.svc.transition(u, id, "return", d.reason); }
  @Post(":id/restock") @Perm("inventory.quarantine") restock(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: TransitionDto) { return this.svc.transition(u, id, "restock", d.reason); }
  @Post(":id/quarantine") @Perm("inventory.quarantine") quarantine(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: TransitionDto) { return this.svc.transition(u, id, "quarantine", d.reason); }
  @Post(":id/destroy") @Perm("inventory.quarantine") destroy(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: TransitionDto) { return this.svc.transition(u, id, "destroy", d.reason); }
}
