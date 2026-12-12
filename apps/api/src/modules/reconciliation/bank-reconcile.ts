import { createHash } from "node:crypto";
import { reconcile } from "@kiorly/engines";

/**
 * E32 bank reconciliation, pure part. Money is integer minor units; matching is @kiorly/engines reconcile.reconcile
 * (exact, then reference, then amount and date within the tolerance; anything ambiguous on either side is left to a person).
 */
export interface Entry { id: string; amountMinor: number; reference: string; date: string }
export interface MatchResult { matches: Array<{ paymentId: string; lineId: string; kind: "EXACT" | "REFERENCE" | "AMOUNT_DATE" }>; unmatchedPayments: string[]; unmatchedLines: string[] }
export function matchPayments(payments: Entry[], lines: Entry[], toleranceDays = 2): MatchResult {
  const r = reconcile.reconcile(payments, lines, toleranceDays);
  return { matches: r.matches.map((m) => ({ paymentId: m.ledgerId, lineId: m.lineId, kind: m.kind })), unmatchedPayments: r.unmatchedLedger, unmatchedLines: r.unmatchedLines };
}

/** Decimal string (at most 2 places) to integer minor units, without floating point. */
export function toMinor(v: string): number {
  const s = v.trim(); const neg = s.startsWith("-");
  const [w = "0", f = ""] = s.replace(/^[-+]/, "").split(".");
  return (Number(w) * 100 + Number(f.padEnd(2, "0").slice(0, 2))) * (neg ? -1 : 1);
}

export interface ParsedLine { lineNo: number; date: string; amount: string; amountMinor: number; reference: string; description: string }
export interface ParseResult { lines: ParsedLine[]; errors: string[]; hash: string }

const splitRow = (row: string, sep: string): string[] => {
  const out: string[] = []; let cur = ""; let q = false;
  for (let i = 0; i < row.length; i++) {
    const c = row[i]!;
    if (q) { if (c === '"' && row[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === sep) { out.push(cur); cur = ""; } else cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim());
};

/** Statement CSV: date,amount,reference,description (header row optional; `,` or `;`; quoted fields; amounts like 1234.50, credits positive). */
export function parseStatementCsv(text: string): ParseResult {
  const clean = text.replace(/^﻿/, "").replace(/\r\n/g, "\n");
  const hash = createHash("sha256").update(clean.trim()).digest("hex");
  const rows = clean.split("\n").filter((r) => r.trim() !== "");
  const first = rows[0] ?? "";
  const sep = first.split(";").length > first.split(",").length ? ";" : ",";
  const lines: ParsedLine[] = []; const errors: string[] = [];
  rows.forEach((row, i) => {
    const c = splitRow(row, sep);
    if (i === 0 && !/^\d{4}-\d{2}-\d{2}/.test(c[0] ?? "")) return; // header
    const [date = "", amt = "", reference = "", description = ""] = c;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) { errors.push(`row ${i + 1}: date must be YYYY-MM-DD`); return; }
    if (!/^-?\d{1,12}(\.\d{1,2})?$/.test(amt)) { errors.push(`row ${i + 1}: amount must be a number with at most 2 decimals`); return; }
    const amountMinor = toMinor(amt);
    if (amountMinor === 0) { errors.push(`row ${i + 1}: amount must not be zero`); return; }
    lines.push({ lineNo: lines.length + 1, date, amount: (amountMinor / 100).toFixed(2), amountMinor, reference: reference.slice(0, 120), description: description.slice(0, 240) });
  });
  return { lines, errors, hash };
}
