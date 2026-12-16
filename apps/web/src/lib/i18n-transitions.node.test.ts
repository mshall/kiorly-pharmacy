import { describe, it, before } from "node:test";
import assert from "node:assert/strict";

/** Language transitions (acceptance L08/L16): switching language changes i18n, lang/dir and the saved choice and nothing else; fr/es stay OFF until their flags are ON. */
const store = new Map<string, string>();
let fetches = 0;
const docEl: { lang: string; dir: string } = { lang: "", dir: "" };
Object.assign(globalThis, {
  document: { documentElement: docEl, title: "" },
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) },
  fetch: async () => { fetches++; return new Response("{}"); },
});
Object.defineProperty(globalThis, "navigator", { value: { languages: ["fr-FR", "en"], language: "fr-FR" }, configurable: true });

type Mod = typeof import("./i18n");
type Fmt = typeof import("./format");
let m: Mod, fmt: Fmt;
before(async () => { m = await import("./i18n"); fmt = await import("./format"); });

describe("fr/es are OFF by default", () => {
  it("boot skips a French browser language while the flag is off and takes the next supported one (English)", () => {
    assert.equal(m.default.language, "en");
    assert.deepEqual(m.enabledLangs(), ["ar", "en"]);
  });
  it("setLang('fr') with the flag off lands on English, never on a half-served language", () => {
    m.setLang("fr");
    assert.equal(m.default.language, "en");
    assert.equal(docEl.dir, "ltr");
  });
});

describe("with the flags ON", () => {
  before(() => m.applyLangFlags({ fr: true, es: true }));
  it("four options in the order ar, en, fr, es", () => assert.deepEqual(m.enabledLangs(), ["ar", "en", "fr", "es"]));
  it("switching sets lang, dir and the saved choice, and makes no request", () => {
    const before = fetches;
    for (const [l, dir] of [["fr", "ltr"], ["es", "ltr"], ["ar", "rtl"], ["en", "ltr"]] as const) {
      m.setLang(l);
      assert.equal(m.default.language, l);
      assert.equal(docEl.lang, l);
      assert.equal(docEl.dir, dir);
      assert.equal(store.get("kiorly.lang"), l);
    }
    assert.equal(fetches, before, "a language switch must not call the network (no duplicate POS/payment side effects)");
  });
  it("switching to the current language is a no-op", () => {
    m.setLang("fr");
    let changes = 0;
    const h = () => { changes++; };
    m.default.on("languageChanged", h);
    m.setLang("fr");
    m.default.off("languageChanged", h);
    assert.equal(changes, 0);
  });
  it("French and Spanish render their own wording", () => {
    m.setLang("fr");
    assert.equal(m.default.t("common.cancel"), "Annuler");
    m.setLang("es");
    assert.equal(m.default.t("common.cancel"), "Cancelar");
  });
  it("T3 keys fall back to English in fr/es (never machine-translated)", () => {
    const en = m.default.getFixedT("en");
    for (const l of ["fr", "es"] as const) {
      m.setLang(l);
      for (const k of ["disp.title", "ctl.title", "pos.payment.title"]) {
        if (m.default.exists(k, { lng: "en" })) assert.equal(m.default.t(k), en(k), `${l} ${k}`);
      }
    }
  });
  it("feature strings carry fr/es and hold T3 keys", async () => {
    await import("../features/topbar/topbar-strings");
    m.setLang("fr");
    assert.equal(m.default.t("topbar.findMedicine"), "Trouver un médicament");
    assert.equal(m.default.t("topbar.price"), m.default.getFixedT("en")("topbar.price"), "price is a financial token: held in English");
    m.setLang("es");
    assert.equal(m.default.t("topbar.findMedicine"), "Buscar un medicamento");
  });
  it("money: the same amount has the same digits in en, fr and es (display only)", () => {
    const digits = (s: string) => s.replace(/\D/g, "");
    const out: string[] = [];
    for (const l of ["en", "fr", "es"] as const) { m.setLang(l); out.push(digits(fmt.fmtMoney("1234.5"))); }
    assert.deepEqual(out, ["123450", "123450", "123450"]);
    assert.equal(fmt.localeFor("fr"), "fr-FR");
    assert.equal(fmt.localeFor("es"), "es-ES");
  });
});

describe("flags turning OFF again", () => {
  it("a user on French drops to English, and the saved choice returns when the flag comes back", () => {
    m.applyLangFlags({ fr: true, es: true });
    m.setLang("fr");
    m.applyLangFlags({ fr: false, es: true });
    assert.equal(m.default.language, "en");
    assert.equal(store.get("kiorly.lang"), "fr");
    m.applyLangFlags({ fr: true, es: true });
    assert.equal(m.default.language, "fr");
  });
});
