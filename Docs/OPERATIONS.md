# Operations: runbook and upgrade notes

Runbook, upgrades and toolchain notes. Deployment: DEPLOYMENT.md.

> Consolidated 1 Dec 2026 from 2 documents; the earlier files stay in git history. Status labels are unchanged.

## Contents

1. Kiorly Pharmacy - Kiorly integration runbook
2. Upgrade notes: dependencies and toolchain (20 Nov 2026)

---

## Kiorly Pharmacy - Kiorly integration runbook

_Former file: `Docs/OPERATIONS.md`_

- **Ports**: API 3100 (`/api/v1`; Kiorly machine API `/marketplace/v1`), web 5190. Dev DB `kiorly_pharmacy` on :5433.
- **Register Kiorly** for a tenant: owner `POST /api/v1/kiorly-orders/integration/clients {kiorlyBaseUrl}` -> `{key, secret, webhookSecret}` (shown once); give key/secret to Kiorly ops (`/admin/partners`) and set the webhook secret on the Kiorly registration. Dev: `npm run seed` registers `kx_dev_pharmacy_client` (INTEGRATION.md).
- **Run against Kiorly**: `KIORLY_MODE=real KIORLY_BASE_URL=http://localhost:4000 FLAGS_POLL_ENABLED=true KIORLY_PRODUCT_KEY=ff_kiorly-pharmacy_dev KIORLY_PRODUCT_SECRET=ff_dev_secret_change_me`.
- **Stuck events**: `OutboxEvent.status=FAILED` after 8 attempts -> fix the cause (Kiorly 4xx/5xx in `lastError`) and set `status=PENDING, nextAttemptAt=now`; Kiorly de-duplicates on eventId.
- **Common failures**: Kiorly 401 INVALID_CLIENT (wrong key/secret or deactivated client), 400 RAW_BODY_REQUIRED (a proxy or duplicate `content-type` header broke body parsing), 403 FEATURE_DISABLED (`pharmacy.kiorly_orders` OFF for the org; org-scope flags use `Tenant.id`).

### Standalone operation

