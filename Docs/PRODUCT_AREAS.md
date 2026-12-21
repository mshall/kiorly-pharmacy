# Product areas

Catalogue import, eRx, Kiorly connection, patient identity, reference list and subscription.

> Consolidated 1 Dec 2026 from 6 documents; the earlier files stay in git history. Status labels are unchanged.

## Contents

1. Catalogue reset and import (one pharmacy's own catalogue)
2. eRx P0 in Kiorly Pharmacy (P0-3, P0-5, P0-6), 29 Nov 2026
3. Connect to Kiorly (Kiorly Pharmacy), ADR-040
4. Patient identity (Kiorly Pharmacy)
5. National medicine list in Kiorly Pharmacy (ADR-063)
6. Recurring subscription, auto-renew and Lite (SUB-01, Pharmacy)

---

## Catalogue reset and import (one pharmacy's own catalogue)

_Former file: `Docs/PRODUCT_AREAS.md`_

Scope: rows with `Drug.orgId = <this pharmacy>` only. Other pharmacies, the shared seed rows (`orgId` null), the national list mirror (ADR-063) and platform data are never read or written by these routes (every query carries the caller's `orgId`; tests prove pharmacy B, the seed and `ReferenceDrug` do not move).

### Reset (soft delete with undo)
- **Architecture:** archive, not delete. `Drug.active=false`, `archivedAt`, `archiveBatchId`; `sourceKey` moves to `archivedSourceKey` (frees the key for a re-import); partial unique indexes on `edaRegNo` and `referenceItemId` now ignore archived rows. Stock lots, the append-only stock ledger, sales, dispensings, purchase orders and price history keep pointing at the archived rows, so nothing breaks and reports stay right. A `CatalogueResetBatch` row records who, when, counts and the undo deadline.
- **Undo:** `POST /catalogue/reset/:batchId/undo` within `CATALOGUE_RESET_RETENTION_DAYS` (default 30). Items whose key was taken by a newer item stay archived and are reported. After expiry the rows stay archived (no hard purge: history references them; a retention policy is a NEEDS_HUMAN decision).
- **Protected items:** an item is never archived while it has stock on hand or reserved, an open Kiorly order, an open purchase order (DRAFT, SENT, PARTIALLY_RECEIVED) or a prescription in progress. They stay in the catalogue; the dialog counts them by reason. If nothing is eligible: 409 `NOTHING_TO_RESET`.
- **Safety:** permission `catalogue.reset` (owner only; locked, never granted per tenant, not in BRANCH_MANAGER); typed confirmation (pharmacy name or `RESET` / `إعادة تعيين`, checked again on the server); rate limit `CATALOGUE_RESET_PER_HOUR` (default 3, Postgres counters); per-pharmacy advisory lock; audit `catalogue.reset`, `catalogue.reset_undo`, `catalogue.backup_download` (ids and counts only).
- **API:** `GET /catalogue/reset/summary`, `GET /catalogue/reset/backup.csv` (same columns as the import template, so a backup can be imported back), `POST /catalogue/reset {confirmText}`, `POST /catalogue/reset/:batchId/undo`.
- **UI:** Catalogue > Reset catalogue: danger header, live summary (items, prices, packs; kept: stock, ledger, sales, purchase orders, national list), protected items note, backup button, typed confirmation, disabled-until-valid destructive button with spinner, success toast with Undo, and an undo banner on the Catalogue page while a reset can still be undone. EN/AR, RTL, 360 px.

### Import (one engine)
The earlier "Import supplier file" is now a thin wrapper over this engine (`PUT /catalogue/reference/supplier-import` still works). The Settings > Data CSV import no longer offers medicines (stock, customers and suppliers remain there); the old admin `drugs` route stays for compatibility but is deprecated.
- **File:** CSV, TSV or `.xlsx` (first sheet), UTF-8 with or without BOM, Arabic text and Arabic-Indic digits safe. Limits: 5 MB (`CATALOGUE_IMPORT_MAX_BYTES`), 10,000 rows. Template: `GET /catalogue/import/template?format=csv|xlsx` (two clearly marked example rows to delete). CSV output is formula-injection safe.
- **Columns:** auto-detected by English and Arabic aliases; the wizard's mapping step overrides (`mapping` query = field to column index).
- **Modes:** `ADD_NEW`, `UPDATE_EXISTING` (match by EDA registration number, then barcode, then supplier code; only values present in the file change; empty cells never erase; price changes are effective-dated history), `ADD_AND_UPDATE`, `REPLACE` (archives like a reset first, owner only, protected items are matched and updated instead of duplicated). Adopted (national list) items keep their locked fields.
- **Flow:** `PUT /catalogue/import/preview` (dry run, writes nothing: per-row errors, plan counts, sample, up to 5,000 issues; the wizard downloads the full error report as CSV) then `PUT /catalogue/import/apply` with an `Idempotency-Key` header. Apply is chunked (250 rows per transaction) with progress in `CatalogueImportRun` (`GET /catalogue/import/runs/by-key/:key`, UI progress bar). Rows with errors block the apply unless `skipInvalid=true`. Same key and file replays the stored result; same key with other content is 409; a failed run can be retried with the same key; re-importing the same file changes nothing. A chunk failure leaves earlier chunks committed (safe to re-run).
- **Privacy:** imported rows are `origin OWN`, `orgId` = the caller.

### Config
`CATALOGUE_RESET_RETENTION_DAYS` (30), `CATALOGUE_RESET_PER_HOUR` (3), `CATALOGUE_IMPORT_MAX_BYTES` (5 MB).

### Tests
API unit `src/modules/catalogue/maintenance/*.node.test.ts`; API e2e `test/catalogue-maintenance.e2e.test.ts`; web unit `features/catalogue-maintenance/*.node.test.ts`; Playwright `apps/web/e2e/catalogue-maintenance.spec.ts` (1280 and 360 px, EN and AR, axe; run on a private stack with `CATALOGUE_RESET_PER_HOUR=100 SIGNIN_RATE_PER_IP_PER_MINUTE=100000`).

---

## eRx P0 in Kiorly Pharmacy (P0-3, P0-5, P0-6), 29 Nov 2026

_Former file: `Docs/PRODUCT_AREAS.md`_

Not deployed. Backlog: `_docs/erx/ERX_STATUS.md`. Contracts 1.15.0 vendored (`vendor/kiorly-contracts-1.15.0.tgz`, same file as kiorly-marketplace; `apps/api/package.json` and the lockfile point at it).

### P0-3 Race-free line balance
- Draft (`DispensingService.create`): inside the transaction the Rx lines are locked `FOR UPDATE` (ordered by id) and the committed remaining balance is re-checked, summed per line (two items bound to one line count together).
- Completion (`complete`): the `Prescription` row is locked first (serialises completions per Rx, fixed lock order Rx, then lots), then each line is advanced with `UPDATE ... SET qtyDispensed = qtyDispensed + n WHERE id = ? AND qtyDispensed + n <= quantity`; zero rows updated = 409 `EXCEEDS_PRESCRIBED`, the transaction rolls back (stock, sale, payment refund compensation as before).
- Migration `20270401090000_erx_p0_balance_and_prescriber`: `CHECK ("qtyDispensed" >= 0 AND "qtyDispensed" <= quantity)` added `NOT VALID` (enforced on every new write, legacy rows untouched; run `VALIDATE CONSTRAINT` after a data review).
- Drafts only reserve stock, so several open drafts against one line are legitimate; the completion guard is what makes over-dispensing impossible. Test: `test/erx-p0.e2e.test.ts` (8 simultaneous completions on a line of 5: exactly 5 win).

### P0-5 Real identity, quantity, validity from the event
- `prescriberName`, `prescriberLicenceNo`, `prescriberVerifiedBadge` (= `licenceVerified === true`), `prescriberFacility`, `prescriberMeta` (nameAr, profession, specialty, facility id/nameAr) come from `data.prescriber`. A block without a licence leaves it empty (the Rx cannot validate until the pharmacist enters the verified licence via `PATCH /prescriptions/:id`). Events with no block keep the old labelled placeholder.
- `validUntil` from the event, else `issuedAt + validityDays`, else the 30-day market default (`validUntilSource` = EVENT, EVENT_DAYS or MARKET_DEFAULT).
- Quantity: `quantitySource` PRESCRIBER or DERIVED is stored as sent; UNSPECIFIED (or a missing quantity) stores the placeholder 1 flagged UNSPECIFIED, blocks validation and drafting until a pharmacist confirms the quantity (audited `rx.line_quantity_confirm`; a prescriber-stated quantity cannot be rewritten); no `quantitySource` = LEGACY event: unchanged behaviour plus a WARN `QUANTITY_LEGACY_PLACEHOLDER` when the quantity is 1.
- Web: Rx detail shows an "Quantity not stated by the prescriber" badge with a confirm field (EN/AR).

### P0-6 Marketplace Rx lines from the signed copy
- When the order intent `prescription` carries `lines`, `prescriber` or `validUntil`, the Rx header and lines are built from them (ingredient-bound lines like an e-Rx; a line without ingredient is matched to the catalogue by brand name). Every ordered Rx-only SKU must be covered by a signed line (same ingredient, same strength when both state one) else 422 `SKU_NOT_ON_PRESCRIPTION`.
- Intents without those fields behave exactly as before (lines from the SKUs, `KIORLY-ERX` placeholder, 30 days).
- Token verification sends `p=<pharmacyId>` (the tenant `externalOrgId`, the id Kiorly knows the pharmacy by) so pharmacy-bound `kxrx2` tokens verify.

### Remaining
- Clinic must emit the new event fields (P0-5 Clinic side); until then Pharmacy runs the LEGACY paths.
- A configurable market validity default (today the constant 30 days, NEEDS_HUMAN) and the per-line refill authority from the event are not wired.
- Strength is not compared when binding an ingredient-only e-Rx line at dispensing (pre-existing; only the new Kiorly-order ingest check compares it).

---

## Connect to Kiorly (Kiorly Pharmacy), ADR-040

_Former file: `Docs/PRODUCT_AREAS.md`_

Kiorly Pharmacy works fully on its own. **Connect to Kiorly** (`/kiorly-connect`) guides an organisation that started standalone through joining the marketplace later.

- **Checklist.** `GET /api/v1/kiorly-connect` returns the steps computed from real state, each `done | action_needed | waiting_kiorly | blocked`, with a deep link to fix it. Subscription, branch opt-in (edited in the wizard because the normal Kiorly orders settings are 403 while standalone), priced in-stock non-controlled catalogue, hours and map pin, licence number per branch and an uploaded licence document, payout LABEL placeholder (account-number-like input is refused; no bank data is stored), terms.
- **Request.** `POST /api/v1/kiorly-connect/request` issues a fresh HMAC client and webhook secret, switches the tenant to INTEGRATED, and sends the signed request. Kiorly runs a signed handshake against `/marketplace/v1/catalogue`.
- **Secrets.** Stored sealed in `IntegrationClient`; returned only in the rotation response (`credentials.shownOnce`); never logged or audited.
- **Enrolment code (contracts 1.9.0).** The "Request to go live" step asks for the one-time enrolment code Kiorly ops create for this organisation (Partner onboarding > Enrolment codes). The first request is signed with it; Kiorly answers with an intake key (shown once) which the product keeps sealed and signs every later request with (re-submit, credential rotation). Signing uses `@kiorly/contracts` 1.9.0 (`signIntakeRequest`, `deriveIntakeSigningKey`, `newIntakeNonce`), not a local copy. The code is held in the form only and is never stored. Wrong, used, expired or revoked codes all answer the same way (`ENROLMENT_CODE_REJECTED`). The old shared-webhook-secret signing is gone. Protocol: INTEGRATION.md in the workspace root and `kiorly-contracts` 1.9.0.
- **Status.** The product polls Kiorly with a status token it derives itself (HMAC of the organisation id); nothing is stored. Rejection returns the organisation to standalone.
- **After Go live.** The page offers to make Kiorly Passport the default sign-in (`defaultSignInMethod`) and to invite staff to link their phone.
- **Tests.** ``modules/marketplace/kiorly-connect.node.test.ts`, `web/src/pages/kiorly-connect.node.test.ts``; end to end: `e2e/test/22-standalone-connect.e2e.ts` in the workspace repo.
- **Not done / needs a human.** Counsel-approved terms and fee wording, real notification providers, real launch-gate evidence, the production hand-over channel for enrolment codes.

### Front door: the state-aware Kiorly tab (ADR-040 amendment)

The nav item **Connect to Kiorly** (owner, `settings.write`) opens a front door that picks one of five states from real state (`GET /api/v1/kiorly-connect/front-door`): NOT_CONNECTED (landing and Talk to us), IN_PROGRESS (progress and next step; the full checklist is at `/kiorly-connect/steps`), WAITING (what happens next), LIVE (dashboard) and ATTENTION (paused, changes requested, rejected: decision banner plus what is missing). Live shows Kiorly orders this month (received, dispensed, declined, dispensed value), recent orders without customer names, branches with pause/resume (branch opt-out and back in). Flags live in `Tenant.settings.kiorlyFrontDoor`. Fees charged and rating are not available in the pharmacy product, so they are not shown.
- **Wording.** All marketing text is the `kiorlyMarketing` namespace (the `kiorlyMarketing` block of `apps/web/src/locales/en.json` and `ar.json`). **NEEDS_HUMAN: founder and counsel approve it before launch.** It states no price and no patient number; the fee sentence is built from the published fee schedule when there is one, otherwise it says the fees are confirmed by the Kiorly team.
- **Talk to us.** Inline form (no pop-up): name, role, phone and/or e-mail, preferred time, optional note, consent to be contacted. Sent signed to Kiorly (`POST /partners/v1/leads`, secret `KIORLY_LEAD_SIGNING_SECRET`, dev default outside production only; production value in Secrets Manager `/kiorly-pharmacy/<env>/kiorly-lead-signing`, written by kiorly-marketplace `scripts/setup-partner-lead-secret.sh <env>`, wired by OpenTofu `lead_signing_secret` / `lead_signing_secret_inject`; `/health/ready` shows `leadSigning` configured or not, never the value); it becomes a lead in Kiorly ops > Partner leads. Viewing the tab while standalone and pressing Start connecting send one PHI-free funnel marker each (organisation id and product only).
- **Home card.** One card on the home dashboard for standalone organisations. It is a pending action and has NO dismiss control (founder decision, 28 Nov 2026): it stays until the connection step is done, then disappears by itself. The earlier per-user dismissal (web library `dismissed-cards`, the card "Show again" button) was removed; the API route `/me/preferences/dismissed-cards` stays as an unused preference store.
- **Tests.** Unit: `kiorly-front-door.node.test.ts` (state mapping, form validation, signing) and the locale parity tests; Playwright `e2e/kiorly-tab.spec.ts` with `playwright.kiorly-tab.config.ts` (every state, widths 360 to 2560, Arabic RTL, dark, axe, home card); real stack: `e2e/test/24-kiorly-front-door.e2e.ts` in the workspace repo.
- **Not done.** Fees charged and rating on the live dashboard; the home-card dismissal is per browser.

---

## Patient identity (Kiorly Pharmacy)

_Former file: `Docs/PRODUCT_AREAS.md`_

Uses `@kiorly/patient-identity` 0.1.1 (vendored under `vendor/`, dependency of `apps/api`). `PatientRef` stays the per-organisation registry; the shared engine only decides who may be treated as the same person.

### Reuse rule (never attach on phone or name alone)
Code: `apps/api/src/modules/customers/patient-identity.ts` (`PatientIdentityService.resolveExisting`), used by paper-Rx intake (`PrescriptionsService.upsertPatient`) and Kiorly orders (`MarketplaceService`). An inbound person reuses an existing `PatientRef` only when:
1. `externalId` is equal, or
2. the national-id hash (HMAC, same function and pepper as before) is equal and date of birth / birth year / sex do not conflict, or
3. the phone is equal AND the full name agrees (at least two tokens, same script, every token equal after engine normalisation: Arabic letter folding or Latin phonetic keys) and nothing conflicts.

Otherwise a new record is created. If the phone matched someone else the audit row `SHARED_PHONE_NEW_RECORD` is written (`meta`: ids only, never phone or name). The counter form (`POST /customers`) keeps its 409 `DUPLICATE_CUSTOMER` warning (now also for an equal national id, with `reason` PHONE or NATIONAL_ID per candidate); a forced create audits `SHARED_PHONE_NEW_RECORD` too.

### Endpoint
`POST /api/v1/customers/identity/match` (permission `customer.read`), body `{ name?, phone?, nationalId?, dateOfBirth?, gender?, customerNo?, externalId?, workflow? }`. Candidates come from indexed, organisation scoped queries (phone variants, national-id hash, customer number, external id, first-name prefix; at most 50) and are ranked by `rankCandidates`. Response: `outcome` (`VERIFIED_EXISTING | POSSIBLE_MATCH | CONFLICT | NO_MATCH | INSUFFICIENT_INFO`), `candidates[]` with `reasons` (attribute and result, no values) and masked name, phone and national id, and the `completeness` of the query for the workflow. Audit action `customer.identity_match` (counts only). No migration: nothing new is stored.

### National ID
Egyptian National ID is validated with the EG adapter (14 digits, century, real birth date not in the future, known governorate) on customer create, update, controlled-dispensing ID capture and on the match endpoint. Invalid: 400 `NATIONAL_ID_INVALID`. Stored as before (HMAC hash + last 4). Format validation is not government verification and the check digit is not verified.

### Web
The new-customer form shows a debounced "Possible existing customers" panel (`components/possible-existing-customers.tsx`, strings under `cus.pe.*` EN/AR, RTL and dark mode via tokens).

### Retail OTC
No patient is required for an over-the-counter sale; the pharmacy onboarding policy workflow `retail_otc` is `patientRequired: false` and the match response reports `blocking: false` for it.

### Kiorly Passport scan (provider side, 30 Nov 2026)
Code: `apps/api/src/modules/customers/kiorly-passport.client.ts` (adapter), `passport-scan.service.ts`, `passport-scan.controller.ts`; web: `components/passport-scan-panel.tsx`, `lib/kiorly-passport-scan.ts`.

- **Mode** `KIORLY_PASSPORT_MODE=mock|real` (default `mock`). Mock needs no network and runs the same code path: token `kxhp1.mock.<scenario>.<person>_<nonce>`; scenarios `approve` (202 pending, approved on the 2nd poll), `partial` (name and date of birth only), `granted` (standing share, 200), `deny`, `expire`, `revoke`, and the refusals `invalid`, `expired`, `replayed`, `revoked_token`, `wrong_scope`, `grant_required`, `disabled`, `not_configured`, `rate`. A token is single use per process; the mock pseudonym differs per organisation and another organisation's approval id is 404. Real mode signs the request like every other Kiorly to Kiorly call (`X-Kiorly-Client-Key`, `-Timestamp`, `-Nonce`, `-Signature`) with this tenant's `IntegrationClient` key and webhook secret, to `${kiorlyBaseUrl}/api/v1/partner/passport/redeem` and `.../approvals/:id` (`providerProduct: PHARMACY`).
- **Endpoints** (permission `customer.write`): `POST /customers/identity/passport/redeem {token}` -> 201 `PENDING_PATIENT_APPROVAL {approvalId, pollAfterSeconds}` or `GRANTED`; `GET .../approvals/:id` -> pending, `DENIED | EXPIRED | REVOKED | ALREADY_DELIVERED` or `GRANTED`; `POST .../confirm {action: LINK | CREATE, kiorlyPatientRef, customerId?, draft?, force?}`. `GRANTED` returns only the granted fields, `draft` (never a guessed value, national id last 4 only), `match` (ranked candidates with reasons, masked) and `linkedCustomerId`.
- **Never automatic.** Matching only ranks; staff press Link or Create. Link never edits demographics and never merges. Create goes through the normal customer create (409 `DUPLICATE_CUSTOMER` unless forced).
- **Where the Kiorly ref lives:** new nullable `PatientRef.kiorlyPassportRef` (unique per tenant), NOT `externalId`. `externalId` already carries the Kiorly order identity and a customer can have both, so one column cannot hold two meanings. The matcher sees it as external id system `kiorly-passport`: an equal ref is a strong identifier (`VERIFIED_EXISTING`); name, phone and date of birth alone never are.
- **Errors** (closed codes, localized EN/AR): `PASSPORT_TOKEN_INVALID | _EXPIRED | _REPLAYED | _REVOKED`, `PASSPORT_WRONG_SCOPE`, `PASSPORT_GRANT_REQUIRED`, `PASSPORT_DISABLED` (Kiorly flag off), `PASSPORT_NOT_AVAILABLE` (Kiorly has no signing key), `PASSPORT_UNREACHABLE`, `PASSPORT_NOT_CONNECTED`, `PASSPORT_REF_ALREADY_LINKED`, `CUSTOMER_LINKED_TO_OTHER_PASSPORT`. Audit rows (`passport.scan_outcome`, `passport.scan_refused`, `customer.passport_link`, `customer.passport_create`) hold codes and counts only: never the token, a ref, a name or a phone.
- **Web:** the new-customer dialog has "Scan Kiorly Passport" (paste the code text or, where the browser has `BarcodeDetector`, the camera), a "waiting for the patient" state, granted and not-granted fields, candidates with Link, and "Create from passport" which fills the form for review.

### Collector / representative at dispensing
New nullable columns on `Dispensing`: `recipientKind` (`PATIENT` default when null, `COLLECTOR`, `DELIVERY_RECIPIENT`; DB CHECK), `collectorName`, `collectorRelationship`, `collectorIdLast4` (DB CHECK 4 alphanumerics). `PUT /dispensings/:id/recipient` (permission `dispense.create`, only while RESERVED, VALIDATED or SIGNED_OFF) takes the collector's National ID (validated) or passport number and keeps only the last 4 characters. Rule (`dispensing/collector.core.ts`, checked at sign-off and again at complete): anyone but the patient needs name and relationship (`COLLECTOR_DETAILS_REQUIRED`); for a controlled medicine also the ID (`COLLECTOR_ID_REQUIRED`). This is in addition to, not instead of, the patient ID capture (`CONTROLLED_ID_REQUIRED`), which is unchanged. The dispense screen (`RxDetail`) has a "Who is receiving the medicine?" card.

### Gaps
- The collector is stored on `Dispensing` and audited, but is not yet copied into the controlled-substance register rows (`ControlledSubstanceLogEntry`); the register still shows the patient. Adding the columns there needs the regulator's register format.
- Kiorly orders with `DELIVERY` do not preselect `DELIVERY_RECIPIENT`; staff choose it.
- Real mode is covered by a stubbed-fetch unit test only; it has not been run against a live Kiorly (needs `KIORLY_PASSPORT_MODE=real`, a registered partner and `HEALTH_PASSPORT_KEYS` on Kiorly).
- No Playwright for the dispense dialog collector card (API e2e covers the rule).
- `PatientRef.phone` is stored as typed (minus spaces), not E.164, so lookups use phone variants; a backfill to E.164 would let matching use one indexed value.
- Match thresholds are the engine's uncalibrated defaults.
- The merge screen (`GET /customers/duplicates`) is unchanged (phone / name+birth year grouping, no scoring).

---

## National medicine list in Kiorly Pharmacy (ADR-063)

_Former file: `Docs/PRODUCT_AREAS.md`_

The Catalogue has a **National list** tab, the default view for every pharmacy. It is a **read-only** mirror of the list the Kiorly platform holds (registered medicines of the Egyptian Drug Authority, loaded only from a file with written permission). **No list entry ships with this code**: until a super admin imports a file and a second one approves it, the tab says "The national list is being licensed" and the pharmacy works with its own items.

### What a pharmacy can do
- Browse and search (Arabic aware: names, Arabic names, ingredient, registration number, barcode), filter by form, state and "in my catalogue"; every row shows source (EDA), licence, as-of date and version.
- **Check on the official EDA search**: a link to the EDA public search (no data is copied from it).
- **Adopt**: copies an entry into the pharmacy's own catalogue (`Drug.origin = REFERENCE`, `referenceItemId`, `referenceVersionAtAdoption`, `edaRegNo`). The pharmacist confirms the dispensing class (Rx or OTC) and may add the schedule, cold chain, category and **their own price**; stock is never created or changed. If the entry leaves the ingredient, form or pack empty, the pharmacist enters it. The same entry cannot be adopted twice; a withdrawn entry cannot be adopted.
- **Reference fields are locked** on an adopted item (`DRUG_REFERENCE_LOCKED`): name, Arabic name, ingredient, strength, form, pack, barcode, manufacturer, registration number. Price, flags, category, VAT, base unit and stock stay the pharmacy's.
- **Matches with my items**: own drugs are matched to the list by registration number, then barcode; the pharmacist links or dismisses each suggestion (a link changes nothing else).
- **The list changed**: an adopted item whose entry was updated or withdrawn shows the differences; accepting updates only the reference fields and the recorded version.
- **Import supplier file**: CSV or Excel from the pharmacy's own supplier (name, ingredient, strength, form, pack, barcode, price, supplier code, optional EDA registration number). Preview shows row errors; rows with errors are not imported; own items only (`origin OWN`); idempotent by supplier code, barcode or name.
- Existing synthetic seed drugs (`orgId` null) are `origin LEGACY_SEED` and show a **DEMO** badge; they are never part of the national list. `CATALOGUE_HIDE_LEGACY_SEED=true` hides them from search.

### Sync
`ReferenceSyncService` pulls `GET {platform}/api/v1/reference/v1/DRUG_EG/snapshot` every 15 minutes (jobs) and on "Update now" (spaced one minute). It signs with the control-plane product key (`KIORLY_PRODUCT_KEY`, `KIORLY_PRODUCT_SECRET`) when the product has one, otherwise with the Pharmacy's DEDICATED feed credential (`KIORLY_REFERENCE_FEED_CLIENT_KEY`, `KIORLY_REFERENCE_FEED_CLIENT_SECRET`, secret at least 32 characters; its own pair, never the plan-price pair `KIORLY_PLANS_ADMIN_CLIENT_*`, no fallback); the platform address is `KIORLY_REFERENCE_FEED_URL` (the registry sets it) or the origin of `KIORLY_FLAGS_URL`, verifies the page signature and schema, and applies all pages in ONE transaction. Any failure keeps the previous version and shows "the last update failed, showing the version of ...". The mirror tables `ReferenceDrug` and `ReferenceCatalogueState` are tenant-agnostic; a database trigger refuses every write that is not the sync's own transaction (`SET LOCAL kiorly.reference_sync = 'on'`).

### API (`/api/v1/catalogue/reference`)
`GET status|forms|drugs|drugs/:itemKey|matches|changes`, `POST drugs/:itemKey/adopt`, `POST sync`, `POST matches/scan`, `POST matches/:id/confirm|dismiss`, `POST changes/:drugId/accept`, `PUT supplier-import?mode=preview|apply&name=` (raw bytes). Permissions: `catalogue.read` to read, `catalogue.write` to adopt, match, accept, sync and import. There is no route that creates, edits or deletes a list entry.

### Data (migration `20270320090000_reference_list_mirror`, additive)
`Drug` gains `origin` (default OWN; the existing global rows are marked LEGACY_SEED), `referenceItemId`, `referenceVersionAtAdoption`, `edaRegNo` and two partial unique indexes per organisation; new tables `ReferenceCatalogueState`, `ReferenceDrug`, `ReferenceMatch`.

### Tests
`test/reference-list.e2e.test.ts` (private database, fake signed feed, TEST data only), `src/**` unit tests of the web logic, `test/schema.e2e.test.ts` (tenancy list). Playwright: `apps/web/e2e/reference-list.spec.ts`.

---

## Recurring subscription, auto-renew and Lite (SUB-01, Pharmacy)

_Former file: `Docs/PRODUCT_AREAS.md`_

Built and tested locally; not deployed. Mirrors Clinic's `Docs/PLANS_AND_PRICING.md` section SUB-01 (same rules, same endpoint and event names) until `@kiorly/commerce-kernel` ships (ADR-004/027), when `src/subscription/subscription-policy.ts` is replaced by the kernel.

**Rule (founder):** a paid edition renews automatically by default. Switching renewal off, or a lapse dunning cannot fix, moves the pharmacy to the free **Lite** edition, never to lockout. Nothing is deleted.

| Topic | Behaviour |
|---|---|
| Data | `OrgSubscription` (lifecycle), `SubscriptionEvent` (trail + audit), `SubscriptionNotice` (owner notices; the row is the mock dev inbox), `SubscriptionInvoice` (receipt per period, unique `(orgId, periodKey)` makes renewals idempotent), `PlanPrice` (empty until prices are set). `Tenant.edition` stays the source of truth for entitlements. Migration `20270301100000_sub01_subscription`. |
| Default | `autoRenew = true`. Owner switches it off only after the confirmation (`AUTO_RENEW_CONFIRMATION_REQUIRED` carries the downgrade impact until `confirmDowngrade: true`). The plan stays until the period end. |
| Renewal | `SubscriptionService.runDaily` (JobsService, every 6 hours, idempotent): period end with auto-renew ON creates the invoice and charges the saved token through `BillingChargePort` (same shape as Clinic's `PaymentGateway.chargeToken`; `BILLING_MODE=mock` default, `real` refuses until wired). Failure: `PAST_DUE`, retries on day 1, 3, 7, notice `payment_failed`, `downgrade_warning` the day before, Lite after `downgradeAfterDays` (15) with reason `payment_failed`. With no catalog price the period rolls without charge and the event `renewed_without_charge` records it. |
| Auto-renew OFF | At the period end the edition becomes Lite (`auto_renew_off`). |
| Lite enforcement | Capabilities of the previous edition stay READ-ONLY (GET/HEAD) for `liteReadOnlyGraceDays` (30), writes answer 402 `ENTITLEMENT_REQUIRED`; after the grace the capability needs an upgrade. Existing staff and branches are never removed; adding above the Lite cap is blocked (existing `checkLimit`). |
| Reminders | `renewal_reminder` / `renewal_off_reminder` / `payment_method_missing` at 7, 3, 1 days, tightest due offset only, once per period, `notBefore` outside quiet hours 21:00 to 08:00 Cairo. Account-holder transactional notices; the e-mail/WhatsApp sender is a provider go-live task (mock). |
| Reactivate | `POST /subscription/reactivate` (owner): previous edition by default; needs an active price (else `NO_ACTIVE_PRICE`, "price to be confirmed"). |
| Card | `PUT /subscription/payment-method` accepts a provider token reference and last4 only; a card number is refused (`PAN_NOT_ACCEPTED`). The page adds a MOCK card until the hosted PSP session exists. |
| API | `GET /subscription`, `/plans`, `/downgrade-impact`, `/invoices`, `/notices`; `POST /auto-renew`, `/reactivate`; `PUT /payment-method`. Reads need `settings.read`; changes need `settings.write` AND the OWNER role. |
| Web | `/plan` (nav, Plan and subscription): current plan, usage, renewal date, auto-renew switch and confirmation, comparison table from the kernel plans, payment method, invoices. EN/AR RTL, dark, 320 and 1440, axe clean. |

### Plan prices (LG-SUB-1, 28 Nov 2026)
`PlanPrice` is the single source of truth for what an edition costs: effective-dated, versioned per edition, market and billing interval (monthly, annual), append-only (trigger: only `validTo` of an open row may be set), **empty until a price is published; nothing is seeded**. It is managed from the Kiorly admin (Kiorly console `/kiorly-plans`) over a signed, platform-level route: `/marketplace/v1/plans` (list) and `/marketplace/v1/plans/prices` (`preview: true`, or publish an approved proposal). Maker-checker is in the Kiorly platform (ops or a super admin proposes, a different super admin approves); this product also refuses a publish without the approval record or with the proposer as actor, refuses a start at or before the newest version (409 `PRICE_NOT_AFTER_LATEST`), and is idempotent per proposal. Credential: `KIORLY_PLANS_ADMIN_CLIENT_KEY` and `KIORLY_PLANS_ADMIN_CLIENT_SECRET` (secret at least 24 characters, the secret bag); unset means the route does not exist (404). Billing consequence: as soon as a price for the edition and the organisation's market is in force, renewals charge it through the billing port; Lite is the free edition and is never charged. Tests: `test/plan-prices.e2e.test.ts`, `src/plan-prices/plan-price-logic.node.test.ts`.

### Not built here (honest gaps)
- Platform super admin force and the maker-checker config catalog live in Kiorly's control plane (`SubscriptionService.forceAutoRenew` exists and is audited, no endpoint calls it yet); defaults come from code and `SUBSCRIPTION_POLICY_JSON` (LG-SUB-7).
- Platform subscriptions list, MRR and churn views are Kiorly ops work (Clinic has them).
- Proration: there is no mid-period plan change in Pharmacy; upgrade starts a new period today (rules NEEDS_HUMAN, LG-SUB-3).
- Real PSP charge, hosted card capture, notice delivery: go-live (LG-SUB-5).

### Tests
`src/subscription/subscription-policy.node.test.ts`, `test/subscription.e2e.test.ts` (default, renew once under 8 concurrent runs, failure to Lite, cancel to Lite with read-only grace, reactivate, roles, force, reminders and quiet hours, PAN refused), web `subscription.node.test.ts`, Playwright `apps/web/e2e/subscription.spec.ts`.
