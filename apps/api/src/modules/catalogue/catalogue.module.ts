import { Module } from "@nestjs/common";
import { CatalogueController } from "./catalogue.controller";
import { CatalogueService } from "./catalogue.service";
import { PriceService } from "./price.service";
import { PriceApprovalService } from "./price-approval.service";
import { PriceApprovalController } from "./price-approval.controller";
import { ReferenceController } from "./reference/reference.controller";
import { ReferenceService } from "./reference/reference.service";
import { ReferenceSyncService } from "./reference/reference-sync";
import { CatalogueImportController, CatalogueResetController } from "./maintenance/catalogue-maintenance.controller";
import { CatalogueImportService } from "./maintenance/catalogue-import.service";
import { CatalogueResetService } from "./maintenance/catalogue-reset.service";

@Module({ controllers: [CatalogueController, PriceApprovalController, ReferenceController, CatalogueResetController, CatalogueImportController], providers: [CatalogueService, PriceService, PriceApprovalService, ReferenceService, ReferenceSyncService, CatalogueResetService, CatalogueImportService], exports: [CatalogueService, PriceService, ReferenceSyncService] })
export class CatalogueModule {}
