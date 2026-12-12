import { Module } from "@nestjs/common";
import { DispensingController } from "./dispensing.controller";
import { DispensingService } from "./dispensing.service";
import { ErxSignatureModule } from "../prescriptions/erx-signature.module";
import { ErxWorkstationController } from "./erx-workstation.controller";
import { ErxWorkstationService } from "./erx-workstation.service";
import { EntitlementGate } from "./entitlement/entitlement.gate";
import { MarketplaceRxRecheck } from "./kiorex-rx-recheck.service";
import { InventoryModule } from "../inventory/inventory.module";
import { CatalogueModule } from "../catalogue/catalogue.module";
import { PosModule } from "../pos/pos.module";
import { ClinicalModule } from "../clinical/clinical.module";
import { CredentialsModule } from "../credentials/credentials.module";

/** SAFETY PATH (ADR-025): pharmacist sign-off, Rx safety checks, controlled-substance log. No feature-flag references allowed here. */
@Module({ imports: [ErxSignatureModule, InventoryModule, CatalogueModule, PosModule, ClinicalModule, CredentialsModule], controllers: [DispensingController, ErxWorkstationController], providers: [DispensingService, MarketplaceRxRecheck, EntitlementGate, ErxWorkstationService], exports: [DispensingService, MarketplaceRxRecheck, EntitlementGate, ErxWorkstationService] })
export class DispensingModule {}
