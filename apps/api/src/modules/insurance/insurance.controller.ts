import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { Gated } from "../../feature-flags/requires-flag.guard";
import { RequiresEntitlement, RequiresEntitlementGuard } from "../../kernel-adapter/requires-entitlement.guard";
import { resolveBranchId } from "../../common/branch-scope";
import { PrismaService } from "../../prisma/prisma.service";
import { InsuranceService } from "./insurance.service";

const MONEY = /^\d{1,9}(\.\d{1,2})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
class PayerDto { @IsString() @Matches(/^[A-Za-z0-9_-]{2,20}$/) code!: string; @IsString() @MinLength(2) @MaxLength(120) name!: string; @IsOptional() @IsIn(["INSURER", "TPA"]) kind?: string; @IsIn(["MANUAL", "MOCK", "REAL"]) mode!: string }
class PlanDto { @IsString() @Matches(/^[A-Za-z0-9_-]{1,20}$/) code!: string; @IsString() @MinLength(2) @MaxLength(120) name!: string; @IsInt() @Min(0) @Max(10000) coverageBps!: number; @IsOptional() @Matches(MONEY) copay?: string; @IsOptional() @Matches(MONEY) annualLimit?: string }
class ActiveDto { @IsBoolean() active!: boolean }
class FormularyDto { @IsString() drugId!: string; @IsOptional() @IsString() planId?: string; @IsIn(["COVERED", "PREAUTH", "EXCLUDED"]) status!: string; @IsOptional() @Matches(MONEY) contractedPrice?: string; @IsOptional() @Matches(DATE) validFrom?: string }
class ManualAnswerDto { @IsIn(["ELIGIBLE", "NOT_ELIGIBLE", "PARTIAL", "UNKNOWN", "ERROR"]) status!: string; @IsOptional() @IsInt() @Min(0) @Max(100) coveragePercent?: number; @IsOptional() @Matches(MONEY) copay?: string }
class EligibilityDto { @IsString() patientId!: string; @IsString() payerId!: string; @IsString() planId!: string; @IsString() @MinLength(2) @MaxLength(64) memberRef!: string; @IsOptional() @ValidateNested() @Type(() => ManualAnswerDto) manual?: ManualAnswerDto; @IsOptional() @Matches(DATE) validUntil?: string }
class ItemDto { @IsString() drugId!: string; @IsInt() @Min(1) quantity!: number; @Matches(MONEY) amount!: string }
class PreauthDto { @IsString() patientId!: string; @IsString() payerId!: string; @IsString() planId!: string; @IsString() @MinLength(2) @MaxLength(64) memberRef!: string; @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => ItemDto) items!: ItemDto[] }
class MovePreauthDto { @IsIn(["SUBMITTED", "IN_REVIEW", "APPROVED", "PARTIALLY_APPROVED", "REJECTED", "CANCELLED", "EXPIRED"]) to!: string; @IsOptional() @IsString() @MaxLength(64) payerReference?: string; @IsOptional() @IsArray() @Matches(MONEY, { each: true }) approved?: string[]; @IsOptional() @Matches(DATE) validUntil?: string }
class QuoteLineDto { @IsString() drugId!: string; @IsInt() @Min(1) quantity!: number; @Matches(MONEY) unitPrice!: string; @IsOptional() @Matches(MONEY) discount?: string }
class QuoteDto { @IsOptional() @IsString() branchId?: string; @IsString() patientId!: string; @IsString() payerId!: string; @IsString() planId!: string; @IsString() @MinLength(2) @MaxLength(64) memberRef!: string; @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => QuoteLineDto) lines!: QuoteLineDto[] }
class BatchDto { @IsString() payerId!: string; @Matches(DATE) periodFrom!: string; @Matches(DATE) periodTo!: string; @IsString() @MinLength(2) @MaxLength(64) reference!: string }
class AdjudicateDto { @IsArray() @ArrayMinSize(1) @Matches(MONEY, { each: true }) approved!: string[]; @IsOptional() @IsString() @MaxLength(40) rejectionCode?: string; @IsOptional() @IsString() @MaxLength(300) note?: string }
class AppealDto { @IsString() @MinLength(5) @MaxLength(500) reason!: string; }
class AppealDecisionDto { @IsIn(["UPHELD", "OVERTURNED", "WITHDRAWN"]) outcome!: "UPHELD" | "OVERTURNED" | "WITHDRAWN"; @IsOptional() @IsString() @MaxLength(500) note?: string }
class ResubmitDto { @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ItemDto) items?: ItemDto[]; @IsOptional() @IsString() @MaxLength(300) note?: string }

