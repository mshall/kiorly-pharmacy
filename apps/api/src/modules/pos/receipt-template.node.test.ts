import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { renderInvoiceA4Html, renderReceiptHtml } from "./receipt-template";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const base: any = {
  receiptNo: "RC-2026-0042", soldAt: new Date("2026-12-16T10:30:00Z"), pharmacy: "Kiorly Pharmacy", branch: "Main", branchAddress: "1 Tahrir St", licenceNo: "LIC-9", currency: "EGP", vatLabel: "VAT", vatLabelAr: "ضريبة",
  lines: [{ name: "Paracetamol", nameAr: "باراسيتامول", strength: "500 mg", lotNumber: "L123", quantity: 2, unitPrice: "10.00", discount: "0.00", lineTotal: "20.00", vatRate: "0.14", vatAmount: "2.46" }],
  subtotal: "20.00", discountTotal: "0.00", vatTotal: "2.46", total: "20.00", payments: [{ method: "CASH", amount: "20.00" }], status: "COMPLETED", footer: "Thank you", notice: { en: "Payment record", ar: "سجل دفع" },
  customer: { name: "Ahmed", customerNo: "C-1", phone: "0100" }, vatBreakdown: [{ rate: "0.14", net: "17.54", vat: "2.46", gross: "20.00" }],
};
const frEs: any = {
  ...base, pharmacy: "Pharmacie Œuvre de l’Étoile", branch: "Succursale Général Muñoz « Centro »", branchAddress: "Calle ¡Hola! nº 5, Besançon", footer: "¡Gracias! Merci, à bientôt",
  customer: { name: "José Núñez عميل", customerNo: "C-é1", phone: "0100" }, payments: [{ method: "Tarjeta crédito", amount: "20.00" }],
  lines: [{ ...base.lines[0], name: "Paracétamol très long nom de médicament générique ¿Dónde? ", strength: "500 mg", lotNumber: "LÔT-é9" }],
};

describe("receipt-template ar/en output is unchanged (hash pinned; digests match the pre-change template)", () => {
  const pins: Array<["en" | "ar", "thermal" | "a4", string]> = [
    ["en", "thermal", "c54def300bc2641afbfb14d1495b29053683617a74d25990b370644993df86cc"],
    ["en", "a4", "625719b7af52670ce05bed9a5ebcd85f3c5d4cf28bd2124652ba5de99ed39adb"],
    ["ar", "thermal", "dc8b1fc12df55de78c47ad63ae720065cf60377d57718d0ca3a906c070afa968"],
    ["ar", "a4", "d5c8d48538d0f404e44c40fd45b9300b4813121669e6b210c21109bb9706735f"],
  ];
  for (const [lang, fmt, pin] of pins) {
    it(`${lang} ${fmt}`, () => assert.equal(sha((fmt === "a4" ? renderInvoiceA4Html : renderReceiptHtml)(base, lang)), pin));
  }
});

describe("receipt-template fr/es (W1-ENG-1)", () => {
  for (const lang of ["fr", "es"] as const) {
    for (const [name, fn] of [["thermal", renderReceiptHtml], ["a4", renderInvoiceA4Html]] as const) {
      it(`${lang} ${name}: accents survive, identifiers and names are bidi-isolated, long text wraps without clipping`, () => {
        const html = fn(frEs, lang);
        assert.ok(html.includes(`lang="${lang}"`) && html.includes('dir="ltr"'));
        for (const s of ["Œuvre de l’Étoile", "Général Muñoz « Centro »", "¡Hola! nº 5, Besançon", "¡Gracias! Merci, à bientôt", "José Núñez عميل", "Paracétamol très long nom", "¿Dónde?"]) assert.ok(html.includes(s), s);
        assert.ok(!html.includes("&#39;") && !html.includes("?cole") && !html.includes("Mu?oz"));
        // identifiers keep LTR order, names/free text isolate with dir=auto (an Arabic name inside French text)
        assert.ok(html.includes('<bdi dir="ltr">RC-2026-0042</bdi>'));
        assert.ok(html.includes('<bdi dir="ltr">LÔT-é9</bdi>'));
        assert.ok(html.includes('<bdi dir="auto">José Núñez عميل</bdi>'));
        assert.ok(html.includes('<bdi dir="ltr">LIC-9</bdi>'));
        // ~35% longer text: break anywhere, never clip or truncate; amounts do not wrap
        assert.ok(html.includes("overflow-wrap:anywhere"));
        assert.ok(html.includes(".n{white-space:nowrap"));
        assert.ok(!/overflow:\s*hidden|text-overflow|line-clamp/.test(html));
        assert.ok(html.includes('"DejaVu Sans Mono"') || name === "a4");
      });
    }
  }
  it("fr/es escape markup in user text (no injection through bdi)", () => {
    const html = renderReceiptHtml({ ...frEs, branch: "<img src=x onerror=1> & \"q\"" }, "fr");
    assert.ok(!html.includes("<img src=x"));
    assert.ok(html.includes("&lt;img src=x onerror=1&gt; &amp; &quot;q&quot;"));
  });
  it("fr/es fall back to the English labels until the wording lands, with the English notice", () => {
    const html = renderReceiptHtml(frEs, "es");
    assert.ok(html.includes("Subtotal") && html.includes("Payment record"));
  });
});
