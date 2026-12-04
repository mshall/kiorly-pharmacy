import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { alignmentUnits, pdc } from "./care.core";
import { isRefillText } from "./refill-requests.service";

describe("P03 sync and adherence", () => {
  it("short fill to the sync date, rounded up", () => {
    assert.deepEqual(alignmentUnits([{ drugId: "a", dailyUnits: 2 }, { drugId: "b", dailyUnits: 0.5 }], "2027-03-10", "2027-03-21"), [{ drugId: "a", days: 11, units: 22 }, { drugId: "b", days: 11, units: 6 }]);
    assert.equal(alignmentUnits([{ drugId: "a", dailyUnits: 1 }], "2027-03-10", "2027-03-01")[0]!.units, 0);
  });
  it("PDC: full coverage, a gap, an early refill carried over, no fills", () => {
    assert.equal(pdc([{ on: "2027-01-01", units: 30 }, { on: "2027-01-31", units: 30 }], 1, "2027-01-01", "2027-03-01"), 100);
    assert.equal(pdc([{ on: "2027-01-01", units: 30 }, { on: "2027-02-15", units: 30 }], 1, "2027-01-01", "2027-03-16"), 80); // 60 of 75 days
    assert.equal(pdc([{ on: "2027-01-01", units: 30 }, { on: "2027-01-20", units: 30 }], 1, "2027-01-01", "2027-02-28"), 100); // early refill carries over
    assert.equal(pdc([], 1, "2027-01-01", "2027-02-28"), null);
  });
});

describe("P04 refill reply words", () => {
  it("English, Arabic and colloquial words and the digit 1; anything else is not a request", () => {
    for (const s of ["Refill please", "جدد العلاج", "عايز تجديد", "إعادة صرف", "1", "١"]) assert.ok(isRefillText(s), s);
    for (const s of ["thanks", "شكرا", "", undefined]) assert.ok(!isRefillText(s), String(s));
  });
});

import { checkServiceValues } from "./services.core";
describe("P05 service values (plausibility only)", () => {
  it("blood pressure, glucose, review and counselling", () => {
    assert.deepEqual(checkServiceValues("BLOOD_PRESSURE", { systolic: 130, diastolic: 85, pulse: 72 }), { ok: true, values: { systolic: 130, diastolic: 85, pulse: 72, arm: undefined } });
    assert.deepEqual(checkServiceValues("BLOOD_PRESSURE", { systolic: 80, diastolic: 120 }), { ok: false, problems: ["DIASTOLIC_NOT_BELOW_SYSTOLIC"] });
    assert.deepEqual(checkServiceValues("GLUCOSE", { mgdl: 5 }), { ok: false, problems: ["GLUCOSE_IMPLAUSIBLE", "GLUCOSE_TIMING_REQUIRED"] });
    assert.equal(checkServiceValues("MEDICATION_REVIEW", { medicinesReviewed: 9, issues: ["duplicate NSAID"] }).ok, true);
    assert.deepEqual(checkServiceValues("COUNSELLING", { topics: [] }), { ok: false, problems: ["TOPICS_REQUIRED"] });
  });
});
