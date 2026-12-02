<div align="center">

<img src="Docs/assets/pharmacy-lockup.svg" alt="Kiorly Pharmacy by Kiorex" height="84">

# Kiorly Pharmacy

**A complete pharmacy management system for Egypt and the region.**
Lot-accurate inventory, pharmacist-gated dispensing, a fast offline-tolerant POS, supplier automation and 32 reports. It runs fully on its own; connecting it to Kiorex is one optional setting.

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


</div>

> **Synthetic data only.** Demo logins, URLs and reset steps: [Docs/TEST_DATA.md](Docs/TEST_DATA.md) (DEV ONLY, blocked in production).
> **Demo data for manual testing** (personas, counts, click-path test scripts, role checklists): [DEMO_DATA.md](DEMO_DATA.md) (DEV ONLY).

---

Kiorly Pharmacy: point of sale, inventory, prescriptions, dispensing, finance and the Kiorex connection.

## Status and documentation (1 Dec 2026)

Kiorly Pharmacy (NestJS, Prisma, React).

| Area | Status |
|---|---|
| eRx intake, signature verification, trust gate | **BUILT**, **OFF** (`ERX_SIGNATURE_VERIFY`, `ERX_TRUST_ENFORCE`); verifies against `ERX_TRUSTED_JWKS_URLS` or a pinned JWKS; controlled medicines never pass |
| Validity default 14 days, per-tenant setting | **BUILT** (`ERX_VALIDITY_DAYS_DEFAULT`, `settings.erx_validity`) |
| Consent registry adapter | **BUILT**, `CONSENT_MODE=real` with `CONSENT_REGISTRY=kiorex`; double is a local HTTP server, **UNVERIFIED** against live Kiorex |
| Patient identity, passport scan | **BUILT**; shared phone no longer attaches a different person |
| Purchase-order approval tiers (E27) | **BUILT**, **OFF** by default (per-org policy `PUT /purchasing/po-approval-policy`, permission `po.approve`); when on, a PO cannot be sent before the tier's number of different people approved it, the creator never counts, editing voids approvals; 3 e2e tests |
| Three-way match (E27) | **BUILT**, read-only and advisory: `GET /purchasing/purchase-orders/:id/match` (ordered vs received vs invoiced) |
| Shared engines package | **BUILT**: the tier decision and the match logic come from `@kiorex/engines` (vendored tarball, ADR-099) |
| Tenant isolation sweep (E03) | **BUILT**: `test/tenant-isolation-sweep.e2e.test.ts`, 2 tenants, every one of the ~370 OpenAPI routes (read, write, list, export, print, by id, Kiorex machine API) called as tenant B with ids and markers of tenant A; fails on any leak or any changed row of A; detector-sensitivity check included. Found and fixed two 500s (unknown webhook kind, POS lookup without code) |
| Ledger invariants (E31) | **BUILT**: `test/ledger-invariants.e2e.test.ts` (supplier ledger, customer credit, POS, cash drawer: exact 2-decimal money, balance == sum of entries, replays and concurrent duplicates post once, limits under concurrency). Found and fixed a real race: concurrent voids or returns of one sale double-restocked and double-refunded (now serialised on the sale row) |
| Clinical rule approval (E22) | **BUILT**, **OFF** by default (per-org policy `PUT /clinical/kb/approval-policy`); when on, a tenant rule fires only with an APPROVED version, a licensed pharmacist who is not the author approves, v2 drafts do not replace v1 until approved; permission `safety.rule.approve` (locked); built-in and global rules unaffected; additive migration. Not clinically reviewed: approvers must be named by the pharmacy |
| Inbound inbox and dead-letter (E46) | **BUILT**, **OFF** (launch-locked flag `pharmacy.inbound_inbox`): Kiorex order intake records retry state, dead-letters after 5 transient failures, `GET /ops/inbox` and audited org-scoped `POST /ops/inbox/replay` (permission `inbox.replay`, owner). eRx intake and lifecycle handlers deliberately untouched |
| Audit tamper-evidence (E48) | **BUILT**: sealed hash-chain checkpoints over the append-only audit log, `POST /audit/seal`, `GET /audit/verify` (permission `audit.verify`, owner); detects changed, removed and back-dated rows in sealed ranges; rows after the last seal are reported as unsealed; no scheduled seal yet |
| SLO and burn-rate alert (E50) | **BUILT**: process-local request stats middleware, `GET /ops/slo` (`audit.read`), multi-window burn-rate from `@kiorex/engines`; this process only, one hour, not fleet availability; no alert delivery or OpenTelemetry |
| Policy parity (E02) | **BUILT** as tests only: live RBAC compared with the `@kiorex/engines` policy for every role x permission (and overrides, cross-tenant), plus a route inventory that fails when a new route has neither `@Public` nor `@Perm`; 41 signed-in-only routes are pinned, not re-audited. The live RBAC is not replaced |
| Price-list approval (E24) | **BUILT**, **OFF** by default (per-org policy `PUT /catalogue/price-approvals/policy`, permission `price.approve`); when on, `POST /catalogue/prices/bulk` parks the change, a different approver applies it, the requester never can; additive migration |
| Idempotency under concurrent duplicates (E25) | **BUILT** as tests: 25 concurrent Kiorex order deliveries, 20 concurrent offline syncs and a 90-request POS storm create exactly one effect each; local single-process Postgres, not a real-environment load test |
| Layered configuration (E07) | **BUILT**, nothing reads it yet: `GET/PUT/DELETE /config/...`, global (code, lockable) > org > branch via `@kiorex/engines` configResolver, 4 registered keys, additive table |
| Consent parity (E19) | **BUILT** as a parity test only: Pharmacy `ConsentService` decisions equal the engine `ConsentLedger` for grant, revoke, expiry, purpose and tenant separation; no new sharing path was added |
| Shared provider host (E30/E38/E47) | **BUILT**, **OFF**: `@kiorex/engines` `providers.ProviderHost` over Prisma (`provider_audit`, `provider_idempotency`, `provider_webhook_receipt`, `provider_settings`, additive migration; audit append-only); first caller is staff-app push (`KX_PROVIDER_HOST_PUSH` + `PROVIDERS_PUSH_ENABLED` + an explicit organisation setting via `PUT /providers/host/settings/push`, permission `providers.manage`); otherwise the existing sender runs unchanged. FIXTURE_TESTED (simulated adapter only), no real provider called |
| Containers | API image and web image run as a non-root user (web: nginx-unprivileged, port 8080); built and run locally |
| Deployment state | kx-test runs API image `47d2696` (1 Dec 2026, additive migrations through `config_entries`, healthy); not deployed anywhere else |
| Tests (last reported) | unit 399, e2e 389 (1 Dec 2026, local throwaway Postgres); web 112 (30 Nov). The engine changes above are on kx-test with every new flag and policy OFF; not exercised signed in |

