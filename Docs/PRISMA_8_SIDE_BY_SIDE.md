# Prisma 7 and Prisma 8 side by side (W476 pilot, 26 Dec 2026)

Prisma 7 stays the runtime client and the migration owner. Prisma 8 only reads the same `apps/api/prisma/schema.prisma` and emits a contract. Nothing here writes to a database and no migration history changes.

| What | Command or file |
|---|---|
| Prisma 7 CLI (generate, migrate) | `prisma7` (package `@prisma/prisma7` 7.10.1), config `apps/api/prisma7.config.ts` |
| Prisma 8 CLI (contract only) | `prisma` (8.0.1), config `apps/api/prisma.config.ts` (`prisma7Schema` reads `prisma/schema.prisma`) |
| Emit the contract | `npm run prisma8:emit -w api` (also part of `npm run prisma:generate -w api`); output `apps/api/src/generated/prisma8/` (gitignored) |
| Pilot test | `apps/api/test/prisma8-side-by-side.e2e.test.ts`: Prisma 8 reads a row Prisma 7 wrote and the reverse (Supplier) |

Rules
- Never run `prisma db sign`, `prisma db migrate` or `prisma migration plan` from the Prisma 8 config against a shared, TEST or LIVE database: the per-database hand-over is a founder gate. Use `prisma7 migrate deploy` for migrations as before.
- Never call `npx prisma` for Prisma 7 commands: use `prisma7`. The CI `prisma-pin` check runs with major 8 (the local `prisma` is the Prisma 8 CLI).
- Differences to remember: Prisma 8 returns `Decimal` as `BigNumber` and `@db.Date` as ISO strings; `take/skip` are `limit/offset`; the Prisma 7 error codes (`P2002`) do not exist.
- The container image (`apps/api/Dockerfile`) keeps its own isolated `prisma@7.10.1` for `migrate deploy`; it is untouched.
- Plan for the other repos: Clinic `_docs/runbooks/PRISMA_8_ROLLOUT_PLAN.md`.
