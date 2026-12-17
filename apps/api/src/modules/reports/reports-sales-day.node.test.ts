import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ReportsService, reportDay } from "./reports.service";
import { ExtraReports } from "./reports-extra";
import { marketDay } from "../../common/dates";
import type { PrismaService } from "../../prisma/prisma.service";

const CAIRO = "Africa/Cairo";
const from = new Date("2026-12-16T00:00:00.000Z");
const to = new Date("2027-07-03T00:00:00.000Z");
const params = { orgId: "org-1", branchId: "branch-1", from, to };

/** Captures a tagged-template raw query and replies with canned rows. */
function fakePrisma(reply: (sql: string) => unknown[]) {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const $queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join("$");
    calls.push({ sql, values });
    return reply(sql);
  };
  return { prisma: { $queryRaw } as unknown as PrismaService, calls };
}

describe("sales-daily buckets by the Cairo local day, matching sales-by-hour", () => {
  it("buckets the stored UTC instant through UTC then Africa/Cairo (a single AT TIME ZONE would be a no-op on the naive UTC column)", async () => {
    const { prisma, calls } = fakePrisma(() => [
      { day: new Date("2026-12-17T00:00:00.000Z"), sales: 1n, gross: "10.00", vat: "1.00", discount: "0.00", cash: "10.00" },
    ]);
    const svc = new ReportsService(prisma, { run: async () => null } as unknown as ExtraReports);
    const report = await svc.run("sales-daily", params);
    assert.equal(calls.length, 1);
    const sql = calls[0]!.sql;
    // The sale must go from the column's UTC wall time to Cairo wall time before the calendar day is taken.
    assert.ok(sql.includes(`(s."soldAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Cairo'`), sql);
    assert.ok(!/date_trunc\('day',\s*s\."soldAt"\)/.test(sql), "no session-timezone day truncation left");
    // from/to still filter the stored instant, unchanged.
    assert.ok(sql.includes(`s."soldAt" >= $`) && sql.includes(`s."soldAt" <= $`), sql);
    assert.deepEqual(calls[0]!.values.slice(0, 5), ["org-1", from, to, "branch-1", "branch-1"]);
    assert.deepEqual(report.rows, [{ day: "2026-12-17", sales: 1, gross: "10.00", vat: "1.00", discount: "0.00", cash: "10.00" }]);
  });

  it("reportDay keeps the calendar date Prisma's pg adapter returns (Date at 00:00 UTC) and accepts raw YYYY-MM-DD text", () => {
    assert.equal(reportDay(new Date("2026-12-17T00:00:00.000Z")), "2026-12-17");
    assert.equal(reportDay("2026-12-17"), "2026-12-17");
    assert.equal(reportDay("2026-12-17T00:00:00.000Z"), "2026-12-17");
  });

  it("expected Cairo days for the boundary instants (the same day the SQL expression produces)", () => {
    // 23:30 UTC in winter (UTC+2) is 01:30 the next day in Cairo.
    assert.equal(marketDay(new Date("2026-12-16T23:30:00.000Z"), CAIRO), "2026-12-17");
    assert.equal(reportDay(new Date("2026-12-17T00:00:00.000Z")), "2026-12-17");
    // A summer instant (UTC+3) at 23:30 UTC is 02:30 the next day.
    assert.equal(marketDay(new Date("2027-07-01T23:30:00.000Z"), CAIRO), "2027-07-02");
    // Across the 2027 spring DST change: 23:30 UTC on 29 Apr is already 02:30 on 30 Apr in Cairo.
    assert.equal(marketDay(new Date("2027-04-29T23:30:00.000Z"), CAIRO), "2027-04-30");
    assert.equal(reportDay(new Date("2027-04-30T00:00:00.000Z")), "2027-04-30");
  });
});

describe("other report day/hour buckets use the same UTC -> Cairo conversion on naive UTC columns", () => {
  it("sales-by-hour reads Cairo wall-clock hour, not the stored UTC hour", async () => {
    const { prisma, calls } = fakePrisma(() => [{ hour: 1, sales: 1n, gross: "10.00" }]);
    const extra = new ExtraReports(prisma, {} as never, {} as never, {} as never, {} as never);
    const report = await extra.run("sales-by-hour", params);
    assert.ok(report);
    const sql = calls[0]!.sql;
    assert.ok(sql.includes(`EXTRACT(HOUR FROM (s."soldAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Cairo')`), sql);
    assert.deepEqual(report.rows, [{ hour: "01:00", sales: 1, gross: "10.00" }]);
  });

  it("rx-volume buckets prescriptions by Cairo local day", async () => {
    const { prisma, calls } = fakePrisma(() => [
      { day: new Date("2026-12-17T00:00:00.000Z"), received: 1n, manual: 1n, scan: 0n, erx: 0n, transfer: 0n, dispensed: 0n, rejected: 0n },
    ]);
    const extra = new ExtraReports(prisma, {} as never, {} as never, {} as never, {} as never);
    const report = await extra.run("rx-volume", params);
    assert.ok(report);
    const sql = calls[0]!.sql;
    assert.ok(sql.includes(`("receivedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Cairo'`), sql);
    assert.ok(!/date_trunc\('day',\s*"receivedAt"\)/.test(sql), "no session-timezone day truncation left");
    assert.equal(report.rows[0]!.day, "2026-12-17");
    assert.equal(report.rows[0]!.received, 1);
  });
});
