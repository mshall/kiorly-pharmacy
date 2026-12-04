import { Module } from "@nestjs/common";
import { FollowupsController, MedSyncController, RefillRequestsController, RefillRequestsIngressController, ServiceRecordsController } from "./care.controller";
import { ServiceRecordsService } from "./services.service";
import { CareService } from "./care.service";
import { RefillRequestsService } from "./refill-requests.service";

@Module({ controllers: [MedSyncController, FollowupsController, RefillRequestsController, RefillRequestsIngressController, ServiceRecordsController], providers: [CareService, RefillRequestsService, ServiceRecordsService], exports: [CareService] })
export class CareModule {}
