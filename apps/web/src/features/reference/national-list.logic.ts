/** Pure helpers of the National list tab (unit tested). The API enforces every rule again; this decides what is shown. */
export interface RefRow {
  itemKey: string; version: number; status: "ACTIVE" | "WITHDRAWN"; edaRegNo: string; nameEn: string; nameAr: string | null; genericName: string | null; strength: string | null; dosageForm: string | null; packDetails: string | null; gtin: string | null;
  applicant: string | null; manufacturer: string | null; productType: string | null; registrationStatus: string | null; sourceName: string; sourceAsOf: string; sourceVersion: string | null; licenceCode: string; snapshotSeq: number; adoptedDrugId: string | null;
}
export interface RefStatus {
  kind: string; officialSearchUrl: string; configured: boolean; empty: boolean; name: string; nameAr: string | null; licenceCode: string | null; attributionText: string; snapshotSeq: number; asOf: string | null; sourceName: string | null; sourceVersion: string | null; itemCount: number;
  lastSyncAt: string | null; lastAttemptAt: string | null; lastStatus: "NEVER" | "OK" | "FAILED"; lastError: string | null;
}
export type EmptyReason = "licensing" | "notConfigured" | "failed" | null;
/** Why the list is empty, for the right message: never "no results" when the list was never loaded. */
export function emptyReason(s: RefStatus | undefined): EmptyReason {
  if (!s || !s.empty) return null;
  if (s.lastStatus === "FAILED" && s.snapshotSeq === 0) return "failed";
  if (!s.configured && s.snapshotSeq === 0 && s.lastStatus === "NEVER") return "notConfigured";
  return "licensing";
}
/** Dispensing class the dialog preselects: only from what the source states, otherwise nothing is preselected and the pharmacist must choose. */
export function preselectClass(legalStatus: unknown): "RX" | "OTC" | "" {
  const v = String(legalStatus ?? "").toLowerCase();
  if (/(^|\b)(rx|prescription|pom)\b/.test(v)) return "RX";
  if (/\botc\b|over the counter|general sale/.test(v)) return "OTC";
  return "";
}
export const canAdopt = (r: Pick<RefRow, "status" | "adoptedDrugId">) => r.status === "ACTIVE" && !r.adoptedDrugId;
export const missingFields = (r: Pick<RefRow, "genericName" | "dosageForm" | "packDetails">): string[] => [!r.genericName && "activeIngredient", !r.dosageForm && "dosageForm", !r.packDetails && "packSize"].filter(Boolean) as string[];
export const adoptBody = (f: { legalClass: string; controlledSchedule: string; coldChain: boolean; price: string; category: string; activeIngredient: string; dosageForm: string; packSize: string }) => ({
  legalClass: f.legalClass, ...(f.controlledSchedule !== "NONE" ? { controlledSchedule: f.controlledSchedule } : {}), ...(f.coldChain ? { coldChain: true } : {}), ...(f.price.trim() ? { price: f.price.trim() } : {}), ...(f.category.trim() ? { category: f.category.trim() } : {}),
  ...(f.activeIngredient.trim() ? { activeIngredient: f.activeIngredient.trim() } : {}), ...(f.dosageForm.trim() ? { dosageForm: f.dosageForm.trim() } : {}), ...(f.packSize.trim() ? { packSize: f.packSize.trim() } : {}),
});
