# Testing guide

How to run, seed and test. Synthetic data index: TEST_DATA.md.

> Consolidated 1 Dec 2026 from 1 documents; the earlier files stay in git history. Status labels are unchanged.

## Contents

1. Kiorly Pharmacy test guide (DEV ONLY)
2. Engine closure pass (2 Dec 2026): evidence per engine

---

## Kiorly Pharmacy test guide (DEV ONLY)

_Former file: `Docs/TESTING.md`_

> **DEV ONLY / synthetic.** All names, phones, e-mails, passwords, OTPs and TOTP seeds below are fake values for the local stack; they are refused when `NODE_ENV=production`; the web app shows no test-user panel or demo hints in any build. Providers are mocked (dev inbox / logs, PSP `sandbox-fake`, video `mock`). No tax-authority integration.
> This guide is the repo's slice of the workspace guide `TESTING.md` (parent folder `kiorex-v2/`, not part of this repository). Facts verified against the seeds and dev databases on 23 Nov 2026.

### Run the stack and seed it

```bash
# from the workspace root (kiorex-v2/): Postgres :5433 + the five APIs (Passport :4400, Kiorly :3010, Kiorly :4000, Pharmacy :3100, Lab :3200)
e2e/scripts/up.sh --build --seed      # first time; later just e2e/scripts/up.sh (stop: e2e/scripts/down.sh)
scripts/seed-all.sh                   # idempotent demo data in dependency order (--reset re-creates demo rows only)
```
One service only: `e2e/scripts/up.sh --restart --only=passport|kiorly|kiorex|pharmacy|lab > /tmp/up.log 2>&1`. Never touch ports 3000 / 5173 / 5175. Tests you run change data (a cancel stays cancelled): re-seed for the starting state.

```bash
cd kiorly-pharmacy
npm run dev -w web                        # Kiorly Pharmacy web :5192 (PHARMACY_WEB_PORT overrides); API :3100
cd apps/api && npm run seed:all           # seed + seed:demo + seed:suite + seed:mobile (no true reset)
cd apps/web && npm run check:dev-test-users
```

URL: http://localhost:5192/login (API http://localhost:3100/api/v1).

### No test users in the UI

The web app shows no test-user panel, demo credentials or hints in any build. Sign in by typing a seeded e-mail and password from the Test users section below (or via the API); `scripts/check-no-dev-test-users.mjs` (also `src/lib/no-demo-ui.node.test.ts`) asserts none of them is in the production or development bundle.

### Test users: 3.4 Kiorly Pharmacy web (:5192, password `Demo@12345`, all `@demo.kiorly.local`)

Chain "Kiorly Demo Pharmacy" (Enterprise, Kiorly orders on): `owner@`, `pharmacist@` (can sign off), `pharmacist2@` (witness), `manager@`, `cashier@`, `assistant@`, `chain@`. Solo "Kiorly Solo Pharmacy" (Pro, no Kiorly): `solo.owner@`, `solo.pharmacist@`, `solo.manager@`, `solo.cashier@`, `solo.assistant@`. "Kiorly Corner Pharmacy" (Lite = Basic): `owner.basic@`, `pharmacist.basic@`, `cashier.basic@`. All 15 verified.

### Flows

#### 4.6 Kiorly Pharmacy (PH1-PH8)

http://localhost:5192/login.

1. **Till (`cashier@`).** POS: open a shift, scan or search a drug, add 2, pay cash. *Expected:* receipt and stock decremented; an expired lot (`DMEXP0`) is refused; a return needs `pos.refund_approve` (manager); close the shift to see the variance.
2. **Rx validate and dispense (`pharmacist@`).** Prescriptions: validate a RECEIVED one, safety checks (allergy, interaction, dose) appear, an override needs a reason; dispense and sign off (licensed pharmacist only) gives DISPENSED; reject another with a reason. As `cashier@` the list is readable but validate and sign-off are refused.
3. **Inventory (`manager@`).** Filter expiring (near-expiry lots), blocked (expired x4, quarantined x4, recalled `DM00013` with "Recalled (DEMO-RECALL-001)"); quarantining then releasing creates movement rows and audit entries; a stock count needs `inventory.count.approve`.
4. **Purchasing.** PO list in every state; send the DRAFT, receive the SENT one with lot and expiry (becomes RECEIVED / PARTIALLY_RECEIVED); `chain@` can create but not receive.
5. **Kiorly orders and delivery.** See workspace guide 4.2 step 10: accept, ready, out for delivery, dispense, or reject with a reason.
6. **Controlled discrepancy.** `pharmacist@` -> Controlled: Morphicure expected 40 counted 38 is OPEN; the reporter cannot countersign; `manager@` or `pharmacist2@` countersigns and it closes with the witness in the audit.
7. **Editions.** `solo.owner@` is standalone (no Kiorly orders); `owner.basic@` web works, the staff app shows the upgrade screen; `chain@` switches branches and transfers stock. Turn `pharmacy.kiorex_orders` OFF in ops to see the outage behaviour.

