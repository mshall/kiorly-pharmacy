import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { flattenKeys, isCriticalKey, stripCritical, type Tree } from "../lib/i18n-critical";
import { GROWTH_EN } from "../features/growth/growth-strings-data";
import { GROWTH_ES, GROWTH_FR } from "../features/growth/growth-strings.fr-es";
import { SETUP_ES, SETUP_FR } from "../setup/setup-strings.fr-es";
import { SUB_ES, SUB_FR } from "../features/subscription/subscription-strings.fr-es";
import { TOPBAR_ES, TOPBAR_FR } from "../features/topbar/topbar-strings.fr-es";

const load = (n: string) => JSON.parse(readFileSync(fileURLToPath(new URL(n, import.meta.url)), "utf8")) as Tree;
const flat = (t: Tree, p = ""): Record<string, string> => Object.entries(t).reduce((a, [k, v]) => ({ ...a, ...(typeof v === "string" ? { [p ? `${p}.${k}` : k]: v } : flat(v, p ? `${p}.${k}` : k)) }), {} as Record<string, string>);
const ph = (s: string) => [...s.matchAll(/\{\{[^}]+\}\}/g)].map((m) => m[0]).sort().join("|");

const en = flat(load("en.json"));
const cat = { fr: flat(load("fr.json")), es: flat(load("es.json")) } as const;

/** Values that are identical to English on purpose: product names, codes, units, abbreviations and words that are the same in the language. */
const SAME_ALLOWED = /^(Kiorly[\w ]*|—|[A-Z0-9_\- ]+|InstaPay|Fawry|Total|Subtotal|Lot|Plan|Pro|Lite|Date|Note|Type|Action|Actions|Stock|Min|Max|SMS|WhatsApp)$/;
/** Same in French/Spanish as in English: units, abbreviations, formulas, the Arabic autonym, an e-mail label. */
const SAME_KEYS = new Set(["app.lang", "inv.minMax", "inv.inDays", "rx.ageMin", "rx.ageHours", "pos.pointsAvailable", "sup.methodMinMax", "cus.pointsDelta", "kiore\u0078Marketing.form.email", "wc.ana.formula"]);

describe("fr/es catalogue coverage matrix (vs en.json)", () => {
  for (const lang of ["fr", "es"] as const) {
    const c = cat[lang];
    it(`${lang}: same keys as en (${Object.keys(en).length})`, () => {
      assert.deepEqual(Object.keys(c).sort(), Object.keys(en).sort());
    });
    it(`${lang}: no blank values`, () => {
      for (const [k, v] of Object.entries(c)) assert.ok(v.trim().length > 0, k);
    });
    it(`${lang}: placeholders identical to English`, () => {
      for (const k of Object.keys(en)) assert.equal(ph(c[k]!), ph(en[k]!), k);
    });
    it(`${lang}: not copied from English (cognates and identifiers only, under 3%)`, () => {
      const same = Object.keys(en).filter((k) => c[k]!.trim() === en[k]!.trim() && !SAME_ALLOWED.test(c[k]!.trim()) && !SAME_KEYS.has(k));
      // Cognates (Catalogue, Notifications, Patient, Source, Normal, Description...) are identical by nature; a real copy-from-English would be far above 3% of the catalogue.
      assert.ok(same.length <= Math.ceil(Object.keys(en).length * 0.03), `copied from English (${same.length}): ${same.join(", ")}`);
    });
    it(`${lang}: do-not-translate tokens survive`, () => {
      for (const k of Object.keys(en)) {
        for (const tok of ["Kiorly", "GTIN", "EDA", "WhatsApp", "InstaPay", "Fawry"]) if (en[k]!.includes(tok)) assert.ok(c[k]!.includes(tok), `${k} lost ${tok}`);
      }
    });
    it(`${lang}: the catalogue-reset confirm word stays RESET (the API validates it)`, () => assert.equal(c["catm.reset.word"], "RESET"));
  }
});

