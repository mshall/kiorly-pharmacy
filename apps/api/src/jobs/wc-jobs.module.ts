import { Inject, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { AnalyticsModule } from "../modules/analytics/analytics.module";
import { AnalyticsService } from "../modules/analytics/analytics.service";
import { CredentialsModule } from "../modules/credentials/credentials.module";
import { CredentialsService } from "../modules/credentials/credentials.service";
import { FeatureFlagsService } from "../feature-flags/feature-flags.service";
import { PrismaService } from "../prisma/prisma.service";
import { CareModule } from "../modules/care/care.module";
import { CareService } from "../modules/care/care.service";
import { FeedbackModule } from "../modules/feedback/feedback.module";
import { FeedbackService } from "../modules/feedback/feedback.service";

/** Background runs of the vertical world-class features (scheduled reports, credential expiry alerts). Off in tests (JOBS_ENABLED=false), like the other sweeps. */
@Injectable()
export class WcJobsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("WcJobs");
  private timers: NodeJS.Timeout[] = [];
  constructor(@Inject(AnalyticsService) private readonly analytics: AnalyticsService, @Inject(CredentialsService) private readonly credentials: CredentialsService, @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService, @Inject(PrismaService) private readonly prisma: PrismaService, @Inject(CareService) private readonly care: CareService, @Inject(FeedbackService) private readonly feedback: FeedbackService) {}
  onModuleInit() {
    if (process.env.JOBS_ENABLED === "false" || process.env.NODE_ENV === "test") return;
    const every = (ms: number, fn: () => Promise<unknown>) => { const t = setInterval(() => void fn().catch((e) => this.log.warn(String(e))), ms); t.unref(); this.timers.push(t); };
    every(60 * 60_000, () => this.analytics.runDue());
    every(6 * 60 * 60_000, async () => { for (const t of await this.prisma.tenant.findMany({ select: { id: true, marketCode: true } })) if (this.flags.isEnabled("pharmacy.credential_alerts", { orgId: t.id, market: t.marketCode })) await this.credentials.scanExpiry(t.id); });
  }
  onModuleDestroy() { for (const t of this.timers) clearInterval(t); }
}

@Module({ imports: [AnalyticsModule, CredentialsModule, CareModule, FeedbackModule], providers: [WcJobsService] })
export class WcJobsModule {}
