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
  coldChain: ["cold chain", "coldchain", "fridge", "refrigerated", "سلسلة التبريد"],
  controlledSchedule: ["controlled schedule", "schedule", "controlled", "جدول المخدرات"],
  baseUnit: ["base unit", "unit", "uom", "stock unit", "الوحدة"],
};
/** Every field a file column can feed, in the order the template and the mapping step show them. */
export const IMPORT_FIELDS = Object.keys(ALIASES) as ReadonlyArray<keyof typeof ALIASES>;
/** The four fields a NEW item cannot exist without. */
export const CORE_FIELDS = ["brandName", "activeIngredient", "dosageForm", "packSize"] as const;
/** field -> zero-based column index in the file header (absent = not mapped). */
export type ColumnMapping = Record<string, number>;
export type ImportMode = "ADD_NEW" | "UPDATE_EXISTING" | "ADD_AND_UPDATE" | "REPLACE";
export const IMPORT_MODES: readonly ImportMode[] = ["ADD_NEW", "UPDATE_EXISTING", "ADD_AND_UPDATE", "REPLACE"];
/** Modes that may create items need the four core fields in every row; UPDATE_EXISTING only needs a key (barcode, EDA registration number or supplier code). */
export const modeCreates = (m: ImportMode) => m !== "UPDATE_EXISTING";
export const SCHEDULES = ["NONE", "SCHEDULE_1", "SCHEDULE_2", "SCHEDULE_3", "SCHEDULE_4"] as const;
const norm = (h: string) => h.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");
const clean = (v: string | undefined) => { const s = (v ?? "").normalize("NFC").replace(/\s+/g, " ").trim(); return s === "" ? null : s; };
const yes = (v: string | null) => (v === null ? undefined : /^(1|y|yes|true|x|نعم)$/i.test(v) ? true : /^(0|n|no|false|لا)$/i.test(v) ? false : undefined);
const toDigits = (s: string) => s.replace(/٫/g, ".").replace(/٬/g, "").replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)));

/** Auto-detects the mapping from the header (by alias, English and Arabic). `override` (from the mapping step) replaces the detection: unknown fields and out-of-range or repeated columns are dropped. */
export function mapSupplierHeaders(headers: string[], override?: ColumnMapping, needCore = true) {
  let by: Record<string, number> = {}; const used = new Set<number>();
  if (override) {
    for (const [field, ix] of Object.entries(override)) {
      if (!(field in ALIASES) || !Number.isInteger(ix) || ix < 0 || ix >= headers.length || used.has(ix)) continue;
      by[field] = ix; used.add(ix);
    }
  } else {
    for (const [field, al] of Object.entries(ALIASES)) {
      const want = new Set([field, ...al].map(norm));
      const i = headers.findIndex((h, ix) => !used.has(ix) && want.has(norm(h)));
      if (i >= 0) { by[field] = i; used.add(i); }
    }
  }
  const missing = needCore ? CORE_FIELDS.filter((k) => by[k] === undefined) : [];
  return { by, missing: missing as string[], unmapped: headers.filter((h, i) => !used.has(i) && h.trim() !== "") };
}

