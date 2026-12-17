import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";
import { marketDay, marketDayStart } from "../src/common/dates";

/**
 * Regression: the dashboard summary's salesTrend must bucket sale days by the market (Africa/Cairo) calendar day,
 * exactly like GET /dashboard/trend. Sale.soldAt is a `timestamp without time zone` column holding UTC (Prisma), so the
 * SQL must tag it UTC first and then convert to Africa/Cairo. A single AT TIME ZONE 'Africa/Cairo' re-interprets the
 * stored UTC wall time as if it were already Cairo time and shifts early-Cairo-morning sales into the previous day.
 */
describe("Dashboard summary: salesTrend buckets by the Cairo local day (UTC -> Cairo)", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); });
  after(async () => { await t.close(); });

  it("sales in the first Cairo hours land on their Cairo day, not the previous UTC day, and agree with /dashboard/trend", async () => {
    const today = marketDay(new Date());
    const startOfToday = marketDayStart(today); // Cairo 00:00 expressed as the UTC instant it happens
    // Cairo 00:30 today: in winter this is 22:30Z on the previous UTC day; in summer 21:30Z on the previous UTC day.
    const earlyToday = new Date(startOfToday.getTime() + 30 * 60_000);
    // Cairo 01:30 today: in winter exactly the reported case (2026-12-16T23:30Z -> 2026-12-17 in Cairo).
    const boundaryToday = new Date(startOfToday.getTime() + 90 * 60_000);
    // Cairo 02:00 today (in winter already the same UTC calendar day, still today in Cairo).
    const twoAmToday = new Date(startOfToday.getTime() + 120 * 60_000);
    // Cairo 23:30 yesterday: still yesterday in Cairo, and yesterday in UTC too (control that must not move).
    const lateYesterday = new Date(startOfToday.getTime() - 30 * 60_000);
    // The early sale really does sit on the previous UTC calendar day: only the UTC -> Cairo conversion puts it on `today`.
    assert.notEqual(earlyToday.toISOString().slice(0, 10), today, "test only discriminates when UTC day != Cairo day");

    const sell = (i: number, soldAt: Date, total: string) => t.prisma.sale.create({
      data: { orgId: f.orgId, branchId: f.branchId, idempotencyKey: `w82-cairo-${i}-${randomUUID()}`, soldBy: f.users.cashier.id, soldAt, total, status: "COMPLETED" },
    });
    await sell(0, earlyToday, "10.00");
    await sell(1, boundaryToday, "3.00");
    await sell(2, twoAmToday, "7.00");
    await sell(3, lateYesterday, "5.00");

    const r = await t.http.get(`/api/v1/dashboard?branchId=${f.branchId}`).set(auth(f.users.owner.token));
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    const salesTrend = r.body.salesTrend as Array<{ day: string; total: string }>;
    assert.deepEqual(salesTrend, [
      { day: marketDay(lateYesterday), total: "5.00" },
      { day: today, total: "20.00" },
    ], JSON.stringify(salesTrend));

    // The already-correct trend endpoint bins the same sales identically; labels end on today's Cairo day.
    const trend = await t.http.get(`/api/v1/dashboard/trend?days=14&branchId=${f.branchId}`).set(auth(f.users.owner.token));
    assert.equal(trend.status, 200, JSON.stringify(trend.body).slice(0, 300));
    assert.equal(trend.body.labels[13], today);
    assert.equal(trend.body.sales[13], 20, "today's Cairo total from /dashboard/trend");
    assert.equal(trend.body.sales[12], 5, "yesterday's Cairo total from /dashboard/trend");
    assert.equal(trend.body.counts[13], 3, "three sales on today's Cairo day");
  });
});
