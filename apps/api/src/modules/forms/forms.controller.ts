import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsObject, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateNested } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { Gated } from "../../feature-flags/requires-flag.guard";
import { FormsService } from "./forms.service";

class Localised { @IsString() @MinLength(1) @MaxLength(500) en!: string; @IsString() @MinLength(1) @MaxLength(500) ar!: string }
class OptionDto { @IsString() @MaxLength(60) value!: string; @IsString() @MaxLength(200) en!: string; @IsString() @MaxLength(200) ar!: string }
class FieldDto { @IsString() id!: string; @IsIn(["TEXT", "LONG_TEXT", "NUMBER", "DATE", "YES_NO", "SINGLE_CHOICE", "MULTI_CHOICE", "SIGNATURE", "SECTION"]) kind!: "TEXT"; @ValidateNested() @Type(() => Localised) label!: Localised; @IsOptional() @IsBoolean() required?: boolean; @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => OptionDto) options?: OptionDto[] }
class TemplateDto { @Matches(/^[a-z0-9_-]{2,40}$/) templateRef!: string; @IsIn(["INTAKE", "CONSENT", "QUESTIONNAIRE", "MEDICAL_HISTORY"]) kind!: string; @ValidateNested() @Type(() => Localised) title!: Localised; @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => FieldDto) fields!: FieldDto[]; @IsOptional() @IsBoolean() requiresSignature?: boolean }
class VersionDto { @IsOptional() @ValidateNested() @Type(() => Localised) title?: Localised; @IsOptional() @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => FieldDto) fields?: FieldDto[]; @IsOptional() @IsBoolean() requiresSignature?: boolean }
class PublishDto { @IsOptional() @IsString() @MaxLength(120) legalReviewRef?: string }
class SignatureDto { @IsIn(["PATIENT", "GUARDIAN"]) by!: "PATIENT" | "GUARDIAN"; @IsString() @MinLength(2) @MaxLength(120) signerName!: string; @IsOptional() @IsString() @MaxLength(64) guardianRef?: string; @IsString() @MinLength(1) data!: string }
class SubmitDto { @IsString() templateId!: string; @IsString() patientId!: string; @IsIn(["STAFF", "KIOSK"]) channel!: "STAFF" | "KIOSK"; @IsObject() answers!: Record<string, never>; @IsOptional() @IsBoolean() patientIsMinor?: boolean; @IsOptional() @ValidateNested() @Type(() => SignatureDto) signature?: SignatureDto }

/** S03 digital forms (pharmacy.digital_forms) on KVF forms. */
@ApiTags("forms") @ApiBearerAuth()
@Gated("pharmacy.digital_forms")
@Controller("forms")
export class FormsController {
  constructor(@Inject(FormsService) private readonly svc: FormsService) {}
  @Get("templates") @Perm("customer.read") templates(@CurrentUser() u: AuthUser, @Query("status") status?: string) { return this.svc.templates(u, status); }
  @Post("templates") @Perm("settings.write") @ApiOperation({ summary: "New bilingual form (DRAFT); wording is the pharmacy's own" }) create(@CurrentUser() u: AuthUser, @Body() d: TemplateDto) { return this.svc.create(u, d as never); }
  @Post("templates/:id/versions") @Perm("settings.write") version(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: VersionDto) { return this.svc.nextVersion(u, id, d as never); }
  @Post("templates/:id/publish") @HttpCode(200) @Perm("settings.write") @ApiOperation({ summary: "Publish a draft (a signed form needs the legal-review reference)" }) publish(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: PublishDto) { return this.svc.publish(u, id, d.legalReviewRef); }
  @Post("templates/:id/retire") @HttpCode(200) @Perm("settings.write") retire(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.retire(u, id); }
  @Post("submissions") @Perm("customer.write") @ApiOperation({ summary: "Fill a published form for a customer (staff or counter tablet)" }) submit(@CurrentUser() u: AuthUser, @Body() d: SubmitDto) { return this.svc.submit(u, d); }
  @Get("submissions") @Perm("customer.read") submissions(@CurrentUser() u: AuthUser, @Query("patientId") patientId?: string, @Query("templateRef") templateRef?: string, @Query("unreviewed") unreviewed?: string) { return this.svc.submissions(u, { patientId, templateRef, unreviewed: unreviewed === "true" }); }
  @Post("submissions/:id/review") @HttpCode(200) @Perm("customer.write") review(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.review(u, id); }
}
