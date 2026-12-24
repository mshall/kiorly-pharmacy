/**
 * The one order in which a sale's lines are read back: the position they were priced in (cart order, FEFO lots in allocation order), then id.
 * A relation read without an ORDER BY returns rows in physical order, which Postgres does not keep stable; use this wherever sale lines are shown or processed.
 */
export const SALE_LINE_ORDER: Array<{ lineNo: "asc" } | { id: "asc" }> = [{ lineNo: "asc" }, { id: "asc" }];

/**
 * Prescription lines: `lineNo` is the 1-based position on the issued prescription (null on legacy lines, which sort last), then id.
 * Same rule as above: never read a prescription's lines without an ORDER BY (exports, bundles and the dispensing screens show them in this order).
 */
export const PRESCRIPTION_LINE_ORDER: Array<{ lineNo: { sort: "asc"; nulls: "last" } } | { id: "asc" }> = [{ lineNo: { sort: "asc", nulls: "last" } }, { id: "asc" }];
