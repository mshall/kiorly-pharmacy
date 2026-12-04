import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { ReconciliationService } from "./reconciliation.service";

class ImportDto { @IsString() @MinLength(10) @MaxLength(2_000_000) csv!: string; @IsOptional() @IsString() @MaxLength(200) filename?: string; @IsOptional() @IsString() branchId?: string }
class MatchDto { @IsString() @MinLength(1) salePaymentId!: string }
class IgnoreDto { @IsString() @MinLength(3) @MaxLength(300) reason!: string }

/** E32 bank reconciliation: statement import, matching to non-cash sale payments, exceptions, maker-checker close. Records only; moves no money (no flag, like S18). */
@ApiTags("reconciliation") @ApiBearerAuth()
@Controller("reconciliation")
export class ReconciliationController {
  constructor(@Inject(ReconciliationService) private readonly svc: ReconciliationService) {}
  @Get("statements") @Perm("finance.reconcile") list(@CurrentUser() u: AuthUser, @Query("branchId") branchId?: string) { return this.svc.list(u, branchId); }
  @Post("statements") @Perm("finance.reconcile") @ApiOperation({ summary: "Import a bank statement CSV (date,amount,reference,description); the same file twice is a replay" })
  import(@CurrentUser() u: AuthUser, @Body() b: ImportDto) { return this.svc.importCsv(u, b.csv, { filename: b.filename, branchId: b.branchId }); }
  @Get("statements/:id") @Perm("finance.reconcile") get(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.get(u, id); }
  @Get("statements/:id/open-payments") @Perm("finance.reconcile") @ApiOperation({ summary: "Banked payments of the branch not yet matched to any bank line" })
  open(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.openPayments(u, id); }
  @Post("statements/:id/auto-match") @HttpCode(200) @Perm("finance.reconcile") auto(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.autoMatch(u, id); }
  @Post("lines/:id/match") @HttpCode(200) @Perm("finance.reconcile") match(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() b: MatchDto) { return this.svc.manualMatch(u, id, b.salePaymentId); }
  @Post("lines/:id/unmatch") @HttpCode(200) @Perm("finance.reconcile") unmatch(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.unmatch(u, id); }
  @Post("lines/:id/ignore") @HttpCode(200) @Perm("finance.reconcile") ignore(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() b: IgnoreDto) { return this.svc.ignore(u, id, b.reason); }
  @Post("statements/:id/prepare-close") @HttpCode(200) @Perm("finance.reconcile") prepare(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.prepareClose(u, id); }
  @Post("statements/:id/approve-close") @HttpCode(200) @Perm("finance.reconcile.approve") approve(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.approveClose(u, id); }
}
