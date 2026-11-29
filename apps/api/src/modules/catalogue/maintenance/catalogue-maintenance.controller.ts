import { Body, Controller, Get, Header, Headers, Inject, Param, Post, Put, Query, Req, Res, StreamableFile } from "@nestjs/common";
import type { Response } from "express";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IsString, MaxLength } from "class-validator";
import { CurrentUser, Perm } from "../../../auth/decorators";
import type { AuthUser } from "../../../auth/auth-user";
import { roleHas } from "../../../auth/permissions";
import { DomainError } from "../../../common/errors";
import { IMPORT_MODES, type ColumnMapping, type ImportMode } from "../reference/supplier-import";
import { CatalogueImportService } from "./catalogue-import.service";
import { CatalogueResetService } from "./catalogue-reset.service";

class ResetDto { @IsString() @MaxLength(200) confirmText!: string }

/**
 * Reset of the pharmacy's own medicine catalogue (soft delete, 30 day undo, owner only). Every route is scoped to the caller's pharmacy (`u.orgId`); the national list,
 * the shared seed rows and other pharmacies are not reachable from here.
 */
@ApiTags("catalogue-reset")
@ApiBearerAuth()
@Controller("catalogue/reset")
export class CatalogueResetController {
  constructor(@Inject(CatalogueResetService) private readonly svc: CatalogueResetService) {}
  @Get("summary") @Perm("catalogue.reset") summary(@CurrentUser() u: AuthUser) { return this.svc.summary(u.orgId); }
  @Get("backup.csv") @Perm("catalogue.reset") @Header("Content-Type", "text/csv; charset=utf-8") @Header("Cache-Control", "no-store")
  async backup(@CurrentUser() u: AuthUser, @Res({ passthrough: true }) res: Response) { res.setHeader("Content-Disposition", `attachment; filename="catalogue-backup-${new Date().toISOString().slice(0, 10)}.csv"`); return this.svc.backupCsv(u.orgId, u.userId); }
  @Post() @Perm("catalogue.reset") reset(@CurrentUser() u: AuthUser, @Body() dto: ResetDto) { return this.svc.reset(u.orgId, u.userId, dto.confirmText); }
  @Post(":batchId/undo") @Perm("catalogue.reset") undo(@CurrentUser() u: AuthUser, @Param("batchId") id: string) { return this.svc.restore(u.orgId, u.userId, id); }
}

const parseMapping = (raw?: string): ColumnMapping | undefined => {
  if (!raw) return undefined;
  try { const v = JSON.parse(raw) as unknown; if (v && typeof v === "object" && !Array.isArray(v)) return Object.fromEntries(Object.entries(v).filter(([, x]) => Number.isInteger(x)) as Array<[string, number]>); } catch { /* fall through */ }
  throw new DomainError("BAD_MAPPING", "The column mapping is not valid", 400);
};
const mode = (m?: string): ImportMode => (IMPORT_MODES.includes(m as ImportMode) ? (m as ImportMode) : "ADD_AND_UPDATE");
const body = (req: { body: unknown }) => { if (!Buffer.isBuffer(req.body)) throw new DomainError("BAD_UPLOAD", "Send the file as application/octet-stream", 400); return req.body; };

/** Import of the pharmacy's own catalogue from CSV or Excel: template, dry run, apply with progress. Own items only (`origin OWN`). */
@ApiTags("catalogue-import")
@ApiBearerAuth()
@Controller("catalogue/import")
export class CatalogueImportController {
  constructor(@Inject(CatalogueImportService) private readonly svc: CatalogueImportService) {}

  @Get("template") @Perm("catalogue.write")
  template(@Query("format") format: string | undefined, @Res({ passthrough: true }) res: Response) {
    const t = this.svc.template(format === "xlsx" ? "xlsx" : "csv");
    res.setHeader("Content-Type", t.type); res.setHeader("Content-Disposition", `attachment; filename="catalogue-import-template.${t.ext}"`); res.setHeader("Cache-Control", "no-store");
    return typeof t.body === "string" ? t.body : new StreamableFile(t.body);
  }

  /** Dry run: `?name=file name&mode=&mapping={"brandName":0,...}` with the raw file bytes. Writes nothing. */
  @Put("preview") @Perm("catalogue.write")
  preview(@CurrentUser() u: AuthUser, @Req() req: { body: unknown }, @Query("name") name?: string, @Query("mode") m?: string, @Query("mapping") mapping?: string) {
    return this.svc.preview(u.orgId, { name: (name ?? "upload").slice(0, 200), body: body(req) }, mode(m), parseMapping(mapping));
  }

  /** Apply (chunked, progress in the run row). The `Idempotency-Key` of the confirm click makes a retry return the same result. Replace mode needs the reset permission (owner). */
  @Put("apply") @Perm("catalogue.write")
  apply(@CurrentUser() u: AuthUser, @Req() req: { body: unknown }, @Headers("idempotency-key") key: string | undefined, @Query("name") name?: string, @Query("mode") m?: string, @Query("mapping") mapping?: string, @Query("skipInvalid") skip?: string) {
    const md = mode(m);
    if (md === "REPLACE" && !roleHas(u.role, "catalogue.reset")) throw new DomainError("PERMISSION_DENIED", "Missing permission: catalogue.reset", 403, { missing: ["catalogue.reset"] });
    return this.svc.apply(u.orgId, u.userId, { name: (name ?? "upload").slice(0, 200), body: body(req) }, { mode: md, mapping: parseMapping(mapping), idempotencyKey: key ?? "", skipInvalid: skip === "true" });
  }

  @Get("runs/by-key/:key") @Perm("catalogue.write") byKey(@CurrentUser() u: AuthUser, @Param("key") key: string) { return this.svc.runByKey(u.orgId, key); }
  @Get("runs/:id") @Perm("catalogue.write") run(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.run(u.orgId, id); }
}
