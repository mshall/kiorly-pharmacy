import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decideLifecycle, lifecycleBlock } from "./erx-lifecycle.core";

const rx = (o: Partial<Parameters<typeof decideLifecycle>[0]> = {}) => ({ status: "VALIDATED", erxState: null as string | null, anyDispensed: false, openDispensings: 0, ...o });

describe("eRx P3-1 lifecycle rules", () => {
  it("nothing dispensed: the status follows the event", () => {
    for (const status of ["RECEIVED", "VALIDATING", "VALIDATED"]) {
      assert.deepEqual(decideLifecycle(rx({ status }), "CANCELLED"), { action: "APPLY", erxState: "CANCELLED", status: "CANCELLED" });
      assert.deepEqual(decideLifecycle(rx({ status }), "SUPERSEDED"), { action: "APPLY", erxState: "SUPERSEDED", status: "SUPERSEDED" });
    }
  });
  it("an open (not completed) dispensing blocks and asks for review, so reservations are not forgotten", () => {
    assert.deepEqual(decideLifecycle(rx({ openDispensings: 2 }), "CANCELLED"), { action: "APPLY", erxState: "CANCELLED", status: "CANCELLED", needsReview: true, reviewReason: "ERX_OPEN_DISPENSING_BLOCKED" });
  });
  it("a completed dispense is never rewritten: status kept, review raised (cancel and supersede, partial and full)", () => {
    for (const status of ["PARTIALLY_DISPENSED", "DISPENSED"]) for (const kind of ["CANCELLED", "SUPERSEDED"] as const) {
      const d = decideLifecycle(rx({ status, anyDispensed: true }), kind);
      assert.equal(d.action, "APPLY");
      assert.equal(d.status, undefined, "status must not change");
      assert.equal(d.needsReview, true);
      assert.equal(d.reviewReason, `ERX_${kind}_AFTER_DISPENSE`);
    }
    // quantities dispensed even when the status label lags behind
    assert.equal(decideLifecycle(rx({ status: "VALIDATED", anyDispensed: true }), "CANCELLED").status, undefined);
  });
  it("end states with their own cause keep their status; a transfer out is flagged", () => {
    for (const status of ["REJECTED", "EXPIRED"]) assert.deepEqual(decideLifecycle(rx({ status }), "CANCELLED"), { action: "APPLY", erxState: "CANCELLED" });
    assert.equal(decideLifecycle(rx({ status: "TRANSFERRED_OUT" }), "CANCELLED").needsReview, true);
    assert.equal(decideLifecycle(rx({ status: "TRANSFERRED_OUT" }), "CANCELLED").status, undefined);
  });
  it("idempotent: the same state twice, and a supersede after a cancel, change nothing", () => {
    assert.equal(decideLifecycle(rx({ erxState: "CANCELLED", status: "CANCELLED" }), "CANCELLED").action, "NOOP");
    assert.equal(decideLifecycle(rx({ erxState: "CANCELLED", status: "CANCELLED" }), "SUPERSEDED").action, "NOOP");
    assert.equal(decideLifecycle(rx({ erxState: "SUPERSEDED", status: "SUPERSEDED" }), "SUPERSEDED").action, "NOOP");
  });
  it("a cancel upgrades a supersede (status follows)", () => {
    assert.deepEqual(decideLifecycle(rx({ erxState: "SUPERSEDED", status: "SUPERSEDED" }), "CANCELLED"), { action: "APPLY", erxState: "CANCELLED", status: "CANCELLED" });
  });
  it("lifecycleBlock answers a stable code for dispensing steps", () => {
    assert.equal(lifecycleBlock({ erxState: null, status: "VALIDATED" }), null);
    assert.equal(lifecycleBlock({ erxState: null, status: "CANCELLED" }), null, "a pharmacist-cancelled Rx is handled by the existing status rules");
    assert.equal(lifecycleBlock({ erxState: "CANCELLED", status: "PARTIALLY_DISPENSED" })?.code, "RX_CANCELLED");
    assert.equal(lifecycleBlock({ erxState: "SUPERSEDED", status: "DISPENSED" })?.code, "RX_SUPERSEDED");
    assert.equal(lifecycleBlock({ erxState: null, status: "SUPERSEDED" })?.code, "RX_SUPERSEDED");
  });
});
