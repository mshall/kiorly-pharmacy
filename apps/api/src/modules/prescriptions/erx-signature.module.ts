import { Module } from "@nestjs/common";
import { ErxSignatureService } from "./erx-signature.service";

/** One instance (and one key set cache) for the whole pharmacy: intake verifies with it, sign-off and completion gate with it. */
@Module({ providers: [ErxSignatureService], exports: [ErxSignatureService] })
export class ErxSignatureModule {}