- **Mode**: a new pharmacy (`POST /onboarding/signup`) starts STANDALONE. To connect Kiorly later: Settings > General > mode INTEGRATED, then register the client as above. Switching back to STANDALONE stops order ingest and outbox events immediately; existing data is kept.
- **Local setup**: Postgres :5433, `npm run migrate:deploy -w api`, then `npm run seed:all` (base + demo + suite seeds; guarded: needs `DEMO_SEED_ALLOWED=true` and a non-production env). `seed:suite` is re-runnable and step-wise (markers in `Tenant.settings.suiteSteps`).
- **Roles matrix**: Settings > Roles shows every permission per role. Owner edits create `RolePermissionOverride` rows (cached 15 s); the OWNER role and locked safety permissions cannot be changed; "reset" removes overrides.
- **Import**: Settings > Data (or `POST /admin/import/{kind}` with CSV; `GET /admin/import/{kind}/template`). Kinds: drugs, stock (opening stock), customers, suppliers. Body `{csv, dryRun}`: `dryRun` defaults to true (validate only); send `dryRun:false` to commit.
- **Backup / export**: `GET /admin/export` (full JSON bundle) and `GET /admin/export/{entity}` (CSV). This is an application-level export; database backups (PITR, snapshots) remain an infrastructure task.
- **Notifications centre**: alerts (low stock, expiry, cold chain, refills due, overdue payables, open controlled discrepancies) are generated every 15 minutes by the jobs module and on demand (`POST /notifications/scan`).
- **Controlled substances**: every movement writes `ControlledRegisterEntry` (running balance). Adjustments, write-offs, returns, count variances and transfers of controlled drugs need a witness (a different active staff member's credentials). Periodic audits via `POST /controlled/audits` create discrepancy records that must be resolved with a reason.
- **Clinical knowledge base**: a built-in starter dataset plus tenant rules (`/clinical/kb`). It is synthetic: a licensed pharmacist must review it before clinical use (NEEDS_HUMAN).
- **Offline POS**: queued sales sync via `/pos/sync`; promotions and loyalty redemption are not applied offline.

---

## Upgrade notes: dependencies and toolchain (20 Nov 2026)

_Former file: `Docs/OPERATIONS.md`_

Everything was moved to the latest stable release one logical group at a time (toolchain, build/test tooling, backend libraries, NestJS, Prisma, frontend), with typecheck + lint + unit/e2e tests after each group and a full run at the end. Nothing was silenced with casts or `ts-ignore`. Nothing was deployed or applied (infra edits are validated with `tofu validate` / `tofu fmt` only).

### Versions, before -> after

| Area | Before | After |
|---|---|---|
| Node.js | `>=22` (CI 22, Lambda `nodejs22.x`) | **26 LTS** (`.nvmrc`, `engines >=26`, CI `node-version-file`, `Dockerfile.seed` on `lambda/nodejs:26`, Lambda `nodejs24.x`) |
| npm | 11.x | `engines npm >=11` (npm 12 also installs the lockfile cleanly) |
| TypeScript | 5.7.3 | 6.0.3 |
| NestJS (common/core/platform-express/testing) | 10.4.22 | 12.5.1 |
| `@nestjs/swagger` / `@nestjs/cli` / `@nestjs/schematics` | 7.4.2 / 10.4.9 / 10.2.3 | 12.1.2 / 12.0.15 / 12.0.16 |
| Prisma (client, CLI) | 6.19.3 | 7.10.1 (+ `@prisma/adapter-pg` 7.10.1, `pg` 8.23) |
| React / React DOM | 18.3.1 | 19.3.1 |
| Vite / `@vitejs/plugin-react` | 6.4.6 / 4.7.0 | 8.3.8 / 6.3.0 |
| Tailwind CSS | 3.4.19 (+ autoprefixer) | 4.3.5 (`@tailwindcss/postcss`, autoprefixer removed) |
| TanStack Query | 5.108 | 5.108.1 (already latest) |
| i18next / react-i18next | 24.2 / 15.7 | 27.2 / 18.0 |
| ESLint | 9.39 | 9.39 (pinned) |
| `eslint-plugin-react-hooks` | 5.2 | 7.1 (React Compiler rules on) |
| typescript-eslint / globals | 8.18 -> 8.73 / 15 -> 17 | |
| class-validator / jose / dotenv / pdfkit / fast-check | 0.14 / 5.10 / 16 / 0.20 / 3.23 | 0.15.1 / 6.2.18 / 18 / 0.21 / 4.10 |
| `@types/node` / `@types/express` | 22 / 4 | 26 / 5 |
| Playwright / axe | 1.65 / 4.14 | unchanged (already latest) |
| GitHub Actions | checkout v4/v6, setup-node v4, github-script v7, trivy 0.28.0, setup-tflint v4, setup-opentofu v1 | checkout v7, setup-node v7, github-script v9, trivy v0.36.0, setup-tflint v6, setup-opentofu v2 |
| OpenTofu / providers | 1.13.9, aws 6.73, random 3.9, archive 2.8 | already latest (constraints unchanged; `tofu validate` + `fmt -check` pass with `nodejs24.x`) |

Tests after the upgrade: 78 unit + 160 e2e, 24 web unit, 8 Playwright; `npm audit` reports 0 vulnerabilities; OpenAPI regeneration shows no semantic drift; `npm ci` from a clean clone works (vendored tarballs intact).

### Pinned / blocked (and what unblocks it)

| Item | Pinned at | Why | Unblocks when |
|---|---|---|---|
| TypeScript | 6.0.3 (latest is 7.0.2, the native compiler) | `typescript-eslint` 8.73 peers `typescript <6.1`, `@nestjs/swagger` 12 peers `^5.5 \|\| ^6`, `@nestjs/cli` 12 ships `~6.0`; the Prisma generator and Nest decorator metadata path are not validated on 7 | typescript-eslint, Nest CLI/swagger declare TS 7 support; then bump and re-run typecheck + build |
| Prisma | 7.10.1 (8.0.0 is only a release candidate) | no stable 8 yet | Prisma 8 GA: bump `prisma`, `@prisma/client`, `@prisma/adapter-pg` together and re-read the migration guide |
| PostgreSQL in CI | `postgres:18-alpine` | W226: matches the highest RDS-offered major (18.7); production RDS stays on 16 until the upgrade runbook cutover | founder/infra decision to move RDS to 18 |
| `@kiorly/contracts` | 1.6.0 tarball in `vendor/` | vendored on purpose; owned by `kiorly-contracts` | republish from `kiorly-contracts`, replace the tarball, `npm install` |
| ESLint / `@eslint/js` | 9.39.x (latest 10.15 / 10.0.1) | `eslint-plugin-jsx-a11y` 6.10.2 (latest) peers `eslint ^3..^9` | jsx-a11y publishes ESLint 10 support, then bump both |

### What changed in the code (and why)

- **TypeScript 6**: removed deprecated `baseUrl`; `tsconfig.build.json` now sets `rootDir: ./src` and keeps `tsBuildInfoFile` inside `dist/` (otherwise `nest build` deletes `dist/` and then emits nothing because the build-info says "up to date").
- **NestJS 12** (core packages are ESM-only; the CommonJS app loads them through `require(esm)`, fine on Node 26): `@types/express` 5; class-validator 0.15 (was held at 0.14 until swagger 12 because swagger 7 blocked hoisting it); the raw request body for HMAC verification now comes from `NestFactory.create(AppModule, { rawBody: true })` / `createNestApplication({ rawBody: true })` instead of a `verify` hook (removed from the body-parser option type).
- **Test runner**: API tests run under `@swc-node/register` (as before in pharmacy; lab moved off `tsx`). `tsx` converts ESM-only Nest packages to a second CJS copy, which broke `instanceof StreamableFile` (PDF downloads returned JSON). Production uses `node dist/main.js` and is unaffected.
- **Prisma 7**: `generator client` is now `prisma-client` (`output = ../src/generated/prisma`, `moduleFormat = "cjs"`; the directory is gitignored and created by `npm run prisma:generate -w api`, which `typecheck`/`build` already run); datasource URL moved to `apps/api/prisma.config.ts`; the runtime uses the `pg` driver adapter through `src/prisma/pg-adapter.ts`, which translates the Prisma-style URL parameters (`schema`, `connection_limit`, `connect_timeout`, `pool_timeout`) and keeps `sslmode=no-verify` working; all imports moved from `@prisma/client` to the generated client; `Prisma.Decimal.Value` -> `DecimalValue` (in `src/common/money.ts`); `Prisma.dmmf` in the schema smoke test replaced with `Prisma.ModelName` and `<Model>ScalarFieldEnum`. `prisma migrate dev` no longer generates, so `db:migrate` runs `prisma generate` after it. All migrations apply to an empty database and `prisma migrate diff` reports no difference. `Dockerfile.seed` installs `prisma@7.10.1` and ships `prisma.config.ts`. The CLI's transitive `effect` (ReDoS advisory, exact-pinned by `@prisma/config`) is overridden to 3.22.5 in the root `package.json`.
- **React 19 / react-hooks 7**: the new purity and set-state-in-effect rules were fixed in code (lazy `useState` initialisers for `Date.now()`, state derived during render instead of effects, `.then` instead of sync `setState` in effect callbacks, a loop instead of a reassigned closure variable in the donut chart). Pages that call `useTranslation().t` as a plain function type now use i18next's `TFunction`.
- **Tailwind 4**: ran the official upgrade tool, kept the brand preset through `@config`, fixed one over-eager codemod (`variant="outline"` had been rewritten to `outline-solid`). Visual/axe checks via Playwright pass.
- **Playwright**: ports and database are now overridable (`PHARMACY_E2E_API_PORT/PHARMACY_E2E_WEB_PORT`) so the suite can run beside a dev stack. The axe suite had real violations that are now fixed (HBars `ul role=img` -> `div`, sidebar group label contrast, `aria-controls` pointing to panels that do not exist).
- **lab OpenAPI script**: `tsc` 6 refuses file arguments next to a `tsconfig.json`; the script passes `--ignoreConfig --types node`.
### Things to know before deploying (not done here)

- `Dockerfile.seed` was edited but the image could not be built in this session (Docker daemon was not running); build it once before the next seed deploy.
- Prisma 7 + `pg` verifies TLS certificates; the seed Lambda URL uses `sslmode=no-verify`, the API in AWS needs either the same or the RDS CA bundle via `NODE_EXTRA_CA_CERTS`.
- The new `nodejs24.x` Lambda runtime passes `tofu validate` with provider 6.73; confirm it is available in `eu-central-1` before the next apply.
- Standalone Prisma Accelerate URLs are not supported by the driver adapter (not used here).


## Marketplace and control-plane outage (service separation, stage 1)

Last-known-good flag cache (the shared `@kiorly/flag-snapshot` consumer, vendored slim pack in `vendor/`, wired in `apps/api/src/feature-flags/pharmacy-flag-snapshot.factory.ts`; env clamps and the health status in `flag-lkg.ts`): the last control-plane snapshot is stored in `FlagSnapshotCache` (our own database), verified again on restore (signature and product), and served while the control plane or marketplace is down.
- `KIORLY_FLAGS_LKG_MAX_AGE_MS` (default 86400000, range 60 s to 30 d): inside this age the cache is served as is. Past it (only when `FLAGS_POLL_ENABLED=true`) every launch-locked flag is forced OFF until a fresh snapshot arrives; other flags keep their cached value and an OFF never turns ON. A time-boxed restriction that lapses while the cache is unconfirmed stays in force.
- `KIORLY_FLAGS_MAX_STALE_MS` (AH-C4 G4) is the same bound and wins when set (`0` = no bound); `KIORLY_FLAGS_GATE_SATISFIED_MAX_STALE_MS` (opt-in, unset everywhere, founder decision D4) lets an already-satisfied, non-MFA launch-locked flag stay open up to that longer age. One mechanism: the expired view closes held launch-locked flags, never opens anything, and never turns an administrator OFF back ON.
- Anti-rollback (V20.2 s11): a validly signed snapshot with a LOWER version than the applied one is refused (`rejectedRollback` in the flag meta, last good copy kept; equal version is idempotent). A deliberate reset of the origin's version counter needs the operator override `KIORLY_FLAGS_ACCEPT_VERSION_RESET=kiorly-pharmacy` (logged).
- No snapshot and no cache: code defaults, launch-locked flags OFF. Never fail open.
- Accepted with the shared consumer (W240): a persisted copy is trusted only when it verifies with `KIORLY_PRODUCT_SECRET` (without the secret it is ignored and the service starts cold, D-PHA-1); an OFF whose expiry had already passed at the last confirmation stays OFF while the cache is unconfirmed (D-PHA-2). `KIORLY_FLAGS_URL` still holds the FULL snapshot URL and is the only switch that makes the cache managed; the shared reader's other switches (`KIORLY_FLAGS_HOLD_EXPIRED_OFF`, `KIORLY_FLAGS_LOCAL_OFF`, `KIORLY_CONTROL_PLANE_URL`, ...) are not read.
- `KIORLY_FLAGS_FETCH_TIMEOUT_MS` (default 5000) bounds each poll; a failing control plane is retried with backoff (5 s doubling to 5 min). Webhook-triggered refreshes always try.
- State and counters (versions, ages, counts; no organisation or person data) are in the internal `GET /health/ready` answer under `flagCache`, and state changes are logged.
- Drill: `src/feature-flags/flag-lkg.node.test.ts` starts a control plane, kills it, restarts the product, and asserts the decisions stay the same; a cold start without cache keeps launch-locked OFF.

Marketplace API calls go through a circuit breaker (`src/common/outbound-breaker.ts`, `KIORLY_MP_BREAKER_THRESHOLD` default 5, `KIORLY_MP_BREAKER_OPEN_MS` default 30000): breakers `marketplace.outbox` (webhook delivery pauses while open, rows keep their attempt budget, one row probes after the cool-down), `.rx-verify`, `.leads`, `.funnel`, `.connect`, `.statement`, `.reference-feed`. Every caller already had a timeout and a graceful fallback (stay PENDING, retry later, "could not be reached"); the breaker makes it fail at once instead of waiting. State is in `marketplaceBreakers` of the same health answer.
