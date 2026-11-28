import { isValidGtin, normaliseSearchText } from "@kiorex/contracts";
import type { DrugInput } from "../catalogue.service";

/**
 * The pharmacy's own supplier or distributor file (price list, catalogue) for ITS OWN items. No permission of any authority is needed for what a pharmacy receives from its supplier, and nothing
 * here touches the national list. Headers are matched by alias; every value comes from the file. Rows with an error are reported and skipped; nothing is guessed.
 */
export interface SupplierIssue { rowNo: number | null; severity: "ERROR" | "WARNING"; code: string; message: string }
export interface SupplierRow extends DrugInput { sourceKey: string; edaRegNo?: string | null; rowNo: number }

const ALIASES: Record<string, string[]> = {
  brandName: ["brand name", "trade name", "name", "product", "product name", "item", "item name", "description", "الاسم", "اسم الصنف"],
  brandNameAr: ["arabic name", "name arabic", "trade name arabic", "الاسم العربي"],
  activeIngredient: ["active ingredient", "generic name", "generic", "ingredient", "المادة الفعالة"],
  strength: ["strength", "concentration", "التركيز"],
  dosageForm: ["dosage form", "form", "pharmaceutical form", "الشكل الدوائي"],
  packSize: ["pack size", "pack", "package", "size", "العبوة"],
  gtin: ["gtin", "barcode", "ean", "الباركود"],
  manufacturer: ["manufacturer", "company", "maker", "الشركة"],
  price: ["price", "unit price", "public price", "selling price", "السعر"],
  category: ["category", "group", "الفئة"],
  edaRegNo: ["eda reg no", "reg no", "registration number", "registration no", "رقم التسجيل"],
  supplierCode: ["supplier code", "item code", "code", "sku", "كود الصنف"],
  rxOnly: ["rx", "rx only", "prescription only", "prescription"],
  otc: ["otc", "over the counter"],
};
const norm = (h: string) => h.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");
const clean = (v: string | undefined) => { const s = (v ?? "").normalize("NFC").replace(/\s+/g, " ").trim(); return s === "" ? null : s; };
const yes = (v: string | null) => (v === null ? undefined : /^(1|y|yes|true|x|نعم)$/i.test(v) ? true : /^(0|n|no|false|لا)$/i.test(v) ? false : undefined);
const toDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)));

export function mapSupplierHeaders(headers: string[]) {
  const by: Record<string, number> = {}; const used = new Set<number>();
  for (const [field, al] of Object.entries(ALIASES)) {
    const want = new Set([field, ...al].map(norm));
    const i = headers.findIndex((h, ix) => !used.has(ix) && want.has(norm(h)));
    if (i >= 0) { by[field] = i; used.add(i); }
  }
  const missing = ["brandName", "activeIngredient", "dosageForm", "packSize"].filter((k) => by[k] === undefined);
  return { by, missing, unmapped: headers.filter((h, i) => !used.has(i) && h.trim() !== "") };
}

export function buildSupplierRows(headers: string[], data: string[][]): { rows: SupplierRow[]; issues: SupplierIssue[]; errorCount: number; warningCount: number; unmapped: string[] } {
  const m = mapSupplierHeaders(headers);
  const issues: SupplierIssue[] = []; let errorCount = 0, warningCount = 0; const rows: SupplierRow[] = [];
  const add = (rowNo: number | null, severity: "ERROR" | "WARNING", code: string, message: string) => { if (severity === "ERROR") errorCount++; else warningCount++; if (issues.length < 500) issues.push({ rowNo, severity, code, message }); };
  for (const k of m.missing) add(null, "ERROR", "MISSING_COLUMN", `The column "${k}" was not found in the file header`);
  if (m.missing.length) return { rows, issues, errorCount, warningCount, unmapped: m.unmapped };
  const seen = new Map<string, number>();
  data.forEach((r, i) => {
    const rowNo = i + 2; const get = (f: string) => (m.by[f] === undefined ? null : clean(r[m.by[f]!]));
    const brandName = get("brandName"), activeIngredient = get("activeIngredient"), dosageForm = get("dosageForm"), packSize = get("packSize");
    const before = errorCount;
    if (!brandName) add(rowNo, "ERROR", "MISSING_NAME", "Name is empty");
    if (!activeIngredient) add(rowNo, "ERROR", "MISSING_INGREDIENT", "Active ingredient is empty");
    if (!dosageForm) add(rowNo, "ERROR", "MISSING_FORM", "Dosage form is empty");
    if (!packSize) add(rowNo, "ERROR", "MISSING_PACK", "Pack size is empty");
    const gtinRaw = get("gtin"); const gtin = gtinRaw ? toDigits(gtinRaw).replace(/[\s-]/g, "") : null;
    if (gtin && !isValidGtin(gtin)) add(rowNo, "ERROR", "BAD_GTIN", `GTIN ${gtin.slice(0, 20)} has a wrong length or check digit`);
    const priceRaw = get("price"); const price = priceRaw ? toDigits(priceRaw).replace(/[,\s]/g, "") : null;
    if (price && !/^\d{1,9}(\.\d{1,2})?$/.test(price)) add(rowNo, "ERROR", "BAD_PRICE", `Price "${priceRaw!.slice(0, 20)}" is not a number`);
    if (errorCount > before) return;
    const code = get("supplierCode");
    const key = code ? `supplier:${code}` : gtin ? `gtin:${gtin}` : `name:${normaliseSearchText([brandName, get("strength"), dosageForm, packSize].join(" "))}`;
    const prev = seen.get(key);
    if (prev !== undefined) { add(rowNo, "ERROR", "DUPLICATE_ITEM", `Same item as row ${prev}`); return; }
    seen.set(key, rowNo);
    const edaRegNo = get("edaRegNo");
    rows.push({ rowNo, sourceKey: key, brandName: brandName!, brandNameAr: get("brandNameAr"), activeIngredient: activeIngredient!, strength: get("strength") ?? "", dosageForm: dosageForm!, packSize: packSize!, gtin, manufacturer: get("manufacturer"), price: price ?? null, category: get("category"), edaRegNo, rxOnly: yes(get("rxOnly")), otc: yes(get("otc")) });
  });
  return { rows, issues, errorCount, warningCount, unmapped: m.unmapped };
}
