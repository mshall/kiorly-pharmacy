import { Module } from "@nestjs/common";
import { CatalogueModule } from "../catalogue/catalogue.module";
import { PublicStorefrontController, StorefrontController } from "./storefront.controller";
import { StorefrontService } from "./storefront.service";

@Module({ imports: [CatalogueModule], controllers: [StorefrontController, PublicStorefrontController], providers: [StorefrontService] })
export class StorefrontModule {}
