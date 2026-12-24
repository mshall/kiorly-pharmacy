/**
 * The one order in which a sale's lines are read back: the position they were priced in (cart order, FEFO lots in allocation order), then id.
 * A relation read without an ORDER BY returns rows in physical order, which Postgres does not keep stable; use this wherever sale lines are shown or processed.
 */
export const SALE_LINE_ORDER: Array<{ lineNo: "asc" } | { id: "asc" }> = [{ lineNo: "asc" }, { id: "asc" }];
