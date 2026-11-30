import { Body, Controller, Get, Inject, Param, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsEmail, IsIn, IsNumberString, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateNested } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { PassportScanService } from "./passport-scan.service";

class RedeemDto {
  /** The text of the scanned QR (kxhp1...). Never stored or logged. */
  @IsString() @MinLength(10) @MaxLength(4096) token!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(8) @IsString({ each: true }) requestedFields?: string[];
}
class DraftDto {
  @IsString() @MinLength(2) displayName!: string;
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsIn(["F", "M"]) gender?: string;
  @IsOptional() @IsDateString() dateOfBirth?: string;
  @IsOptional() @IsString() address?: string;
  @IsOptional() @IsString() nationalId?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) allergies?: string[];
  @IsOptional() @IsArray() @IsString({ each: true }) chronicConditions?: string[];
  @IsOptional() @IsString() medicalNotes?: string;
  @IsOptional() @IsBoolean() pregnant?: boolean;
  @IsOptional() @IsBoolean() lactating?: boolean;
  @IsOptional() @IsBoolean() renalImpairment?: boolean;
  @IsOptional() @IsBoolean() hepaticImpairment?: boolean;
  @IsOptional() @IsNumberString() weightKg?: string;
}
class ConfirmDto {
  @IsIn(["LINK", "CREATE"]) action!: "LINK" | "CREATE";
  @IsString() @Matches(/^kxpr_[A-Za-z0-9_-]{8,64}$/) kiorexPatientRef!: string;
  @IsOptional() @IsString() customerId?: string;
  @IsOptional() @ValidateNested() @Type(() => DraftDto) draft?: DraftDto;
  @IsOptional() @IsBoolean() force?: boolean;
}

/** Provider-side Kiorex Passport scan: redeem a scanned code, poll the patient's approval, then (staff decision) link or create. Mode mock|real (KIOREX_PASSPORT_MODE). */
@ApiTags("customers")
@ApiBearerAuth()
@Controller("customers/identity/passport")
export class PassportScanController {
  constructor(@Inject(PassportScanService) private readonly svc: PassportScanService) {}

  @Post("redeem") @Perm("customer.write")
  redeem(@CurrentUser() u: AuthUser, @Body() d: RedeemDto) { return this.svc.redeem(u, d.token, d.requestedFields); }

  @Get("approvals/:id") @Perm("customer.write")
  approval(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.approval(u, id); }

  @Post("confirm") @Perm("customer.write")
  confirm(@CurrentUser() u: AuthUser, @Body() d: ConfirmDto) { return this.svc.confirm(u, d); }
}
