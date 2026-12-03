import { Module } from "@nestjs/common";
import { SuppliersController } from "./suppliers.controller";
import { SuppliersService } from "./suppliers.service";
import { PoApprovalService } from "../purchasing/po-approval.service";
import { PoMatchService } from "../purchasing/po-match.service";
import { RecallService } from "./recall/recall.service";
import { SupplierLinkService } from "./supplier-link.service";
import { SupplierLinkController, SupplierLinkPublicController } from "./supplier-link.controller";
import { InventoryModule } from "../inventory/inventory.module";
import { ForecastingModule } from "../forecasting/forecasting.module";

@Module({ imports: [InventoryModule, ForecastingModule], controllers: [SuppliersController, SupplierLinkController, SupplierLinkPublicController], providers: [SuppliersService, RecallService, PoApprovalService, PoMatchService, SupplierLinkService], exports: [SupplierLinkService, SuppliersService, RecallService, PoApprovalService, PoMatchService] })
export class SuppliersModule {}
