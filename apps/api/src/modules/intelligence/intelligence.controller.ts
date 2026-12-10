import { Controller, Get, Inject, Param, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { CurrentUser, Perm } from "../../auth/decorators";
import type { AuthUser } from "../../auth/auth-user";
import { Gated } from "../../feature-flags/requires-flag.guard";
import { DomainError } from "../../common/errors";
import { resolveBranchId } from "../../common/branch-scope";
import { addDays, marketToday } from "../../common/dates";
import { PrismaService } from "../../prisma/prisma.service";
import { MetricsService, type Scope } from "./metrics.service";
import { ForecastEvaluationService } from "./forecast-eval.service";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Pharmacy operating figures and forecast evaluation (flag pharmacy.analytics). */
@ApiTags("intelligence") @ApiBearerAuth()
@Gated("pharmacy.analytics")
@Controller("intelligence")
export class IntelligenceController {
  constructor(@Inject(MetricsService) private readonly metrics: MetricsService, @Inject(ForecastEvaluationService) private readonly forecasts: ForecastEvaluationService, @Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Branch-bound staff always get their own branch; others may pick one or see the organisation. */
  private async scope(u: AuthUser, q: { from?: string; to?: string; branchId?: string }): Promise<Scope> {
    const to = q.to ?? marketToday().toISOString().slice(0, 10);
    const from = q.from ?? addDays(new Date(`${to}T00:00:00.000Z`), -29).toISOString().slice(0, 10);
    if (!DATE.test(from) || !DATE.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) throw new DomainError("VALIDATION_FAILED", "from and to are dates (YYYY-MM-DD)", 400);
    const branchId = u.branchId || q.branchId ? await resolveBranchId(this.prisma, u, q.branchId) : undefined;
    return { orgId: u.orgId, branchId, from, to };
  }

  @Get("metrics") @Perm("finance.read") @ApiOperation({ summary: "Metrics with formula, basis, currency, period, source, freshness and actual/estimate" })
  async all(@CurrentUser() u: AuthUser, @Query("from") from?: string, @Query("to") to?: string, @Query("branchId") branchId?: string) { return this.metrics.all(await this.scope(u, { from, to, branchId })); }

  @Get("metrics/:id") @Perm("finance.read") @ApiOperation({ summary: "One metric with its source records" })
  async one(@CurrentUser() u: AuthUser, @Param("id") id: string, @Query("from") from?: string, @Query("to") to?: string, @Query("branchId") branchId?: string, @Query("page") page?: string) { return this.metrics.one(id, await this.scope(u, { from, to, branchId }), Number(page ?? 1)); }

  @Get("profitability") @Perm("finance.read")
  async profitability(@CurrentUser() u: AuthUser, @Query("by") by?: string, @Query("from") from?: string, @Query("to") to?: string, @Query("branchId") branchId?: string) {
    return this.metrics.profitability(await this.scope(u, { from, to, branchId }), by === "basket" || by === "branch" || by === "category" ? by : "sku");
  }

  @Get("losses") @Perm("finance.read")
  async losses(@CurrentUser() u: AuthUser, @Query("from") from?: string, @Query("to") to?: string, @Query("branchId") branchId?: string) {
    return this.metrics.losses(await this.scope(u, { from, to, branchId }));
  }

  @Get("supplier-prices") @Perm("finance.read")
  async supplierPrices(@CurrentUser() u: AuthUser, @Query("from") from?: string, @Query("to") to?: string, @Query("branchId") branchId?: string) {
    const to_ = to ?? marketToday().toISOString().slice(0, 10);
    return this.metrics.supplierPrices(await this.scope(u, { from: from ?? addDays(marketToday(), -180).toISOString().slice(0, 10), to: to_, branchId }));
  }

  @Get("forecast-evaluation") @Perm("forecast.read") @ApiOperation({ summary: "Stockout-adjusted forecast methods scored against naive and moving-average baselines" })
  async forecast(@CurrentUser() u: AuthUser, @Query("branchId") branchId?: string, @Query("days") days?: string, @Query("horizonDays") horizon?: string) {
    const n = (v: string | undefined, d: number, lo: number, hi: number) => { const x = Number(v ?? d); if (!Number.isInteger(x) || x < lo || x > hi) throw new DomainError("VALIDATION_FAILED", `Value must be between ${lo} and ${hi}`, 400); return x; };
    return this.forecasts.evaluation(u.orgId, await resolveBranchId(this.prisma, u, branchId), n(days, 90, 28, 365), n(horizon, 14, 1, 90));
  }
}
