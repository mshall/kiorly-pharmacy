/**
 * Document lines (purchase order, goods receipt, dispensing, stock transfer, stock count): the position the line was written in, then id.
 * A relation read without an ORDER BY returns rows in physical order, which Postgres does not keep stable (W229). Writers number lines with `numbered`,
 * readers pass `LINE_ORDER`. Rows from before the `lineNo` column existed are 0 and fall back to id. Sale lines have their own copy of the same rule: `SALE_LINE_ORDER`.
 */
export const LINE_ORDER: Array<{ lineNo: "asc" } | { id: "asc" }> = [{ lineNo: "asc" }, { id: "asc" }];

/** Adds `lineNo` (0-based position) to each line of a document being created. */
export function numbered<T extends object>(lines: readonly T[]): Array<T & { lineNo: number }> {
  return lines.map((l, lineNo) => ({ ...l, lineNo }));
}
