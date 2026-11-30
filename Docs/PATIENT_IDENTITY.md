# Patient identity (Kiorly Pharmacy)

Uses `@kiorex/patient-identity` 0.1.1 (vendored under `vendor/`, dependency of `apps/api`). `PatientRef` stays the per-organisation registry; the shared engine only decides who may be treated as the same person.

## Reuse rule (never attach on phone or name alone)
Code: `apps/api/src/modules/customers/patient-identity.ts` (`PatientIdentityService.resolveExisting`), used by paper-Rx intake (`PrescriptionsService.upsertPatient`) and Kiorex orders (`MarketplaceService`). An inbound person reuses an existing `PatientRef` only when:
1. `externalId` is equal, or
2. the national-id hash (HMAC, same function and pepper as before) is equal and date of birth / birth year / sex do not conflict, or
3. the phone is equal AND the full name agrees (at least two tokens, same script, every token equal after engine normalisation: Arabic letter folding or Latin phonetic keys) and nothing conflicts.

Otherwise a new record is created. If the phone matched someone else the audit row `SHARED_PHONE_NEW_RECORD` is written (`meta`: ids only, never phone or name). The counter form (`POST /customers`) keeps its 409 `DUPLICATE_CUSTOMER` warning (now also for an equal national id, with `reason` PHONE or NATIONAL_ID per candidate); a forced create audits `SHARED_PHONE_NEW_RECORD` too.

## Endpoint
`POST /api/v1/customers/identity/match` (permission `customer.read`), body `{ name?, phone?, nationalId?, dateOfBirth?, gender?, customerNo?, externalId?, workflow? }`. Candidates come from indexed, organisation scoped queries (phone variants, national-id hash, customer number, external id, first-name prefix; at most 50) and are ranked by `rankCandidates`. Response: `outcome` (`VERIFIED_EXISTING | POSSIBLE_MATCH | CONFLICT | NO_MATCH | INSUFFICIENT_INFO`), `candidates[]` with `reasons` (attribute and result, no values) and masked name, phone and national id, and the `completeness` of the query for the workflow. Audit action `customer.identity_match` (counts only). No migration: nothing new is stored.

## National ID
Egyptian National ID is validated with the EG adapter (14 digits, century, real birth date not in the future, known governorate) on customer create, update, controlled-dispensing ID capture and on the match endpoint. Invalid: 400 `NATIONAL_ID_INVALID`. Stored as before (HMAC hash + last 4). Format validation is not government verification and the check digit is not verified.

## Web
The new-customer form shows a debounced "Possible existing customers" panel (`components/possible-existing-customers.tsx`, strings under `cus.pe.*` EN/AR, RTL and dark mode via tokens).

## Retail OTC
No patient is required for an over-the-counter sale; the pharmacy onboarding policy workflow `retail_otc` is `patientRequired: false` and the match response reports `blocking: false` for it.

## Kiorex Passport scan (provider side, 30 Nov 2026)
Code: `apps/api/src/modules/customers/kiorex-passport.client.ts` (adapter), `passport-scan.service.ts`, `passport-scan.controller.ts`; web: `components/passport-scan-panel.tsx`, `lib/kiorex-passport-scan.ts`.

