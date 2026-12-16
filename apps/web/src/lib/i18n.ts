import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import ar from "../locales/ar.json";
import en from "../locales/en.json";
import fr from "../locales/fr.json";
import es from "../locales/es.json";
import { stripCritical, type Tree } from "./i18n-critical";

/** ar and en are always on. fr and es (KIORLY_I18N_FR_ES) are MACHINE_DRAFT and appear only when the org flags pharmacy.i18n_fr / pharmacy.i18n_es are ON. */
export type Lang = "en" | "ar" | "fr" | "es";
export const LATIN_LANGS = ["fr", "es"] as const;
export type LatinLang = (typeof LATIN_LANGS)[number];
const KEY = "kiorly.lang";

const isLang = (v: unknown): v is Lang => v === "ar" || v === "en" || v === "fr" || v === "es";
const isLatin = (v: unknown): v is LatinLang => v === "fr" || v === "es";

/** Enabled optional languages. Default OFF: an unknown flag never turns a draft language on. */
const enabled: Record<LatinLang, boolean> = { fr: false, es: false };
export const isLangEnabled = (l: Lang): boolean => (isLatin(l) ? enabled[l] : true);
export const enabledLangs = (): Lang[] => (["ar", "en", "fr", "es"] as const).filter(isLangEnabled);
let version = 0;
const listeners = new Set<() => void>();
/** useSyncExternalStore pair so menus re-render when flags arrive. */
export const subscribeLangFlags = (fn: () => void): (() => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const langFlagsVersion = (): number => version;

export function applyDirection(lang: Lang): void {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  document.title = i18n.t("app.docTitle", { lng: lang }); // «كيورلي للصيدليات» in Arabic
}

function stored(): Lang | null {
  try {
    const saved = localStorage.getItem(KEY);
    return isLang(saved) ? saved : null;
  } catch {
    return null; /* storage unavailable */
  }
}

function browserLang(): Lang | null {
  try {
    for (const l of navigator.languages ?? [navigator.language]) {
      const base = String(l).toLowerCase().split("-")[0];
      if (isLang(base) && isLangEnabled(base)) return base;
    }
  } catch {
    /* no navigator */
  }
  return null;
}

/** Boot language: only ar/en can be chosen before the flags are known. */
function initialLang(): Lang {
  const s = stored();
  if (s && isLangEnabled(s)) return s;
  // A saved fr/es waits for the flags (applyLangFlags); until then English, the next step of the fallback chain.
  if (s) return "en";
  return browserLang() ?? "ar";
}

/** Changes language only: no request, no query invalidation, no router change, so screen, filters, selected patient, drafts and any POS state stay as they are. */
export function setLang(lang: Lang): void {
  if (!isLangEnabled(lang)) lang = "en";
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    /* ignore */
  }
  if (i18n.language === lang) return;
  void i18n.changeLanguage(lang);
  applyDirection(lang);
}

/** Called once the user's flags are known (and when they change). A disabled language in use falls back to English; the saved choice returns when its flag comes on. */
export function applyLangFlags(flags: { fr: boolean; es: boolean }): void {
  const changed = enabled.fr !== (flags.fr === true) || enabled.es !== (flags.es === true);
  enabled.fr = flags.fr === true;
  enabled.es = flags.es === true;
  if (changed) { version++; listeners.forEach((fn) => fn()); }
  const cur = i18n.language as Lang;
  if (!isLangEnabled(cur)) {
    void i18n.changeLanguage("en");
    applyDirection("en");
    return;
  }
  const s = stored();
  if (s && s !== cur && isLangEnabled(s)) {
    void i18n.changeLanguage(s);
    applyDirection(s);
  }
}

/** Register extra strings (feature string files) under `path`. fr/es go through the T3 hold. */
export function addStrings(path: string, bundles: { en: object; ar: object; fr?: object; es?: object }, overwrite = true): void {
  i18n.addResourceBundle("en", "translation", { [path]: bundles.en }, true, overwrite);
  i18n.addResourceBundle("ar", "translation", { [path]: bundles.ar }, true, overwrite);
  for (const l of LATIN_LANGS) {
    const b = bundles[l];
    if (b) i18n.addResourceBundle(l, "translation", stripCritical({ [path]: b } as Tree), true, overwrite);
  }
}

const lng = initialLang();
void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    ar: { translation: ar },
    fr: { translation: stripCritical(fr as Tree) },
    es: { translation: stripCritical(es as Tree) },
  },
  lng,
  fallbackLng: { fr: ["en", "ar"], es: ["en", "ar"], default: ["en"] },
  interpolation: { escapeValue: false },
  returnObjects: true,
});
applyDirection(lng);

export default i18n;
