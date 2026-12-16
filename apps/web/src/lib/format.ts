import i18n from "./i18n";

const LOCALES: Record<string, string> = { ar: "ar-EG", en: "en-GB", fr: "fr-FR", es: "es-ES" };
/** Display only: amounts are the same numbers in every language (minor-unit values are never converted). */
export const localeFor = (lang: string): string => LOCALES[lang] ?? "en-GB";
const locale = () => localeFor(i18n.language);
export const fmtMoney = (v: string | number | null | undefined, currency = "EGP"): string => {
  const n = Number(v ?? 0);
  const cur = i18n.language === "ar" && currency === "EGP" ? "ج.م" : currency;
  return `${new Intl.NumberFormat(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} ${cur}`;
};
export const fmtNum = (v: number | string): string => new Intl.NumberFormat(locale()).format(Number(v));
export const fmtDate = (v: string | Date | null | undefined): string => (v ? new Intl.DateTimeFormat(locale(), { year: "numeric", month: "short", day: "2-digit" }).format(new Date(v)) : "—");
export const fmtDateTime = (v: string | Date | null | undefined): string => (v ? new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(v)) : "—");
export const drugName = (d: { brandName: string; brandNameAr?: string | null } | undefined | null): string => (d ? (i18n.language === "ar" && d.brandNameAr ? d.brandNameAr : d.brandName) : "—");
export const todayIso = (): string => new Date().toISOString().slice(0, 10);