- **Mode** `KIOREX_PASSPORT_MODE=mock|real` (default `mock`). Mock needs no network and runs the same code path: token `kxhp1.mock.<scenario>.<person>_<nonce>`; scenarios `approve` (202 pending, approved on the 2nd poll), `partial` (name and date of birth only), `granted` (standing share, 200), `deny`, `expire`, `revoke`, and the refusals `invalid`, `expired`, `replayed`, `revoked_token`, `wrong_scope`, `grant_required`, `disabled`, `not_configured`, `rate`. A token is single use per process; the mock pseudonym differs per organisation and another organisation's approval id is 404. Real mode signs the request like every other Kiorly to Kiorex call (`X-Kiorly-Client-Key`, `-Timestamp`, `-Nonce`, `-Signature`) with this tenant's `IntegrationClient` key and webhook secret, to `${kiorexBaseUrl}/api/v1/partner/passport/redeem` and `.../approvals/:id` (`providerProduct: PHARMACY`).
- **Endpoints** (permission `customer.write`): `POST /customers/identity/passport/redeem {token}` -> 201 `PENDING_PATIENT_APPROVAL {approvalId, pollAfterSeconds}` or `GRANTED`; `GET .../approvals/:id` -> pending, `DENIED | EXPIRED | REVOKED | ALREADY_DELIVERED` or `GRANTED`; `POST .../confirm {action: LINK | CREATE, kiorexPatientRef, customerId?, draft?, force?}`. `GRANTED` returns only the granted fields, `draft` (never a guessed value, national id last 4 only), `match` (ranked candidates with reasons, masked) and `linkedCustomerId`.
- **Never automatic.** Matching only ranks; staff press Link or Create. Link never edits demographics and never merges. Create goes through the normal customer create (409 `DUPLICATE_CUSTOMER` unless forced).
- **Where the Kiorex ref lives:** new nullable `PatientRef.kiorexPassportRef` (unique per tenant), NOT `externalId`. `externalId` already carries the Kiorex order identity and a customer can have both, so one column cannot hold two meanings. The matcher sees it as external id system `kiorex-passport`: an equal ref is a strong identifier (`VERIFIED_EXISTING`); name, phone and date of birth alone never are.
- **Errors** (closed codes, localized EN/AR): `PASSPORT_TOKEN_INVALID | _EXPIRED | _REPLAYED | _REVOKED`, `PASSPORT_WRONG_SCOPE`, `PASSPORT_GRANT_REQUIRED`, `PASSPORT_DISABLED` (Kiorex flag off), `PASSPORT_NOT_AVAILABLE` (Kiorex has no signing key), `PASSPORT_UNREACHABLE`, `PASSPORT_NOT_CONNECTED`, `PASSPORT_REF_ALREADY_LINKED`, `CUSTOMER_LINKED_TO_OTHER_PASSPORT`. Audit rows (`passport.scan_outcome`, `passport.scan_refused`, `customer.passport_link`, `customer.passport_create`) hold codes and counts only: never the token, a ref, a name or a phone.
- **Web:** the new-customer dialog has "Scan Kiorex Passport" (paste the code text or, where the browser has `BarcodeDetector`, the camera), a "waiting for the patient" state, granted and not-granted fields, candidates with Link, and "Create from passport" which fills the form for review.

## Collector / representative at dispensing
New nullable columns on `Dispensing`: `recipientKind` (`PATIENT` default when null, `COLLECTOR`, `DELIVERY_RECIPIENT`; DB CHECK), `collectorName`, `collectorRelationship`, `collectorIdLast4` (DB CHECK 4 alphanumerics). `PUT /dispensings/:id/recipient` (permission `dispense.create`, only while RESERVED, VALIDATED or SIGNED_OFF) takes the collector's National ID (validated) or passport number and keeps only the last 4 characters. Rule (`dispensing/collector.core.ts`, checked at sign-off and again at complete): anyone but the patient needs name and relationship (`COLLECTOR_DETAILS_REQUIRED`); for a controlled medicine also the ID (`COLLECTOR_ID_REQUIRED`). This is in addition to, not instead of, the patient ID capture (`CONTROLLED_ID_REQUIRED`), which is unchanged. The dispense screen (`RxDetail`) has a "Who is receiving the medicine?" card.

## Gaps
- The collector is stored on `Dispensing` and audited, but is not yet copied into the controlled-substance register rows (`ControlledSubstanceLogEntry`); the register still shows the patient. Adding the columns there needs the regulator's register format.
- Kiorex orders with `DELIVERY` do not preselect `DELIVERY_RECIPIENT`; staff choose it.
- Real mode is covered by a stubbed-fetch unit test only; it has not been run against a live Kiorex (needs `KIOREX_PASSPORT_MODE=real`, a registered partner and `HEALTH_PASSPORT_KEYS` on Kiorex).
- No Playwright for the dispense dialog collector card (API e2e covers the rule).
- `PatientRef.phone` is stored as typed (minus spaces), not E.164, so lookups use phone variants; a backfill to E.164 would let matching use one indexed value.
- Match thresholds are the engine's uncalibrated defaults.
- The merge screen (`GET /customers/duplicates`) is unchanged (phone / name+birth year grouping, no scoring).
