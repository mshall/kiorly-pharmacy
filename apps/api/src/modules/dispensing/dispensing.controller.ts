import { Body, Controller, Get, Header, Inject, Param, Post, Put, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumberString, IsOptional, IsString, Min, MinLength, ValidateNested } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { DispensingService } from "./dispensing.service";
import { resolveBranchId, branchFilter } from "../../common/branch-scope";
import { PrismaService } from "../../prisma/prisma.service";
import { pageArgs } from "../../common/pagination";
import { InsuranceTenderDto } from "../insurance";

class SubstitutionDto { @IsString() fromDrugId!: string; @IsBoolean() consent!: boolean; @IsOptional() @IsString() @MinLength(3) reason?: string; @IsOptional() @IsBoolean() prescriberApproved?: boolean; }
class ItemDto {
  @IsOptional() @IsString() prescriptionLineId?: string;
  @IsString() drugId!: string;
  @IsInt() @Min(1) quantity!: number;
  @IsOptional() @ValidateNested() @Type(() => SubstitutionDto) substitution?: SubstitutionDto;
}
class CreateDto {
  @IsOptional() @IsString() branchId?: string;
  @IsOptional() @IsString() prescriptionId?: string;
  @IsOptional() @IsString() kiorexOrderId?: string;
  @IsOptional() @IsString() patientId?: string;
  @IsOptional() @IsString() @MinLength(3) partialReason?: string;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => ItemDto) items!: ItemDto[];
}
class OverrideDto { @IsString() @MinLength(5) reason!: string; }
class ControlledIdDto { @IsString() nationalId!: string; @IsString() @MinLength(2) patientName!: string; }
class RecipientDto {
  @IsIn(["PATIENT", "COLLECTOR", "DELIVERY_RECIPIENT"]) recipientKind!: "PATIENT" | "COLLECTOR" | "DELIVERY_RECIPIENT";
  @IsOptional() @IsString() @MinLength(2) collectorName?: string;
  @IsOptional() @IsString() @MinLength(2) collectorRelationship?: string;
  @IsOptional() @IsIn(["NATIONAL_ID", "PASSPORT"]) collectorIdType?: "NATIONAL_ID" | "PASSPORT";
  /** Never stored: only its last 4 characters are kept. */
  @IsOptional() @IsString() collectorIdNumber?: string;
}
class SignoffDto { @IsOptional() @IsString() counsellingNotes?: string; }
class CounsellingDto { @IsString() @MinLength(3) notes!: string; @IsOptional() @IsArray() @IsString({ each: true }) topics?: string[]; }
class CancelDto { @IsString() @MinLength(3) reason!: string; }
class PayDto { @IsIn(["CASH", "CARD", "INSTAPAY", "FAWRY", "WALLET", "CUSTOMER_CREDIT", "INSURANCE"]) method!: "CASH" | "CARD" | "INSTAPAY" | "FAWRY" | "WALLET" | "CUSTOMER_CREDIT" | "INSURANCE"; @IsNumberString() amount!: string; @IsOptional() @IsString() walletRef?: string; @IsOptional() @ValidateNested() @Type(() => InsuranceTenderDto) insurance?: InsuranceTenderDto; }
class CompleteDto {
  @IsString() @MinLength(8) idempotencyKey!: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => PayDto) payments?: PayDto[];
  @IsOptional() @IsString() customerAccountId?: string;
}
class RegisterQuery { @IsOptional() @IsString() branchId?: string; @IsOptional() @IsDateString() from?: string; @IsOptional() @IsDateString() to?: string; @IsOptional() page?: string; @IsOptional() pageSize?: string; }

@ApiTags("dispensing")
@ApiBearerAuth()
@Controller()
export class DispensingController {
  constructor(@Inject(DispensingService) private readonly svc: DispensingService, @Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Post("dispensings") @Perm("dispense.create")
  async create(@CurrentUser() u: AuthUser, @Body() d: CreateDto) { return this.svc.create(u, { ...d, branchId: await resolveBranchId(this.prisma, u, d.branchId) }); }

  @Get("dispensings") @Perm("rx.read")
  list(@CurrentUser() u: AuthUser, @Query() q: { branchId?: string; status?: string; page?: string; pageSize?: string }) { const { skip, take } = pageArgs(q); return this.svc.list(u.orgId, { ...branchFilter(u, q.branchId), status: q.status, skip, take }); }

  @Get("dispensings/:id") @Perm("rx.read")
  get(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.get(u.orgId, id); }

  @Post("dispensings/:id/override/:checkId") @Perm("dispense.signoff")
  override(@CurrentUser() u: AuthUser, @Param("id") id: string, @Param("checkId") checkId: string, @Body() d: OverrideDto) { return this.svc.override(u, id, checkId, d.reason); }

  @Post("dispensings/:id/controlled-id") @Perm("dispense.create")
  controlledId(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: ControlledIdDto) { return this.svc.captureControlledId(u, id, d); }

  @Put("dispensings/:id/recipient") @Perm("dispense.create")
  recipient(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: RecipientDto) { return this.svc.setRecipient(u, id, d); }

  @Post("dispensings/:id/signoff") @Perm("dispense.signoff")
  signoff(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: SignoffDto) { return this.svc.signOff(u, id, d.counsellingNotes); }

  @Put("dispensings/:id/counselling") @Perm("dispense.signoff")
  counselling(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: CounsellingDto) { return this.svc.setCounselling(u, id, d); }

  @Get("dispensings/:id/labels.html") @Header("Content-Type", "text/html; charset=utf-8") @Perm("rx.read")
  labels(@CurrentUser() u: AuthUser, @Param("id") id: string, @Query("lang") lang?: string) { return this.svc.labelsHtml(u.orgId, id, lang === "en" ? "en" : "ar"); }

  @Post("dispensings/:id/repick") @Perm("dispense.create")
  repick(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.repick(u, id); }

  @Post("dispensings/:id/cancel") @Perm("dispense.create")
  cancel(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: CancelDto) { return this.svc.cancel(u, id, d.reason); }

  @Post("dispensings/:id/complete") @Perm("dispense.complete")
  complete(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: CompleteDto) { return this.svc.complete(u, id, d); }

  @Get("controlled-register") @Perm("controlled.read")
  register(@CurrentUser() u: AuthUser, @Query() q: RegisterQuery) { const { skip, take } = pageArgs(q); return this.svc.controlledRegister(u.orgId, { ...branchFilter(u, q.branchId), from: q.from ? new Date(q.from) : undefined, to: q.to ? new Date(q.to) : undefined, skip, take }); }
}
