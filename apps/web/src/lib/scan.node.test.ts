import assert from "node:assert/strict";
import { test } from "node:test";
import { SCAN_BUDGET_CHARS, SCAN_STEPS, fitsBudget, scaleTo } from "./scan";

test("scan budget leaves room inside the API's 1 MB intake bound", () => {
  assert.ok(SCAN_BUDGET_CHARS + 100_000 < 1024 * 1024);
  assert.equal(fitsBudget("x".repeat(SCAN_BUDGET_CHARS)), true);
  assert.equal(fitsBudget("x".repeat(SCAN_BUDGET_CHARS + 1)), false);
});
test("scaling keeps the aspect ratio and never enlarges", () => {
  assert.deepEqual(scaleTo(4000, 3000, 1600), { w: 1600, h: 1200 });
  assert.deepEqual(scaleTo(3000, 4000, 1000), { w: 750, h: 1000 });
  assert.deepEqual(scaleTo(800, 600, 1600), { w: 800, h: 600 });
});
test("each step is smaller than the one before", () => {
  for (let i = 1; i < SCAN_STEPS.length; i++) { assert.ok(SCAN_STEPS[i]![0] < SCAN_STEPS[i - 1]![0]); assert.ok(SCAN_STEPS[i]![1] <= SCAN_STEPS[i - 1]![1]); }
});
