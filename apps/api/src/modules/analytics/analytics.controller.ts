import { Body, Controller, Delete, Get, Inject, Param, Post, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEmail, IsIn, IsOptional } from "class-validator";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { Gated } from "../../feature-flags/requires-flag.guard";
import { DomainError } from "../../common/errors";
import { AnalyticsService } from "./analytics.service";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const period = (from?: string, to?: string) => { if (!from || !to || !DATE.test(from) || !DATE.test(to)) throw new DomainError("VALIDATION_FAILED", "from and to are dates (YYYY-MM-DD)", 400); return { from, to }; };
class ScheduleDto { @IsIn(["WEEKLY", "MONTHLY"]) frequency!: "WEEKLY" | "MONTHLY"; @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @IsEmail({}, { each: true }) recipients!: string[]; @IsOptional() @IsIn(["en", "ar"]) locale?: string }

/** S09 analytics (pharmacy.analytics). */
@ApiTags("analytics") @ApiBearerAuth()
@Gated("pharmacy.analytics")
@Controller("analytics")
export class AnalyticsController {
  constructor(@Inject(AnalyticsService) private readonly svc: AnalyticsService) {}
  @Get("kpis") @Perm("reports.read") @ApiOperation({ summary: "KPIs per branch and for all branches (numerator, denominator, value; no data = null)" })
  kpis(@CurrentUser() u: AuthUser, @Query("from") from?: string, @Query("to") to?: string, @Query("branchIds") branchIds?: string) { return this.svc.kpis(u, { ...period(from, to), branchIds: branchIds ? branchIds.split(",") : undefined }); }
  @Get("export") @Perm("reports.read") async export(@CurrentUser() u: AuthUser, @Res() res: Response, @Query("from") from?: string, @Query("to") to?: string, @Query("format") format?: string, @Query("locale") locale?: string) {
    const f = await this.svc.export(u, { ...period(from, to), format: format === "xlsx" ? "xlsx" : "csv", locale });
    res.setHeader("Content-Type", f.type); res.setHeader("Content-Disposition", `attachment; filename="${f.name}"`); res.send(f.body);
  }
  @Get("schedules") @Perm("reports.read") schedules(@CurrentUser() u: AuthUser) { return this.svc.schedules(u); }
  @Post("schedules") @Perm("settings.write") createSchedule(@CurrentUser() u: AuthUser, @Body() d: ScheduleDto) { return this.svc.createSchedule(u, d); }
  @Delete("schedules/:id") @Perm("settings.write") deleteSchedule(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.svc.deleteSchedule(u, id); }
}
