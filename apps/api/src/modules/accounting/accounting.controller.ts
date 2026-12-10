import { Controller, Get, Inject, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { AccountingService } from "./accounting.service";

/** S18 accountant export (records only, no flag: ADR-011). */
@ApiTags("accounting") @ApiBearerAuth()
@Controller("accounting")
export class AccountingController {
  constructor(@Inject(AccountingService) private readonly svc: AccountingService) {}
  @Get("journal") @Perm("finance.read") @ApiOperation({ summary: "ADR-113 accrual journal for a month; NOT_ENABLED until a cut-over date is set" })
  async journal(@CurrentUser() u: AuthUser, @Query("month") month: string) { return this.svc.journal(u, { month }); }
  @Get("export") @Perm("finance.read") @ApiOperation({ summary: "Totals and problems of the uniform export for a branch and month" })
  async summary(@CurrentUser() u: AuthUser, @Query("month") month: string, @Query("branchId") branchId?: string) { const r = await this.svc.export(u, { month, branchId }); return { rows: r.rows.length, totals: r.totals, problems: r.problems }; }
  @Get("export.csv") @Perm("finance.read") async csv(@CurrentUser() u: AuthUser, @Res() res: Response, @Query("month") month: string, @Query("branchId") branchId?: string) {
    const r = await this.svc.export(u, { month, branchId });
    res.setHeader("Content-Type", "text/csv; charset=utf-8"); res.setHeader("Content-Disposition", `attachment; filename="ledger-${month}.csv"`); res.send(r.csv);
  }
}
