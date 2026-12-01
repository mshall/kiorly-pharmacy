// E26 Inventory (Phase 0 estimate-engine test pass): the last units of stock under concurrent sale, retries and cross-organisation access.
// Real Postgres and the real Nest app (same harness as pos.e2e). Properties: stock never goes negative without an approver, the lot projection always
// equals the ledger, the same idempotency key sells once, and another organisation can neither see nor sell this organisation's lot.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, key, ledgerOnHand, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("E26 stock under concurrency", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); await openShift(t, f, "100.00"); await openShift(t, g, "100.00"); });
  after(async () => { await t.close(); });
  const sell = (fx: Fixture, drugId: string, quantity: number, idem = key()) =>
    t.http.post("/api/v1/pos/sales").set(auth(fx.users.cashier.token)).send({ idempotencyKey: idem, lines: [{ drugId, quantity }], payments: [{ method: "CASH", amount: String(quantity * 10) + ".00" }] });

  it("8 parallel sales of 1 unit against a lot of 5: exactly 5 succeed, 3 are refused, stock ends at 0 and equals the ledger", async () => {
    const drug = await seedDrug(t, f, { price: "10.00" });
    const lot = await receive(t, f, { drugId: drug.id, quantity: 5 });
    const res = await Promise.all(Array.from({ length: 8 }, () => sell(f, drug.id, 1)));
    const ok = res.filter((r) => r.status === 201).length;
    const refused = res.filter((r) => r.body?.code === "INSUFFICIENT_STOCK").length;
    assert.deepEqual([ok, refused], [5, 3], `statuses: ${res.map((r) => `${r.status}:${r.body?.code ?? ""}`).join(" ")}`);
    const row = await t.prisma.stockLot.findUniqueOrThrow({ where: { id: lot.id } });
    assert.equal(row.qtyOnHand, 0);
    assert.equal(await ledgerOnHand(t.prisma, lot.id), 0);
  });

  it("the same idempotency key sent 6 times in parallel sells once and takes one unit", async () => {
    const drug = await seedDrug(t, f, { price: "10.00" });
    const lot = await receive(t, f, { drugId: drug.id, quantity: 10 });
    const idem = key();
    const res = await Promise.all(Array.from({ length: 6 }, () => sell(f, drug.id, 1, idem)));
    assert.ok(res.every((r) => r.status === 201 || r.status === 200), res.map((r) => `${r.status}:${r.body?.code ?? ""}`).join(" "));
    assert.equal(new Set(res.map((r) => r.body.sale?.id)).size, 1, "more than one sale created for one key");
    assert.equal(await ledgerOnHand(t.prisma, lot.id), 9);
    assert.equal((await t.prisma.stockLot.findUniqueOrThrow({ where: { id: lot.id } })).qtyOnHand, 9);
  });

  it("another organisation cannot sell this organisation's drug, and stock is unchanged", async () => {
    const drug = await seedDrug(t, f, { price: "10.00" });
    const lot = await receive(t, f, { drugId: drug.id, quantity: 4 });
    const r = await sell(g, drug.id, 1);
    assert.ok(r.status >= 400 && r.status < 500, `status ${r.status}`);
    assert.equal(await ledgerOnHand(t.prisma, lot.id), 4);
  });
});
