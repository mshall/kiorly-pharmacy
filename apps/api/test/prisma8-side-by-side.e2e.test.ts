// W476 pilot: Prisma 7 (runtime client, owns migrations) and Prisma 8 (contract read from the same schema.prisma) run side by side on one database.
// Needs the emitted contract (`npm run prisma8:emit -w api`, done by CI and `npm run test:e2e`'s prerequisite step). Synthetic data only.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";

type Db = { orm: { public: Record<string, any> }; close(): Promise<void> };

describe("Prisma 8 side by side (pilot: Supplier leaf model)", () => {
  let t: TestApp, f: Fixture, db: Db, BigNumber: new (v: string) => unknown;
  before(async () => {
    t = await bootApp();
    f = await seedTenant(t);
    const { default: postgres } = await import("@prisma/orm-postgres/runtime");
    const { contractFromJson } = await import("@prisma/orm-postgres/static");
    ({ BigNumber } = await import("@prisma/orm-postgres/runtime") as any);
    const json = JSON.parse(readFileSync(join(__dirname, "../src/generated/prisma8/contract.json"), "utf8"));
    const url = new URL(process.env.DATABASE_URL!);
    url.searchParams.delete("schema"); // the Prisma-style `schema` query parameter is not a Postgres connection option
    db = postgres({ contract: contractFromJson(json), url: url.toString() }) as unknown as Db;
  });
  after(async () => { await db?.close(); await t.close(); });

  it("Prisma 8 reads a row written by Prisma 7 (strings, Int, Boolean, Decimal text) and filters by tenant", async () => {
    const row = await t.prisma.supplier.create({ data: { orgId: f.orgId, name: "W476 Supplier", leadTimeDays: 5, balance: "123.45", active: true } });
    const seen = await db.orm.public.Supplier.where({ orgId: f.orgId, name: "W476 Supplier" }).first();
    assert.ok(seen, "Prisma 8 must see the Prisma 7 row");
    assert.equal(seen.id, row.id);
    assert.equal(seen.leadTimeDays, 5);
    assert.equal(seen.active, true);
    assert.equal(String(seen.balance), "123.45");
    const other = await seedTenant(t);
    assert.equal(await db.orm.public.Supplier.where({ orgId: other.orgId, name: "W476 Supplier" }).first(), null, "no cross-tenant row");
  });

  it("Prisma 7 reads a row written by Prisma 8 (defaults applied by the database or contract, same table)", async () => {
    const made = await db.orm.public.Supplier.create({ id: `w476-${Date.now()}`, orgId: f.orgId, name: "W476 P8 Supplier", balance: new BigNumber("7.50"), rebatePct: new BigNumber("0"), rebateInLotCost: false, leadTimeDays: 2, active: true });
    const back = await t.prisma.supplier.findUnique({ where: { id: made.id } });
    assert.ok(back);
    assert.equal(back.name, "W476 P8 Supplier");
    assert.equal(back.balance.toString(), "7.5");
  });
});
