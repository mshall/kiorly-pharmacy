import { Body, Controller, Get, Inject, Post, Query, UseGuards } from "@nestjs/common";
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

  /** Effective acquisition cost comparison (stateless; quotes come from the caller). */
  @Post("compare-quotes")
  @Perm("reports.read")
  async compareQuotes(@Body() body: { qty: number; costOfCapitalPctYear?: number | null; quotes: import("./profit-center.core").SupplierQuote[] }) {
    return this.svc.compareQuotes(body.qty, body.costOfCapitalPctYear ?? null, body.quotes ?? []);
  }

  /** Cross-branch transfer proposals (flag pharmacy.redistribution_proposals, OFF). */
  @Get("redistribution-proposals")
  @UseGuards(RequiresFlagGuard)
  @RequiresFlag("pharmacy.redistribution_proposals")
  @Perm("reports.read")
  async redistribution(@CurrentUser() u: AuthUser, @Query() q: { drugId: string; targetCoverDays?: string; transitDays?: string; minShelfDaysAfterTransit?: string }) {
    return this.svc.redistributionProposals(u.orgId, {
      drugId: q.drugId,
      targetCoverDays: q.targetCoverDays ? Number(q.targetCoverDays) : 14,
      transitDays: q.transitDays ? Number(q.transitDays) : 2,
      minShelfDaysAfterTransit: q.minShelfDaysAfterTransit ? Number(q.minShelfDaysAfterTransit) : 30,
    });
  }

  /** Labelled lost-sales estimate for one SKU (uses StockoutEvent rows when present). */
  @Get("lost-sales-estimate")
  @Perm("reports.read")
  async lostSales(@CurrentUser() u: AuthUser, @Query() q: { branchId?: string; drugId: string; from?: string; to?: string }) {
    const to = q.to ? new Date(q.to) : new Date();
    const from = q.from ? new Date(q.from) : new Date(to.getTime() - 30 * 86_400_000);
    return this.svc.lostSalesEstimate(u.orgId, await resolveBranchId(this.prisma, u, q.branchId), q.drugId, from, to);
  }

  /** Advisory duplicate/suspect check for a supplier invoice against goods receipts. */
  @Post("check-invoice-duplicate")
  @Perm("reports.read")
  async checkInvoiceDuplicate(
    @CurrentUser() u: AuthUser,
    @Body() body: { supplierId: string; invoiceNo: string; total: number; date?: string },
  ) {
    return this.svc.checkInvoiceDuplicate(u.orgId, {
      supplierId: body.supplierId,
      invoiceNo: body.invoiceNo,
      total: body.total,
      date: body.date ?? new Date().toISOString(),
    });
  }
}
