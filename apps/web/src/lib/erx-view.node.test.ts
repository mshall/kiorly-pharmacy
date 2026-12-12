import { test } from "node:test";
import assert from "node:assert/strict";
import { overallFromVerdicts, VERDICT_KEYS, verdictTone, cleanScan, remainingNote } from "./erx-view.ts";

const all = (v: "PASS" | "FAIL" | "UNKNOWN") => Object.fromEntries(VERDICT_KEYS.map((k) => [k, { verdict: v }]));
test("green only when all eight pass", () => {
  assert.equal(overallFromVerdicts(all("PASS")), "GREEN");
  assert.equal(overallFromVerdicts({ ...all("PASS"), timestampEvidence: { verdict: "UNKNOWN" } }), "AMBER");
  assert.equal(overallFromVerdicts({}), "AMBER");
  assert.equal(overallFromVerdicts({ ...all("PASS"), lifecycleStatus: { verdict: "FAIL" } }), "RED");
});
test("tones and helpers", () => {
  assert.equal(verdictTone("UNKNOWN"), "warn");
  assert.equal(cleanScan("  abc  "), "abc");
  assert.equal(remainingNote("x"), "THIS_PHARMACY_ONLY");
});
