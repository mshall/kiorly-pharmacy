import { test } from "node:test";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluate, predict, type DemandDay, forecastSpread } from "./forecast.core";

const series = (n: number, units: (i: number) => number, available: (i: number) => boolean = () => true): DemandDay[] =>
  Array.from({ length: n }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 4) + i * 86_400_000).toISOString().slice(0, 10), units: available(i) ? units(i) : 0, available: available(i) }));

describe("forecast evaluation", () => {
  it("keeps a baseline when the more complex method does not beat it", () => {
    const e = evaluate(series(60, () => 5));
    assert.equal(e.status, "EVALUATED");
    assert.equal(e.reason, "BEST_BASELINE");
    assert.equal(e.scores.find((s) => s.method === e.selected)!.baseline, true);
    assert.equal(e.scores.find((s) => s.method === "NAIVE")!.mae, 0);
  });

  it("chooses the weekday method only when the history shows a weekly pattern that the baselines miss", () => {
    const e = evaluate(series(84, (i) => (i % 7 === 0 ? 20 : 2)));
    assert.equal(e.selected, "WEEKDAY_AVERAGE_4");
    assert.equal(e.reason, "CANDIDATE_BEATS_BASELINES");
    const cand = e.scores.find((s) => s.method === "WEEKDAY_AVERAGE_4")!;
    assert.ok(e.scores.filter((s) => s.baseline).every((s) => cand.mae! < s.mae!));
  });

  it("does not learn zero demand from days with no stock", () => {
    const s = series(60, () => 4, (i) => i < 30 || i >= 45);
    const e = evaluate(s);
    assert.equal(e.censoredDays, 15);
    assert.equal(e.adjustedDailyMean, 4);
    assert.equal(e.rawDailyMean, 3);
    assert.equal(predict("MOVING_AVERAGE_28", s.slice(0, 45), s[45]!.date), 4);
  });

  it("says so when there is not enough history, or nothing was sold", () => {
    assert.equal(evaluate(series(20, () => 3)).status, "INSUFFICIENT_HISTORY");
    assert.equal(evaluate(series(60, () => 0)).selected, null);
    assert.equal(predict("NAIVE", [], "2026-01-01"), null);
  });
});

test("the forecast range comes from the chosen method's backtest error and is unknown without one", () => {
  const e = { selected: "NAIVE", scores: [{ method: "NAIVE", mae: 2 }] } as unknown as Parameters<typeof forecastSpread>[0];
  assert.equal(forecastSpread(e, 16), 8);
  assert.equal(forecastSpread({ selected: null, scores: [] } as unknown as typeof e, 16), null);
});
