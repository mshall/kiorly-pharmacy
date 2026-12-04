import { Module } from "@nestjs/common";
import { PosModule } from "../pos/pos.module";
import { DeliveryController } from "./delivery.controller";
import { DeliveryService } from "./delivery.service";

@Module({ imports: [PosModule], controllers: [DeliveryController], providers: [DeliveryService] })
export class DeliveryModule {}
