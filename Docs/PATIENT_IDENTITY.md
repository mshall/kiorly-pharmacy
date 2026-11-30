# Patient identity (Kiorly Pharmacy)

Uses `@kiorex/patient-identity` 0.1.0 (vendored: `vendor/kiorex-patient-identity-0.1.0.tgz`, dependency of `apps/api`). `PatientRef` stays the per-organisation registry; the shared engine only decides who may be treated as the same person.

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

## Gaps
- No collector / representative concept exists on `Dispensing`; the engine's `PRESCRIPTION_COLLECTOR` role is not wired (no obvious place to store it without a design decision). Add `collectorName` / `collectorRelationship` (or a relationship record) when the hand-over screen is designed.
- `PatientRef.phone` is stored as typed (minus spaces), not E.164, so lookups use phone variants; a backfill to E.164 would let matching use one indexed value.
- Match thresholds are the engine's uncalibrated defaults.
- The merge screen (`GET /customers/duplicates`) is unchanged (phone / name+birth year grouping, no scoring).
