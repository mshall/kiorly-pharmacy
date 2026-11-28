import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IsBoolean, IsIn, IsNumberString, IsOptional, IsString, MaxLength } from "class-validator";
import { CurrentUser, Perm } from "../../../auth/decorators";
import type { AuthUser } from "../../../auth/auth-user";
import { DomainError } from "../../../common/errors";
import { ReferenceService, type ReferenceFilters } from "./reference.service";
import { ReferenceSyncService } from "./reference-sync";

class AdoptDto {
  @IsIn(["RX", "OTC"]) legalClass!: "RX" | "OTC";
  @IsOptional() @IsIn(["NONE", "SCHEDULE_1", "SCHEDULE_2", "SCHEDULE_3", "SCHEDULE_4"]) controlledSchedule?: "NONE" | "SCHEDULE_1" | "SCHEDULE_2" | "SCHEDULE_3" | "SCHEDULE_4";
  @IsOptional() @IsBoolean() coldChain?: boolean;
  @IsOptional() @IsNumberString() price?: string;
  @IsOptional() @IsNumberString() vatRate?: string;
  @IsOptional() @IsString() @MaxLength(80) category?: string;
  @IsOptional() @IsString() @MaxLength(40) baseUnit?: string;
  @IsOptional() @IsString() @MaxLength(200) activeIngredient?: string;
  @IsOptional() @IsString() @MaxLength(100) dosageForm?: string;
  @IsOptional() @IsString() @MaxLength(100) packSize?: string;
  @IsOptional() @IsString() @MaxLength(100) strength?: string;
}

/**
 * The national medicine list (ADR-063) inside the Catalogue: READ-ONLY for every pharmacy. There is no route that creates, edits or deletes a list entry; the only writer is the signed sync
 * (and the database refuses any other). A pharmacy ADOPTS a copy into its own catalogue, where price and stock are its own.
 */
@ApiTags("catalogue-reference")
@ApiBearerAuth()
@Controller("catalogue/reference")
export class ReferenceController {
  constructor(@Inject(ReferenceService) private readonly svc: ReferenceService, @Inject(ReferenceSyncService) private readonly sync: ReferenceSyncService) {}

  @Get("status") @Perm("catalogue.read") status() { return this.svc.status(); }
  @Get("forms") @Perm("catalogue.read") forms() { return this.svc.forms(); }
  @Get("drugs") @Perm("catalogue.read") list(@CurrentUser() u: AuthUser, @Query() q: ReferenceFilters) { return this.svc.list(u.orgId, q); }
  @Get("drugs/:itemKey") @Perm("catalogue.read") get(@CurrentUser() u: AuthUser, @Param("itemKey") itemKey: string) { return this.svc.get(u.orgId, itemKey); }
  @Post("drugs/:itemKey/adopt") @Perm("catalogue.write") @HttpCode(201) adopt(@CurrentUser() u: AuthUser, @Param("itemKey") itemKey: string, @Body() dto: AdoptDto) { return this.svc.adopt(u.orgId, u.userId, itemKey, dto); }

  @Post("sync") @Perm("catalogue.write") @HttpCode(200)
  async syncNow() { const r = await this.sync.syncOnce("manual"); return { ...r, status: r.status, state: await this.svc.status() }; }

  @Get("matches") @Perm("catalogue.read") matches(@CurrentUser() u: AuthUser) { return this.svc.matches(u.orgId); }
  @Post("matches/scan") @Perm("catalogue.write") @HttpCode(200) scan(@CurrentUser() u: AuthUser) { return this.svc.scanMatches(u.orgId); }
  @Post("matches/:id/confirm") @Perm("catalogue.write") @HttpCode(200) confirm(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.decideMatch(u.orgId, u.userId, id, "CONFIRMED"); }
  @Post("matches/:id/dismiss") @Perm("catalogue.write") @HttpCode(200) dismiss(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.decideMatch(u.orgId, u.userId, id, "DISMISSED"); }

  @Get("changes") @Perm("catalogue.read") changes(@CurrentUser() u: AuthUser) { return this.svc.changes(u.orgId); }
  @Post("changes/:drugId/accept") @Perm("catalogue.write") @HttpCode(200) accept(@CurrentUser() u: AuthUser, @Param("drugId") drugId: string) { return this.svc.acceptChange(u.orgId, u.userId, drugId); }

  /** The pharmacy's own supplier file (CSV or XLSX, application/octet-stream, ?name=file name, ?mode=preview|apply). Own items only; nothing here touches the national list. */
  @Put("supplier-import") @Perm("catalogue.write") @HttpCode(200)
  supplierImport(@CurrentUser() u: AuthUser, @Req() req: { body: unknown }, @Query("name") name?: string, @Query("mode") mode?: string) {
    if (!Buffer.isBuffer(req.body)) throw new DomainError("BAD_UPLOAD", "Send the file as application/octet-stream", 400);
    return this.svc.supplierImport(u.orgId, u.userId, { name: (name ?? "upload").slice(0, 200), body: req.body }, mode === "apply" ? "apply" : "preview");
  }
}