/** S06 insurance (Pharmacy side) and P07 formularies, contracted prices and TPA batches (pharmacy.insurer_claims, plan entitlement insurer_claims). */
@ApiTags("insurance") @ApiBearerAuth()
@Gated("pharmacy.insurer_claims")
@UseGuards(RequiresEntitlementGuard) @RequiresEntitlement("insurer_claims")
@Controller("insurance")
export class InsuranceController {
  constructor(@Inject(InsuranceService) private readonly svc: InsuranceService, @Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Get("payers") @Perm("pos.sell") registry(@CurrentUser() u: AuthUser) { return this.svc.registry(u); }
  @Post("payers") @Perm("claims.manage") @ApiOperation({ summary: "Register an insurer or TPA (MANUAL or MOCK; REAL is refused)" }) payer(@CurrentUser() u: AuthUser, @Body() d: PayerDto) { return this.svc.createPayer(u, d); }
  @Post("payers/:id/active") @HttpCode(200) @Perm("claims.manage") payerActive(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: ActiveDto) { return this.svc.setActive(u, "payer", id, d.active); }
  @Post("payers/:id/plans") @Perm("claims.manage") plan(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: PlanDto) { return this.svc.createPlan(u, id, d); }
  @Post("plans/:id/active") @HttpCode(200) @Perm("claims.manage") planActive(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: ActiveDto) { return this.svc.setActive(u, "plan", id, d.active); }
  @Get("payers/:id/formulary") @Perm("claims.manage") formulary(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.formulary(u, id); }
  @Post("payers/:id/formulary") @Perm("claims.manage") @ApiOperation({ summary: "Set a medicine's coverage and contracted price from a date (closes the previous row)" }) setFormulary(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: FormularyDto) { return this.svc.setFormulary(u, id, d); }

  @Post("eligibility") @Perm("customer.write") @ApiOperation({ summary: "Record an eligibility answer (MANUAL: what the payer said; MOCK: computed)" }) eligibility(@CurrentUser() u: AuthUser, @Body() d: EligibilityDto) { return this.svc.eligibility(u, d); }
  @Post("quote") @HttpCode(200) @Perm("pos.sell") @ApiOperation({ summary: "Payer and patient share of a cart (the sale recomputes it)" }) async quote(@CurrentUser() u: AuthUser, @Body() d: QuoteDto) { return this.svc.quote(u, { ...d, branchId: await resolveBranchId(this.prisma, u, d.branchId) }); }
  @Get("preauths") @Perm("claims.manage") preauths(@CurrentUser() u: AuthUser, @Query("patientId") patientId?: string, @Query("status") status?: string) { return this.svc.preauths(u, { patientId, status }); }
  @Post("preauths") @Perm("claims.manage") createPreauth(@CurrentUser() u: AuthUser, @Body() d: PreauthDto) { return this.svc.createPreauth(u, d); }
  @Post("preauths/:id/move") @HttpCode(200) @Perm("claims.manage") movePreauth(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: MovePreauthDto) { return this.svc.movePreauth(u, id, d); }

  @Get("claims") @Perm("claims.manage") claims(@CurrentUser() u: AuthUser, @Query("payerId") payerId?: string, @Query("status") status?: string, @Query("batchId") batchId?: string) { return this.svc.claims(u, { payerId, status, batchId }); }
  @Post("claims/:id/adjudicate") @HttpCode(200) @Perm("claims.manage") @ApiOperation({ summary: "Record the payer's answer per item (APPROVED, PARTIALLY_APPROVED or REJECTED with a code)" }) adjudicate(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: AdjudicateDto) { return this.svc.adjudicate(u, id, d); }
  @Post("claims/:id/resubmit") @Perm("claims.manage") resubmit(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: ResubmitDto) { return this.svc.resubmit(u, id, d); }
  @Get("claims/:id/appeals") @Perm("claims.manage") appeals(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.appeals(u, id); }
  @Post("claims/:id/appeals") @Perm("claims.manage") appeal(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: AppealDto) { return this.svc.fileAppeal(u, id, d.reason); }
  @Post("appeals/:id/decide") @HttpCode(200) @Perm("claims.manage") decideAppeal(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: AppealDecisionDto) { return this.svc.decideAppeal(u, id, d.outcome, d.note); }
  @Get("batches") @Perm("claims.manage") batches(@CurrentUser() u: AuthUser, @Query("payerId") payerId?: string) { return this.svc.batches(u, payerId); }
  @Post("batches") @Perm("claims.manage") @ApiOperation({ summary: "Submit a payer's draft claims of a period as one TPA batch (idempotent on the reference)" }) batch(@CurrentUser() u: AuthUser, @Body() d: BatchDto) { return this.svc.createBatch(u, d); }
  @Get("batches/:id/file") @Perm("claims.manage") @Header("Content-Type", "text/csv; charset=utf-8") @Header("Content-Disposition", "attachment; filename=claim-batch.csv") batchCsv(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.batchCsv(u, id); }
  @Post("batches/:id/mock-adjudicate") @HttpCode(200) @Perm("claims.manage") mock(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.mockAdjudicate(u, id); }
  @Get("queues") @Perm("claims.manage") queues(@CurrentUser() u: AuthUser) { return this.svc.queues(u); }
  @Get("denials") @Perm("claims.manage") denials(@CurrentUser() u: AuthUser, @Query("payerId") payerId?: string) { return this.svc.denials(u, payerId); }
}
