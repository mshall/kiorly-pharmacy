import { Inject, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { InventoryModule } from "../modules/inventory/inventory.module";
import { InventoryService } from "../modules/inventory/inventory.service";
import { MarketplaceModule } from "../modules/marketplace/marketplace.module";
import { MarketplaceService } from "../modules/marketplace/marketplace.service";
import { FeatureFlagsService } from "../feature-flags/feature-flags.service";
import { AdminModule } from "../modules/admin/admin.module";
import { AlertsService } from "../modules/admin/alerts.service";
import { PrismaService } from "../prisma/prisma.service";
import { SubscriptionModule } from "../subscription/subscription.module";
import { SubscriptionService } from "../subscription/subscription.service";
import { CatalogueModule } from "../modules/catalogue/catalogue.module";
import { ReferenceSyncService } from "../modules/catalogue/reference/reference-sync";
import { CommsHubService } from "../providers/comms/comms-hub.service";

/** Background sweeps: expiry status + 90/60/30 alerts, Kiorex order SLA expiry. Disabled in tests (JOBS_ENABLED=false). */
@Injectable()
export class JobsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(JobsService.name);
  private timers: NodeJS.Timeout[] = [];
  constructor(@Inject(InventoryService) private readonly inv: InventoryService, @Inject(MarketplaceService) private readonly mkt: MarketplaceService, @Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService, @Inject(AlertsService) private readonly alerts: AlertsService, @Inject(PrismaService) private readonly prisma: PrismaService, @Inject(SubscriptionService) private readonly subs: SubscriptionService, @Inject(ReferenceSyncService) private readonly reference: ReferenceSyncService, @Inject(CommsHubService) private readonly comms: CommsHubService) {}

  onModuleInit() {
    if (process.env.JOBS_ENABLED === "false" || process.env.NODE_ENV === "test") return;
    const every = (ms: number, fn: () => Promise<unknown>) => { const t = setInterval(() => void fn().catch((e) => this.log.warn(String(e))), ms); t.unref(); this.timers.push(t); };
    every(60 * 60_000, async () => { await this.inv.expirySweep(); await this.inv.runExpiryAlerts(); });
    every(60_000, async () => { if (this.flags.isEnabled("pharmacy.kiorex_orders")) await this.mkt.expireOverdue(); });
    every(15 * 60_000, async () => { for (const t of await this.prisma.tenant.findMany({ select: { id: true } })) await this.alerts.scan(t.id); });
    every(6 * 60 * 60_000, async () => { await this.subs.runDaily(); }); // SUB-01: idempotent, safe to run many times a day
    every(Number(process.env.REFERENCE_SYNC_INTERVAL_MS) || 15 * 60_000, async () => { await this.reference.syncOnce("schedule"); }); // national reference list: signed pull, previous version stays on any failure
    every(60 * 60_000, async () => { await this.comms.purgeContacts(); }); // ADR-101: contact points and variables removed 7 days after a hub request is final
    const first = setTimeout(() => void this.reference.syncOnce("schedule").catch(() => undefined), 20_000); first.unref(); this.timers.push(first as unknown as NodeJS.Timeout);
    void this.inv.expirySweep().catch(() => undefined);
  }
  onModuleDestroy() { for (const t of this.timers) clearInterval(t); }
}

@Module({ imports: [InventoryModule, MarketplaceModule, AdminModule, SubscriptionModule, CatalogueModule], providers: [JobsService] })
export class JobsModule {}
