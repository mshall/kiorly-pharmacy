// Longitudinal simulation (V4.3 99): six synthetic months of buying, selling, returns and expenses through the public API, then the financial and
// stock views must agree with each other month by month and in total. Seeded, so a failure repeats. Synthetic data only.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

const day = 86_400_000;
const cents = (s: string) => Math.round(Number(s) * 100);
let seed = 7;
const random = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };

describe("six months of trading", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); await openShift(t, f); });
  after(async () => { await t.close(); });
  const owner = () => auth(f.users.owner.token);

  it("revenue, cost, margin and stock reconcile for every month and for the whole period", async () => {
    const drugs = [] as { id: string; price: number }[];
    for (const [price, cost] of [[100, "30.00"], [50, "40.00"], [75, "20.00"]] as const) {
      const d = await seedDrug(t, f, { price: `${price}.00` });
      await receive(t, f, { drugId: d.id, quantity: 500, unitCost: cost });
      drugs.push({ id: d.id, price });
    }
    const months: { from: Date; to: Date }[] = [];
    let sold = 0, returned = 0;
    for (let m = 5; m >= 0; m--) {
      const at = new Date(Date.now() - (m * 30 + 3) * day);
      months.push({ from: new Date(at.getTime() - day), to: new Date(at.getTime() + day) });
      for (let n = 0; n < 6; n++) {
        const drug = drugs[random(drugs.length)]!, quantity = 1 + random(4);
        const sale = await t.http.post("/api/v1/pos/sales").set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), lines: [{ drugId: drug.id, quantity }], payments: [{ method: "CASH", amount: `${drug.price * quantity}.00` }] });
        assert.equal(sale.status, 201, JSON.stringify(sale.body));
        sold += quantity;
        const saleId: string = sale.body.sale?.id ?? sale.body.id;
        assert.ok(saleId, JSON.stringify(sale.body));
        await t.prisma.sale.update({ where: { id: saleId }, data: { soldAt: at } });
        if (n === 0) {
          const full = (await t.http.get(`/api/v1/pos/sales/${saleId}`).set(owner())).body;
          const back = await t.http.post(`/api/v1/pos/sales/${saleId}/returns`).set(owner()).send({ lines: [{ saleLineId: full.lines[0].id, quantity: 1 }], reason: "changed mind", refundMethod: "CASH" });
          assert.ok(back.status < 300, JSON.stringify(back.body));
          returned += 1;
          await t.prisma.saleReturn.updateMany({ where: { saleId }, data: { createdAt: at } });
        }
      }
    }
    const overview = async (from: Date, to: Date) => (await t.http.get(`/api/v1/finance/overview?branchId=${f.branchId}&from=${from.toISOString()}&to=${to.toISOString()}`).set(owner())).body;
    const whole = { from: new Date(Date.now() - 200 * day), to: new Date(Date.now() + day) };
    const total = await overview(whole.from, whole.to);
    const sum = { gross: 0, revenueNet: 0, cogs: 0, grossMargin: 0 };
    for (const month of months) {
      const o = await overview(month.from, month.to);
      assert.equal(cents(o.sales.revenueNet) - cents(o.cogs), cents(o.grossMargin), "margin is revenue less cost, every month");
      sum.gross += cents(o.sales.gross); sum.revenueNet += cents(o.sales.revenueNet); sum.cogs += cents(o.cogs); sum.grossMargin += cents(o.grossMargin);
    }
    // each month rounds VAT on its own, so months and the whole period may differ by a minor unit per month
    const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) <= months.length, `${what}: ${a} vs ${b}`);
    assert.equal(sum.gross, cents(total.sales.gross));
    near(sum.revenueNet, cents(total.sales.revenueNet), "revenue"); near(sum.cogs, cents(total.cogs), "cost"); near(sum.grossMargin, cents(total.grossMargin), "margin");
    const byProduct = (await t.http.get(`/api/v1/finance/margin?by=product&branchId=${f.branchId}&from=${whole.from.toISOString()}&to=${whole.to.toISOString()}`).set(owner())).body as { marginAfterReturns: string }[];
    near(byProduct.reduce((a, r) => a + cents(r.marginAfterReturns), 0), cents(total.grossMargin), "margin by product after returns");
    const onHand = await t.prisma.stockLot.aggregate({ where: { orgId: f.orgId }, _sum: { qtyOnHand: true } });
    assert.equal(onHand._sum.qtyOnHand, 1500 - sold + returned, "stock on hand is what was received less sold plus returned");
    const moved = await t.prisma.stockMovement.aggregate({ where: { orgId: f.orgId, type: { notIn: ["RESERVE", "RELEASE_RESERVATION"] } }, _sum: { qtyDelta: true } });
    assert.equal(moved._sum.qtyDelta, onHand._sum.qtyOnHand, "the movement ledger adds up to the stock");
  });
});
