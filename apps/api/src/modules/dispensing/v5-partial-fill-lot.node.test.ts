import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cancelFill, partialFill, type PharmacyState } from "./v5-partial-fill-lot.core";
import type { LotStock } from "./v5-partial-fill-lot.core";

const today = new Date("2026-12-13T00:00:00.000Z");
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function lot(over: Partial<LotStock> & { id: string }): LotStock {
  return {
    status: "AVAILABLE",
    expiryDate: d("2027-02-01"),
    receivedAt: d("2026-01-01"),
    qtyOnHand: 5,
    qtyReserved: 0,
    ...over,
  };
}

function seed(): PharmacyState {
  return {
    lots: [
      lot({ id: "lot-early", expiryDate: d("2027-01-10"), qtyOnHand: 4 }),
      lot({ id: "lot-late", expiryDate: d("2027-06-01"), qtyOnHand: 10 }),
      lot({ id: "lot-recalled", status: "RECALLED", expiryDate: d("2027-01-01"), qtyOnHand: 50 }),
    ],
    prescribed: 10,
    qtyDispensed: 0,
    fills: [],
  };
}

describe("V5 P1 pharmacy partial fill + lot (flags OFF, synthetic)", () => {
  it("first fill takes FEFO lots, leaves a remaining balance, never deducts a recalled lot", () => {
    const r = partialFill(seed(), { fillId: "fill-1", requestQty: 6, today });
    assert.equal(r.shortage, 0);
    assert.deepEqual(r.fill.picks, [
      { lotId: "lot-early", quantity: 4 },
      { lotId: "lot-late", quantity: 2 },
    ]);
    assert.equal(r.fill.remainingAfter, 4);
    assert.equal(r.state.lots.find((l) => l.id === "lot-early")!.qtyOnHand, 0);
    assert.equal(r.state.lots.find((l) => l.id === "lot-late")!.qtyOnHand, 8);
    assert.equal(r.state.lots.find((l) => l.id === "lot-recalled")!.qtyOnHand, 50);
  });

  it("second fill completes the Rx; the same fill id is idempotent; cancel restores stock once", () => {
    const first = partialFill(seed(), { fillId: "fill-1", requestQty: 6, today });
    const replay = partialFill(first.state, { fillId: "fill-1", requestQty: 6, today });
    assert.equal(replay.state.qtyDispensed, first.state.qtyDispensed);
    const second = partialFill(first.state, { fillId: "fill-2", requestQty: 10, today });
    assert.equal(second.fill.qtyFilled, 4);
    assert.equal(second.fill.remainingAfter, 0);
    assert.equal(second.state.qtyDispensed, 10);
    const cancelled = cancelFill(second.state, "fill-2");
    assert.equal(cancelled.qtyDispensed, 6);
    assert.equal(cancelled.lots.find((l) => l.id === "lot-late")!.qtyOnHand, 8);
    const again = cancelFill(cancelled, "fill-2");
    assert.equal(again.qtyDispensed, 6);
  });

  it("concurrent scarce stock: a second order sees the remaining free quantity only", () => {
    const stock = { ...seed(), prescribed: 100 };
    const a = partialFill(stock, { fillId: "order-a", requestQty: 10, today });
    assert.equal(a.fill.qtyFilled, 10);
    const b = partialFill(a.state, { fillId: "order-b", requestQty: 4, today });
    assert.equal(b.fill.qtyFilled, 4);
    assert.equal(b.shortage, 0);
    const c = partialFill(b.state, { fillId: "order-c", requestQty: 1, today });
    assert.equal(c.fill.qtyFilled, 0);
    assert.equal(c.shortage, 1);
  });
});
