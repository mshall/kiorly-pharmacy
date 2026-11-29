# eRx P0 in Kiorly Pharmacy (P0-3, P0-5, P0-6), 29 Nov 2026

Not deployed. Backlog: `_docs/erx/ERX_BACKLOG.md`. Contracts 1.15.0 vendored (`vendor/kiorex-contracts-1.15.0.tgz`, same file as kiorex-platform; `apps/api/package.json` and the lockfile point at it).

## P0-3 Race-free line balance
- Draft (`DispensingService.create`): inside the transaction the Rx lines are locked `FOR UPDATE` (ordered by id) and the committed remaining balance is re-checked, summed per line (two items bound to one line count together).
- Completion (`complete`): the `Prescription` row is locked first (serialises completions per Rx, fixed lock order Rx, then lots), then each line is advanced with `UPDATE ... SET qtyDispensed = qtyDispensed + n WHERE id = ? AND qtyDispensed + n <= quantity`; zero rows updated = 409 `EXCEEDS_PRESCRIBED`, the transaction rolls back (stock, sale, payment refund compensation as before).
- Migration `20270401090000_erx_p0_balance_and_prescriber`: `CHECK ("qtyDispensed" >= 0 AND "qtyDispensed" <= quantity)` added `NOT VALID` (enforced on every new write, legacy rows untouched; run `VALIDATE CONSTRAINT` after a data review).
- Drafts only reserve stock, so several open drafts against one line are legitimate; the completion guard is what makes over-dispensing impossible. Test: `test/erx-p0.e2e.test.ts` (8 simultaneous completions on a line of 5: exactly 5 win).

## P0-5 Real identity, quantity, validity from the event
- `prescriberName`, `prescriberLicenceNo`, `prescriberVerifiedBadge` (= `licenceVerified === true`), `prescriberFacility`, `prescriberMeta` (nameAr, profession, specialty, facility id/nameAr) come from `data.prescriber`. A block without a licence leaves it empty (the Rx cannot validate until the pharmacist enters the verified licence via `PATCH /prescriptions/:id`). Events with no block keep the old labelled placeholder.
- `validUntil` from the event, else `issuedAt + validityDays`, else the 30-day market default (`validUntilSource` = EVENT, EVENT_DAYS or MARKET_DEFAULT).
- Quantity: `quantitySource` PRESCRIBER or DERIVED is stored as sent; UNSPECIFIED (or a missing quantity) stores the placeholder 1 flagged UNSPECIFIED, blocks validation and drafting until a pharmacist confirms the quantity (audited `rx.line_quantity_confirm`; a prescriber-stated quantity cannot be rewritten); no `quantitySource` = LEGACY event: unchanged behaviour plus a WARN `QUANTITY_LEGACY_PLACEHOLDER` when the quantity is 1.
- Web: Rx detail shows an "Quantity not stated by the prescriber" badge with a confirm field (EN/AR).

## P0-6 Marketplace Rx lines from the signed copy
- When the order intent `prescription` carries `lines`, `prescriber` or `validUntil`, the Rx header and lines are built from them (ingredient-bound lines like an e-Rx; a line without ingredient is matched to the catalogue by brand name). Every ordered Rx-only SKU must be covered by a signed line (same ingredient, same strength when both state one) else 422 `SKU_NOT_ON_PRESCRIPTION`.
- Intents without those fields behave exactly as before (lines from the SKUs, `KIOREX-ERX` placeholder, 30 days).
- Token verification sends `p=<pharmacyId>` (the tenant `externalOrgId`, the id Kiorex knows the pharmacy by) so pharmacy-bound `kxrx2` tokens verify.

## Remaining
- Clinic must emit the new event fields (P0-5 Clinic side); until then Pharmacy runs the LEGACY paths.
- A configurable market validity default (today the constant 30 days, NEEDS_HUMAN) and the per-line refill authority from the event are not wired.
- Strength is not compared when binding an ingredient-only e-Rx line at dispensing (pre-existing; only the new Kiorex-order ingest check compares it).
