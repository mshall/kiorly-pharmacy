import { Inject, Injectable } from "@nestjs/common";
import { FeatureFlagsService } from "./feature-flags.service";

/**
 * Whether the prescription clarification round trip is open for an organisation. Kept outside the dispensing module because dispensing is a safety path
 * that must never reference flags (ADR-025): the workstation only asks this gate, and the clarification is advisory, never a block on dispensing.
 */
@Injectable()
export class RxClarificationGate {
  constructor(@Inject(FeatureFlagsService) private readonly flags: FeatureFlagsService) {}
  open(orgId: string, market: string | undefined): boolean {
    return this.flags.isEnabled("pharmacy.rx_clarification", { orgId, market });
  }
}
