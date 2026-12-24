/**
 * Fixed-width text layout for thermal receipts: 58 mm = 32 columns, 80 mm = 48 columns (Font A). Pure and deterministic, so the same document always
 * produces the same lines (a reprint is byte-identical). RTL documents right-align the text and put the amount at the left edge; digits stay as written.
 */
export const RECEIPT_COLUMNS = { 58: 32, 80: 48 } as const;
export type PaperWidthMm = keyof typeof RECEIPT_COLUMNS;

export interface ReceiptItem { name: string; qty: number; unitPrice: string; lineTotal: string }
export interface ReceiptDoc { title: string; lines: ReceiptItem[]; total: string; footer?: string }

/** Printed cell width: code points, with combining marks (Arabic harakat, accents) taking no cell. */
export const cellWidth = (s: string): number => [...s].filter((c) => !/\p{M}/u.test(c)).length;

function wrap(text: string, width: number): string[] {
  const out: string[] = []; let cur = "";
  const push = (w: string) => {
    let rest = w;
    while (cellWidth(rest) > width) { const cps = [...rest]; let n = 0, i = 0; while (i < cps.length && n < width) { if (!/\p{M}/u.test(cps[i]!)) n++; i++; } while (i < cps.length && /\p{M}/u.test(cps[i]!)) i++; out.push(cps.slice(0, i).join("")); rest = cps.slice(i).join(""); }
    cur = rest;
  };
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (!cur) { push(word); continue; }
    if (cellWidth(cur) + 1 + cellWidth(word) <= width) cur += ` ${word}`;
    else { out.push(cur); cur = ""; push(word); }
  }
  if (cur) out.push(cur);
  return out.length ? out : [""];
}

const padStart = (s: string, w: number) => " ".repeat(Math.max(0, w - cellWidth(s))) + s;
const padEnd = (s: string, w: number) => s + " ".repeat(Math.max(0, w - cellWidth(s)));
const center = (s: string, w: number) => " ".repeat(Math.max(0, Math.floor((w - cellWidth(s)) / 2))) + s;

/** One row: description on the reading-start side, amount on the other. The description wraps, the amount never does. */
function row(desc: string, amount: string, cols: number, rtl: boolean): string[] {
  const aw = cellWidth(amount), dw = Math.max(1, cols - aw - 1);
  return wrap(desc, dw).map((part, i) => {
    const a = i === 0 ? amount : "";
    return rtl ? padEnd(a, aw) + " " + padStart(part, dw) : padEnd(part, dw) + " " + padStart(a, aw);
  });
}

export function layoutReceipt(doc: ReceiptDoc, widthMm: PaperWidthMm, rtl = false): string[] {
  const cols = RECEIPT_COLUMNS[widthMm];
  const out: string[] = [];
  for (const t of wrap(doc.title, cols)) out.push(center(t, cols));
  out.push("-".repeat(cols));
  for (const l of doc.lines) {
    out.push(...row(l.name, l.lineTotal, cols, rtl));
    out.push(...wrap(`${l.qty} x ${l.unitPrice}`, cols).map((s) => (rtl ? padStart(s, cols) : s)));
  }
  out.push("-".repeat(cols));
  out.push(...row("TOTAL", doc.total, cols, rtl));
  if (doc.footer) { out.push(""); for (const f of wrap(doc.footer, cols)) out.push(center(f, cols)); }
  return out;
}

/** Stable 32-bit FNV-1a hash of the lines, used to prove a reprint equals the original. */
export function contentHash(lines: string[]): string {
  let h = 0x811c9dc5;
  for (const c of lines.join("\n")) { h ^= c.codePointAt(0)!; h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}
