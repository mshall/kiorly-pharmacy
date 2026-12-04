import { Inject, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { AnalyticsModule } from "../modules/analytics/analytics.module";
import { AnalyticsService } from "../modules/analytics/analytics.service";

/** Background runs of the vertical world-class features (scheduled reports). Off in tests (JOBS_ENABLED=false), like the other sweeps. */
@Injectable()
export class WcJobsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("WcJobs");
  private timers: NodeJS.Timeout[] = [];
  constructor(@Inject(AnalyticsService) private readonly analytics: AnalyticsService) {}
  onModuleInit() {
    if (process.env.JOBS_ENABLED === "false" || process.env.NODE_ENV === "test") return;
    const every = (ms: number, fn: () => Promise<unknown>) => { const t = setInterval(() => void fn().catch((e) => this.log.warn(String(e))), ms); t.unref(); this.timers.push(t); };
    every(60 * 60_000, () => this.analytics.runDue());
  }
  onModuleDestroy() { for (const t of this.timers) clearInterval(t); }
}

@Module({ imports: [AnalyticsModule], providers: [WcJobsService] })
export class WcJobsModule {}
