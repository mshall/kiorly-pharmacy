# Feature matrix - complete standalone pharmacy

Status: DONE = backend + UI + tests + seed. Paths are relative to `apps/api/src/` (API), `apps/web/src/` (web), `apps/api/test/` (e2e).

| # | Area | Status | Key files | Tests |
|---|---|---|---|---|
| 1 | Customers: registry, profile, allergies/conditions, history, family, notes, consent, loyalty/tiers, credit, merge, search | DONE | `modules/customers/*`, `common/loyalty.ts`; web `pages/Customers.tsx`, `components/pickers.tsx` | `customers.e2e`, `common/loyalty.node.test.ts` |
| 2 | Prescriptions: manual entry, prescribers, refills + reminders, partial fills, transfer in/out, optional e-Rx, verification queue, substitution, labels, counselling | DONE | `modules/prescriptions/*` (prescribers, refills, transfers, rx-label-template), `modules/dispensing`; web `pages/RxQueue.tsx`, `RxDetail.tsx` | `rx-suite.e2e`, `rx-dispense.e2e` |
| 3 | Clinical safety: 9 checks (interaction, allergy, duplicate, dose range, pregnancy/lactation, renal/hepatic), pluggable KB, override with reason + audit; controlled register, running balance, witness, discrepancies | DONE (KB is synthetic, NH-PH-040) | `modules/clinical/*`, `modules/prescriptions/safety/*`, `modules/controlled/*`, `auth/approval.service.ts`; web `pages/Safety.tsx`, `Controlled.tsx` | `clinical.e2e`, `rx-safety-engine.node.test.ts`, `dose.node.test.ts`, `stop-ship.e2e` |
| 4 | POS and cash: promotions, coupons, bundles, price book + history, VAT lines (display only), split payments, held carts, returns/exchanges, thermal/A4 receipts, shifts, drawer, X/Z, offline queue | DONE (offline: no promos/loyalty redemption) | `modules/pos/*`, `modules/catalogue/*`; web `pages/Pos.tsx`, `pos/PosExtras.tsx`, `Promotions.tsx`, `Catalogue.tsx` | `pos-suite.e2e`, `pos.e2e`, `pos/promotions.node.test.ts` |
| 5 | Inventory: lots/FEFO, min/max + reorder, counts, adjustments with reasons, write-offs, transfers, cold chain, recalls, labels/barcodes, movers/dead stock, shelf locations, pack units | DONE | `modules/inventory/*`, `common/barcode.ts`; web `pages/Inventory.tsx`, `inventory/InventoryMore.tsx` | `inventory-suite.e2e`, `inventory.e2e`, `barcode.node.test.ts`, `inventory-analytics.node.test.ts` |
| 6 | Purchasing: RFQ/PO lifecycle, goods receipt, supplier returns, ledger/payments/aging, cost variance, auto-reorder | DONE | `modules/purchasing/*`, `common/aging.ts`; web `pages/Purchasing.tsx`, `purchasing/PurchasingMore.tsx` | `purchasing-finance.e2e`, `aging.node.test.ts` |
| 7 | Finance: daily sales, margin, payments by method, expenses, payables, receivables, insurer claims, CSV/PDF | DONE (PDF = print-to-PDF of HTML views) | `modules/finance/*`, `modules/claims/*`, `common/csv.ts`; web `pages/Finance.tsx` | `purchasing-finance.e2e`, `csv.node.test.ts` |
| 8 | Admin: staff/roles matrix, branches, settings (receipt, printers, tax, currency, languages), audit viewer, CSV import, export/backup, notifications | DONE | `modules/admin/*`, `auth/permissions*.ts`, `audit/*`, `tenancy/*`; web `pages/Settings.tsx`, `settings/SettingsMore.tsx`, `Audit.tsx`, `Notifications.tsx` | `admin.e2e`, `tenancy.e2e` |
| 9 | Reports: dashboard + 32 reports in 6 groups | DONE | `modules/reports/*`, `modules/dashboard/*`; web `pages/Reports.tsx`, `Dashboard.tsx` | `reports.e2e` |
| 10 | Optional marketplace link; standalone as first-class mode | DONE | `tenancy/tenant-mode.service.ts`, `requires-integration.guard.ts`; Docs README/RUNBOOK | `tenancy.e2e`, `marketplace.e2e`, `flags-off.e2e`, `admin.e2e` |

