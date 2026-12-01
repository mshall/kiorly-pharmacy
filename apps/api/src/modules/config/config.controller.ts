import { Body, Controller, Delete, Get, Inject, Put, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IsBoolean, IsDefined, IsIn, IsOptional, IsString } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { ConfigService } from "./config.service";

class SetDto {
  @IsString() key!: string;
  @IsIn(["org", "branch"]) level!: "org" | "branch";
  @IsOptional() @IsString() branchId?: string;
  @IsDefined() value!: unknown;
  @IsOptional() @IsBoolean() lock?: boolean;
}

/** E07 layered settings: global (code, may be locked) > org > branch, most specific wins unless a broader level locked it. */
@ApiTags("config")
@ApiBearerAuth()
@Controller("config")
export class ConfigController {
  constructor(@Inject(ConfigService) private readonly svc: ConfigService) {}
  @Get("keys") @Perm("settings.read") keys() { return this.svc.keys(); }
  @Get("resolve") @Perm("settings.read") resolve(@CurrentUser() u: AuthUser, @Query("key") key: string, @Query("branchId") branchId?: string) { return this.svc.resolve(u.orgId, key, { branchId }); }
  @Put("entries") @Perm("settings.write") set(@CurrentUser() u: AuthUser, @Body() d: SetDto) { return this.svc.set(u, d); }
  @Delete("entries") @Perm("settings.write") unset(@CurrentUser() u: AuthUser, @Query("key") key: string, @Query("level") level: "org" | "branch", @Query("branchId") branchId?: string) { return this.svc.unset(u, key, level === "branch" ? "branch" : "org", branchId); }
}