8. **Staff, phone and Passport sessions (`owner@`).** Settings > Staff and roles: add a cashier with the mobile number `+20 100 000 3001` (stored `+201000003001`; a duplicate or `0100` is refused with a readable message), edit role/phone, deactivate. Sign in at :5192 with "Sign in with Kiorly Passport" (a seeded persona, OTP `000000`), then on http://localhost:4400/account/security press "Sign out all other sessions": *Expected:* the next click in the Pharmacy web returns to the sign-in page with "Your session ended" (back-channel logout; within a minute even when idle). Automated: `e2e/test/21-staff-web-session-revocation.e2e.ts`, `apps/web/e2e/staff-management.spec.ts`, `passport-session-end.spec.ts`.

The patient side of orders and delivery (Kiorly patient web :5180):

10. **Pharmacy order and delivery.** Chip Nourhan, `/pharmacy/orders`: `kx_ph_demo_4` READY. Place a new order: pick a pharmacy, add items, choose **Pickup** or **Delivery** (address needed; delivery fee shown when the pharmacy enables it), pay. In Pharmacy (:5192, `pharmacist@`) accept, mark Ready, for delivery orders **Out for delivery**, then dispense. *Expected:* the patient sees each state, including OUT_FOR_DELIVERY; seeded orders: `_1` PENDING_PAYMENT, `_2` PAID, `_3` / `_7` REJECTED, `_5` / `_6` DISPENSED, `_8` CANCELLED.
9. **Default sign-in method per organisation (ADR-038 amendment).** Sign in as `owner@demo.kiorly.local`, Settings > General (Lab) or Settings > Pharmacy (Pharmacy): card "Default sign-in method" (Automatic / Kiorly Passport / Password, EN and AR) with "Preselected now" and the Kiorly link state. Pick Password, Save: toast, and `http://localhost:5192/login?org=<organisation id>` now opens with the Password tab selected; pick Kiorly Passport and it opens on Passport; both tabs are always there. Without `?org=` the browser's remembered org (set by the last sign-in here) is used, then the deployment default (`SIGNIN_DEFAULT_METHOD`, PASSPORT on this local stack). A method you used last on this browser wins over all of these. A cashier or technologist cannot change it (403). The login is one-product (split panel, Sun/Moon/Monitor theme icon, globe language control, light default) and has a "Switch product" link to Kiorly Home. Tests: `cd apps/web && SIGNIN_BASE_URL=<web> npx playwright test -c playwright.signin.config.ts`; API: `test/signin-default.e2e.test.ts`, `src/auth/sign-in-default.node.test.ts`.

More: `DEMO_DATA.md` (PH1-PH8), `Docs/TEST_DATA.md`, `Docs/PROVIDERS.md`.


---

## Engine closure pass (2 Dec 2026): evidence per engine

Private synthetic stack only: Postgres 18 on 127.0.0.1:55410 (throwaway cluster), databases `kiorly_pharmacy_test` (full suites), `pharm_dev` (iteration), `pharm_ui` (Playwright, API 3197, web 5197), `mig_src` / `mig_copy` (migration drill). No shared database, no live data, nothing deployed, every new behaviour OFF or unchanged by default. Final run after Gate D (3 Dec 2026): unit 418 pass (1 skipped), API e2e 459 pass, web unit 112 pass, Playwright closure-screens 3 and a11y/RTL 5 pass, `tsc` clean (API and web).

Re-run: `TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:<port>/<db> npm run test -w api`; one file: `node scripts/run-e2e.mjs test/<file>` in `apps/api`; Playwright: `PHARMACY_E2E_API_PORT=<p> PHARMACY_E2E_WEB_PORT=<p> DATABASE_URL=<seeded db> npx playwright test e2e/closure-screens.spec.ts` in `apps/web`.