Cross-cutting: migrations 0007-0014, seed `apps/api/prisma/demo/seed-suite.ts`, i18n ar/en (`apps/web/src/locales`, parity + usage tests), no tax-authority reporting anywhere (CI scan).

## Vertical world-class programme, wave 2 (4 Dec 2026, contracts 1.67.0, engines 0.13.2, KVF 1.4.0)

Gap rows from `kiorex-v2/_docs/verticals/gap-table.json`. Evidence labels as in the handoff (FIXTURE_TESTED = backend, UI and automated tests on a private database; nothing deployed). Flags as catalogued; `pharmacy.storefront` is launch-locked OFF.

| Row | Feature | Status | Key files | Tests |
|---|---|---|---|---|
| P01 | GS1 DataMatrix serials at receipt and dispensing; duplicate and already-dispensed refused as possible counterfeit; national adapters EDA, SFDA RSD, Tatmeen are scaffolds behind `KX_WIRE_TRACK_TRACE` (off) | FIXTURE_TESTED | `modules/serials/*`, `modules/inventory/gs1.ts`; web `pages/wc/Serials.tsx` | `wc-serials.e2e`, `serials.node` |
| P02 + S25 | Home delivery: orders, driver runs sequenced by the shared route planner (ESTIMATED), handover code, cash on delivery reconciled into the shift | FIXTURE_TESTED | `modules/delivery/*`; web `pages/wc/Delivery.tsx` | `wc-delivery.e2e`, `delivery.node` |
| S06 + P07 | Insurance: payers and plans (MANUAL/MOCK), formulary and contracted prices by date, eligibility, pre-authorisation, INSURANCE tender at the till and at dispensing, TPA batches, answers, remittance, denials | FIXTURE_TESTED | `modules/insurance/*`, `modules/claims/*`; web `pages/wc/Insurance.tsx`, `pages/pos/InsuranceTender.tsx` | `wc-insurance.e2e`, `insurance.node` |
| S03 | Digital forms on KVF forms (signed forms need the legal-review reference; counter and tablet filling; changes highlighted) | FIXTURE_TESTED | `modules/forms/*`; web `pages/wc/Forms.tsx` | `wc-forms.e2e` |
| S09 | Branch comparison on 8 KPIs with numerator and denominator, CSV/XLSX export, report e-mails | FIXTURE_TESTED | `modules/analytics/*` (engines xlsxWriter); web `pages/wc/Analytics.tsx` | `wc-analytics.e2e`, `analytics.node` |
| S12 | Staff licences; pharmacist sign-off licence check (WARN default, ENFORCE per pharmacy); expiry alerts | FIXTURE_TESTED | `modules/credentials/*`, `modules/dispensing/dispensing.service.ts`; web `pages/wc/Credentials.tsx` | `wc-credentials.e2e` |
| S17 | Arabic-shaped server PDFs (invoice, medication sheet) with verification QR; public verify page | FIXTURE_TESTED (font file is a human item) | `modules/documents/*`; web `components/PdfButton.tsx`, `pages/wc/Verify.tsx` | `wc-documents.e2e` |
| S19 | Data-subject requests, hashed export bundle, erasure plan, legal holds, counsel-approved retention and disposal | FIXTURE_TESTED (periods are a counsel item) | `modules/privacy/*`; web `pages/wc/Privacy.tsx` | `wc-privacy.e2e` |
| P03 + S07 | Medication sync and adherence (PDC); follow-up reminders on the shared engine | FIXTURE_TESTED | `modules/care/care.*`; web `pages/wc/Care.tsx` | `wc-care.e2e`, `care.node` |
| P04 | Refill requests from staff, the patient app and WhatsApp replies (signed ingress) | FIXTURE_TESTED (platform ingress OFF) | `modules/care/refill-requests.service.ts` | `wc-care.e2e` |
| P05 | Pharmacist service records (medication review, blood pressure, glucose, counselling) | FIXTURE_TESTED | `modules/care/services.*` | `wc-care.e2e`, `care.node` |
| S08 | Feedback: invitation per sale with a signed Kiorex survey link (sv1, contracts 1.63.0), answers received at `POST /vertical/v1/surveys/{surveyRef}/responses` (signed, idempotent, ALREADY_ANSWERED), internal NPS and complaint desk with deadlines; the public Pharmacy page is retired (410) | FIXTURE_TESTED | `modules/feedback/*`; web `pages/wc/Feedback.tsx` | `wc-feedback-ledger.e2e` |
| S18 | Uniform accountant export (shared columns, VAT categories, credit notes) | FIXTURE_TESTED | `modules/accounting/*` | `wc-feedback-ledger.e2e` |
| P06 | Own storefront, click and collect (OTC only, pay at collection) | FIXTURE_TESTED, flag OFF (NH-PH-004) | `modules/storefront/*`; web `pages/wc/Storefront.tsx` | `wc-storefront.e2e` |
| P08 | Rx priority (NORMAL, URGENT first in the queue) | FIXTURE_TESTED (existed before wave 2) | `modules/prescriptions/*` | `rx-suite.e2e` |
| P09 | Staff app pharmacy screens | Staff app side by wc-staff-app (`kiorly` 42f6d6b, e04769f); the Pharmacy endpoints they call exist | `modules/inventory`, `modules/purchasing` | - |

