import { Controller, Get } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Perm } from "../../auth/decorators";
import { apiStats } from "./api-stats";
import { evaluate } from "./slo";

/** E50 (pattern of kiorly-lab ADR-085): process-local availability SLO with multi-window burn-rate alerting. Aggregate counts only, no tenant or patient data. */
@ApiTags("observability")
@ApiBearerAuth()
@Controller("ops")
export class ObservabilityController {
  @Get("slo") @Perm("audit.read")
  slo() {
    const w = (min: number) => { const r = apiStats.summary(() => true, min); return { good: r.requests - r.serverErrors, total: r.requests }; };
    const slo = { name: "pharmacy-api-availability", target: 0.999 };
    return { slo, scope: "this process only, last hour; fleet availability needs the load balancer or a synthetic monitor", startedAt: new Date(apiStats.startedAt).toISOString(), alert: evaluate(slo, { m5: w(5), m30: w(30), h1: w(60) }), samples: { m5: w(5).total, m30: w(30).total, h1: w(60).total } };
  }
}
