import { Controller, Get, Inject, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { resolveBranchId } from "../../common/branch-scope";
import { RequiresFlag, RequiresFlagGuard } from "../../feature-flags/requires-flag.guard";
import { PrismaService } from "../../prisma/prisma.service";
import { ProfitCenterService } from "./profit-center.service";

@ApiTags("profit-center")
@ApiBearerAuth()
@Controller("profit-center")
export class ProfitCenterController {
  constructor(@Inject(ProfitCenterService) private readonly svc: ProfitCenterService, @Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** SKU gross margin for a period (default: last 30 days). */
  @Get("sku-profitability")
  @Perm("reports.read")
  async sku(@CurrentUser() u: AuthUser, @Query() q: { branchId?: string; from?: string; to?: string }) {
    const to = q.to ? new Date(q.to) : new Date();
    const from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * 86_400_000);
    return this.svc.skuProfit(u.orgId, await resolveBranchId(this.prisma, u, q.branchId), from, to);
  }

  /** Draft-only reorder and supplier recommendations (flag pharmacy.procurement_draft, OFF by default). */
  @Get("procurement-draft")
  @UseGuards(RequiresFlagGuard)
  @RequiresFlag("pharmacy.procurement_draft")
  @Perm("reports.read")
  async procurementDraft(@CurrentUser() u: AuthUser, @Query() q: { branchId?: string }) {
    return this.svc.procurementDraft(u.orgId, await resolveBranchId(this.prisma, u, q.branchId), 1);
  }
}
