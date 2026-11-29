# Catalogue reset and import (one pharmacy's own catalogue)

Scope: rows with `Drug.orgId = <this pharmacy>` only. Other pharmacies, the shared seed rows (`orgId` null), the national list mirror (ADR-063) and platform data are never read or written by these routes (every query carries the caller's `orgId`; tests prove pharmacy B, the seed and `ReferenceDrug` do not move).

## Reset (soft delete with undo)
- **Architecture:** archive, not delete. `Drug.active=false`, `archivedAt`, `archiveBatchId`; `sourceKey` moves to `archivedSourceKey` (frees the key for a re-import); partial unique indexes on `edaRegNo` and `referenceItemId` now ignore archived rows. Stock lots, the append-only stock ledger, sales, dispensings, purchase orders and price history keep pointing at the archived rows, so nothing breaks and reports stay right. A `CatalogueResetBatch` row records who, when, counts and the undo deadline.
- **Undo:** `POST /catalogue/reset/:batchId/undo` within `CATALOGUE_RESET_RETENTION_DAYS` (default 30). Items whose key was taken by a newer item stay archived and are reported. After expiry the rows stay archived (no hard purge: history references them; a retention policy is a NEEDS_HUMAN decision).
- **Protected items:** an item is never archived while it has stock on hand or reserved, an open Kiorex order, an open purchase order (DRAFT, SENT, PARTIALLY_RECEIVED) or a prescription in progress. They stay in the catalogue; the dialog counts them by reason. If nothing is eligible: 409 `NOTHING_TO_RESET`.
- **Safety:** permission `catalogue.reset` (owner only; locked, never granted per tenant, not in BRANCH_MANAGER); typed confirmation (pharmacy name or `RESET` / `إعادة تعيين`, checked again on the server); rate limit `CATALOGUE_RESET_PER_HOUR` (default 3, Postgres counters); per-pharmacy advisory lock; audit `catalogue.reset`, `catalogue.reset_undo`, `catalogue.backup_download` (ids and counts only).
- **API:** `GET /catalogue/reset/summary`, `GET /catalogue/reset/backup.csv` (same columns as the import template, so a backup can be imported back), `POST /catalogue/reset {confirmText}`, `POST /catalogue/reset/:batchId/undo`.
- **UI:** Catalogue > Reset catalogue: danger header, live summary (items, prices, packs; kept: stock, ledger, sales, purchase orders, national list), protected items note, backup button, typed confirmation, disabled-until-valid destructive button with spinner, success toast with Undo, and an undo banner on the Catalogue page while a reset can still be undone. EN/AR, RTL, 360 px.

## Import (one engine)
The earlier "Import supplier file" is now a thin wrapper over this engine (`PUT /catalogue/reference/supplier-import` still works). The Settings > Data CSV import no longer offers medicines (stock, customers and suppliers remain there); the old admin `drugs` route stays for compatibility but is deprecated.
- **File:** CSV, TSV or `.xlsx` (first sheet), UTF-8 with or without BOM, Arabic text and Arabic-Indic digits safe. Limits: 5 MB (`CATALOGUE_IMPORT_MAX_BYTES`), 10,000 rows. Template: `GET /catalogue/import/template?format=csv|xlsx` (two clearly marked example rows to delete). CSV output is formula-injection safe.
- **Columns:** auto-detected by English and Arabic aliases; the wizard's mapping step overrides (`mapping` query = field to column index).
- **Modes:** `ADD_NEW`, `UPDATE_EXISTING` (match by EDA registration number, then barcode, then supplier code; only values present in the file change; empty cells never erase; price changes are effective-dated history), `ADD_AND_UPDATE`, `REPLACE` (archives like a reset first, owner only, protected items are matched and updated instead of duplicated). Adopted (national list) items keep their locked fields.
- **Flow:** `PUT /catalogue/import/preview` (dry run, writes nothing: per-row errors, plan counts, sample, up to 5,000 issues; the wizard downloads the full error report as CSV) then `PUT /catalogue/import/apply` with an `Idempotency-Key` header. Apply is chunked (250 rows per transaction) with progress in `CatalogueImportRun` (`GET /catalogue/import/runs/by-key/:key`, UI progress bar). Rows with errors block the apply unless `skipInvalid=true`. Same key and file replays the stored result; same key with other content is 409; a failed run can be retried with the same key; re-importing the same file changes nothing. A chunk failure leaves earlier chunks committed (safe to re-run).
- **Privacy:** imported rows are `origin OWN`, `orgId` = the caller.

## Config
`CATALOGUE_RESET_RETENTION_DAYS` (30), `CATALOGUE_RESET_PER_HOUR` (3), `CATALOGUE_IMPORT_MAX_BYTES` (5 MB).

## Tests
API unit `src/modules/catalogue/maintenance/*.node.test.ts`; API e2e `test/catalogue-maintenance.e2e.test.ts`; web unit `features/catalogue-maintenance/*.node.test.ts`; Playwright `apps/web/e2e/catalogue-maintenance.spec.ts` (1280 and 360 px, EN and AR, axe; run on a private stack with `CATALOGUE_RESET_PER_HOUR=100 SIGNIN_RATE_PER_IP_PER_MINUTE=100000`).
