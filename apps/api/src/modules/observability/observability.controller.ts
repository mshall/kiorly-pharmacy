import { Controller, Get } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { requestStats } from "@kiorex/engines";
import { Perm } from "../../auth/decorators";
import { apiStats } from "./api-stats";

/** E50 (ADR-085): process-local availability SLO with multi-window burn-rate alerting, from @kiorex/engines requestStats. Aggregate counts only, no tenant or patient data. */
@ApiTags("observability")
@ApiBearerAuth()
@Controller("ops")
export class ObservabilityController {
  @Get("slo") @Perm("audit.read")
  slo() { return requestStats.availabilityReport(apiStats, { name: "pharmacy-api-availability", target: 0.999 }); }
}
