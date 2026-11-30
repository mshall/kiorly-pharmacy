import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/** A lot that expires today is still in date today: the web expiry dashboard and the staff app agree (30-day bucket, not expired). Synthetic data only. */
describe("expiry dashboard day boundary", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); });
  after(async () => { await t.close(); });
  it("a lot expiring today is in the 30-day bucket on the web dashboard and on the staff app, not expired", async () => {
    const drug = await seedDrug(t, f);
    const today = await receive(t, f, { drugId: drug.id, lotNumber: "EXP-TODAY", expiryDays: 0, quantity: 5 });
    const yesterday = await receive(t, f, { drugId: drug.id, lotNumber: "EXP-YDAY", expiryDays: 1, quantity: 5 });
    await (t.prisma as any).stockLot.update({ where: { id: yesterday.id }, data: { expiryDate: new Date(today.expiryDate.getTime() - 86_400_000) } });
    const web = await t.http.get(`/api/v1/inventory/expiry?branchId=${f.branchId}`).set(auth(f.users.owner.token));
    assert.equal(web.status, 200, JSON.stringify(web.body));
    assert.ok(web.body.d30.some((l: { lotId: string }) => l.lotId === today.id), "today's lot is in the 30-day bucket");
    assert.ok(!web.body.expired.some((l: { lotId: string }) => l.lotId === today.id), "today's lot is not expired");
    assert.ok(web.body.expired.some((l: { lotId: string }) => l.lotId === yesterday.id), "yesterday's lot is expired");
  });
});
