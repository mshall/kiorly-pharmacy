import { Body, Controller, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { Gated } from "../../feature-flags/requires-flag.guard";
import { CredentialsService } from "./credentials.service";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
class CreateDto { @IsString() staffId!: string; @IsIn(["PROFESSIONAL_LICENCE", "SYNDICATE_REGISTRATION", "SPECIALTY_CERTIFICATE", "RADIATION_SAFETY", "CPR_BLS", "OTHER"]) kind!: string; @IsString() @MinLength(2) @MaxLength(120) issuer!: string; @IsString() @MinLength(2) @MaxLength(60) number!: string; @IsOptional() @Matches(DATE) issuedOn?: string; @IsOptional() @Matches(DATE) expiresOn?: string; @IsOptional() @IsString() @MaxLength(60) scope?: string; @IsOptional() @IsString() @MaxLength(300) note?: string }
class StatusDto { @IsIn(["SUSPENDED", "REVOKED"]) status!: "SUSPENDED" | "REVOKED"; @IsString() @MinLength(3) @MaxLength(300) reason!: string }

/** S12 staff credentials. Recording and verifying is not a flag (the sign-off check is a safety control); expiry alerts are pharmacy.credential_alerts. */
@ApiTags("credentials") @ApiBearerAuth()
@Controller("credentials")
export class CredentialsController {
  constructor(@Inject(CredentialsService) private readonly svc: CredentialsService) {}
  @Get() @Perm("staff.manage") list(@CurrentUser() u: AuthUser) { return this.svc.list(u); }
  @Post() @Perm("staff.manage") create(@CurrentUser() u: AuthUser, @Body() d: CreateDto) { return this.svc.create(u, d); }
  @Post(":id/verify") @HttpCode(200) @Perm("staff.manage") @ApiOperation({ summary: "Verified against the issuer by someone other than the holder" }) verify(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.verify(u, id); }
  @Post(":id/status") @HttpCode(200) @Perm("staff.manage") status(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: StatusDto) { return this.svc.setStatus(u, id, d.status, d.reason); }
  @Post("scan") @HttpCode(200) @Perm("staff.manage") @Gated("pharmacy.credential_alerts") async scan(@CurrentUser() u: AuthUser) { return { raised: await this.svc.scanExpiry(u.orgId) }; }
}
