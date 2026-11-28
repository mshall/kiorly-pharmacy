# National medicine list in Kiorly Pharmacy (ADR-063)

The Catalogue has a **National list** tab, the default view for every pharmacy. It is a **read-only** mirror of the list the Kiorex platform holds (registered medicines of the Egyptian Drug Authority, loaded only from a file with written permission). **No list entry ships with this code**: until a super admin imports a file and a second one approves it, the tab says "The national list is being licensed" and the pharmacy works with its own items.

## What a pharmacy can do
- Browse and search (Arabic aware: names, Arabic names, ingredient, registration number, barcode), filter by form, state and "in my catalogue"; every row shows source (EDA), licence, as-of date and version.
- **Check on the official EDA search**: a link to the EDA public search (no data is copied from it).
- **Adopt**: copies an entry into the pharmacy's own catalogue (`Drug.origin = REFERENCE`, `referenceItemId`, `referenceVersionAtAdoption`, `edaRegNo`). The pharmacist confirms the dispensing class (Rx or OTC) and may add the schedule, cold chain, category and **their own price**; stock is never created or changed. If the entry leaves the ingredient, form or pack empty, the pharmacist enters it. The same entry cannot be adopted twice; a withdrawn entry cannot be adopted.
- **Reference fields are locked** on an adopted item (`DRUG_REFERENCE_LOCKED`): name, Arabic name, ingredient, strength, form, pack, barcode, manufacturer, registration number. Price, flags, category, VAT, base unit and stock stay the pharmacy's.
- **Matches with my items**: own drugs are matched to the list by registration number, then barcode; the pharmacist links or dismisses each suggestion (a link changes nothing else).
- **The list changed**: an adopted item whose entry was updated or withdrawn shows the differences; accepting updates only the reference fields and the recorded version.
- **Import supplier file**: CSV or Excel from the pharmacy's own supplier (name, ingredient, strength, form, pack, barcode, price, supplier code, optional EDA registration number). Preview shows row errors; rows with errors are not imported; own items only (`origin OWN`); idempotent by supplier code, barcode or name.
- Existing synthetic seed drugs (`orgId` null) are `origin LEGACY_SEED` and show a **DEMO** badge; they are never part of the national list. `CATALOGUE_HIDE_LEGACY_SEED=true` hides them from search.

## Sync
`ReferenceSyncService` pulls `GET {platform}/api/v1/reference/v1/DRUG_EG/snapshot` every 15 minutes (jobs) and on "Update now" (spaced one minute). It signs with the control-plane product key (`KIOREX_PRODUCT_KEY`, `KIOREX_PRODUCT_SECRET`) when the product has one, otherwise with the Pharmacy's DEDICATED feed credential (`KIOREX_REFERENCE_FEED_CLIENT_KEY`, `KIOREX_REFERENCE_FEED_CLIENT_SECRET`, secret at least 32 characters; its own pair, never the plan-price pair `KIOREX_PLANS_ADMIN_CLIENT_*`, no fallback); the platform address is `KIOREX_REFERENCE_FEED_URL` (the registry sets it) or the origin of `KIOREX_FLAGS_URL`, verifies the page signature and schema, and applies all pages in ONE transaction. Any failure keeps the previous version and shows "the last update failed, showing the version of ...". The mirror tables `ReferenceDrug` and `ReferenceCatalogueState` are tenant-agnostic; a database trigger refuses every write that is not the sync's own transaction (`SET LOCAL kiorly.reference_sync = 'on'`).

## API (`/api/v1/catalogue/reference`)
`GET status|forms|drugs|drugs/:itemKey|matches|changes`, `POST drugs/:itemKey/adopt`, `POST sync`, `POST matches/scan`, `POST matches/:id/confirm|dismiss`, `POST changes/:drugId/accept`, `PUT supplier-import?mode=preview|apply&name=` (raw bytes). Permissions: `catalogue.read` to read, `catalogue.write` to adopt, match, accept, sync and import. There is no route that creates, edits or deletes a list entry.

## Data (migration `20270320090000_reference_list_mirror`, additive)
`Drug` gains `origin` (default OWN; the existing global rows are marked LEGACY_SEED), `referenceItemId`, `referenceVersionAtAdoption`, `edaRegNo` and two partial unique indexes per organisation; new tables `ReferenceCatalogueState`, `ReferenceDrug`, `ReferenceMatch`.

## Tests
`test/reference-list.e2e.test.ts` (private database, fake signed feed, TEST data only), `src/**` unit tests of the web logic, `test/schema.e2e.test.ts` (tenancy list). Playwright: `apps/web/e2e/reference-list.spec.ts`.
