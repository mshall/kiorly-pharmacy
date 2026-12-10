import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { marketDay, marketDayStart } from "./dates";

const CAIRO = "Africa/Cairo";
describe("market day boundaries", () => {
  it("a Cairo day starts at Cairo midnight, not UTC midnight", () => {
    assert.equal(marketDayStart("2026-12-10", CAIRO).toISOString(), "2026-12-09T22:00:00.000Z");
    assert.equal(marketDay(new Date("2026-12-09T22:00:00Z"), CAIRO), "2026-12-10");
    assert.equal(marketDay(new Date("2026-12-09T21:59:59Z"), CAIRO), "2026-12-09");
  });
  it("each day starts exactly where the previous one ends, across a year with both daylight saving changes", () => {
    for (let i = 0; i < 366; i++) {
      const day = new Date(Date.UTC(2027, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
      const start = marketDayStart(day, CAIRO);
      assert.equal(marketDay(start, CAIRO), day, day);
      assert.notEqual(marketDay(new Date(start.getTime() - 1), CAIRO), day, day);
    }
  });
  it("zones behind and far ahead of UTC", () => {
    assert.equal(marketDayStart("2026-12-10", "Pacific/Pago_Pago").toISOString(), "2026-12-10T11:00:00.000Z");
    assert.equal(marketDayStart("2026-12-10", "Pacific/Kiritimati").toISOString(), "2026-12-09T10:00:00.000Z");
  });
});
