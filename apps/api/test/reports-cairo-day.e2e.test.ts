import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";

/**
 * Regression: report day/hour buckets must use the market (Africa/Cairo) calendar day.
 * Sale.soldAt / Prescription.receivedAt are `timestamp without time zone` columns holding UTC (Prisma), so the SQL
 * must tag them UTC first and then convert to Africa/Cairo. A plain date_trunc('day', "soldAt") uses the session
 * timezone (UTC) and a single AT TIME ZONE 'Africa/Cairo' re-interprets the stored UTC wall time as Cairo time.
 */
const DAY_SALES = [
  { at: "2026-12-16T23:30:00.000Z", total: "10.00", cairo: "2026-12-17" }, // winter UTC+2: 01:30 next day in Cairo
  { at: "2026-12-17T21:30:00.000Z", total: "5.00", cairo: "2026-12-17" }, // 23:30 same Cairo day
  { at: "2026-12-17T22:30:00.000Z", total: "7.00", cairo: "2026-12-18" }, // 00:30 next Cairo day
  { at: "2027-04-29T23:30:00.000Z", total: "20.00", cairo: "2027-04-30" }, // across the spring DST change: 02:30 in Cairo (UTC+3)
  { at: "2027-07-01T23:30:00.000Z", total: "30.00", cairo: "2027-07-02" }, // summer UTC+3: 02:30 next day in Cairo
];
const DAY_RX = [
  { at: "2026-12-16T23:30:00.000Z", cairo: "2026-12-17" },
  { at: "2026-12-17T22:30:00.000Z", cairo: "2026-12-18" },
  { at: "2027-04-29T23:30:00.000Z", cairo: "2027-04-30" },
];
const RANGE = `from=2026-12-16T00:00:00.000Z&to=2027-07-03T00:00:00.000Z`;

describe("Reports: sales-daily, sales-by-hour and rx-volume bucket by the Cairo local day", () => {
  let t: TestApp, f: Fixture;
  before(async () => {
    t = await bootApp();
    f = await seedTenant(t, { edition: "CHAIN" });
    for (const [i, s] of DAY_SALES.entries()) {
      await t.prisma.sale.create({ data: { orgId: f.orgId, branchId: f.branchId, idempotencyKey: `w79-day-${i}`, soldBy: f.users.cashier.id, soldAt: new Date(s.at), total: s.total, status: "COMPLETED" } });
    }
    for (const [i, r] of DAY_RX.entries()) {
      await t.prisma.prescription.create({ data: { orgId: f.orgId, branchId: f.branchId, source: "MANUAL_ENTRY", receivedAt: new Date(r.at) } });
    }
  });
  after(async () => { await t.close(); });

  const run = async (name: string, query: string) => {
    const r = await t.http.get(`/api/v1/reports/${name}?${query}&branchId=${f.branchId}`).set(auth(f.users.owner.token));
    assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body).slice(0, 300)}`);
    return r.body as { rows: Array<Record<string, unknown>> };
  };

  it("sales-daily reports each sale on its Cairo day (00:00-02:00 Cairo sales roll into the Cairo day, not the previous UTC day)", async () => {
    const r = await run("sales-daily", RANGE);
    assert.deepEqual(
      r.rows.map((x) => ({ day: x.day, sales: x.sales, gross: x.gross })),
      [
        { day: "2026-12-17", sales: 2, gross: "15.00" },
        { day: "2026-12-18", sales: 1, gross: "7.00" },
        { day: "2027-04-30", sales: 1, gross: "20.00" },
        { day: "2027-07-02", sales: 1, gross: "30.00" },
      ],
    );
  });

  it("sales-by-hour reports the Cairo wall-clock hour for the same instants (daily and hourly agree)", async () => {
    // The 23:30Z winter sale is 01:30 the next day in Cairo: day 2026-12-17 on sales-daily, hour 01:00 here.
    const winter = await run("sales-by-hour", "from=2026-12-16T23:00:00.000Z&to=2026-12-16T23:59:59.999Z");
    assert.deepEqual(winter.rows.map((x) => ({ hour: x.hour, sales: x.sales, gross: x.gross })), [{ hour: "01:00", sales: 1, gross: "10.00" }]);
    // Across the DST change and in summer (UTC+3), 23:30Z is 02:30 Cairo.
    const dst = await run("sales-by-hour", "from=2027-04-29T23:00:00.000Z&to=2027-04-29T23:59:59.999Z");
    assert.deepEqual(dst.rows.map((x) => ({ hour: x.hour, gross: x.gross })), [{ hour: "02:00", gross: "20.00" }]);
    const summer = await run("sales-by-hour", "from=2027-07-01T23:00:00.000Z&to=2027-07-01T23:59:59.999Z");
    assert.deepEqual(summer.rows.map((x) => ({ hour: x.hour, gross: x.gross })), [{ hour: "02:00", gross: "30.00" }]);
  });

  it("rx-volume buckets prescriptions by the Cairo local day", async () => {
    const r = await run("rx-volume", RANGE);
    assert.deepEqual(r.rows.map((x) => x.day), ["2026-12-17", "2026-12-18", "2027-04-30"]);
    assert.deepEqual(r.rows.map((x) => x.received), [1, 1, 1]);
    assert.deepEqual(r.rows.map((x) => x.manual), [1, 1, 1]);
  });
});
