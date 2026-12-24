import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LINE_ORDER, numbered } from "./line-order";

describe("document line order (W256)", () => {
  it("numbers lines by position without touching their fields", () => {
    assert.deepEqual(numbered([{ a: "x" }, { a: "y" }, { a: "z" }]), [{ a: "x", lineNo: 0 }, { a: "y", lineNo: 1 }, { a: "z", lineNo: 2 }]);
    assert.deepEqual(numbered([]), []);
  });
  it("orders by lineNo then id", () => assert.deepEqual(LINE_ORDER, [{ lineNo: "asc" }, { id: "asc" }]));
});
