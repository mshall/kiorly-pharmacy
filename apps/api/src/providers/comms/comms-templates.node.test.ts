import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkTemplateVariables, templateKeyFor } from "@kiorex/contracts";
import { TEMPLATE_PURPOSE } from "./comms-hub.service";

/** contracts 1.33.0: every Pharmacy hub message maps to a catalogue key and produces exactly its declared variables (TEMPLATE_UNKNOWN / NOT_ALLOWED caught here, not at the hub). */
describe("ADR-101 template catalogue parity (contracts 1.33.0)", () => {
  const sample: Record<string, string | number> = { pharmacy: "Synthetic Pharmacy", order: "ORD-1", method: "pickup", rx: "RX1", date: "4 March 2027", receipt: "R-1", total: "250.00", currency: "EGP", amount: "80.00", link: "https://x", balance: "0", branch: "Main", variance: "5", threshold: "10", drug: "SecretDrug", lot: "L1", days: 30, qty: 4, lots: "L1", reason: "x", po: "PO-1042", rfq: "RFQ 7/2026", lines: "SecretDrug x3", due: "2026-12-10", minutes: 10 };
  for (const [template, m] of Object.entries(TEMPLATE_PURPOSE)) {
    it(template, () => {
      const key = templateKeyFor("kiorly-pharmacy", m.purpose as never);
      assert.ok(key, `no catalogue key for ${m.purpose}`);
      const vars = Object.fromEntries(Object.entries({ org: "Synthetic Pharmacy", ...m.vars(sample) }).filter(([, v]) => v !== undefined));
      assert.equal(checkTemplateVariables(key!, m.purpose as never, vars), null, JSON.stringify(vars));
      assert.doesNotMatch(JSON.stringify(vars), /SecretDrug|L1|ORD-1|RX1/, "no medicine, lot or internal id in variables");
    });
  }
  it("supplier references are sanitised to the reference pattern", () => assert.equal(TEMPLATE_PURPOSE["rfq.send"]!.vars({ rfq: "RFQ 7/2026" }).reference, "RFQ-7-2026"));
});