Browser: `apps/web/e2e/wc-screens.spec.ts` (9 screens in EN and AR with axe serious/critical = 0, phone width without horizontal scroll, public verify and feedback pages).
Cross-product events SerialDispensed, InsuranceClaimStateChanged and FormSubmitted are enqueued only while the launch-locked flag `pharmacy.vertical_events` (contracts 1.64.0, gate VE-WC) is ON for the organisation; it is **OFF**. (The earlier `KX_EMIT_VERTICAL_EVENTS` environment switch is retired.)

Plan to switch the vertical events on (wave 3), in this order:
1. Kiorex consumes them (contracts 1.59.0, platform flag `kiorex.vertical_events`, idempotent on eventId, acknowledged and recorded, never dead-lettered).
2. wc-e2e proves the chain end to end on the private stack (Pharmacy emits -> signed outbox delivery -> Kiorex records once; replay is a no-op; no patient data in the payloads).
3. kx-test: turn `pharmacy.vertical_events` ON (gate VE-WC: wc-e2e evidence plus founder approval) with `kiorex.vertical_events` ON on the platform; watch the outbox for FAILED rows for a day.
4. Production only after step 3 is clean; turning it off again only stops new enqueues (rows already queued still deliver).

Feedback invitations (S08): one review page for every provider, owned by Kiorex (founder decision). The Pharmacy signs an sv1 survey token with its integration client (short survey reference; the name is shortened only as far as the contract's length limit needs, and the Kiorex listing id `providerRef` = the listed branch travels only when it fits, else the review is filed under the organisation) and sends REVIEW_INVITATION with `variables.link`; the hub renders the Kiorex page from `COMMS_SURVEY_BASE_URL`, and the Pharmacy sender path uses `KIOREX_SURVEY_BASE_URL` (unset = no invitation). Kiorex sends the 0-10 answer back signed (per-organisation response ids; extra fields kept) and the public rating as ProviderRatingUpdated at `POST /vertical/v1/ratings` (contracts 1.67.0: numbers only, idempotent per organisation and event, older updates ignored, a new 1-2 star review raises one alert); staff see it on the Feedback screen. Kiorex consumers for the vertical events: kiorex-platform 25899904.
