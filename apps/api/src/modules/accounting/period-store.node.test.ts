import { test } from "node:test";
import assert from "node:assert/strict";
import { toPeriodRef, nextTransitionHash, PERIOD_TRANSITION_GENESIS } from "./period-store";

test("toPeriodRef maps a period row to the engine PeriodRef (local dates as YYYY-MM-DD)", () => {
  const ref = toPeriodRef({ id: "p1", kind: "MONTH", state: "OPEN", localStart: new Date("2027-01-01T00:00:00Z"), localEnd: new Date("2027-01-31T00:00:00Z") });
  assert.deepEqual(ref, { id: "p1", kind: "MONTH", state: "OPEN", localStart: "2027-01-01", localEnd: "2027-01-31" });
});

test("nextTransitionHash is deterministic, 64 hex, and chains from the previous hash", () => {
  const t = { id: "t1", orgId: "o1", actorId: "a1", action: "CLOSE", entityType: "AccountingPeriod", entityId: "p1", meta: { x: 1 }, at: new Date("2027-02-01T00:00:00Z") };
  const h1 = nextTransitionHash(PERIOD_TRANSITION_GENESIS, t);
  assert.match(h1, /^[0-9a-f]{64}$/);
  assert.equal(h1, nextTransitionHash(PERIOD_TRANSITION_GENESIS, { ...t }));
  assert.notEqual(h1, nextTransitionHash("f".repeat(64), t));
  assert.equal(PERIOD_TRANSITION_GENESIS, "0".repeat(64));
});
