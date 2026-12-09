import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { codeDigest, codeMatches, localMinutes, newHandoverCode, sequenceRun } from "./delivery.core";

describe("P02/S25 delivery core", () => {
  it("handover codes are 4 digits, stored as a digest bound to the order", () => {
    const c = newHandoverCode();
    assert.match(c, /^\d{4}$/);
    const d = codeDigest("o1", c);
    assert.ok(codeMatches("o1", c, d));
    assert.ok(!codeMatches("o2", c, d));
    assert.ok(!codeMatches("o1", c === "0000" ? "0001" : "0000", d));
  });
  it("local minutes follow the market time zone", () => {
    assert.equal(localMinutes(new Date("2027-01-15T08:30:00Z"), "Africa/Cairo"), 10 * 60 + 30);
    assert.equal(localMinutes(new Date("2027-01-15T08:30:00Z"), "Asia/Riyadh"), 11 * 60 + 30);
  });
  const branch = { lat: 30.0444, lng: 31.2357 };
  const near = (id: string, dLat: number, extra: object = {}) => ({ id, lat: branch.lat + dLat, lng: branch.lng, windowFrom: null, windowTo: null, priority: 0, ...extra });
  it("without a branch location nothing is planned (MANUAL, order kept)", async () => {
    const r = await sequenceRun({ lat: null, lng: null }, [near("a", 0.02), near("b", 0.01)], 600);
    assert.deepEqual([r.order, r.basis], [["a", "b"], "MANUAL"]);
  });
  it("orders are sequenced by the shared planner (ESTIMATED); unlocated orders go last with a reason", async () => {
    const r = await sequenceRun(branch, [near("far", 0.06), { ...near("noloc", 0), lat: null, lng: null }, near("near", 0.01), near("mid", 0.03)], 600);
    assert.equal(r.basis, "ESTIMATED");
    assert.deepEqual(r.order, ["near", "mid", "far", "noloc"]);
    assert.deepEqual(r.unplanned, [{ id: "noloc", reason: "NO_LOCATION" }]);
    assert.ok((r.plannedMinutes ?? 0) > 0);
  });
  it("a run built just before midnight is still sequenced nearest-first when no stop has a window", async () => {
    const r = await sequenceRun(branch, [near("far", 0.06), near("near", 0.01)], 1435);
    assert.deepEqual([r.basis, r.order, r.unplanned], ["ESTIMATED", ["near", "far"], []]);
    assert.ok((r.plannedMinutes ?? 0) > 0);
  });
  it("a window the driver cannot reach is reported, never silently dropped", async () => {
    const r = await sequenceRun(branch, [near("a", 0.01), near("late", 0.02, { windowFrom: 400, windowTo: 420 })], 600);
    assert.deepEqual(r.order, ["a", "late"]);
    assert.deepEqual(r.unplanned.map((u) => u.id), ["late"]);
  });
});
