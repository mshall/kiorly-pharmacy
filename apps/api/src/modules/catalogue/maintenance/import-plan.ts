import type { ImportMode, SupplierRow } from "../reference/supplier-import";

/** The existing item as the planner needs it (own, live, same pharmacy). `sourceKey` is without the `<orgId>:` prefix. */
export interface ExistingDrug {
  id: string; sourceKey: string | null; gtin: string | null; edaRegNo: string | null; origin: "OWN" | "REFERENCE" | "LEGACY_SEED";
  brandName: string; brandNameAr: string | null; activeIngredient: string; strength: string; dosageForm: string; packSize: string; manufacturer: string | null;
  category: string | null; rxOnly: boolean; otc: boolean; coldChain: boolean; controlledSchedule: string; baseUnit: string; price: string | null;
}
export type PlanAction = "create" | "update" | "unchanged" | "skip";
export interface PlanItem { rowNo: number; action: PlanAction; reason?: "EXISTS" | "NOT_FOUND" | "KEY_CONFLICT" | "AMBIGUOUS"; existingId?: string; changed: string[]; patch?: Record<string, unknown>; price?: string; row: SupplierRow }

/** Fields an adopted (REFERENCE) item takes from the national list: a file never edits them (DRUG_REFERENCE_LOCKED). */
const LOCKED = new Set(["brandName", "brandNameAr", "activeIngredient", "strength", "dosageForm", "packSize", "gtin", "manufacturer", "edaRegNo"]);
const money = (v: string | null | undefined) => (v === null || v === undefined || v === "" ? null : Number(v).toFixed(2));

/** In-memory index of the pharmacy's live items by EDA registration number, barcode and supplier key. Pure; the importer keeps it in step with what it creates. */
export class CatalogueIndex {
  private byEda = new Map<string, ExistingDrug>(); private byGtin = new Map<string, ExistingDrug[]>(); private byKey = new Map<string, ExistingDrug>(); private all = new Map<string, ExistingDrug>();
  constructor(items: ExistingDrug[] = []) { for (const i of items) this.add(i); }
  get size() { return this.all.size; }
  add(e: ExistingDrug) {
    this.all.set(e.id, e);
    if (e.edaRegNo) this.byEda.set(e.edaRegNo.toLowerCase(), e);
    if (e.gtin) { const l = (this.byGtin.get(e.gtin) ?? []).filter((x) => x.id !== e.id); l.push(e); this.byGtin.set(e.gtin, l); }
    if (e.sourceKey) this.byKey.set(e.sourceKey, e);
  }
  /** EDA registration number, then barcode (must be unique among the items), then the supplier key of an earlier import. */
  find(r: SupplierRow): { item?: ExistingDrug; ambiguous?: boolean } {
    if (r.edaRegNo) { const e = this.byEda.get(r.edaRegNo.toLowerCase()); if (e) return { item: e }; }
    if (r.gtin) { const l = this.byGtin.get(r.gtin); if (l && l.length > 1) return { ambiguous: true }; if (l?.[0]) return { item: l[0] }; }
    const k = this.byKey.get(r.sourceKey); if (k) return { item: k };
    return {};
  }
  edaOwner(eda: string) { return this.byEda.get(eda.toLowerCase()); }
}

