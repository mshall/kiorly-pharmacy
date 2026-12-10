import { test } from "node:test";
import assert from "node:assert/strict";
import type { fiActionCenter, fiMetrics } from "@kiorex/engines";
import { alreadyCounted, briefingPeriod, monthsBefore, projectMonths, simulateFromRecords } from "./fi.planning";

const action = (id: string, status: string, ...ids: string[]) => ({ id, status, measurement: { sources: ids.map((sourceId) => ({ sourceType: "invoice", sourceId })) } }) as unknown as fiActionCenter.ActionItem;

test("a source record counts toward one verified action only", () => {
  const second = action("b", "MEASURED", "i2", "i1");
  assert.equal(alreadyCounted(second, [action("a", "VERIFIED", "i1"), second]), "a");
  assert.equal(alreadyCounted(second, [action("a", "COMPENSATED", "i1"), second]), null, "a compensated result no longer counts");
  assert.equal(alreadyCounted(second, [action("a", "VERIFIED", "i9"), second]), null);
});

test("a briefing covers complete days only", () => {
  assert.deepEqual(briefingPeriod("daily", "2026-03-01"), { from: "2026-02-28", to: "2026-02-28" });
  assert.deepEqual(briefingPeriod("weekly", "2026-03-01"), { from: "2026-02-22", to: "2026-02-28" });
});

test("incomplete cost records give no variable cost, and bad input is refused", () => {
  const scope = { orgRef: "o", currency: "EGP", from: "2026-03-01", to: "2026-03-10" };
  const facts = [{ kind: "REVENUE_BOOKED", amountMinor: 10_000, currency: "EGP" }] as unknown as fiMetrics.FiFact[];
  const full = { status: "complete", asOf: "2026-03-10" } as const;
  const r = simulateFromRecords({ facts, coverage: { REVENUE_BOOKED: full, DISCOUNT: full, DIRECT_COST: { status: "partial", asOf: "2026-03-10" } } }, scope, { change: { type: "PRICE", priceMinor: 12_000 }, assumptions: { capacityUnits: 5, noShowBps: 0, fixedCostMinor: 0 } });
  assert.deepEqual([r.status, r.missing, r.baselineSources.variableCostPerUnitMinor, r.baselineInputs.periodDays], ["UNSUPPORTED", ["variableCostPerUnitMinor"], "UNKNOWN", 10]);
  for (const bad of [{ change: { type: "MAGIC" } }, { change: { type: "PRICE", priceMinor: "12" } }, { change: { type: "NO_SHOW", noShowBps: 1 }, assumptions: { capacityUnits: -1 } }]) {
    assert.throws(() => simulateFromRecords({ facts, coverage: {} }, scope, bad), RangeError);
  }
});

test("month-by-month: last year's shape only with twelve complete months; the backtest says how far off the past was", () => {
  const history = monthsBefore("2027-03-15").map((m, i) => ({ month: m.month, units: m.month === "2026-04" ? 200 : 100 + (i % 2) * 10 }));
  const baseline = { currency: "EGP", asOf: "2027-03-15", periodDays: 31, priceMinor: 1000, demandUnits: 100, capacityUnits: null, noShowBps: null, variableCostPerUnitMinor: 400, fixedCostMinor: 0, settlementDelayDays: null };
  const full = projectMonths(history, { baselineInputs: baseline }, { type: "PRICE", priceMinor: 1200 }, 3);
  assert.deepEqual(full.periods.map((p) => p.month), ["2027-03", "2027-04", "2027-05"]);
  assert.equal(full.seasonality, "LAST_YEAR");
  assert.ok(full.periods[1]!.demandUnits! > full.periods[0]!.demandUnits!);
  assert.equal(full.backtest!.months, 11);
  const gappy = projectMonths(history.map((h, i) => (i < 11 ? { ...h, units: null } : h)), { baselineInputs: baseline }, { type: "PRICE", priceMinor: 1200 }, 2);
  assert.equal(gappy.seasonality, "NOT_ENOUGH_HISTORY");
  assert.equal(gappy.backtest, null);
  assert.throws(() => projectMonths(history, { baselineInputs: baseline }, { type: "PRICE", priceMinor: 1 }, 13), RangeError);
});