export interface BuildOptions { mapping?: ColumnMapping; mode?: ImportMode; maxIssues?: number }
export function buildSupplierRows(headers: string[], data: string[][], opts: BuildOptions = {}): { rows: SupplierRow[]; issues: SupplierIssue[]; errorCount: number; warningCount: number; unmapped: string[]; mapping: ColumnMapping; errorRows: Set<number> } {
  const mode = opts.mode ?? "ADD_AND_UPDATE"; const creates = modeCreates(mode); const maxIssues = opts.maxIssues ?? 500;
  const m = mapSupplierHeaders(headers, opts.mapping, creates);
  const issues: SupplierIssue[] = []; let errorCount = 0, warningCount = 0; const rows: SupplierRow[] = []; const errorRows = new Set<number>();
  const add = (rowNo: number | null, severity: "ERROR" | "WARNING", code: string, message: string) => { if (severity === "ERROR") { errorCount++; if (rowNo !== null) errorRows.add(rowNo); } else warningCount++; if (issues.length < maxIssues) issues.push({ rowNo, severity, code, message }); };
  for (const k of m.missing) add(null, "ERROR", "MISSING_COLUMN", `The column "${k}" was not found in the file header`);
  if (!creates && m.by.gtin === undefined && m.by.edaRegNo === undefined && m.by.supplierCode === undefined) add(null, "ERROR", "MISSING_COLUMN", "Updating needs at least one of: barcode, EDA registration number, supplier code");
  if (errorCount) return { rows, issues, errorCount, warningCount, unmapped: m.unmapped, mapping: m.by, errorRows };
  const seen = new Map<string, number>(); const seenEda = new Map<string, number>();
  data.forEach((r, i) => {
    const rowNo = i + 2; const get = (f: string) => (m.by[f] === undefined ? null : clean(r[m.by[f]!]));
    const brandName = get("brandName"), activeIngredient = get("activeIngredient"), dosageForm = get("dosageForm"), packSize = get("packSize");
    const before = errorCount;
    if (creates) {
      if (!brandName) add(rowNo, "ERROR", "MISSING_NAME", "Name is empty");
      if (!activeIngredient) add(rowNo, "ERROR", "MISSING_INGREDIENT", "Active ingredient is empty");
      if (!dosageForm) add(rowNo, "ERROR", "MISSING_FORM", "Dosage form is empty");
      if (!packSize) add(rowNo, "ERROR", "MISSING_PACK", "Pack size is empty");
    }
    const schedRaw = get("controlledSchedule"); let controlledSchedule: (typeof SCHEDULES)[number] | undefined;
    if (schedRaw) {
      const sv = toDigits(schedRaw).toUpperCase().replace(/[\s-]+/g, "_");
      controlledSchedule = (/^(NONE|NO|0|N)$/.test(sv) ? "NONE" : /^(SCHEDULE_)?[1-4]$/.test(sv) ? (`SCHEDULE_${sv.slice(-1)}` as (typeof SCHEDULES)[number]) : undefined);
      if (!controlledSchedule) add(rowNo, "ERROR", "BAD_SCHEDULE", `Controlled schedule "${schedRaw.slice(0, 20)}" is not NONE or 1 to 4`);
    }
    const gtinRaw = get("gtin"); const gtin = gtinRaw ? toDigits(gtinRaw).replace(/[\s-]/g, "") : null;
    if (gtin && !isValidGtin(gtin)) add(rowNo, "ERROR", "BAD_GTIN", `GTIN ${gtin.slice(0, 20)} has a wrong length or check digit`);
    const priceRaw = get("price"); const price = priceRaw ? toDigits(priceRaw).replace(/[,\s]/g, "") : null;
    if (price && !/^\d{1,9}(\.\d{1,2})?$/.test(price)) add(rowNo, "ERROR", "BAD_PRICE", `Price "${priceRaw!.slice(0, 20)}" is not a number`);
    if (errorCount > before) return;
    const code = get("supplierCode"); const edaRegNo = get("edaRegNo");
    if (!creates && !code && !gtin && !edaRegNo) { add(rowNo, "ERROR", "MISSING_KEY", "The row has no barcode, EDA registration number or supplier code to find the item by"); return; }
    const key = code ? `supplier:${code}` : gtin ? `gtin:${gtin}` : brandName ? `name:${normaliseSearchText([brandName, get("strength"), dosageForm, packSize].join(" "))}` : `eda:${edaRegNo}`;
    const prev = seen.get(key);
    if (prev !== undefined) { add(rowNo, "ERROR", "DUPLICATE_ITEM", `Same item as row ${prev}`); return; }
    if (edaRegNo) { const pe = seenEda.get(edaRegNo.toLowerCase()); if (pe !== undefined) { add(rowNo, "ERROR", "DUPLICATE_ITEM", `Same EDA registration number as row ${pe}`); return; } }
    seen.set(key, rowNo); if (edaRegNo) seenEda.set(edaRegNo.toLowerCase(), rowNo);
    rows.push({ rowNo, sourceKey: key, brandName: brandName ?? "", brandNameAr: get("brandNameAr"), activeIngredient: activeIngredient ?? "", strength: get("strength") ?? "", dosageForm: dosageForm ?? "", packSize: packSize ?? "", gtin, manufacturer: get("manufacturer"), price: price ?? null, category: get("category"), edaRegNo, rxOnly: yes(get("rxOnly")), otc: yes(get("otc")), coldChain: yes(get("coldChain")), controlledSchedule, baseUnit: get("baseUnit") });
  });
  return { rows, issues, errorCount, warningCount, unmapped: m.unmapped, mapping: m.by, errorRows };
}