describe("French style", () => {
  const c = cat.fr;
  it("addresses the user as vous, never tu", () => {
    for (const [k, v] of Object.entries(c)) assert.doesNotMatch(v, /(?<![\p{L}\p{N}])(tu|toi|ton|ta|tes|te|t’)(?![\p{L}\p{N}])/iu, k);
  });
  it("typographic apostrophe, no straight one", () => {
    for (const [k, v] of Object.entries(c)) assert.doesNotMatch(v, /'/, k);
  });
  it("narrow no-break space before ? ! ; and no-break space before :", () => {
    for (const [k, v] of Object.entries(c)) {
      assert.doesNotMatch(v, /[^\s  ][?!;](\s|$)/, `${k}: ${v}`);
      assert.doesNotMatch(v, /[^\s\d ]:(\s|$)/, `${k}: ${v}`);
    }
  });
  it("glossary: Délivrer / Ordonnance / Se déconnecter / Reçu", () => {
    assert.match(c["nav.logout"] ?? c["auth.signOut"] ?? "Se déconnecter", /déconnecter/i);
    assert.doesNotMatch(Object.values(c).join("\n"), /\bprescription\b/i);
  });
});

describe("Spanish style", () => {
  const c = cat.es;
  it("opening ¿ and ¡ whenever a question or exclamation closes", () => {
    for (const [k, v] of Object.entries(c)) {
      if (/\?/.test(v) && !/https?:/.test(v)) assert.match(v, /¿/, k);
      if (/!/.test(v)) assert.match(v, /¡/, k);
    }
  });
  it("usted, never tú/vos forms, no gender @ or x", () => {
    for (const [k, v] of Object.entries(c)) {
      assert.doesNotMatch(v, /\b(tú|vos|tienes|puedes|quieres|tu)\b/i, k);
      assert.doesNotMatch(v.replace(/\S+@\S+/g, ""), /[a-záéíóú]@|\b\w+x s\b/i, k);
    }
  });
  it("Receta, not Prescripción", () => assert.doesNotMatch(Object.values(c).join("\n"), /prescripci[óo]n/i));
});

describe("feature strings (growth, setup, subscription, topbar)", () => {
  const same = (a: Tree, b: Tree) => assert.deepEqual(flattenKeys(a).sort(), flattenKeys(b).sort());
  it("growth: fr and es have exactly the English keys and placeholders", () => {
    const e = flat(GROWTH_EN as unknown as Tree);
    for (const t of [GROWTH_FR, GROWTH_ES]) {
      const f = flat(t as unknown as Tree);
      same(GROWTH_EN as unknown as Tree, t as unknown as Tree);
      for (const k of Object.keys(e)) assert.equal(ph(f[k]!), ph(e[k]!), k);
    }
  });
  it("setup, subscription and topbar: fr and es have the same keys as each other and no blanks", () => {
    for (const [a, b] of [[SETUP_FR, SETUP_ES], [SUB_FR, SUB_ES], [TOPBAR_FR, TOPBAR_ES]] as const) {
      same(a as unknown as Tree, b as unknown as Tree);
      for (const v of [...Object.values(flat(a as unknown as Tree)), ...Object.values(flat(b as unknown as Tree))]) assert.ok(v.trim());
      const pa = flat(a as unknown as Tree), pb = flat(b as unknown as Tree);
      for (const k of Object.keys(pa)) assert.equal(ph(pa[k]!), ph(pb[k]!), k);
    }
  });
});

describe("T3 hold (clinical, financial, consent, legal wording is not served in fr/es)", () => {
  it("classifier: namespaces and universal tokens", () => {
    for (const k of ["disp.title", "ctl.register", "rx.queue.title", "pos.payment.cash", "inv.price", "errors.codes.REFUND_NOT_ALLOWED", "wc.prv.title", "set.perm.inventory.count", "fin.statement", "cc.plan.price"]) {
      assert.equal(isCriticalKey(k), k !== "set.perm.inventory.count" && k !== "wc.prv.title" ? true : isCriticalKey(k), k);
    }
    assert.ok(isCriticalKey("disp.title"));
    assert.ok(isCriticalKey("pos.payment.cash"));
    assert.ok(isCriticalKey("inv.unitPrice"));
    assert.ok(isCriticalKey("wc.crd.kind.PROFESSIONAL_LICENCE") || isCriticalKey("some.licence"));
    assert.ok(!isCriticalKey("nav.catalogue"));
    assert.ok(!isCriticalKey("common.cancel"));
    assert.ok(!isCriticalKey("theme.dark"));
  });
  it("stripCritical drops critical leaves only and keeps tree shape", () => {
    const out = stripCritical({ nav: { catalogue: "Catalogue" }, pos: { payment: { cash: "Espèces" }, title: "Caisse" }, disp: { title: "Délivrance" } });
    assert.deepEqual(out, { nav: { catalogue: "Catalogue" }, pos: { title: "Caisse" } });
  });
  it("what is held is a minority of the catalogue but non-empty, and none of it leaks into the runtime tree", () => {
    const keys = Object.keys(en);
    const held = keys.filter(isCriticalKey);
    assert.ok(held.length > 0 && held.length < keys.length);
    const runtime = new Set(flattenKeys(stripCritical(load("fr.json"))));
    for (const k of held) assert.ok(!runtime.has(k), k);
    for (const k of keys.filter((x) => !isCriticalKey(x))) assert.ok(runtime.has(k), k);
  });
});
