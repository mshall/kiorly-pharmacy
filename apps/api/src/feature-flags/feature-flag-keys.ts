/** Flag catalogue for Kiorly Pharmacy (KX-08 §09). All ship ON; OFF => 403 FEATURE_DISABLED {key,scope}. */
export type FlagClass = "Module" | "AI" | "Integration" | "Launch-locked";

export interface FlagDefinition {
  key: string;
  cls: FlagClass;
  dependsOn: string[];
  /** ADR-024: effective only with gate evidence. None of this product's own flags are launch-locked (the Kiorly-side ones are). */
  launchLocked: boolean;
  offBehaviour: string;
  /** SP-5: new product flags ship enabled by default, with owner metadata. */
  defaultEnabled: boolean;
  owner: string;
}

export const FLAG_DEFINITIONS: readonly FlagDefinition[] = [
  { key: "pharmacy.module", cls: "Module", dependsOn: [], launchLocked: false, offBehaviour: "No new sign-ups; existing tenants read-only with export" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.kiorly_orders", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "Order inbox hidden; stock not exposed to Kiorly", defaultEnabled: true, owner: "pharmacy" },
  /** V5.1: draft-only reorder and supplier recommendations from the shared procurement engine. Launch-locked, OFF. It never submits an order: no supplier adapter is qualified. */
  { key: "pharmacy.rx_clarification", cls: "Launch-locked", dependsOn: [], launchLocked: true, offBehaviour: "The pharmacy cannot request a clarification; no clarification event is sent or accepted" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.procurement_draft", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "No procurement recommendations; min/max suggestions and manual purchase orders work as before" , defaultEnabled: true, owner: "pharmacy" },
  /** V6: branch transfer proposals from expiry/stockout risk (estimate only; never executes). ON by default. */
  { key: "pharmacy.redistribution_proposals", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "No cross-branch transfer proposals; manual transfers work as before" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.forecasting", cls: "AI", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "Min/max reorder only" , defaultEnabled: true, owner: "pharmacy" },
  /** Kiorly staff app: commercial entitlement (PRO and above). NOT a safety control: safety alerts reach every plan (ADR-025). */
  { key: "mobile_staff_app", cls: "Module", dependsOn: [], launchLocked: false, offBehaviour: "Kiorly shows the upgrade screen; the read-only safety-alert inbox stays available" , defaultEnabled: true, owner: "pharmacy" },
  /** GRW-P4-B1: new provider links, QR and counter cards. OFF: nothing new can be created; existing links keep resolving and counting and a revoke still reaches Kiorly. Ships ON. */
  { key: "growth.provider_links", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "No new links, QR codes or counter cards; existing links keep resolving and counting" , defaultEnabled: true, owner: "pharmacy" },
  /** E46: Kiorly order intake records retry state and dead-letters through the inbox. Launch-locked: OFF until enabled; OFF = the order route behaves exactly as before. */
  { key: "pharmacy.inbound_inbox", cls: "Integration", dependsOn: ["pharmacy.kiorly_orders"], launchLocked: true, offBehaviour: "Kiorly order intake works as before (idempotent by order id); no retry bookkeeping or dead-letter queue" , defaultEnabled: true, owner: "pharmacy" },
  /** E46 (G-P1-05): inbound eRx events (PrescriptionIssued, PrescriptionCancelled, PrescriptionSuperseded) record retry state and dead-letter through the shared inbox runner, with org-scoped audited replay. Launch-locked: OFF = the webhook behaves exactly as before (durable dedupe on eventId, no retry bookkeeping). */
  { key: "pharmacy.inbound_inbox_erx", cls: "Integration", dependsOn: ["pharmacy.module"], launchLocked: true, offBehaviour: "eRx webhook works as before (de-duplicated on eventId); transient failures answer 5xx with no retry bookkeeping or dead-letter queue" , defaultEnabled: true, owner: "pharmacy" },
  /** ADR-101: messages to customers and staff go through the Kiorly MessagingHub (shadow by default per organisation, primary when chosen). Launch-locked: OFF = the existing senders, unchanged. */
  { key: "pharmacy.comms_via_hub", cls: "Integration", dependsOn: ["pharmacy.module"], launchLocked: true, offBehaviour: "SMS, WhatsApp and e-mail go through the existing Pharmacy senders exactly as before; nothing is queued for the hub" , defaultEnabled: true, owner: "pharmacy" },
  /** G-P1-07 (ADR-102 adoption): Pharmacy emits PatientIdentityMerged when a pharmacist merges two customers and PatientIdentityConflictDetected when a new customer shares a phone with existing ones (opaque ids and closed codes only). Launch-locked: needs PDPL counsel and a Kiorly consumer for Pharmacy before it is turned on. */
  { key: "pharmacy.identity_events", cls: "Integration", dependsOn: ["pharmacy.module"], launchLocked: true, offBehaviour: "Merges and shared-phone records stay inside the Pharmacy (audit log only); no identity event leaves" , defaultEnabled: true, owner: "pharmacy" },
  /** Contracts 1.43.0: purchase orders go to the supplier as a signed, expiring, single-use link to a read-only order page (accept, decline, propose changes for approval). Launch-locked, catalogued. */
  { key: "pharmacy.supplier_order_link", cls: "Integration", dependsOn: ["pharmacy.module"], launchLocked: true, offBehaviour: "Purchase orders go to the supplier exactly as today; no link is issued and the public order page answers FEATURE_DISABLED" , defaultEnabled: true, owner: "pharmacy" },
  /** Contracts 1.51.0, Kiorly Pay WS5: till card and wallet payments, customer-credit pay links, refunds and SaaS renewals through the Kiorly Pay product API. Launch-locked, catalogued. */
  { key: "pharmacy.kiorly_pay", cls: "Integration", dependsOn: ["pharmacy.module"], launchLocked: true, offBehaviour: "No new card, wallet or link payment goes through Kiorly Pay (mock works as today; real refuses new gateway payments); cash and terminal recording stay local; payments already made stay serviceable" , defaultEnabled: true, owner: "pharmacy" },
  /** G01 S06 (W317): goods receipt applies bonus units, supplier rebate, landed cost, weighted-average lot cost and consignment ownership. Ships ON. OFF: costing inputs on a receipt are refused (FEATURE_DISABLED) and receipts book at the invoiced unit cost exactly as before; consigned lots already received keep settling when sold. Not a safety control: stock status, expiry and FEFO never depend on it. */
  { key: "pharmacy.receiving_costing", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "Receipts with bonus units, landed charges, weights or consignment are refused; receipts book at the invoiced unit cost as before; no weighted-average blending of a repeated lot", defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.insurer_claims", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "Cash/self-pay only" , defaultEnabled: true, owner: "pharmacy" },
  /** Vertical world-class programme (contracts 1.56.0, wave 2). Module flags ship ON; pharmacy.storefront is launch-locked OFF (NH-PH-004). */
  { key: "pharmacy.serial_scan", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "No serial scanning; receiving and dispensing work without serial records; recorded packs stay readable" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.delivery", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "No new delivery orders; open deliveries stay readable and can be closed" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.route_planning", cls: "Module", dependsOn: ["pharmacy.delivery"], launchLocked: false, offBehaviour: "Delivery runs keep the order they were assigned in; no suggested route" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.med_sync", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "No refill alignment or adherence list; refills work as before" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.refill_requests", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "Refill requests from replies or the patient app are not accepted; staff refill as before" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.clinical_services", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "No new service records (medication review, blood pressure, glucose, counselling); existing records stay readable" , defaultEnabled: true, owner: "pharmacy" },
  /** Contracts 1.64.0: the only switch for emitting the vertical events (SerialDispensed, InsuranceClaimStateChanged, FormSubmitted); gate VE-WC. */
  { key: "pharmacy.vertical_events", cls: "Launch-locked", dependsOn: [], launchLocked: true, offBehaviour: "Serials, claims and forms are recorded as today; no vertical event is sent to Kiorly" , defaultEnabled: true, owner: "pharmacy" },
  /** Contracts 1.76.0 (OB-26): the only switch for ProviderCredentialStatusChanged from the pharmacist credential register; gate: the Kiorly consumer proven end to end. */
  { key: "pharmacy.credential_events", cls: "Launch-locked", dependsOn: [], launchLocked: true, offBehaviour: "Pharmacist licences and certificates are recorded and checked as today; no ProviderCredentialStatusChanged is sent to Kiorly" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.storefront", cls: "Launch-locked", dependsOn: ["pharmacy.module"], launchLocked: true, offBehaviour: "No public storefront or click-and-collect orders (human gate NH-PH-004)" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.digital_forms", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "No new forms or submissions; submitted forms stay readable" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.followup_reminders", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "Follow-up due lists and campaign sends stop; refill reminders work as before" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.feedback", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "No survey invitations or new complaints; existing complaints stay readable and can be closed" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.analytics", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "Branch comparison, scheduled report e-mails and spreadsheet export stop; the 32 reports stay" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.credential_alerts", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "No expiry alerts; the licence check on pharmacist sign-off is a safety control and is not affected" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.data_requests", cls: "Module", dependsOn: ["pharmacy.module"], launchLocked: false, offBehaviour: "No new data-subject requests or exports; retention and legal holds still apply" , defaultEnabled: true, owner: "pharmacy" },
  /** ADR-110 Final Closure: evaluate-only marketplace acquisition scaffold; launch-locked OFF; never sends. TODO(contracts): add to shared catalogue. */
  /** KIORLY_I18N_FR_ES (W2-PH): French and Spanish for the staff app and receipts. MACHINE_DRAFT catalogues; fiscal and clinical wording stays English/Arabic until native review (T3). Launch-locked OFF. */
  { key: "pharmacy.i18n_fr", cls: "Launch-locked", dependsOn: ["pharmacy.module"], launchLocked: true, offBehaviour: "French is not offered; receipts and pages stay Arabic or English" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.i18n_es", cls: "Launch-locked", dependsOn: ["pharmacy.module"], launchLocked: true, offBehaviour: "Spanish is not offered; receipts and pages stay Arabic or English" , defaultEnabled: true, owner: "pharmacy" },
  /** PASSPORT_SCALE_01 ps-09: branded public page /p/:slug. Launch-locked, OFF until the control plane marks the gate satisfied (never by migration). TODO(contracts): add to shared catalogue. */
  { key: "pharmacy.passport_portal", cls: "Launch-locked", dependsOn: ["pharmacy.module"], launchLocked: true, offBehaviour: "The staff routes answer 403 FEATURE_DISABLED and every public page answers the same 404 as an unknown slug; the storefront and the rest of the pharmacy work as today" , defaultEnabled: true, owner: "pharmacy" },
  /** KUXF-05 / W396 (W424): kill switch of the offline queue (new offline sales). Ships ON; an absent value is ON and only an explicit OFF disables. OFF never discards anything already stored. Owned here until the shared contracts catalogue carries the same key. */
  { key: "kuxf.offline", cls: "Module", dependsOn: [], launchLocked: false, offBehaviour: "No new offline sale is queued (the till says so); sales already stored on a device still replay and are never discarded" , defaultEnabled: true, owner: "pharmacy" },
  /** W436 (follow-up of W404): the other two kill switches the staff app reads from the bootstrap `flags` map. Module, default ON, no lock, no gate. Owned here until the shared contracts catalogue carries them. */
  { key: "kuxf.deep_links", cls: "Module", dependsOn: [], launchLocked: false, offBehaviour: "Apps that adopted the shared deep-link resolver open Home for incoming open links (the sign-in redirect keeps its own handling); in-app navigation and notification taps are unchanged" , defaultEnabled: true, owner: "pharmacy" },
  { key: "kuxf.barcode", cls: "Module", dependsOn: [], launchLocked: false, offBehaviour: "Camera and hardware scanning is unavailable and the scan control falls back to typing the code; QR images, GS1 parsing and code routing keep working; no data is hidden or removed" , defaultEnabled: true, owner: "pharmacy" },
  { key: "kuxf.wallet", cls: "Module", dependsOn: [], launchLocked: false, offBehaviour: "Add-to-wallet entry is hidden and the app shows the in-app code; passes already in the wallet and stored data are never discarded" , defaultEnabled: true, owner: "pharmacy" },
  { key: "kuxf.nfc", cls: "Module", dependsOn: [], launchLocked: false, offBehaviour: "NFC read entry is hidden and manual entry remains available; stored handles and data are never discarded" , defaultEnabled: true, owner: "pharmacy" },
  { key: "pharmacy.marketplace_acquisition", cls: "Launch-locked", dependsOn: ["pharmacy.module"], launchLocked: true, offBehaviour: "No Kiorly marketplace invitation eligibility evaluate after local customer create; registration never blocked" , defaultEnabled: true, owner: "pharmacy" },
];

/** KUXF kill switches the staff app reads from `GET /mobile/bootstrap` `flags` (absent or true = ON, only an explicit false switches a capability off). */
export const KUXF_KILL_SWITCH_KEYS = ["kuxf.deep_links", "kuxf.barcode", "kuxf.offline", "kuxf.wallet", "kuxf.nfc"] as const;

export const FLAG_KEYS = FLAG_DEFINITIONS.map((f) => f.key);
export type FlagKey = string;
export const isKnownFlagKey = (key: string): boolean => FLAG_KEYS.includes(key);
