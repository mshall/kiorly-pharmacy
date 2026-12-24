import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createId } from "./ids";

describe("createId (outbox event ids): sortable in creation order (W256)", () => {
  it("ids created in the same millisecond still sort in creation order", () => {
    // The delivery sweep and the aggregate-order guard break ties between events with the same occurredAt by id, so a same-millisecond pair (two events in one transaction share the database timestamp) must not come out in random order.
    const ids = Array.from({ length: 20_000 }, () => createId());
    for (let i = 1; i < ids.length; i++) assert.ok(ids[i - 1]! < ids[i]!, `id ${i} (${ids[i]}) must sort after id ${i - 1} (${ids[i - 1]})`);
    assert.equal(new Set(ids).size, ids.length, "unique");
  });
  it("keeps the shape: a c prefix, then lowercase base36 / hex only, fixed length", () => {
    const ids = Array.from({ length: 50 }, () => createId());
    for (const id of ids) assert.match(id, /^c[0-9a-z]+$/);
    assert.equal(new Set(ids.map((i) => i.length)).size, 1, "all ids have the same length (string order = creation order)");
  });
});
