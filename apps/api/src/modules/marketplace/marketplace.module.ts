import { Module } from "@nestjs/common";
import { MarketplaceOrdersController, MarketplaceMachineController } from "./marketplace.controller";
import { MarketplaceService } from "./marketplace.service";
import { MarketplaceHmacGuard } from "./marketplace-hmac.guard";
import { MarketplaceConnectController } from "./kiorex-connect.controller";
import { MarketplaceConnectService } from "./kiorex-connect.service";
import { MarketplaceFrontDoorController } from "./kiorex-front-door.controller";
import { MarketplaceFrontDoorService } from "./kiorex-front-door.service";
import { CatalogueModule } from "../catalogue/catalogue.module";
import { DispensingModule } from "../dispensing/dispensing.module";
import { InventoryModule } from "../inventory/inventory.module";
import { GrowthModule } from "../growth/growth.module";

@Module({ imports: [DispensingModule, InventoryModule, CatalogueModule, GrowthModule], controllers: [MarketplaceOrdersController, MarketplaceMachineController, MarketplaceConnectController, MarketplaceFrontDoorController], providers: [MarketplaceService, MarketplaceHmacGuard, MarketplaceConnectService, MarketplaceFrontDoorService], exports: [MarketplaceService] })
export class MarketplaceModule {}
