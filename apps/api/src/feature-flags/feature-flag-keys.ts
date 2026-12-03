/** Flag catalogue for Kiorly Pharmacy (KX-08 §09). All ship ON; OFF => 403 FEATURE_DISABLED {key,scope}. */
export type FlagClass = "Module" | "AI" | "Integration" | "Launch-locked";

export interface FlagDefinition {
  key: string;
  cls: FlagClass;
  dependsOn: string[];
  /** ADR-024: effective only with gate evidence. None of this product's own flags are launch-locked (the Kiorex-side ones are). */
  launchLocked: boolean;
  offBehaviour: string;
}

export const FLAG_DEFINITIONS: readonly FlagDefinition[] = [
  { key: "pharmacy.module", cls: "Module", dependsOn: [], launchLocked: false, offBehaviour: "No new sign-ups; existing tenants read-only with export" },
  { key: "pharmacy.kiorex_orders", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "Order inbox hidden; stock not exposed to Kiorex" },
  { key: "pharmacy.forecasting", cls: "AI", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "Min/max reorder only" },
  /** Kiorly staff app: commercial entitlement (PRO and above). NOT a safety control: safety alerts reach every plan (ADR-025). */
  { key: "mobile_staff_app", cls: "Module", dependsOn: [], launchLocked: false, offBehaviour: "Kiorly shows the upgrade screen; the read-only safety-alert inbox stays available" },
  /** GRW-P4-B1: new provider links, QR and counter cards. OFF: nothing new can be created; existing links keep resolving and counting and a revoke still reaches Kiorex. Ships ON. */
  { key: "growth.provider_links", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "No new links, QR codes or counter cards; existing links keep resolving and counting" },
  /** E46: Kiorex order intake records retry state and dead-letters through the inbox. Launch-locked: OFF until enabled; OFF = the order route behaves exactly as before. */
  { key: "pharmacy.inbound_inbox", cls: "Integration", dependsOn: ["pharmacy.kiorex_orders"], launchLocked: true, offBehaviour: "Kiorex order intake works as before (idempotent by order id); no retry bookkeeping or dead-letter queue" },
  /** E46 (G-P1-05): inbound eRx events (PrescriptionIssued, PrescriptionCancelled, PrescriptionSuperseded) record retry state and dead-letter through the shared inbox runner, with org-scoped audited replay. Launch-locked: OFF = the webhook behaves exactly as before (durable dedupe on eventId, no retry bookkeeping). */
  { key: "pharmacy.inbound_inbox_erx", cls: "Integration", dependsOn: ["pharmacy.module"], launchLocked: true, offBehaviour: "eRx webhook works as before (de-duplicated on eventId); transient failures answer 5xx with no retry bookkeeping or dead-letter queue" },
  /** ADR-101: messages to customers and staff go through the Kiorex MessagingHub (shadow by default per organisation, primary when chosen). Launch-locked: OFF = the existing senders, unchanged. */
  { key: "pharmacy.comms_via_hub", cls: "Integration", dependsOn: ["pharmacy.module"], launchLocked: true, offBehaviour: "SMS, WhatsApp and e-mail go through the existing Pharmacy senders exactly as before; nothing is queued for the hub" },
  /** G-P1-07 (ADR-102 adoption): Pharmacy emits PatientIdentityMerged when a pharmacist merges two customers and PatientIdentityConflictDetected when a new customer shares a phone with existing ones (opaque ids and closed codes only). Launch-locked: needs PDPL counsel and a Kiorex consumer for Pharmacy before it is turned on. */
  { key: "pharmacy.identity_events", cls: "Integration", dependsOn: ["pharmacy.module"], launchLocked: true, offBehaviour: "Merges and shared-phone records stay inside the Pharmacy (audit log only); no identity event leaves" },
  /** Contracts 1.43.0: purchase orders go to the supplier as a signed, expiring, single-use link to a read-only order page (accept, decline, propose changes for approval). Launch-locked, catalogued. */
  { key: "pharmacy.supplier_order_link", cls: "Integration", dependsOn: ["pharmacy.module"], launchLocked: true, offBehaviour: "Purchase orders go to the supplier exactly as today; no link is issued and the public order page answers FEATURE_DISABLED" },
  /** Contracts 1.51.0, Kiorly Pay WS5: till card and wallet payments, customer-credit pay links, refunds and SaaS renewals through the Kiorly Pay product API. Launch-locked, catalogued. */
  { key: "pharmacy.kiorly_pay", cls: "Integration", dependsOn: ["pharmacy.module"], launchLocked: true, offBehaviour: "No new card, wallet or link payment goes through Kiorly Pay (mock works as today; real refuses new gateway payments); cash and terminal recording stay local; payments already made stay serviceable" },
  { key: "pharmacy.insurer_claims", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "Cash/self-pay only" },
];

export const FLAG_KEYS = FLAG_DEFINITIONS.map((f) => f.key);
export type FlagKey = string;
export const isKnownFlagKey = (key: string): boolean => FLAG_KEYS.includes(key);