| Engine | Status (vocabulary of the handoff) | Evidence (test file, commit) | Defects found red, then fixed |
|---|---|---|---|
| G-P1-01 contracts | BUILT, LOCAL_E2E_TESTED | `src/contracts-pin.node.test.ts`; pin 1.33.0 = index at `b7cc41f` (re-pinned after `dade682`) | pin lagged (1.21.0) |
| E16 eRx dispense | LOCAL_E2E_TESTED (flags unchanged; no legal claim) | `e16-dispense-closure` (10), `e16-order-events` (5), existing eRx suites (`d6e8833`) | patient mismatch accepted; Rx expiring after sign-off was dispensed; controlled at dispensing 409 (now 422, nothing stored); no partial-fill policy; Kiorly cancel during "ready" was overwritten to READY with an OrderReady after the cancel |
| E46 inbox, DLQ, replay | BUILT, flag `pharmacy.inbound_inbox_erx` OFF, LOCAL_E2E_TESTED | `e46-uniform-inbox` (7), `inbound-inbox` (orders) (`bcb775e`) | another organisation's branch header accepted for an inbound eRx |
| E26 inventory | LOCAL_E2E_TESTED | `e26-inventory-closure` (7), `e26-stock-concurrency` (`070b796`) | parallel receipts of one lot number failed with 409 DUPLICATE |
| E27 procurement | BUILT, policy ADVISORY by default, LOCAL_E2E_TESTED | `e27-three-way-match` (4), Playwright (`043a9a3`, `8b8ac71`) | parallel supplier payments with one key answered 409 |
| E29 / E30 / E31 / E32 money | LOCAL_E2E_TESTED (mock PSP only, no real money) | `e29-e32-money` (5), `ledger-invariants` (`5feb4f2`) | a retried return refunded again; PSP refund key used the clock; a flaky property assertion |
| E34 claims port | BUILT, FIXTURE_TESTED, OFF | `e34-e47-provider-host` (`3a92828`) | none |
| E38 / E39 notifications | ADR-101 brief C BUILT behind `pharmacy.comms_via_hub` (OFF; shadow by default per organisation, primary when chosen), LOCAL_E2E_TESTED against a local fake hub only; push via the shared ProviderHost stays FIXTURE_TESTED until cut-over | `comms-hub` (6, incl. 7-day contact purge), `provider-host`, `e16-order-events` (no PHI) (`7adb943`) | none |
| E47 upload scan | BUILT, FIXTURE_TESTED, OFF, fail-closed when on | `e34-e47-provider-host` (`3a92828`) | none (was not wired) |
| Gate D (Pharmacy ledger part) | LOCAL_E2E_TESTED | `gate-d-financial-invariants` (5): 3 seeded runs x 30 mixed operations (cash, card, split, credit sales, returns, voids, customer credit payments, supplier invoices and payments, replays) with D1 exact money, D2 balances equal entries and limits, D3 payments cover, D4 refund and reversal symmetry, D5 stock conservation, D6 idempotent replay checked after every step; positive control | a customer credit payment had no idempotency key: a retry posted twice (optional `idempotencyKey`, additive `CustomerCreditEntry.requestKey`) |
| E2E scenarios | LOCAL_E2E_TESTED | walk-in sale and refund (`pos`, `e29-e32-money`), eRx relay to dispense and cancel/supersede races (`e16-*`), out of stock (`e26-*`, `marketplace`), PO to goods receipt and standalone and Kiorly offline (`e2e-standalone-offline`), duplicate webhook, replay, expired Rx, cross-tenant (`e46-*`, `e16-*`) | |

### Migration drill: SUPERSEDED enum on a restored production-like copy

`mig_src` was built at the schema before `20270406090000_erx_p2_lifecycle` (35 migrations, recorded in `_prisma_migrations` with their checksums), filled with synthetic data (3 organisations, 3,000 patients, 12,000 prescriptions spread evenly over all 9 statuses and 5 sources, 24,000 lines, 4,000 dispensings), dumped with `pg_dump -Fc` (601 KB) and restored with `pg_restore` into `mig_copy` (fingerprints of Prescription, PrescriptionLine and Dispensing identical after restore). `prisma migrate deploy` on the copy applied the 15 pending migrations in about 1 s; existing rows byte-identical (md5 fingerprints before and after); `RxStatus` gained `SUPERSEDED`; 12,000 rows have `needsReview = false` and `erxState` null; a second deploy is a no-op and `migrate status` is clean. Through the real `PrescriptionsService` on the copy, `PrescriptionSuperseded` for 40 pre-existing eRx rows: VALIDATED became SUPERSEDED, DISPENSED and PARTIALLY_DISPENSED kept their status with `needsReview`, quantities never changed. Not covered: the live kx-test or production engine version and data volume (Postgres 18 locally); run the same drill on a restored copy of the real database before the deploy.

