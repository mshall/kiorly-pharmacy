import { Global, Module } from "@nestjs/common";
import { OutboxService } from "./outbox.service";
import { OutboxDeliveryService } from "./outbox-delivery.service";
import { InboxService } from "./inbox.service";
import { InboxController } from "./inbox.controller";
import { OutboxOpsController } from "./outbox-ops.controller";

@Global()
@Module({ controllers: [InboxController, OutboxOpsController], providers: [OutboxService, OutboxDeliveryService, InboxService], exports: [OutboxService, OutboxDeliveryService, InboxService] })
export class OutboxModule {}
