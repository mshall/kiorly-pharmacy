import { Module } from "@nestjs/common";
import { PosModule } from "../modules/pos/pos.module";
import { SubscriptionModule } from "../subscription/subscription.module";
import { DevProvidersController } from "./dev-providers.controller";
import { KiorlyPayEventsController } from "./kiorly-pay-events.controller";
import { KiorlyPayEventsService } from "./kiorly-pay-events.service";
import { ProviderEventsService } from "./provider-events.service";
import { ProviderWebhooksController } from "./provider-webhooks.controller";

/** Provider callbacks (signed webhooks), Kiorly Pay product callbacks (WS5) + dev-only simulator. Messaging/PSP ports live in src/platform/adapters (PlatformModule). */
@Module({ imports: [PosModule, SubscriptionModule], controllers: [ProviderWebhooksController, KiorlyPayEventsController, DevProvidersController], providers: [ProviderEventsService, KiorlyPayEventsService], exports: [ProviderEventsService] })
export class ProvidersModule {}
