import { Global, Module } from "@nestjs/common";
import { ProviderHostController } from "./provider-host.controller";
import { ProviderHostService } from "./provider-host.service";

@Global()
@Module({ controllers: [ProviderHostController], providers: [ProviderHostService], exports: [ProviderHostService] })
export class ProviderHostModule {}
