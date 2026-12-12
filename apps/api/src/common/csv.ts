import { csvWriter } from "@kiorly/engines";

/** Minimal RFC-4180 CSV parser (BOM, CRLF, quoted fields, doubled quotes, `,` `;` or tab delimiter auto-detected) returning rows keyed by lower-cased, trimmed header names. */
export function parseCsv(text: string): { headers: string[]; rows: Array<Record<string, string>> } {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const delim = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0]![0];
  const records: string[][] = [];
  let row: string[] = [], cur = "", inQ = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (inQ) {
      if (c === '"' && src[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') inQ = false; else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === delim) { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && src[i + 1] === "\n") i++; row.push(cur); cur = ""; if (row.some((x) => x.trim() !== "")) records.push(row); row = []; }
    else cur += c;
  }
  row.push(cur);
  if (row.some((x) => x.trim() !== "")) records.push(row);
  const headers = (records.shift() ?? []).map((h) => h.trim().toLowerCase());
  return { headers, rows: records.map((r) => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? "").trim()]))) };
}

/** A value as the shared writer takes it: numbers, booleans and text as they are; anything else (a Date, an object) as its String() text, as before. */
const cellValue = (v: unknown): csvWriter.CsvValue => (v == null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) ? (v as csvWriter.CsvValue) : String(v));

/** One export cell through @kiorly/engines csvWriter (formula neutralisation, minimal quoting). */
export const csvCell = (v: unknown): string => csvWriter.csvField(cellValue(v));
/** CSV document through @kiorly/engines csvWriter: UTF-8 BOM (Excel opens Arabic), CRLF, header first, formulas neutralised, numbers kept numeric. */
export const toCsvText = (headers: string[], rows: Array<Array<unknown>>): string => csvWriter.toCsv([headers, ...rows.map((r) => r.map(cellValue))]);