Run and test: see the sections above.

Labels: **BUILT** (code and tests pushed), **FIXTURE_TESTED** (local mocks or fixtures only), **SIMULATED** (built-in simulator), **OFF** (flag or mode keeps it disabled), **UNVERIFIED** (needs a human, vendor, regulator or counsel). This service runs on kx-test only (1 Dec 2026); there is no pilot or production deployment. Diagram atlas (system, eRx, Lab, Radiology, provider config, identity, environments): `kiorex-v2/_docs/handbook/02_Architecture_and_Diagrams.md`. Handoff and remaining work: `kiorex-v2/_docs/LLM_HANDOFF.md` (section 12 and later). Go-live checklist: `kiorex-v2/_docs/LAUNCH_PREPARATION_GUIDE.md`.

## Documentation

| Document | What |
|---|---|
| [Docs/README.md](Docs/README.md) | Index of this repository's documents |
| [Docs/OVERVIEW.md](Docs/OVERVIEW.md) | Full overview that used to be this README |
| [Docs/PRODUCT_AREAS.md](Docs/PRODUCT_AREAS.md) | Catalogue import, eRx, connect wizard, identity, subscription |
| [Docs/OPERATIONS.md](Docs/OPERATIONS.md), [Docs/DEPLOYMENT.md](Docs/DEPLOYMENT.md) | Runbook, upgrades, deployment |
| [Docs/TESTING.md](Docs/TESTING.md), [Docs/TEST_DATA.md](Docs/TEST_DATA.md) | Testing and synthetic data |
| [Docs/API.md](Docs/API.md) | API |
| [Docs/NEEDS_HUMAN.md](Docs/NEEDS_HUMAN.md) | Items only a human can close |
| [Workspace handbook](https://github.com/mshall/kiorex-workspace/blob/main/_docs/README.md) | Ecosystem documentation: 12-document handbook with diagrams, five PDFs, Phase 0 verdict |
