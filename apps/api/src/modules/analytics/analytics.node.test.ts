import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { nextRun, pharmacyKpis, previousPeriod, type BranchFacts } from "./analytics.core";
import { xlsxWriter } from "@kiorly/engines";
import { readTable } from "../catalogue/reference/table-reader";

const f = (o: Partial<BranchFacts>): BranchFacts => ({ branchRef: "b1", salesMinor: 0, salesCount: 0, costMinor: 0, rxSales: 0, refundsMinor: 0, reorderTracked: 0, reorderOut: 0, stockMinor: 0, nearExpiryMinor: 0, approvedMinor: 0, paidMinor: 0, ...o });
void inflateRawSync;

describe("S09 pharmacy KPIs", () => {
  it("ratios per branch and for all branches from summed facts (never averaged); no denominator = no data, not 0", () => {
    const v = pharmacyKpis([f({ branchRef: "a", salesMinor: 10000, salesCount: 4, costMinor: 7000, rxSales: 1 }), f({ branchRef: "b", salesMinor: 30000, salesCount: 1, costMinor: 15000, rxSales: 1 })]);
    const get = (id: string, g: string) => v.find((x) => x.id === id && x.group === g)!;
    assert.equal(get("average_basket", "a").value, 2500);
    assert.equal(get("average_basket", "all").value, 8000); // 40000 / 5, not the mean of 2500 and 30000
    assert.equal(get("gross_margin", "all").value, 45); // (40000 - 22000) / 40000
    assert.equal(get("rx_share", "all").value, 40);
    assert.deepEqual([get("stockout_rate", "a").value, get("stockout_rate", "a").denominator], [null, 0]);
    assert.equal(get("claims_collection", "all").value, null);
  });
  it("schedule periods: last 7 days ending yesterday; previous calendar month", () => {
    assert.deepEqual(previousPeriod("WEEKLY", "2027-03-10"), { from: "2027-03-03", to: "2027-03-09" });
    assert.deepEqual(previousPeriod("MONTHLY", "2027-03-10"), { from: "2027-02-01", to: "2027-02-28" });
    assert.equal(nextRun("MONTHLY", new Date("2027-12-15T10:00:00Z")).toISOString(), "2028-01-01T05:00:00.000Z");
  });
  it("the XLSX writer makes a workbook the existing XLSX reader reads back (formula text stays text)", () => {
    const buf = xlsxWriter.xlsxSimple("KPIs", ["KPI", "Value"], [["=1+2", 12.5], ["Arabic عربي", null]]);
    const t = readTable(buf, "x.xlsx");
    assert.equal(t.format, "xlsx");
    assert.deepEqual(t.headers, ["KPI", "Value"]);
    assert.deepEqual(t.rows[0], ["=1+2", "12.5"]);
    assert.equal(t.rows[1]![0], "Arabic عربي");
  });
});
