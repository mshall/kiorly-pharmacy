import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/** The dashboard trend counts real sales per market day for this branch only, voided excluded, quiet days are real zeros. Synthetic data only. */
describe("dashboard trend", () => {
  let t: TestApp, f: Fixture, other: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); other = await seedTenant(t); });
  after(async () => { await t.close(); });
  const sell = async (fx: Fixture, drugId: string) => {
    const r = await t.http.post("/api/v1/pos/sales").set(auth(fx.users.cashier.token)).send({ idempotencyKey: key(), lines: [{ drugId, quantity: 1 }], payments: [{ method: "CASH", amount: "50.00" }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return (r.body.sale?.id ?? r.body.id) as string;
  };
  it("sums per day, scoped to the organisation, with zeros for quiet days", async () => {
    for (const fx of [f, other]) { const d = await seedDrug(t, fx); await receive(t, fx, { drugId: d.id }); await openShift(t, fx); }
    const drug = await t.prisma.drug.findFirstOrThrow({ where: { orgId: f.orgId } });
    const a = await sell(f, drug.id), b = await sell(f, drug.id);
    await t.prisma.sale.update({ where: { id: b }, data: { soldAt: new Date(Date.now() - 3 * 86_400_000) } });
    const otherDrug = await t.prisma.drug.findFirstOrThrow({ where: { orgId: other.orgId } });
    await sell(other, otherDrug.id);
    const r = await t.http.get(`/api/v1/dashboard/trend?days=14&branchId=${f.branchId}`).set(auth(f.users.owner.token));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.sales.length, 14); assert.equal(r.body.previous.length, 14); assert.equal(r.body.labels.length, 14);
    assert.deepEqual([r.body.sales[13], r.body.sales[10]], [50, 50], JSON.stringify(r.body));
    assert.equal(r.body.sales.reduce((x: number, y: number) => x + y, 0), 100, "the other organisation's sale is not counted");
    assert.ok(r.body.sales.filter((n: number) => n === 0).length >= 10, "quiet days are zeros");
    assert.ok(a);
  });
});
