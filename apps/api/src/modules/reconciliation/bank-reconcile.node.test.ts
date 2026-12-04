import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { matchPayments, parseStatementCsv, toMinor } from "./bank-reconcile";

describe("E32 bank reconciliation (pure)", () => {
  it("parses a statement with header, semicolons, quotes and refuses bad rows", () => {
    const p = parseStatementCsv('date;amount;reference;description\n2026-12-01;150.5;"IP-1";"Instapay; credit"\n2026-12-02;-20;FEE;bank fee\n');
    assert.deepEqual(p.errors, []);
    assert.deepEqual(p.lines.map((l) => [l.lineNo, l.amount, l.amountMinor, l.reference, l.description]), [[1, "150.50", 15050, "IP-1", "Instapay; credit"], [2, "-20.00", -2000, "FEE", "bank fee"]]);
    const bad = parseStatementCsv("2026-02-30,10,a\n2026-12-01,10.123,b\n2026-12-01,0,c");
    assert.equal(bad.errors.length, 3);
    assert.equal(parseStatementCsv("2026-12-01,1,a\r\n").hash, parseStatementCsv("2026-12-01,1,a\n").hash);
  });
  it("converts money without floating point", () => {
    assert.deepEqual([toMinor("0.1"), toMinor("19.99"), toMinor("-5.05"), toMinor("1234567.89")], [10, 1999, -505, 123456789]);
  });
  it("matches through the shared engine and leaves ambiguity for a person", () => {
    const r = matchPayments(
      [{ id: "p1", amountMinor: 1000, reference: "IP-9", date: "2026-12-01" }, { id: "p2", amountMinor: 500, reference: "", date: "2026-12-01" }, { id: "p3", amountMinor: 500, reference: "", date: "2026-12-01" }],
      [{ id: "l1", amountMinor: 1000, reference: "ip-9", date: "2026-12-03" }, { id: "l2", amountMinor: 500, reference: "", date: "2026-12-02" }],
    );
    assert.deepEqual(r.matches, [{ paymentId: "p1", lineId: "l1", kind: "REFERENCE" }]);
    assert.deepEqual(r.unmatchedLines, ["l2"]);
  });
});
