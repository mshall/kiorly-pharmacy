import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { canResolve, dispensedTotals, issuerReasonKey, noteValid, reviewReasonKey, showsLifecycleBanner, REVIEW_REASONS } from "./rx-review.core";

describe("rx review rules", () => {
  it("every known reason has its own key, unknown codes fall back", () => {
    for (const c of REVIEW_REASONS) assert.equal(reviewReasonKey(c), `rxReview.reason.${c}`);
    assert.equal(reviewReasonKey("SOMETHING_NEW"), "rxReview.reason.UNKNOWN");
    assert.equal(reviewReasonKey(null), "rxReview.reason.UNKNOWN");
    assert.equal(issuerReasonKey(null), null);
    assert.equal(issuerReasonKey("SAFETY"), "rxReview.issuer.SAFETY");
    assert.equal(issuerReasonKey("AMENDED"), "rxReview.issuer.AMENDED");
    assert.equal(issuerReasonKey("???"), "rxReview.issuer.UNKNOWN");
  });
  it("dispensed totals sum the lines", () => {
    assert.deepEqual(dispensedTotals({ lines: [{ id: "a", activeIngredient: null, strength: null, quantity: 10, qtyDispensed: 3 }, { id: "b", activeIngredient: null, strength: null, quantity: 5, qtyDispensed: 0 }] }), { dispensed: 3, prescribed: 15 });
  });
  it("resolve only when no open dispensing holds a reservation", () => {
    assert.equal(canResolve({ openDispensings: [] }), true);
    assert.equal(canResolve({ openDispensings: [{ id: "d", status: "SIGNED_OFF", quantity: 2 }] }), false);
  });
  it("note needs 3 to 500 trimmed characters", () => {
    assert.equal(noteValid("  ab "), false);
    assert.equal(noteValid("abc"), true);
    assert.equal(noteValid("x".repeat(501)), false);
  });
  it("banner shows for withdrawn or flagged prescriptions only", () => {
    assert.equal(showsLifecycleBanner({}), false);
    assert.equal(showsLifecycleBanner({ erxState: "CANCELLED" }), true);
    assert.equal(showsLifecycleBanner({ needsReview: true }), true);
  });
});
