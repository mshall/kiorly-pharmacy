import { Module } from "@nestjs/common";
import { DataRequestsController, RetentionController } from "./privacy.controller";
import { PrivacyService } from "./privacy.service";

@Module({ controllers: [DataRequestsController, RetentionController], providers: [PrivacyService] })
export class PrivacyModule {}
