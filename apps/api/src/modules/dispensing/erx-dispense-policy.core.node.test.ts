import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { erxPartialFillOf, partialFillViolation, rxExpired } from "./erx-dispense-policy.core";

describe("E16 eRx dispense policy (pure)", () => {
  const lines = [{ id: "a", quantity: 10, qtyDispensed: 0 }, { id: "b", quantity: 4, qtyDispensed: 2 }];
  it("policy defaults to ALLOW for missing or unknown values", () => {
    for (const s of [null, undefined, {}, { erxPartialFill: "nope" }, { erxPartialFill: 3 }]) assert.equal(erxPartialFillOf(s), "ALLOW");
    assert.equal(erxPartialFillOf({ erxPartialFill: "DENY" }), "DENY");
  });
  it("ALLOW never refuses", () => assert.equal(partialFillViolation("ALLOW", lines, new Map([["a", 1]])), null));
  it("a dispensing covering every remaining balance is not partial", () => {
    const full = new Map([["a", 10], ["b", 2]]);
    assert.equal(partialFillViolation("DENY", lines, full), null);
    assert.equal(partialFillViolation("REASON_REQUIRED", lines, full), null);
  });
  it("a missing line or a short line is partial: DENY refuses, REASON_REQUIRED needs a non-blank reason", () => {
    const short = new Map([["a", 10]]);
    assert.equal(partialFillViolation("DENY", lines, short, "reason"), "PARTIAL_NOT_PERMITTED");
    assert.equal(partialFillViolation("REASON_REQUIRED", lines, short), "PARTIAL_REASON_REQUIRED");
    assert.equal(partialFillViolation("REASON_REQUIRED", lines, short, "  "), "PARTIAL_REASON_REQUIRED");
    assert.equal(partialFillViolation("REASON_REQUIRED", lines, short, "Short supply"), null);
  });
  it("expiry compares instants; no validUntil never expires", () => {
    const now = new Date("2026-12-02T12:00:00Z");
    assert.equal(rxExpired(new Date("2026-12-02T11:59:59Z"), now), true);
    assert.equal(rxExpired(new Date("2026-12-02T12:00:01Z"), now), false);
    assert.equal(rxExpired(null, now), false);
  });
});
