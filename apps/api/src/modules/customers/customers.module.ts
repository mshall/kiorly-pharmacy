import { Module } from "@nestjs/common";
import { CustomersController } from "./customers.controller";
import { CustomerRegistryService } from "./customer-registry.service";
import { MarketplaceAcquisitionEvaluateService } from "./marketplace-acquisition-evaluate.service";
import { PassportScanController } from "./passport-scan.controller";
import { PASSPORT_CLIENT, PassportScanService, passportClientFactory } from "./passport-scan.service";

@Module({
  controllers: [CustomersController, PassportScanController],
  providers: [
    CustomerRegistryService,
    PassportScanService,
    MarketplaceAcquisitionEvaluateService,
    { provide: PASSPORT_CLIENT, useFactory: passportClientFactory },
  ],
  exports: [CustomerRegistryService, PassportScanService, MarketplaceAcquisitionEvaluateService],
})
export class CustomersModule {}