## Gap closure pass (3 Dec 2026): G-P1-01 to G-P1-07, Pharmacy part

Run on a private PostgreSQL 18 cluster (port 55410, synthetic data only), 2026-12-03T13:08:52Z: unit 418 pass (+1 skipped), API e2e 465 pass, 0 fail. Re-run after the 1.38.0 pin, 2026-12-03T13:17:24Z: unit 418 (+1 skipped), API e2e 465, 0 fail.

| Gap | What changed | Evidence |
|---|---|---|
| G-P1-01 | Vendors @kiorly/contracts 1.38.0 (index tip; 554 contract tests pass; 1.38.0 names Pharmacy as a producer of PatientIdentityMerged and PatientIdentityConflictDetected and catalogues pharmacy.identity_events) and @kiorly/engines 0.10.0; pin floor 1.38.0; Prisma client and `Docs/openapi.json` regenerated (no route change) | `src/contracts-pin.node.test.ts` |
| G-P1-02 | Every Pharmacy-owned event (DispenseCompleted, OrderReady, OrderRejected, OrderOutForDelivery) already has an emit site and a test; ReferralLinkCreated/Revoked are emitted (growth) | `e16-order-events`, `growth` |
| G-P1-03 | The contracts index lists Pharmacy among the ReferralLink* producers (`producers`); the workspace traceability build now reads that list | workspace registries |
| G-P1-04 | The outbox state machine (enqueue-once with the contract check, claim lease, backoff, FAILED after 8, org-scoped replay) is the shared `@kiorly/engines` 0.10.0 `outboxRunner`; Pharmacy keeps a Prisma store adapter (`src/outbox/prisma-outbox.store.ts`) and its signed sender. Audit chain (`auditChain`) and inbox (`inboxRunner`) were already shared; the flag gate evaluates with the contracts oracle `evaluateFlag` (no local copy) | `e39-outbox-claim`, `e46-uniform-inbox` (outbound dead letter), `e2e-standalone-offline` |
| G-P1-05 | Kiorly order cancel goes through the shared inbox runner like the order (consumer `kiorex.order.cancel`, org-qualified key) under `pharmacy.inbound_inbox` (OFF): duplicate, transient failure, dead letter, org-scoped audited replay, 4xx pass-through | `inbound-inbox` (2 new) |
| G-P1-06 | Failure-path pointers reviewed and recorded with this run in the workspace `platform/traceability/curated/failure-runs.mjs` | that file |
| G-P1-07 | `pharmacy.identity_events` (launch-locked, OFF): a pharmacist's merge emits PatientIdentityMerged; a new customer sharing a phone emits PatientIdentityConflictDetected (code SHARED_PHONE_NEW_RECORD) for review, never a merge. Opaque ids only; the contracts index (1.38.0) lists Pharmacy among the producers. Merge review = permission customer.merge + audit; there is no unmerge (the source is kept, deactivated) | `g-p1-07-identity-events` (3) |
| ADR-101 | Staff device push now has the hub seam too (brief C asked for it): business pushes follow `pharmacy.comms_via_hub` as STAFF_ALERT on PUSH (shadow = dryRun, primary = the hub pushes; the in-app inbox row is always written); SAFETY pushes always stay on the existing sender; a CommunicationFailed with deadDeviceRefs revokes those tokens. Only `notifications.service.ts` and `push.service.ts` reach a vendor sender, both behind the seam | `comms-hub` (1 new) |

## Supplier order link (3 Dec 2026, contracts 1.43.0, flag `pharmacy.supplier_order_link` launch-locked OFF)

