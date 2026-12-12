> **Full overview (moved from the root README on 1 Dec 2026).** The root README is a short landing page; the document index is in this folder. Links were rewritten to work from here.

<div align="center">

<img src="assets/pharmacy-lockup.svg" alt="Kiorly Pharmacy by Kiorly" height="84">

# Kiorly Pharmacy

**A complete pharmacy management system for Egypt and the region.**
Lot-accurate inventory, pharmacist-gated dispensing, a fast offline-tolerant POS, supplier automation and 32 reports. It runs fully on its own; connecting it to Kiorly is one optional setting.

![NestJS](https://img.shields.io/badge/NestJS-12-16A34A?logo=nestjs&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-7-3730A3?logo=prisma&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16%2B-0369A1?logo=postgresql&logoColor=white)
![React](https://img.shields.io/badge/React-19%20%2B%20Vite%208-16A34A?logo=react&logoColor=white)
![Node](https://img.shields.io/badge/node-26%20LTS-3730A3?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6.0-3730A3?logo=typescript&logoColor=white)
![Tailwind](https://img.shields.io/badge/Tailwind-4-0369A1?logo=tailwindcss&logoColor=white)
![Languages](https://img.shields.io/badge/AR%20%7C%20EN-RTL-0369A1)
![Unit tests](https://img.shields.io/badge/unit%20tests-78%20passing-16A34A)
![Mode](https://img.shields.io/badge/mode-standalone%20or%20integrated-3730A3)
![Providers](https://img.shields.io/badge/providers-mocked-E8735E)
![Tax authority](https://img.shields.io/badge/tax--authority%20reporting-never-E8735E)
![License](https://img.shields.io/badge/license-private-lightgrey)

[At a glance](#at-a-glance) · [Standalone vs Integrated](#standalone-vs-integrated) · [Features](#features) · [Architecture](#architecture) · [Screens](#screens) · [Plans](#plans-and-entitlements) · [Quick start](#quick-start) · [Tests](#tests) · [Docs](#where-to-read-next)

</div>

> **Synthetic data only.** Demo logins, URLs and reset steps: [Docs/TEST_DATA.md](TEST_DATA.md) (DEV ONLY, blocked in production).
> **Demo data for manual testing** (personas, counts, click-path test scripts, role checklists): [DEMO_DATA.md](../DEMO_DATA.md) (DEV ONLY).

---

## What and why

Kiorly Pharmacy is operating software for independent pharmacies and small chains. A pharmacist verifies a prescription, nine clinical safety checks run, a licensed pharmacist signs, and only then does the system dispense from the **first-expiring safe lot**; expired, recalled or quarantined stock can never be sold, enforced in the service **and** by database triggers. Around that core sit a touch-first POS with split payments and returns, purchasing with RFQ and goods receipt, a controlled-substance register with a running balance, loyalty and credit for customers, finance, and a notifications centre. It is a **complete standalone pharmacy system** (all ten areas of the [feature matrix](FEATURE_MATRIX.md)); when a pharmacy wants Kiorly patient orders it flips one setting and the same product starts talking to Kiorly over HMAC REST and outbox webhooks.

<img src="assets/rx-flow.svg" alt="A prescription in Kiorly Pharmacy: intake, verify, safety, sign-off, dispense, pay" width="100%">

## At a glance

| | |
|---|---|
| **Product** | Kiorly Pharmacy by Kiorly (accent Pharmacy Green `#16A34A`); part of the Kiorly provider suite next to Kiorly Clinic and Kiorly Lab |
| **API** | NestJS 12 + Prisma 7 + PostgreSQL 16, `:3100`, prefix `/api/v1`, Swagger at `/docs`, 78 Prisma models, 25 enums, 15 migrations |
| **Web** | React 19 + Vite 8 + Tailwind 4 + TanStack Query + i18next (Arabic and English, RTL), Vite `:5190`, installable POS PWA |
| **Roles** | `OWNER`, `PHARMACIST`, `CASHIER`, `ASSISTANT`, `BRANCH_MANAGER`, `CHAIN_OPS` with per-tenant overrides |
| **Editions** | Lite, Pro, Chain, Enterprise (see [Plans](#plans-and-entitlements)) |
| **Mode** | `STANDALONE` (default for new pharmacies) or `INTEGRATED` with Kiorly |
| **Identity** | Local dev JWT, or Kiorly Passport OIDC (`AUTH_MODE=oidc`, audience `kiorly-pharmacy`, MFA for privileged roles in production) |
| **Mobile** | A Kiorly mobile app (design in progress, see [Docs/MOBILE.md](MOBILE.md)) |
| **Providers** | All mocked (`MODE=mock`): PSP, messaging, storage, push, Kiorly |
| **Standing rule** | No tax-authority reporting, ever (ADR-011). VAT is a display and export line only; a CI test enforces it |

## Standalone vs Integrated

<img src="assets/standalone-vs-integrated.svg" alt="Kiorly Pharmacy standalone versus integrated with Kiorly" width="100%">

| | **STANDALONE** | **INTEGRATED** |
|---|---|---|
| Set by | `Tenant.settings.mode = "STANDALONE"` (signup default) | `mode = "INTEGRATED"`, or unset on a tenant with an active `IntegrationClient` |
| Kiorly orders, machine API `/marketplace/v1`, inbound webhook, outbox events | Off: `403 STANDALONE_MODE` | On (still gated by flag `pharmacy.kiorex_orders`) |
| `/auth/me` | `tenant.mode = "STANDALONE"`, Kiorly orders hidden in the UI | `tenant.mode = "INTEGRATED"` |
| The ten core areas, optional e-Rx intake, loyalty, claims, reports | Work | Work |
| Safety controls (ADR-025) | Identical | Identical |

Switch in **Settings > General** (owner only) or `PATCH /api/v1/settings {mode}`; read it at `GET /api/v1/admin/mode`. Switching back to standalone stops order ingest and outbox events immediately and keeps all data. Details and the registration steps: [Docs/OPERATIONS.md](OPERATIONS.md).

## Features

Status is taken from [Docs/FEATURE_MATRIX.md](FEATURE_MATRIX.md): :white_check_mark: = backend, UI, tests and seed all done.

| # | Area | What you get | Status |
|---|---|---|---|
| 1 | **Customers** | Registry, profile, allergies and conditions, history, family links, notes, consent, loyalty tiers, credit accounts, merge, search | :white_check_mark: |
| 2 | **Prescriptions** | Manual entry, prescribers, refills with reminders, partial fills, transfer in and out, optional e-Rx, verification queue, substitution, labels, counselling | :white_check_mark: |
| 3 | **Clinical safety** | Nine checks (interaction, allergy, duplicate, dose range, pregnancy and lactation, renal, hepatic), pluggable knowledge base, override with reason and audit; controlled register with running balance, witness and discrepancies | :white_check_mark: knowledge base is synthetic (NH-PH-040) |
| 4 | **POS and cash** | Promotions, coupons, bundles, price book and history, VAT lines, split payments, held carts, returns and exchanges, thermal and A4 receipts, shifts, drawer, X/Z, offline queue | :white_check_mark: offline applies no promotions or loyalty redemption |
| 5 | **Inventory** | Lots and FEFO, min/max and reorder, counts, adjustments, write-offs, transfers, cold chain, recalls, labels and barcodes, movers and dead stock, shelf locations, pack units | :white_check_mark: |
| 6 | **Purchasing** | RFQ and PO lifecycle, goods receipt, supplier returns, ledger, payments and aging, cost variance, auto-reorder | :white_check_mark: |
| 7 | **Finance** | Daily sales, margin, payments by method, expenses, payables, receivables, insurer claims, CSV and PDF | :white_check_mark: PDF is print-to-PDF of HTML views |
| 8 | **Admin** | Staff and role matrix, branches, settings (receipt, printers, tax display, currency, languages), audit viewer, CSV import, export and backup, notifications | :white_check_mark: |
| 9 | **Reports** | Dashboard plus 32 reports in 6 groups | :white_check_mark: |
| 10 | **Kiorly link** | Optional marketplace orders; standalone is first-class | :white_check_mark: |
| - | **Provider go-live** | Real PSP, messaging, push, hardware | :hourglass_flowing_sand: [NEEDS_HUMAN](NEEDS_HUMAN.md) |

<details>
<summary><b>Deep dive: dispensing, safety and the controlled register</b></summary>

- **Dispense** needs a pharmacist user and timestamp: a database `CHECK` (`dispensing_requires_signoff`) plus the service. Cashiers and assistants can prepare but not sign.
- **Safety checks** run on every Rx. An override needs a reason and is audited; the knowledge base is a synthetic starter set plus tenant rules (`/clinical/kb`) and must be reviewed by a licensed pharmacist before clinical use.
- **Controlled drugs**: every movement writes a `ControlledRegisterEntry` with a running balance. Adjustments, write-offs, returns, count variances and transfers need a **witness** (a different active staff member's credentials). Periodic audits create discrepancy records that must be resolved with a reason. Controlled data is never exposed to Kiorly ordering.
- **Lots**: `kx_enforce_lot_sellable` and the recall service block sale of expired, recalled (across branches within 5 minutes) and quarantined lots; cold-chain excursions quarantine stock.
</details>

<details>
<summary><b>Deep dive: offline POS</b></summary>

The POS is a PWA with an IndexedDB queue and a service worker. Sales made offline sync through `/pos/sync` with a conflict API; promotions and loyalty redemption are not applied offline. Playwright covers the offline reconcile flow (`apps/web/e2e/pos-offline.spec.ts`).
</details>

## Architecture

```mermaid
flowchart LR
  subgraph Web[apps/web :5190]
    POS[POS PWA<br/>IndexedDB queue]
    RX[Rx and dispensing]
    INV[Inventory, receiving, purchasing]
    REP[Reports and settings]
  end
  API[NestJS API :3100<br/>/api/v1]
  DB[(PostgreSQL<br/>kiorly_pharmacy)]
  KA[kernel-adapter<br/>plans, price book, ledger]
  AD[platform/adapters<br/>PSP, messaging, storage, push]
  OB[Outbox + HMAC dispatcher]
  KX[Kiorly :4000]
  PP[Kiorly Passport :4400]
  POS --> API
  RX --> API
  INV --> API
  REP --> API
  API --> DB
  API --> KA
  API --> AD
  API --> OB
  OB -. integrated only .-> KX
  KX -. HMAC REST /marketplace/v1 .-> API
  API -. OIDC JWKS .-> PP
  KX -. "flag snapshot and flag changed" .-> API
```

Cross-cutting modules: `auth` (permissions, never roles, guard every route), `audit`, `outbox`, `kernel-adapter` (seam for `@kiorly/commerce-kernel`), `platform/adapters` (mock or real providers), `feature-flags`. Domain modules: `catalogue`, `inventory`, `prescriptions`, `clinical`, `controlled`, `dispensing`, `pos`, `customers`, `suppliers`, `purchasing`, `finance`, `claims`, `forecasting`, `reports`, `dashboard`, `marketplace`, `admin`, `mobile`.

### Key flow: prescription to dispense

```mermaid
sequenceDiagram
  participant C as Counter
  participant API as Pharmacy API
  participant S as Safety engine
  participant Ph as Pharmacist
  participant I as Inventory
  C->>API: intake Rx (manual or e-Rx with consent token)
  API->>S: 9 checks (interaction, allergy, duplicate, dose ...)
  S-->>API: findings
  API-->>Ph: verification queue
  Ph->>API: resolve or override (reason, audited), sign
  API->>I: pick FEFO lot (expiry, recall, quarantine guarded)
  I-->>API: lot reserved
  API-->>C: label + counselling, dispense complete
  C->>API: POS sale, split payment, receipt
```

### Data model overview

```mermaid
erDiagram
  Tenant ||--o{ Branch : has
  Tenant ||--o{ StaffUser : employs
  Drug ||--o{ StockLot : stocked_as
  StockLot ||--o{ StockMovement : moves
  Prescription ||--o{ PrescriptionLine : contains
  Prescription ||--o{ Dispensing : fulfilled_by
  Dispensing ||--o{ SafetyCheckResult : checked
  Shift ||--o{ Sale : rings
  Sale ||--o{ SaleLine : contains
  Sale ||--o{ SalePayment : paid_by
  Supplier ||--o{ PurchaseOrder : receives
  PurchaseOrder ||--o{ GoodsReceipt : delivered
  PatientRef ||--o{ Prescription : has
  Tenant ||--o{ KiorexOrder : integrated_only
  Tenant ||--o{ OutboxEvent : emits
```

78 models in [`apps/api/prisma/schema.prisma`](../apps/api/prisma/schema.prisma) (schema FROZEN-v1; discovery-dependent defaults are marked NEEDS_HUMAN). Database invariants (lot sellability, sign-off, append-only ledgers) are triggers in the migrations.

### Roles and permissions

Guards check **permissions**, never roles. Owner edits create `RolePermissionOverride` rows (cached 15 s); the Owner role and locked safety permissions (`dispense.signoff`, `controlled.read`, `controlled.manage`, `roles.manage`, `staff.manage`) cannot be changed. Settings > Roles shows the live matrix.

| Capability | Owner | Pharmacist | Cashier | Assistant | Branch manager | Chain ops |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| Sell at the POS, run a shift | :white_check_mark: | :white_check_mark: | :white_check_mark: | :white_check_mark: | :white_check_mark: | |
| Intake a prescription | :white_check_mark: | :white_check_mark: | | :white_check_mark: | :white_check_mark: | |
| **Sign a dispense** (locked) | :white_check_mark: | :white_check_mark: | | | | |
| Approve refunds | :white_check_mark: | :white_check_mark: | | | :white_check_mark: | |
| Receive and count stock | :white_check_mark: | :white_check_mark: | | :white_check_mark: | :white_check_mark: | |
| Purchase orders, supplier write | :white_check_mark: | | | | :white_check_mark: | :white_check_mark: |
| Inter-branch transfer | :white_check_mark: | | | | :white_check_mark: | :white_check_mark: |
| Reports | :white_check_mark: | :white_check_mark: | | | :white_check_mark: | :white_check_mark: |
| Staff, roles, settings write | :white_check_mark: | | | | | |

Privileged roles (owner, branch manager, chain ops, pharmacist) must present an MFA claim in production.

## Screens

Captured from the running app with synthetic data (English, light theme first, then Arabic RTL and dark). The full before and after sets are in the workspace `_docs/ui-review/pharmacy/`.

| Dashboard | POS | Prescriptions |
|---|---|---|
| <img src="assets/shots/dashboard.jpg" alt="Dashboard" width="300"> | <img src="assets/shots/pos.jpg" alt="Point of sale" width="300"> | <img src="assets/shots/rx.jpg" alt="Prescription queue" width="300"> |

| Inventory | Kiorly orders | Reports |
|---|---|---|
| <img src="assets/shots/inventory.jpg" alt="Inventory" width="300"> | <img src="assets/shots/orders.jpg" alt="Order inbox" width="300"> | <img src="assets/shots/reports.jpg" alt="Reports" width="300"> |

| Catalogue | Arabic dashboard (RTL) | Arabic POS (RTL) |
|---|---|---|
| <img src="assets/shots/catalogue.jpg" alt="Catalogue" width="300"> | <img src="assets/shots/dashboard-ar.jpg" alt="Arabic dashboard" width="300"> | <img src="assets/shots/pos-ar.jpg" alt="Arabic POS" width="300"> |

| Dark theme | Sign in |
|---|---|
| <img src="assets/shots/dashboard-dark.jpg" alt="Dark dashboard" width="300"> | <img src="assets/shots/login.jpg" alt="Sign in" width="300"> |

## Plans and entitlements

From `apps/api/src/kernel-adapter/local/local-kernel.ts` (KX-06 §02). Safety controls are in **every** edition and are not capabilities. Prices are not decided here (NEEDS_HUMAN). A `SUSPENDED` subscription turns all capabilities off. Plan gates answer `402 ENTITLEMENT_REQUIRED`; feature flags are separate and answer `403 FEATURE_DISABLED`.

| | Lite | Pro | Chain | Enterprise |
|---|:-:|:-:|:-:|:-:|
| Users | 2 | 5 | Unlimited | Unlimited |
| Branches | 1 | Unlimited | Unlimited | Unlimited |
| Kiorly orders (`kiorex_orders`) | :white_check_mark: | :white_check_mark: | :white_check_mark: | :white_check_mark: |
| Purchasing | | :white_check_mark: | :white_check_mark: | :white_check_mark: |
| Forecasting | | :white_check_mark: | :white_check_mark: | :white_check_mark: |
| Insurer claims | | add-on | :white_check_mark: | :white_check_mark: |
| Inter-branch transfers | | | :white_check_mark: | :white_check_mark: |
| Central price book | | | :white_check_mark: | :white_check_mark: |

<details>
<summary><b>Feature flags and safety controls</b></summary>

Flags are evaluated locally from the Kiorly snapshot with `@kiorly/contracts` (`GET /control/v1/flags/snapshot?product=kiorly-pharmacy`, polled every 30 s when `FLAGS_POLL_ENABLED=true`, cached in `FlagSnapshotCache`, refreshed by the signed `flag.changed` webhook). No snapshot means code defaults: ON, launch-locked OFF. Keys: `pharmacy.module`, `pharmacy.kiorex_orders`, `pharmacy.forecasting`, `pharmacy.insurer_claims`. OFF answers `403 FEATURE_DISABLED {key, scope}` and never hides data.

**Safety controls are never flags** (ADR-025): lot expiry, recall and quarantine blocks; Rx safety checks; pharmacist sign-off; controlled-substance log; consent enforcement; audit; tenant isolation; privileged MFA. A CI test fails if safety-path code references a flag. Table: [Docs/ADR_REFERENCE.md](ADR_REFERENCE.md).
</details>

### Stack versions (upgraded 20 Nov 2026)

| Layer | Version |
|---|---|
| Runtime | Node.js 26 LTS (`.nvmrc`), npm 11+, Lambda `nodejs24.x` |
| Language | TypeScript 6.0 |
| API | NestJS 12, `@nestjs/swagger` 12, Express 5, class-validator 0.15, jose 6, pdfkit 0.21 |
| Data | Prisma 7 (`prisma-client` generator, `@prisma/adapter-pg`), PostgreSQL 16 |
| Web | React 19, Vite 8, Tailwind CSS 4, TanStack Query 5, i18next 27, react-i18next 18 |
| Tooling | ESLint 9.39, typescript-eslint 8, Playwright 1.65, tsx, swc (test runner) |

Upgrade log, pinned items and what unblocks them: [Docs/OPERATIONS.md](OPERATIONS.md).

## Quick start

Prerequisites: Node 26 LTS (`nvm use`, see `.nvmrc`) and npm 11+, the workspace Postgres on `:5433` (see the workspace [README](https://github.com/mshall/kiorex-workspace)), and the sibling `../kiorex-contracts/dist-pack/kiorex-contracts-1.2.0.tgz`.

```bash
npm install
cp .env.example apps/api/.env        # DATABASE_URL points to kiorly_pharmacy on :5433; never commit .env
npm run prisma:generate -w api      # Prisma 7 client -> apps/api/src/generated (gitignored)
npm run db:setup                     # creates kiorly_pharmacy + kiorly_pharmacy_test, applies migrations
npm run seed -w api                  # synthetic catalogue + demo tenant (idempotent)
npm run dev                          # API :3100 + web :5190
```

| Service | URL | Notes |
|---|---|---|
| API | http://localhost:3100/api/v1 | `/health/live`, `/health/ready`, Swagger at `/docs`, machine API for Kiorly at `/marketplace/v1` |
| Web | http://localhost:5190 | proxies `/api` to 3100; language switch top right (Arabic is RTL) |
| Database | `127.0.0.1:5433` | `kiorly_pharmacy` (tests use `kiorly_pharmacy_test`) |

Demo users, passwords and what each sees: [Docs/TEST_DATA.md](TEST_DATA.md). `npm run seed:all` runs the base, demo and suite seeds; seeds are guarded (`DEMO_SEED_ALLOWED=true` and a non-production environment). To run beside Kiorly use `KIORLY_MODE=real` and the steps in [Docs/OPERATIONS.md](OPERATIONS.md).

## Tests

```bash
npm run typecheck            # api (prisma generate + tsc) + web
npm run lint                 # web (eslint + jsx-a11y)
npm test                     # api unit + e2e on the test DB, web locale parity and usage
npm run docs:check
npm run e2e -w web           # Playwright: golden flow, offline POS reconcile, axe a11y AR/EN
npm run openapi:export -w api   # writes Docs/openapi.json
```

| Suite | Count | Notes |
|---|---|---|
| API unit (`node:test`, `*.node.test.ts`) | **78 passing** (20 Nov 2026) | pure logic: FEFO, dose, safety engine, loyalty, aging, CSV, barcode |
| API e2e (`apps/api/test/*.e2e.test.ts`) | 20 files, real DB `kiorly_pharmacy_test` | includes `stop-ship`, `flags-off` (every flag OFF contract), `tenancy`, `ledger.property`, `mobile` |
| Web Playwright | 3 specs | golden flow, offline POS, axe AR/EN |
| Guards | `no-tax-authority.node.test.ts`, never-flag scan | fail CI on tax-authority or flag-on-safety-path code |

## Environment variables

Authoritative list in [`.env.example`](../.env.example) (dev defaults, never reuse in staging or production).

| Variable | Purpose | Default (dev) |
|---|---|---|
| `DATABASE_URL` | Postgres connection | workspace cluster, `kiorly_pharmacy` |
| `PORT`, `LISTEN_HOST`, `SWAGGER_ENABLED` | API listen address and Swagger | `3100`, local, on |
| `AUTH_MODE` | `local` (dev JWT) or `oidc` (Passport) | `local` |
| `OIDC_ISSUER` | Passport issuer when `oidc` | local Passport |
| `FLAGS_POLL_ENABLED`, `FLAGS_POLL_INTERVAL_MS` | Poll the Kiorly flag snapshot | off locally |
| `KIORLY_FLAGS_URL`, `KIORLY_PRODUCT_KEY`, `KIORLY_PRODUCT_SECRET` | Flag snapshot client (HMAC) | dev values from the workspace `INTEGRATION.md` |
| `KIORLY_MODE`, `KIORLY_BASE_URL` | Real link to Kiorly | `mock` |
| `PUSH_MODE`, `PSP_MODE`, messaging and storage modes | Provider adapters | `mock` |
| `DEMO_SEED_ALLOWED` | Allows the synthetic seeds | dev only |

## Folder map

```text
kiorly-pharmacy/
├── apps/
│   ├── api/         NestJS API: src/modules/*, auth, audit, outbox, kernel-adapter, platform/adapters
│   │   └── prisma/  FROZEN-v1 schema, 15 migrations, demo seeds
│   └── web/         React + Vite app, POS PWA, e2e/ (Playwright), locales/ (ar, en)
├── packages/shared  product constants, flag keys, safety controls (never-flags)
├── Docs/            hub, matrix, runbook, API, mobile contract, ADRs, assets/
├── infra/           OpenTofu (separate; nothing applied)
├── scripts/         docs check, db and seed helpers
└── vendor/          vendored @kiorly/contracts tarball
```

## Security notes

- **Tenant isolation** on every table (`orgId`) plus a guard; a schema smoke test asserts it.
- **Safety controls are DB-backed**: triggers and `CHECK`s for lot sellability and pharmacist sign-off, so a buggy service cannot bypass them.
- **Audit** on every stock, money and access change; append-only ledgers.
- **No PHI in logs or analytics**; the machine API never exposes controlled-substance data.
- **No secrets in git**: `.env` ignored; dev HMAC clients and demo passwords exist only in seeds and [Docs/TEST_DATA.md](TEST_DATA.md).
- **Mocks by default**: PSP, messaging, storage, push and Kiorly run on mock adapters until the go-live pass; real keys are listed under "Provider go-live" in [Docs/NEEDS_HUMAN.md](NEEDS_HUMAN.md).
- **No tax-authority integration** of any kind (ADR-011): receipts and exports carry VAT lines only.

## Glossary

| Term | Meaning |
|---|---|
| **FEFO** | First-expiring, first-out: the lot picked for a sale |
| **Lot** | A received batch with expiry; the unit of stock |
| **Controlled register** | Running log of controlled-substance movements with witness |
| **Witness** | A second active staff member who countersigns a controlled movement |
| **Standalone / Integrated** | Works alone, or connected to Kiorly orders |
| **Outbox** | Table written in the same transaction as a change, dispatched reliably to Kiorly |
| **Never-flag** | A safety control that no feature flag can switch off (ADR-025) |
| **NEEDS_HUMAN** | A decision, sign-off or credential only a person can provide |

## Where to read next

| Read | For |
|---|---|
| [Docs/README.md](README.md) | Documentation hub and the standalone-vs-integrated rules |
| [Docs/FEATURE_MATRIX.md](FEATURE_MATRIX.md) | The ten areas with files and tests |
| [Docs/OPERATIONS.md](OPERATIONS.md) | Kiorly registration, standalone operation, import, backup, offline POS |
| [Docs/API.md](API.md) · [Docs/openapi.json](openapi.json) | Conventions, auth modes, machine and webhook contracts |
| [Docs/MOBILE.md](MOBILE.md) | Backend contract for the Kiorly mobile app (design in progress) |
| [Docs/TEST_DATA.md](TEST_DATA.md) | Synthetic QA data, logins, reset |
| [Docs/NEEDS_HUMAN.md](NEEDS_HUMAN.md) | Open decisions, sign-offs, provider go-live |
| [Docs/ADR_REFERENCE.md](ADR_REFERENCE.md) | Binding ADRs and the ADR-025 safety controls |
| [Docs/pharmacy-cursor-build-sequence.md](pharmacy-cursor-build-sequence.md) | 57 build steps and progress tracker |
| [Docs/DESIGN_NOTES_FROM_2025.md](DESIGN_NOTES_FROM_2025.md) | Entity ideas harvested from the 2025 prototypes |

## Rules and contributing

Conventional Commits with requirement IDs (for example `feat(pos): KPPOS02 split payments`). Run `npm run typecheck && npm test && npm run docs:check` first. See `.cursor/rules/pharmacy.mdc` and the workspace `CLAUDE.md`. Stop and ask a human for prices, VAT or refund policy that is not specified, clinical wording, marking a launch gate satisfied, production credentials, and breaking a published contract. No push to `main` without review; **no AWS deploys until the founder says so**.

## Brand ("Kiorly Pharmacy by Kiorly")

Palette, typography and logo come from the shared Kiorly brand kit (`_brand/` in the workspace), vendored into `apps/web/src/brand` (tokens, Tailwind preset, `KiorlyLogo`, shared primitives in `ui-kit.tsx`: PageHeader, StatCard, StatusChip, EmptyState, FormField, Stepper, Skeleton, ThemeToggle). The product line is `KIORLY_PRODUCT = "pharmacy"`: Pharmacy Green `#16A34A` recolours the right chevron, the Y of KIORLY and the whole word Pharmacy; Indigo stays the primary action colour. `brand-bridge.css` maps the shadcn-style HSL variables onto the brand tokens (light and designed dark; theme = light/dark/system via `kx-theme`). Jost and IBM Plex Sans Arabic are bundled with `@fontsource`. Never redraw the logo. Before and after screenshots: `_docs/ui-review/` (`node apps/web/scripts/ui-shots.mjs before|after`).

<div align="center"><sub>Private repository. Part of Kiorly v2: <img src="assets/kiorly-lockup.svg" alt="Kiorly" height="14"></sub></div>


---

## Status and documentation (1 Dec 2026)

Kiorly Pharmacy (NestJS, Prisma, React).

| Area | Status |
|---|---|
| eRx intake, signature verification, trust gate | **BUILT**, **OFF** (`ERX_SIGNATURE_VERIFY`, `ERX_TRUST_ENFORCE`); verifies against `ERX_TRUSTED_JWKS_URLS` or a pinned JWKS; controlled medicines never pass |
| Validity default 14 days, per-tenant setting | **BUILT** (`ERX_VALIDITY_DAYS_DEFAULT`, `settings.erx_validity`) |
| Consent registry adapter | **BUILT**, `CONSENT_MODE=real` with `CONSENT_REGISTRY=kiorex`; double is a local HTTP server, **UNVERIFIED** against live Kiorly |
| Patient identity, passport scan | **BUILT**; shared phone no longer attaches a different person |
| Purchase-order approval tiers (E27) | **BUILT**, **OFF** by default (per-org policy `PUT /purchasing/po-approval-policy`, permission `po.approve`); when on, a PO cannot be sent before the tier's number of different people approved it, the creator never counts, editing voids approvals; 3 e2e tests |
| Three-way match (E27) | **BUILT**, read-only and advisory: `GET /purchasing/purchase-orders/:id/match` (ordered vs received vs invoiced) |
| Shared engines package | **BUILT**: the tier decision and the match logic come from `@kiorly/engines` (vendored tarball, ADR-099) |
| Tenant isolation sweep (E03) | **BUILT**: `test/tenant-isolation-sweep.e2e.test.ts`, 2 tenants, every one of the ~370 OpenAPI routes (read, write, list, export, print, by id, Kiorly machine API) called as tenant B with ids and markers of tenant A; fails on any leak or any changed row of A; detector-sensitivity check included. Found and fixed two 500s (unknown webhook kind, POS lookup without code) |
| Ledger invariants (E31) | **BUILT**: `test/ledger-invariants.e2e.test.ts` (supplier ledger, customer credit, POS, cash drawer: exact 2-decimal money, balance == sum of entries, replays and concurrent duplicates post once, limits under concurrency). Found and fixed a real race: concurrent voids or returns of one sale double-restocked and double-refunded (now serialised on the sale row) |
| Clinical rule approval (E22) | **BUILT**, **OFF** by default (per-org policy `PUT /clinical/kb/approval-policy`); when on, a tenant rule fires only with an APPROVED version, a licensed pharmacist who is not the author approves, v2 drafts do not replace v1 until approved; permission `safety.rule.approve` (locked); built-in and global rules unaffected; additive migration. Not clinically reviewed: approvers must be named by the pharmacy |
| Inbound inbox and dead-letter (E46) | **BUILT**, **OFF** (launch-locked flag `pharmacy.inbound_inbox`): Kiorly order intake records retry state, dead-letters after 5 transient failures, `GET /ops/inbox` and audited org-scoped `POST /ops/inbox/replay` (permission `inbox.replay`, owner). eRx intake and lifecycle handlers deliberately untouched |
| Audit tamper-evidence (E48) | **BUILT**: sealed hash-chain checkpoints over the append-only audit log, `POST /audit/seal`, `GET /audit/verify` (permission `audit.verify`, owner); detects changed, removed and back-dated rows in sealed ranges; rows after the last seal are reported as unsealed; no scheduled seal yet |
| SLO and burn-rate alert (E50) | **BUILT**: process-local request stats middleware, `GET /ops/slo` (`audit.read`), multi-window burn-rate from `@kiorly/engines`; this process only, one hour, not fleet availability; no alert delivery or OpenTelemetry |
| Policy parity (E02) | **BUILT** as tests only: live RBAC compared with the `@kiorly/engines` policy for every role x permission (and overrides, cross-tenant), plus a route inventory that fails when a new route has neither `@Public` nor `@Perm`; 41 signed-in-only routes are pinned, not re-audited. The live RBAC is not replaced |
| Price-list approval (E24) | **BUILT**, **OFF** by default (per-org policy `PUT /catalogue/price-approvals/policy`, permission `price.approve`); when on, `POST /catalogue/prices/bulk` parks the change, a different approver applies it, the requester never can; additive migration |
| Idempotency under concurrent duplicates (E25) | **BUILT** as tests: 25 concurrent Kiorly order deliveries, 20 concurrent offline syncs and a 90-request POS storm create exactly one effect each; local single-process Postgres, not a real-environment load test |
| Layered configuration (E07) | **BUILT**, nothing reads it yet: `GET/PUT/DELETE /config/...`, global (code, lockable) > org > branch via `@kiorly/engines` configResolver, 4 registered keys, additive table |
| Consent parity (E19) | **BUILT** as a parity test only: Pharmacy `ConsentService` decisions equal the engine `ConsentLedger` for grant, revoke, expiry, purpose and tenant separation; no new sharing path was added |
| Containers | API image and web image run as a non-root user (web: nginx-unprivileged, port 8080); built and run locally |
| Deployment state | kx-test runs API image `47d2696` (1 Dec 2026, additive migrations through `config_entries`, healthy); not deployed anywhere else |
| Tests (last reported) | unit 399, e2e 389 (1 Dec 2026, local throwaway Postgres); web 112 (30 Nov). The engine changes above are on kx-test with every new flag and policy OFF; not exercised signed in |

Run and test: see the sections above.

Labels: **BUILT** (code and tests pushed), **FIXTURE_TESTED** (local mocks or fixtures only), **SIMULATED** (built-in simulator), **OFF** (flag or mode keeps it disabled), **UNVERIFIED** (needs a human, vendor, regulator or counsel). This service runs on kx-test only (1 Dec 2026); there is no pilot or production deployment. Diagram atlas (system, eRx, Lab, Radiology, provider config, identity, environments): `kiorex-v2/_docs/handbook/02_Architecture_and_Diagrams.md`. Handoff and remaining work: `kiorex-v2/_docs/LLM_HANDOFF.md` (section 12 and later). Go-live checklist: `kiorex-v2/_docs/LAUNCH_PREPARATION_GUIDE.md`.
