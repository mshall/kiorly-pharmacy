import { Controller, Get, Inject, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { resolveBranchId } from "../../common/branch-scope";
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
}
