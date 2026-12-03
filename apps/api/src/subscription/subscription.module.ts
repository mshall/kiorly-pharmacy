import { Module } from "@nestjs/common";
import { FeatureFlagsService } from "../feature-flags/feature-flags.service";
import { PrismaService } from "../prisma/prisma.service";
import { KIORLY_PAY_FLAG } from "../providers/kiorly-pay";
import { BILLING_CHARGE, EnvSelectedBillingCharge } from "./billing.port";
import { SubscriptionController } from "./subscription.controller";
import { SubscriptionService } from "./subscription.service";

@Module({
  controllers: [SubscriptionController],
  providers: [
    { // Kiorly Pay WS5: BILLING_MODE=real charges renewals through Kiorly Pay only while pharmacy.kiorly_pay is on for the organisation
      provide: BILLING_CHARGE, inject: [FeatureFlagsService, PrismaService],
      useFactory: (flags: FeatureFlagsService, prisma: PrismaService) => new EnvSelectedBillingCharge(
        async (orgId) => { const t = await prisma.tenant.findUnique({ where: { id: orgId }, select: { marketCode: true } }); return !!t && flags.evaluate(KIORLY_PAY_FLAG, { orgId, market: t.marketCode }).enabled; },
      ),
    },
    SubscriptionService,
  ],
  exports: [SubscriptionService],
})
export class SubscriptionModule {}
