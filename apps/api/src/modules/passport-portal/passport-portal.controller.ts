import { Body, Controller, Get, Header, HttpCode, NotFoundException, Param, Post, Put, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsInt, IsNotEmpty, IsOptional, IsString, Length, Max, MaxLength, Min, ValidateNested } from "class-validator";
import type { Response } from "express";
import { CurrentUser, Perm, Public } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { Gated } from "../../feature-flags/requires-flag.guard";
import { PASSPORT_PORTAL_FLAG, PassportPortalService } from "./passport-portal.service";
import { Inject } from "@nestjs/common";

class PortalServiceDto {
  @IsString() @IsNotEmpty() @MaxLength(120) name!: string;
  @IsOptional() @IsInt() @Min(0) @Max(100_000_000) priceMinor!: number | null;
  @IsString() @Length(3, 3) currency!: string;
}
class PortalDto {
  @IsString() @MaxLength(40) slug!: string;
  @IsString() @IsNotEmpty() @MaxLength(120) displayName!: string;
  @IsOptional() @IsString() @MaxLength(7) primaryColor?: string;
  @IsOptional() @IsString() @MaxLength(300) logoAssetPath?: string | null;
  @IsOptional() @IsString() @MaxLength(300) hours?: string | null;
  @IsOptional() @IsString() @MaxLength(500) directions?: string | null;
  @IsOptional() @IsString() @MaxLength(120) publicContact?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PortalServiceDto) services?: PortalServiceDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) allowedWidgetOrigins?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) returnHosts?: string[];
}

/** Staff side of the branded public page. Every action needs pharmacy.passport_portal (OFF => 403 FEATURE_DISABLED). */
@ApiTags("passport-portal") @ApiBearerAuth()
@Gated(PASSPORT_PORTAL_FLAG)
@Controller("passport-portal")
export class PassportPortalController {
  constructor(@Inject(PassportPortalService) private readonly svc: PassportPortalService) {}
  @Get() @Perm("settings.read") get(@CurrentUser() u: AuthUser) { return this.svc.get(u.orgId); }
  @Put() @Perm("settings.write") put(@CurrentUser() u: AuthUser, @Body() b: PortalDto) { return this.svc.upsert(u, b as never); }
  @Post("publish") @HttpCode(200) @Perm("settings.write") publish(@CurrentUser() u: AuthUser) { return this.svc.setStatus(u, "PUBLISHED"); }
  @Post("unpublish") @HttpCode(200) @Perm("settings.write") unpublish(@CurrentUser() u: AuthUser) { return this.svc.setStatus(u, "UNPUBLISHED"); }
}

/** Public read of a PUBLISHED page. No auth; draft, unpublished, unknown slug and flag OFF are the same 404 and are never indexable. */
@ApiTags("passport-portal")
@Controller("public/portal")
export class PublicPassportPortalController {
  constructor(@Inject(PassportPortalService) private readonly svc: PassportPortalService) {}

  @Public() @Get(":slug") @Header("Referrer-Policy", "no-referrer")
  async get(@Param("slug") slug: string, @Res({ passthrough: true }) res: Response) {
    const p = await this.svc.publicPortal(String(slug).toLowerCase());
    res.setHeader("X-Robots-Tag", p ? "index, follow" : "noindex, nofollow");
    res.setHeader("Cache-Control", p ? "public, max-age=60" : "no-store");
    if (!p) throw new NotFoundException();
    return p;
  }

  /** Print-ready QR (SVG) of /p/<slug>?s=qr. Same 404 as the page when the page is not public. */
  @Public() @Get(":slug/qr.svg") @Header("Referrer-Policy", "no-referrer")
  async qr(@Param("slug") slug: string, @Res({ passthrough: true }) res: Response) {
    const svg = await this.svc.publicQr(String(slug).toLowerCase());
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("Cache-Control", svg ? "public, max-age=60" : "no-store");
    if (!svg) throw new NotFoundException();
    res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
    return svg;
  }
}