/** What would change on `e` if `r` were applied (only values present in the file; empty cells never erase). */
export function diffRow(e: ExistingDrug, r: SupplierRow): { patch: Record<string, unknown>; changed: string[]; price?: string } {
  const patch: Record<string, unknown> = {}; const changed: string[] = []; const locked = e.origin === "REFERENCE";
  const text = (f: keyof SupplierRow & keyof ExistingDrug) => {
    const v = r[f] as string | null | undefined; if (v === null || v === undefined || v === "") return;
    if (locked && LOCKED.has(f)) return;
    const same = f === "edaRegNo" ? (e[f] ?? "").toLowerCase() === v.toLowerCase() : (e[f] ?? "") === v;
    if (!same) { patch[f] = v; changed.push(f); }
  };
  (["brandName", "brandNameAr", "activeIngredient", "strength", "dosageForm", "packSize", "gtin", "manufacturer", "edaRegNo", "category", "baseUnit"] as const).forEach(text);
  if (r.coldChain !== undefined && r.coldChain !== e.coldChain) { patch.coldChain = r.coldChain; changed.push("coldChain"); }
  // regulatory consistency (KPCAT02): controlled implies Rx and never OTC; Rx is never OTC
  const sched = r.controlledSchedule ?? e.controlledSchedule; let rx = r.rxOnly ?? e.rxOnly; let otc = r.otc ?? e.otc;
  if (sched !== "NONE") { rx = true; otc = false; } else if (rx) otc = false;
  if (sched !== e.controlledSchedule) { patch.controlledSchedule = sched; changed.push("controlledSchedule"); }
  if (rx !== e.rxOnly) { patch.rxOnly = rx; changed.push("rxOnly"); }
  if (otc !== e.otc) { patch.otc = otc; changed.push("otc"); }
  const newPrice = money(r.price); const price = newPrice !== null && newPrice !== money(e.price) ? newPrice : undefined;
  if (price !== undefined) changed.push("price");
  return { patch, changed: [...new Set(changed)], price };
}

/** Decides what each row does under `mode`. Creates are added to the index so a later row of the same file sees them. Pure (no I/O). */
export function planRows(rows: SupplierRow[], idx: CatalogueIndex, mode: ImportMode, newId: (r: SupplierRow) => string = (r) => `new:${r.rowNo}`): PlanItem[] {
  const out: PlanItem[] = [];
  for (const r of rows) {
    const { item, ambiguous } = idx.find(r);
    if (ambiguous) { out.push({ rowNo: r.rowNo, action: "skip", reason: "AMBIGUOUS", changed: [], row: r }); continue; }
    if (!item) {
      if (mode === "UPDATE_EXISTING") { out.push({ rowNo: r.rowNo, action: "skip", reason: "NOT_FOUND", changed: [], row: r }); continue; }
      const id = newId(r);
      idx.add({ id, sourceKey: r.sourceKey, gtin: r.gtin ?? null, edaRegNo: r.edaRegNo ?? null, origin: "OWN", brandName: r.brandName, brandNameAr: r.brandNameAr ?? null, activeIngredient: r.activeIngredient, strength: r.strength, dosageForm: r.dosageForm, packSize: r.packSize, manufacturer: r.manufacturer ?? null, category: r.category ?? null, rxOnly: !!r.rxOnly, otc: !!r.otc, coldChain: !!r.coldChain, controlledSchedule: r.controlledSchedule ?? "NONE", baseUnit: r.baseUnit ?? "pack", price: r.price ?? null });
      out.push({ rowNo: r.rowNo, action: "create", changed: [], row: r }); continue;
    }
    if (mode === "ADD_NEW") { out.push({ rowNo: r.rowNo, action: "skip", reason: "EXISTS", existingId: item.id, changed: [], row: r }); continue; }
    const d = diffRow(item, r);
    const other = d.patch.edaRegNo ? idx.edaOwner(String(d.patch.edaRegNo)) : undefined;
    if (other && other.id !== item.id) { out.push({ rowNo: r.rowNo, action: "skip", reason: "KEY_CONFLICT", existingId: item.id, changed: [], row: r }); continue; }
    out.push({ rowNo: r.rowNo, action: d.changed.length ? "update" : "unchanged", existingId: item.id, changed: d.changed, patch: d.patch, price: d.price, row: r });
    if (d.changed.length) { Object.assign(item, d.patch); if (d.price) item.price = d.price; idx.add(item); }
  }
  return out;
}

export const summarisePlan = (items: PlanItem[]) => {
  const n = { create: 0, update: 0, unchanged: 0, skipped: 0 }; const why: Record<string, number> = {};
  for (const i of items) { if (i.action === "skip") { n.skipped++; why[i.reason!] = (why[i.reason!] ?? 0) + 1; } else n[i.action]++; }
  return { ...n, skippedBy: why };
};
