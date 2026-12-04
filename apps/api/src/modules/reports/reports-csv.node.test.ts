import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toCsv, type Report } from "./reports.service";

/** The local writer before the move to @kiorex/engines csvWriter, kept here only as the parity reference. */
const legacyCell = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"` : s; };
const legacy = (r: Report) => "﻿" + [r.columns.map((c) => legacyCell(c.label)).join(","), ...r.rows.map((row) => r.columns.map((c) => legacyCell(row[c.key])).join(","))].join("\r\n") + "\r\n";

/** RFC 4180 reader (what a spreadsheet sees): exact cell text, nothing trimmed. */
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

const report: Report = {
  name: "parity", title: "Parity",
  columns: [{ key: "a", label: "الصنف" }, { key: "b", label: "Qty" }, { key: "c", label: "Amount, EGP" }, { key: "d", label: 'Note "x"' }],
  rows: [
    { a: "Panadol 500 mg", b: 3, c: "120.50", d: null },
    { a: "باراسيتامول", b: 0, c: "0.00", d: "line1\nline2" },
    { a: "A, B", b: 12.5, c: "9999999.99", d: 'he said "hi"' },
    { a: "=SUM(A1:A9)", b: 1, c: "+1", d: "@cmd" },
    { a: "-cmd|' /C calc'!A0", b: 2, c: "1.00", d: "plain" },
    { a: "Return", b: -2, c: "-45.00", d: "-" },
  ],
};

describe("report CSV on @kiorex/engines csvWriter: same cells as the local writer", () => {
  it("UTF-8 BOM, CRLF, header first", () => {
    const csv = toCsv(report);
    assert.ok(csv.startsWith("﻿ا"));
    assert.ok(csv.endsWith("\r\n"));
    assert.deepEqual(cells(csv)[0], ["الصنف", "Qty", "Amount, EGP", 'Note "x"']);
  });
  it("every cell reads the same as before, except signed numbers, which stay numbers (the local writer turned -45.00 into the text '-45.00)", () => {
    const now = cells(toCsv(report)), before = cells(legacy(report));
    assert.equal(now.length, before.length);
    const diffs: string[] = [];
    now.forEach((r, i) => r.forEach((v, j) => { if (v !== before[i]![j]) diffs.push(`${i}:${j} ${JSON.stringify(before[i]![j])} -> ${JSON.stringify(v)}`); }));
    assert.deepEqual(diffs, ['4:2 "\'+1" -> "+1"', '6:1 "\'-2" -> "-2"', '6:2 "\'-45.00" -> "-45.00"']);
  });
  it("formulas stay neutralised (CSV injection), including tab-led ones the local writer missed", () => {
    const now = cells(toCsv(report));
    assert.equal(now[4]![0], "'=SUM(A1:A9)"); assert.equal(now[4]![3], "'@cmd"); assert.equal(now[5]![0], "'-cmd|' /C calc'!A0"); assert.equal(now[6]![3], "'-");
    const tab = cells(toCsv({ ...report, rows: [{ a: "\t=1+1", b: 1, c: "1", d: "" }] }));
    assert.equal(tab[1]![0], "'\t=1+1");
  });
});
