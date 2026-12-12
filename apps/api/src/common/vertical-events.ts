import type { FeatureFlagsService } from "../feature-flags/feature-flags.service";

/**
 * Cross-product vertical events (contracts 1.56.0, v2-draft): SerialDispensed, InsuranceClaimStateChanged, FormSubmitted. Enqueued only while the
 * launch-locked flag pharmacy.vertical_events (contracts 1.64.0, gate VE-WC: wc-e2e proves the Kiorly consumers end to end, plus founder approval) is ON
 * for the organisation; OFF (the default) records the facts as today and emits nothing. The state change itself never depends on it.
 */
export const VERTICAL_EVENTS_FLAG = "pharmacy.vertical_events";
export const emitVerticalEvents = (flags: FeatureFlagsService, ctx: { orgId: string; market?: string }) => flags.isEnabled(VERTICAL_EVENTS_FLAG, ctx);
