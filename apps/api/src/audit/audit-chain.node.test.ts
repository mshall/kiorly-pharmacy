import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GENESIS, canonicalRow, chainOver, stableJson, type ChainRow } from "./audit-chain";

const row = (n: number, over: Partial<ChainRow> = {}): ChainRow => ({ id: `id${n}`, orgId: "o1", actorId: "u1", action: "sale.void", entityType: "Sale", entityId: `s${n}`, meta: { b: 2, a: { y: 1, x: [1, 2] } }, at: new Date(1_700_000_000_000 + n * 1000), ...over });
const rows = [1, 2, 3, 4].map((n) => row(n));

describe("E48 audit hash chain", () => {
  it("is deterministic and independent of JSON key order", () => {
    assert.equal(chainOver(GENESIS, rows).hash, chainOver(GENESIS, rows.map((r) => ({ ...r, meta: { a: { x: [1, 2], y: 1 }, b: 2 } }))).hash);
  });
  it("any change to any field of any row changes the chain", () => {
    const base = chainOver(GENESIS, rows).hash;
    const fields: Array<Partial<ChainRow>> = [{ id: "x" }, { orgId: "o2" }, { actorId: "u2" }, { actorId: null }, { action: "sale.return" }, { entityType: "Other" }, { entityId: "zz" }, { meta: { a: 1 } }, { meta: null }, { at: new Date(1_700_000_009_000) }];
    for (const idx of [0, 2, 3]) for (const f of fields) { const t = rows.map((r, i) => (i === idx ? { ...r, ...f } : r)); assert.notEqual(chainOver(GENESIS, t).hash, base, `${idx} ${JSON.stringify(f)}`); }
  });
  it("detects removal, insertion, duplication and reordering", () => {
    const base = chainOver(GENESIS, rows).hash;
    assert.notEqual(chainOver(GENESIS, [rows[0]!, rows[2]!, rows[3]!]).hash, base);
    assert.notEqual(chainOver(GENESIS, [...rows, row(5)]).hash, base);
    assert.notEqual(chainOver(GENESIS, [rows[0]!, rows[1]!, rows[1]!, rows[2]!, rows[3]!]).hash, base);
    assert.notEqual(chainOver(GENESIS, [rows[1]!, rows[0]!, rows[2]!, rows[3]!]).hash, base);
  });
  it("is a chain: sealing in two segments equals one pass", () => {
    const a = chainOver(GENESIS, rows.slice(0, 2)); const b = chainOver(a.hash, rows.slice(2));
    assert.equal(b.hash, chainOver(GENESIS, rows).hash); assert.equal(a.count + b.count, 4);
  });
  it("canonical form pins the field order", () => assert.equal(canonicalRow(row(1)), '["id1","o1","u1","sale.void","Sale","s1",{"a":{"x":[1,2],"y":1},"b":2},"2023-11-14T22:13:21.000Z"]'));
});
