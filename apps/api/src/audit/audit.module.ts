import { Global, Module } from "@nestjs/common";
import { AuditService } from "./audit.service";
import { AuditController } from "./audit.controller";
import { AuditVerifyService } from "./audit-verify.service";

@Global()
@Module({ providers: [AuditService, AuditVerifyService], controllers: [AuditController], exports: [AuditService] })
export class AuditModule {}