A sent purchase order reaches the supplier as a signed, expiring (default 7 days, `settings.supplierLinkTtlDays` 1 to 30), single-use link to a read-only page in English and Arabic (`/supplier-orders/:token`, API `/api/v1/public/supplier-orders/:token`). Business data only (items, quantities, prices, delivery branch and date); the view is validated against the contract before it leaves. The supplier accepts, declines with a reason, or proposes quantity and date changes; a proposal waits for a `po.approve` decision that applies quantities, date and total. Reissue revokes the previous link; cancelling the order revokes its link. Every issue, reissue, revoke, view, answer, refused reuse and decision is audited; the token is never stored, logged or shown (the message copy is redacted). Through the hub: purpose SUPPLIER_ORDER, template `pharmacy.supplier_order`, variables org, reference, link (token) and date.

Run 2026-12-03T14:17:37Z on the private PostgreSQL 18 cluster: unit 419 (+1 skipped), API e2e 474 (`supplier-order-link` 9: flag off unchanged, issue and redacted message, contract-valid view with no patient data, accept with 5 parallel replays and LINK_USED reuse, decline and 422 for foreign lines, tampered and forged LINK_INVALID, expired LINK_EXPIRED with the TTL setting, revoke, reissue and cancel LINK_REVOKED with cross-tenant and permission checks, proposal approve and reject, no token in audit), web unit 115, Playwright `supplier-order-link` 6 (EN and AR, stubbed API). Defect found red then green: the refused-reuse audit row was written inside the rolled-back transaction.

## Web UX pass (3 Dec 2026): accessibility, responsive, destructive actions, performance

Evidence on a private PostgreSQL 18 cluster with the synthetic demo seed (`npm run seed:all`), web `vite preview` and the API on private ports.

| Check | Before | After | How to re-run |
|---|---|---|---|
| axe WCAG 2.2 A/AA serious+critical, every route and tab, EN/AR x light/dark x 1366 px, EN/AR light x 390 px | 201 findings (bell name mismatch on every screen, contrast, prohibited aria, scroll region) | 0 | `UX_SHOTS=<dir> npx playwright test e2e/ux-journeys.spec.ts` (strict; `UX_SOFT=1` records instead) |
| Horizontal page scroll at 390 px | 5 screens (Purchasing RFQ and reorder, Finance, Settings staff and roles, up to 287 px) | 0 | same spec |
| Destructive actions confirm first | 9 one-click actions, 1 `window.confirm` | one dialog (focus on Keep, Escape keeps): cancel PO, cancel dispensing, void expense, delete safety rule, delete unit, remove family link, cancel RFQ, delete held sale, merge customers | `e2e/confirm-destructive.spec.ts` |
| First JavaScript download | 1 chunk, 1,252 kB (no splitting) | entry 439 kB (131 kB gzip) + shared ui and i18n; back-office pages on demand, prefetched when idle for signed-in staff (offline cache unchanged after one online visit) | `npm run build` |
| Lighthouse 12.6.1 mobile /login | perf 77, LCP 4.4 s | perf 84, LCP 3.6 s, CLS 0, TBT 4 ms | `CHROME_PATH=<chrome> npm run lighthouse:budget -w web` (budget: `apps/web/lighthouse-budget.json`) |
| Lighthouse mobile public supplier page | perf 81, LCP 4.4 s | perf 90, LCP 3.0 s, CLS 0 | same |
| Lighthouse desktop /login and supplier page | perf 98 | perf 100, a11y 100, CLS 0 | same |

Root causes fixed in the design system, so every page benefits: absolutely positioned sr-only labels escaped un-positioned table scroll wrappers and widened the page; cards were not `min-w-0` and their header and action rows did not wrap; the sign-in panel grew 110 px when the sign-in methods arrived (layout shift). Screenshots (210 before, 186 after) are kept outside the repository (synthetic data, regenerated by the spec).

**V5 P1 fixture (13 Dec 2026):** partial fill + FEFO lots + idempotent cancel — `apps/api/src/modules/dispensing/v5-partial-fill-lot.node.test.ts` (FIXTURE_TESTED, flags OFF). `npm run test:unit -w api -- src/modules/dispensing/v5-partial-fill-lot.node.test.ts`

**Enterprise §27 mandatory scenario (14 Dec 2026):** synthetic eRx → insufficient stock → clarification → partial + remainder → parallel cancel integrity; three-way match discrepancy queue — `apps/api/test/enterprise-s27-pharmacy-mandatory.e2e.test.ts` (LOCAL_E2E_TESTED). `npm run test:e2e -w api -- test/enterprise-s27-pharmacy-mandatory.e2e.test.ts`
