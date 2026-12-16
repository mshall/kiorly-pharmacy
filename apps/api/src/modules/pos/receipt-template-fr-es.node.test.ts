import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { receiptLabels, receiptLangParam, renderInvoiceA4Html, renderReceiptHtml, RECEIPT_LANGS, type ReceiptLang } from "./receipt-template";
import { FLAG_DEFINITIONS } from "../../feature-flags/feature-flag-keys";

const base: any = {
  receiptNo: "RC-2026-0042", soldAt: new Date("2026-12-16T10:30:00Z"), pharmacy: "Kiorly Pharmacy", branch: "Main", branchAddress: "1 Tahrir St", licenceNo: "LIC-9", currency: "EGP", vatLabel: "VAT", vatLabelAr: "ضريبة",
  lines: [{ name: "Paracetamol", nameAr: "باراسيتامول", strength: "500 mg", lotNumber: "L123", quantity: 2, unitPrice: "10.00", discount: "0.00", lineTotal: "20.00", vatRate: "0.14", vatAmount: "2.46" }],
  subtotal: "20.00", discountTotal: "1.00", vatTotal: "2.46", total: "19.00", payments: [{ method: "CASH", amount: "19.00" }], status: "COMPLETED", footer: "Thank you", notice: { en: "Payment record. Not a tax invoice.", ar: "إيصال دفع. ليس فاتورة ضريبية." },
  customer: { name: "Ahmed", customerNo: "C-1", phone: "0100" }, vatBreakdown: [{ rate: "0.14", net: "17.54", vat: "2.46", gross: "20.00" }],
  loyalty: { earned: 3, balance: 40, tier: "A" }, discounts: [{ name: "Promo", amount: "1.00" }],
};
const amounts = (h: string) => [...h.matchAll(/class="n[^"]*">(-?[\d.]+)</g)].map((x) => x[1]).join("|");

describe("receipts in four languages (W2-PH-API)", () => {
  it("RECEIPT_LANGS lists ar, en, fr, es", () => assert.deepEqual([...RECEIPT_LANGS], ["ar", "en", "fr", "es"]));
  for (const lang of RECEIPT_LANGS) {
    for (const [fmt, render] of [["thermal", renderReceiptHtml], ["a4", renderInvoiceA4Html]] as const) {
      it(`${lang} ${fmt}: lang/dir attributes and no blank label`, () => {
        const h = render(base, lang);
        assert.match(h, new RegExp(`<html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}">`));
        for (const v of Object.values(receiptLabels(lang))) assert.ok(v.trim().length > 0);
      });
    }
  }
  it("fr and es show their own labels", () => {
    const fr = renderReceiptHtml(base, "fr"), es = renderReceiptHtml(base, "es");
    for (const w of ["Sous-total", "Remise", "Reçu", "Client"]) assert.ok(fr.includes(w), w);
    for (const w of ["Subtotal", "Descuento", "Recibo", "Cliente"]) assert.ok(es.includes(w), w);
    assert.ok(renderInvoiceA4Html(base, "fr").includes("Paiements"));
    assert.ok(renderInvoiceA4Html(base, "es").includes("Pagos"));
  });
  it("money is identical in every language: the same amounts in the same order (minor units are not touched)", () => {
    const ref = amounts(renderReceiptHtml(base, "en"));
    for (const l of ["ar", "fr", "es"] as ReceiptLang[]) assert.equal(amounts(renderReceiptHtml(base, l)), ref, l);
    const refA4 = amounts(renderInvoiceA4Html(base, "en"));
    for (const l of ["ar", "fr", "es"] as ReceiptLang[]) assert.equal(amounts(renderInvoiceA4Html(base, l)), refA4, l);
  });
  it("T3 fiscal wording is held: the notice, the VAT label and the invoice title stay in the source language in fr/es", () => {
    for (const l of ["fr", "es"] as const) {
      const t = renderReceiptHtml(base, l), a = renderInvoiceA4Html(base, l);
      assert.ok(t.includes("Payment record. Not a tax invoice."), l);
      assert.ok(t.includes("incl. VAT"), l);
      assert.ok(a.includes("Sales invoice"), l);
      assert.ok(!t.includes("TVA") && !t.includes("IVA"), "no machine-translated tax word");
      assert.ok(!t.includes("facture fiscale") && !t.includes("factura fiscal"));
    }
  });
  it("80 mm thermal: fr/es labels fit (at most 35% longer than English, plus 4 characters of slack) and cells may wrap", () => {
    const en = receiptLabels("en");
    for (const l of ["fr", "es"] as const) {
      const t = receiptLabels(l);
      for (const k of Object.keys(en) as Array<keyof typeof en>) assert.ok(t[k].length <= Math.ceil(en[k].length * 1.35) + 4 || ["saved", "points"].includes(k), `${l}.${k}: ${t[k]}`);
      const h = renderReceiptHtml(base, l);
      assert.match(h, /overflow-wrap:anywhere/);
      assert.doesNotMatch(h, /overflow:hidden|text-overflow/);
    }
  });
  it("names and identifiers are bidi-isolated in fr/es and never translated (drug name, strength, lot)", () => {
    const h = renderReceiptHtml({ ...base, customer: { name: "عميل Ahmed", customerNo: "C-1" } }, "fr");
    assert.ok(h.includes('<bdi dir="auto">Paracetamol</bdi>'));
    assert.ok(h.includes('<bdi dir="ltr">500 mg</bdi>'));
    assert.ok(h.includes('<bdi dir="ltr">L123</bdi>'));
    assert.ok(h.includes('<bdi dir="auto">عميل Ahmed</bdi>'));
  });
  it("ar and en have no bidi wrappers (unchanged)", () => {
    for (const l of ["ar", "en"] as const) assert.ok(!renderReceiptHtml(base, l).includes("<bdi"));
  });
});

describe("?lang= parser (additive)", () => {
  const on = () => true, off = () => false;
  it("keeps the historic default and en", () => {
    assert.equal(receiptLangParam(undefined), "ar");
    assert.equal(receiptLangParam("zz"), "ar");
    assert.equal(receiptLangParam("en"), "en");
    assert.equal(receiptLangParam("ar", on), "ar");
  });
  it("fr/es only when the org flag is ON, otherwise English", () => {
    assert.equal(receiptLangParam("fr", off), "en");
    assert.equal(receiptLangParam("es"), "en");
    assert.equal(receiptLangParam("fr", on), "fr");
    assert.equal(receiptLangParam("es", (l) => l === "es"), "es");
    assert.equal(receiptLangParam("fr", (l) => l === "es"), "en");
  });
});

describe("flags", () => {
  it("pharmacy.i18n_fr and pharmacy.i18n_es exist and are launch-locked (OFF by default)", () => {
    for (const k of ["pharmacy.i18n_fr", "pharmacy.i18n_es"]) {
      const f = FLAG_DEFINITIONS.find((d) => d.key === k);
      assert.ok(f, k);
      assert.equal(f!.launchLocked, true);
    }
  });
});
