import { Module } from "@nestjs/common";
import { KiorlyOrdersController, MarketplaceMachineController } from "./marketplace.controller";
import { MarketplaceService } from "./marketplace.service";
import { MarketplaceHmacGuard } from "./marketplace-hmac.guard";
import { KiorlyConnectController } from "./kiorly-connect.controller";
import { MarketplaceConnectService } from "./kiorly-connect.service";
import { KiorlyFrontDoorController } from "./kiorly-front-door.controller";
import { MarketplaceFrontDoorService } from "./kiorly-front-door.service";
import { CatalogueModule } from "../catalogue/catalogue.module";
import { DispensingModule } from "../dispensing/dispensing.module";
import { InventoryModule } from "../inventory/inventory.module";
import { GrowthModule } from "../growth/growth.module";

@Module({ imports: [DispensingModule, InventoryModule, CatalogueModule, GrowthModule], controllers: [KiorlyOrdersController, MarketplaceMachineController, KiorlyConnectController, KiorlyFrontDoorController], providers: [MarketplaceService, MarketplaceHmacGuard, MarketplaceConnectService, MarketplaceFrontDoorService], exports: [MarketplaceService] })
export class MarketplaceModule {}
