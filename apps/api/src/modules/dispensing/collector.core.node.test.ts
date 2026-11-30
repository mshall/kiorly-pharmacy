import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { collectorViolation, passportLast4 } from "./collector.core";

const base = { recipientKind: null, collectorName: null, collectorRelationship: null, collectorIdLast4: null };
describe("collector rule at hand-over", () => {
  it("the patient (default) never needs a collector, controlled or not", () => {
    assert.equal(collectorViolation(true, base), null);
    assert.equal(collectorViolation(true, { ...base, recipientKind: "PATIENT" }), null);
  });
  it("a collector or delivery recipient needs name and relationship, for every medicine", () => {
    for (const kind of ["COLLECTOR", "DELIVERY_RECIPIENT"]) {
      assert.equal(collectorViolation(false, { ...base, recipientKind: kind }), "COLLECTOR_DETAILS_REQUIRED");
      assert.equal(collectorViolation(false, { ...base, recipientKind: kind, collectorName: "Sara", collectorRelationship: " " }), "COLLECTOR_DETAILS_REQUIRED");
      assert.equal(collectorViolation(false, { ...base, recipientKind: kind, collectorName: "Sara", collectorRelationship: "daughter" }), null);
    }
  });
  it("a CONTROLLED medicine also needs the collector's ID (last 4)", () => {
    const s = { ...base, recipientKind: "COLLECTOR", collectorName: "Sara", collectorRelationship: "daughter" };
    assert.equal(collectorViolation(true, s), "COLLECTOR_ID_REQUIRED");
    assert.equal(collectorViolation(true, { ...s, collectorIdLast4: "1234" }), null);
    assert.equal(collectorViolation(true, { ...s, recipientKind: "DELIVERY_RECIPIENT" }), "COLLECTOR_ID_REQUIRED");
  });
  it("passport numbers keep only the last 4 characters", () => {
    assert.equal(passportLast4("a12 345-678"), "5678"); assert.equal(passportLast4("12"), null); assert.equal(passportLast4("ab#cdef"), null);
  });
});
