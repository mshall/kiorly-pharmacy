import { Global, Module } from "@nestjs/common";
import { PatientIdentityService } from "./patient-identity";

/** Global so every intake path (paper Rx, Kiorly orders, counter) shares the one reuse rule. */
@Global()
@Module({ providers: [PatientIdentityService], exports: [PatientIdentityService] })
export class PatientIdentityModule {}
