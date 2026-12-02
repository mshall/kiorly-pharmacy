import { Global, Module } from "@nestjs/common";
import { ProviderHostController } from "./provider-host.controller";
import { ProviderHostService } from "./provider-host.service";
import { UploadScanService } from "./upload-scan.service";
import { PayerClaimsService } from "./payer-claims.service";

@Global()
@Module({ controllers: [ProviderHostController], providers: [ProviderHostService, UploadScanService, PayerClaimsService], exports: [ProviderHostService, UploadScanService, PayerClaimsService] })
export class ProviderHostModule {}
