import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toCsvText } from "./csv";

/** The local writer before the move to @kiorex/engines csvWriter, kept here only as the parity reference. */
const legacyCell = (v: unknown): string => { const s = v == null ? "" : String(v); const danger = /^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s); const t = danger ? `'${s}` : s; return /[",\n\r;]/.test(t) || danger ? `"${t.replace(/"/g, '""')}"` : t; };
const legacy = (headers: string[], rows: unknown[][]) => "﻿" + [headers.map(legacyCell).join(","), ...rows.map((r) => r.map(legacyCell).join(","))].join("\r\n") + "\r\n";

function cells(csv: string): string[][] {
  const src = csv.replace(/^﻿/, ""); const out: string[][] = []; let row: string[] = [], cur = "", q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (q) { if (c === '"' && src[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\r" && src[i + 1] === "\n") { row.push(cur); out.push(row); row = []; cur = ""; i++; }
    else cur += c;
  }
  return out;
}

const at = new Date("2026-12-04T10:00:00.000Z");
const headers = ["at", "actorId", "action", "الكيان", "meta; json", "amount"];
const rows: unknown[][] = [
  [at.toISOString(), "u_1", "sale.completed", "Sale", JSON.stringify({ total: "120.50", note: 'a "b", c' }), "120.50"],
  [at, null, "price.bulk_update", "باراسيتامول", undefined, -5.5],
  ["=HYPERLINK(\"x\")", "@me", "-cmd", "a;b", "line1\nline2", "-12.00"],
  [true, false, 0, 12, { k: 1 }, "+1"],
  ["  padded  ", "\t=1+1", "", "-", "", "3"],
];

describe("audit and admin CSV on @kiorex/engines csvWriter: same cells as the local writer", () => {
  it("UTF-8 BOM, CRLF, header first", () => {
    const csv = toCsvText(headers, rows);
    assert.ok(csv.startsWith("﻿at,"));
    assert.ok(csv.endsWith("\r\n"));
    assert.deepEqual(cells(csv)[0], headers);
  });
  it("every cell reads the same as before, except a +number, which stays a number, and a tab-led formula, now neutralised", () => {
    const now = cells(toCsvText(headers, rows)), before = cells(legacy(headers, rows));
    assert.equal(now.length, before.length);
    const diffs: string[] = [];
    now.forEach((r, i) => r.forEach((v, j) => { if (v !== before[i]![j]) diffs.push(`${i}:${j} ${JSON.stringify(before[i]![j])} -> ${JSON.stringify(v)}`); }));
    assert.deepEqual(diffs, ['4:5 "\'+1" -> "+1"', '5:1 "\\t=1+1" -> "\'\\t=1+1"']);
  });
});
