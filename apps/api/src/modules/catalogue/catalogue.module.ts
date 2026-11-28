import { Module } from "@nestjs/common";
import { CatalogueController } from "./catalogue.controller";
import { CatalogueService } from "./catalogue.service";
import { PriceService } from "./price.service";
import { ReferenceController } from "./reference/reference.controller";
import { ReferenceService } from "./reference/reference.service";
import { ReferenceSyncService } from "./reference/reference-sync";

@Module({ controllers: [CatalogueController, ReferenceController], providers: [CatalogueService, PriceService, ReferenceService, ReferenceSyncService], exports: [CatalogueService, PriceService, ReferenceSyncService] })
export class CatalogueModule {}
