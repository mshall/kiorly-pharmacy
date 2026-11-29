import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { canApply, daysLeft, errorReportCsv, missingMapping, progressPct, resetConfirmOk, setMapping, type PreviewResult } from "./maintenance.logic";

const pv = (o: Partial<PreviewResult> = {}): PreviewResult => ({ mode: "ADD_AND_UPDATE", fileName: "f.csv", format: "csv", rowCount: 3, headers: [], autoMapping: {}, mapping: {}, fields: [], sampleRows: [], validRows: 3, errorRowCount: 0, errorCount: 0, warningCount: 0, issues: [], issuesTruncated: false, unmapped: [], plan: { create: 2, update: 1, unchanged: 0, skipped: 0, skippedBy: {} }, replace: null, planSample: [], limits: { maxRows: 10000, maxBytes: 5e6 }, ...o });

describe("import wizard rules", () => {
  it("a column feeds one field only; update-only needs a key column, add modes need the core four", () => {
    assert.deepEqual(setMapping({ brandName: 0, price: 1 }, "packSize", 0), { price: 1, packSize: 0 });
    assert.deepEqual(setMapping({ brandName: 0 }, "brandName", null), {});
    assert.deepEqual(missingMapping("ADD_NEW", { brandName: 0 }), ["activeIngredient", "dosageForm", "packSize"]);
    assert.deepEqual(missingMapping("UPDATE_EXISTING", { price: 1 }), ["key"]);
    assert.deepEqual(missingMapping("UPDATE_EXISTING", { gtin: 0, price: 1 }), []);
  });
  it("apply is blocked by errors (unless skipping), by an unacknowledged replace, while pending, or when nothing would change", () => {
    const ok = { skipInvalid: false, replaceAck: false, pending: false, missing: [] as string[] };
    assert.equal(canApply(pv(), ok), true); assert.equal(canApply(undefined, ok), false);
    assert.equal(canApply(pv({ errorRowCount: 1 }), ok), false); assert.equal(canApply(pv({ errorRowCount: 1 }), { ...ok, skipInvalid: true }), true);
    assert.equal(canApply(pv({ mode: "REPLACE", replace: { archive: 5, kept: 0 } }), ok), false); assert.equal(canApply(pv({ mode: "REPLACE", replace: { archive: 5, kept: 0 } }), { ...ok, replaceAck: true }), true);
    assert.equal(canApply(pv(), { ...ok, pending: true }), false); assert.equal(canApply(pv(), { ...ok, missing: ["brandName"] }), false);
    assert.equal(canApply(pv({ plan: { create: 0, update: 0, unchanged: 3, skipped: 0, skippedBy: {} } }), ok), false);
  });
  it("progress, days left and the error report (BOM, quoting, formula safe)", () => {
    assert.equal(progressPct({ processedRows: 50, totalRows: 200 }), 25); assert.equal(progressPct(undefined), 0); assert.equal(progressPct({ processedRows: 5, totalRows: 0 }), 0);
    assert.equal(daysLeft("2026-12-10T00:00:00Z", Date.parse("2026-11-29T00:00:00Z")), 11);
    const c = errorReportCsv([{ rowNo: 4, severity: "ERROR", code: "BAD_GTIN", message: 'bad, "code"' }, { rowNo: null, severity: "ERROR", code: "X", message: "=1+1" }], { row: "Row", severity: "Severity", code: "Code", message: "Message" });
    assert.ok(c.startsWith("\uFEFFRow,Severity")); assert.ok(c.includes('"bad, ""code"""')); assert.ok(c.includes("'=1+1"));
  });
  it("reset confirmation: pharmacy name (any spacing or case) or the word", () => {
    assert.equal(resetConfirmOk(" al noor ", "Al  Noor", ["RESET"]), true); assert.equal(resetConfirmOk("reset", "X", ["RESET", "إعادة تعيين"]), true); assert.equal(resetConfirmOk("إعادة  تعيين", "X", ["RESET", "إعادة تعيين"]), true);
    assert.equal(resetConfirmOk("", "X", ["RESET"]), false); assert.equal(resetConfirmOk("res", "X", ["RESET"]), false);
  });
});
