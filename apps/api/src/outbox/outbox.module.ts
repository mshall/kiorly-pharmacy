import { Global, Module } from "@nestjs/common";
import { OutboxService } from "./outbox.service";
import { OutboxDeliveryService } from "./outbox-delivery.service";
import { InboxService } from "./inbox.service";

@Global()
@Module({ providers: [OutboxService, OutboxDeliveryService, InboxService], exports: [OutboxService, OutboxDeliveryService, InboxService] })
export class OutboxModule {}
