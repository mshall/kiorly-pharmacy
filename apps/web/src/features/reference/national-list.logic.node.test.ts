import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { adoptBody, canAdopt, emptyReason, missingFields, preselectClass, type RefStatus } from "./national-list.logic";

const st = (o: Partial<RefStatus> = {}): RefStatus => ({ kind: "DRUG_EG", officialSearchUrl: "https://example.test", configured: true, empty: true, name: "x", nameAr: null, licenceCode: null, attributionText: "", snapshotSeq: 0, asOf: null, sourceName: null, sourceVersion: null, itemCount: 0, lastSyncAt: null, lastAttemptAt: null, lastStatus: "OK", lastError: null, ...o });

describe("national list (pure)", () => {
  it("says WHY the list is empty: licensing, not connected, or failed; never when it has data", () => {
    assert.equal(emptyReason(st()), "licensing");
    assert.equal(emptyReason(st({ configured: false, lastStatus: "NEVER" })), "notConfigured");
    assert.equal(emptyReason(st({ lastStatus: "FAILED" })), "failed");
    assert.equal(emptyReason(st({ empty: false, snapshotSeq: 3, itemCount: 10 })), null);
    assert.equal(emptyReason(undefined), null);
  });
  it("only an active, not yet adopted entry can be adopted", () => {
    assert.equal(canAdopt({ status: "ACTIVE", adoptedDrugId: null }), true);
    assert.equal(canAdopt({ status: "WITHDRAWN", adoptedDrugId: null }), false);
    assert.equal(canAdopt({ status: "ACTIVE", adoptedDrugId: "d1" }), false);
  });
  it("the dispensing class is preselected only from what the source states", () => {
    assert.equal(preselectClass("Prescription only"), "RX"); assert.equal(preselectClass("OTC"), "OTC"); assert.equal(preselectClass("over the counter"), "OTC");
    assert.equal(preselectClass(null), ""); assert.equal(preselectClass("TEST"), "");
  });
  it("lists the fields the list leaves empty so the pharmacist enters them", () => {
    assert.deepEqual(missingFields({ genericName: null, dosageForm: "tablet", packDetails: null }), ["activeIngredient", "packSize"]);
    assert.deepEqual(missingFields({ genericName: "x", dosageForm: "y", packDetails: "z" }), []);
  });
  it("the adopt request carries only what the pharmacy typed", () => {
    const b = adoptBody({ legalClass: "RX", controlledSchedule: "NONE", coldChain: false, price: " 12.50 ", category: "", activeIngredient: "", dosageForm: "", packSize: "" });
    assert.deepEqual(b, { legalClass: "RX", price: "12.50" });
    assert.deepEqual(adoptBody({ legalClass: "OTC", controlledSchedule: "SCHEDULE_2", coldChain: true, price: "", category: "c", activeIngredient: "i", dosageForm: "f", packSize: "p" }), { legalClass: "OTC", controlledSchedule: "SCHEDULE_2", coldChain: true, category: "c", activeIngredient: "i", dosageForm: "f", packSize: "p" });
  });
});
