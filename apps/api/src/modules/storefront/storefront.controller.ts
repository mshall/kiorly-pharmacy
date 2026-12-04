import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from "class-validator";
import { CurrentUser, Perm, Public } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { Gated } from "../../feature-flags/requires-flag.guard";
import { StorefrontService } from "./storefront.service";

class LineDto { @IsString() drugId!: string; @IsInt() @Min(1) @Max(10) quantity!: number }
class OrderDto { @IsString() @MinLength(2) @MaxLength(80) customerName!: string; @Matches(/^\+?[0-9 ]{7,20}$/) phone!: string; @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => LineDto) lines!: LineDto[] }
class MoveDto { @IsIn(["READY", "COLLECTED", "CANCELLED"]) to!: string }

/** P06 staff queue (pharmacy.storefront, launch-locked OFF). */
@ApiTags("storefront") @ApiBearerAuth()
@Gated("pharmacy.storefront")
@Controller("storefront")
export class StorefrontController {
  constructor(@Inject(StorefrontService) private readonly svc: StorefrontService) {}
  @Get("orders") @Perm("pos.sell") list(@CurrentUser() u: AuthUser, @Query("status") status?: string) { return this.svc.list(u, status); }
  @Post("orders/:id/move") @HttpCode(200) @Perm("pos.sell") move(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() d: MoveDto) { return this.svc.move(u, id, d.to); }
}

/** P06 public storefront for one branch (the flag is checked for the organisation inside). */
@ApiTags("storefront")
@Controller("public/storefront")
export class PublicStorefrontController {
  constructor(@Inject(StorefrontService) private readonly svc: StorefrontService) {}
  @Public() @Get(":branchId") catalogue(@Param("branchId") id: string, @Query("q") q?: string) { return this.svc.catalogue(id, q?.slice(0, 60)); }
  @Public() @Post(":branchId/orders") order(@Param("branchId") id: string, @Body() d: OrderDto) { return this.svc.order(id, d); }
}
