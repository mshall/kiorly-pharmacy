import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decideCountLines, type CountLineWrite } from "./count-cas";

/** KUXF-05b POLICY-02: stock-count lines are compare-and-set on the counted value the writer saw, never last-write-wins. Synthetic fixtures only. */
const cur = (o: Record<string, number | null>) => new Map(Object.entries(o));
const w = (lotId: string, qtyCounted: number, baseQtyCounted?: number | null): CountLineWrite => ({ lotId, qtyCounted, ...(baseQtyCounted === undefined ? {} : { baseQtyCounted }) });

describe("W396 stock-count compare-and-set (pure)", () => {
  it("applies a first count (base null) and a recount from the value the writer saw", () => {
    const d = decideCountLines(cur({ a: null, b: 5 }), [w("a", 7, null), w("b", 6, 5)]);
    assert.deepEqual(d.conflicts, []); assert.deepEqual(d.missing, []);
    assert.deepEqual(d.apply.map((x) => [x.lotId, x.base, x.qtyCounted]), [["a", null, 7], ["b", 5, 6]]);
  });
  it("a stale base is a conflict that carries the current server value and is never applied (no last-write-wins)", () => {
    const d = decideCountLines(cur({ a: 9 }), [w("a", 7, 5)]);
    assert.deepEqual(d.apply, []);
    assert.deepEqual(d.conflicts, [{ lotId: "a", base: 5, current: 9, mine: 7 }]); assert.equal(d.ok, false);
  });
  it("an absent base means 'I saw it uncounted': it can never overwrite an already counted lot", () => {
    assert.equal(decideCountLines(cur({ a: 3 }), [w("a", 8)]).conflicts.length, 1);
    assert.equal(decideCountLines(cur({ a: null }), [w("a", 8)]).apply.length, 1);
  });
  it("a replay of an already applied line is a no-op, not a conflict (idempotent retry after a lost response)", () => {
    const d = decideCountLines(cur({ a: 7 }), [w("a", 7, null)]);
    assert.deepEqual(d.conflicts, []); assert.deepEqual(d.apply, []); assert.deepEqual(d.noop, ["a"]);
  });
  it("a lot that is not part of the count is reported as missing, never created", () => {
    const d = decideCountLines(cur({ a: null }), [w("zz", 1, null)]);
    assert.deepEqual(d.missing, ["zz"]); assert.deepEqual(d.apply, []); assert.equal(d.ok, false);
  });
  it("two lines for one lot in one request are refused as a conflict (order would decide the winner)", () => {
    const d = decideCountLines(cur({ a: null }), [w("a", 1, null), w("a", 2, null)]);
    assert.equal(d.conflicts.length, 1); assert.equal(d.ok, false);
  });
});
