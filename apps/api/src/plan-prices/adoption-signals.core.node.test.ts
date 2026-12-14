import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assemblePharmacyAdoptionSnapshot } from "./adoption-signals.core";

describe("CLOSE-020 pharmacy adoption-signals.core", () => {
  it("emits PHARMACY_DISPENSE_OR_SALE rows", () => {
    const snap = assemblePharmacyAdoptionSnapshot({
      market: "EG",
      windowDays: 14,
      rows: [{ orgId: "o1", workflowsInWindow: 2, firstAt: new Date("2026-12-01T00:00:00Z"), lastAt: new Date("2026-12-10T00:00:00Z") }],
    });
    assert.equal(snap.signals[0]?.workflowKind, "PHARMACY_DISPENSE_OR_SALE");
    assert.equal(snap.guards.noPatientOrStaffIdentifiers, true);
  });
});