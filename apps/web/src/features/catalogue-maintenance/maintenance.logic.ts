/** Pure helpers of the catalogue reset dialog and the import wizard (unit tested). The API enforces every rule again; this decides what is shown and enabled. */

export type ImportMode = "ADD_NEW" | "UPDATE_EXISTING" | "ADD_AND_UPDATE" | "REPLACE";
export const IMPORT_MODES: ImportMode[] = ["ADD_AND_UPDATE", "ADD_NEW", "UPDATE_EXISTING", "REPLACE"];
export type ColumnMapping = Record<string, number>;
export interface Issue { rowNo: number | null; severity: "ERROR" | "WARNING"; code: string; message: string }
export interface PlanSummary { create: number; update: number; unchanged: number; skipped: number; skippedBy: Record<string, number> }
export interface PreviewResult {
  mode: ImportMode; fileName: string; format: "csv" | "xlsx"; rowCount: number; headers: string[]; autoMapping: ColumnMapping; mapping: ColumnMapping; fields: string[]; sampleRows: string[][];
  validRows: number; errorRowCount: number; errorCount: number; warningCount: number; issues: Issue[]; issuesTruncated: boolean; unmapped: string[];
  plan: PlanSummary; replace: { archive: number; kept: number } | null; planSample: Array<{ rowNo: number; action: string; reason: string | null; name: string; changed: string[] }>; limits: { maxRows: number; maxBytes: number };
}
export interface RunView { runId: string; status: "RUNNING" | "COMPLETED" | "FAILED" | "NONE"; totalRows: number; processedRows: number; created: number; updated: number; unchanged: number; skipped: number; resetBatchId: string | null; replayed?: boolean; skippedInvalid?: number }

/** The steps of the wizard, in order. */
export const STEPS = ["file", "columns", "review"] as const;
export type Step = (typeof STEPS)[number];

/** A field is required in the file only when the chosen mode can create items. */
export const CORE_FIELDS = ["brandName", "activeIngredient", "dosageForm", "packSize"] as const;
export const requiredFields = (mode: ImportMode): string[] => (mode === "UPDATE_EXISTING" ? [] : [...CORE_FIELDS]);
export const KEY_FIELDS = ["gtin", "edaRegNo", "supplierCode"] as const;

/** Fields not yet mapped that the mode needs (or, for update-only, no key column at all). */
export function missingMapping(mode: ImportMode, mapping: ColumnMapping): string[] {
  const need = requiredFields(mode).filter((f) => mapping[f] === undefined);
  if (mode === "UPDATE_EXISTING" && !KEY_FIELDS.some((f) => mapping[f] !== undefined)) need.push("key");
  return need;
}

/** Sets one field to a column (or clears it). A column feeds one field only: choosing it elsewhere moves it. */
export function setMapping(mapping: ColumnMapping, field: string, column: number | null): ColumnMapping {
  const next: ColumnMapping = {};
  for (const [f, c] of Object.entries(mapping)) if (f !== field && c !== column) next[f] = c;
  if (column !== null) next[field] = column;
  return next;
}

export const canApply = (p: PreviewResult | undefined, o: { skipInvalid: boolean; replaceAck: boolean; pending: boolean; missing: string[] }) => {
  if (!p || o.pending || o.missing.length) return false;
  if (p.mode === "REPLACE" && !o.replaceAck) return false;
  if (p.errorRowCount > 0 && !o.skipInvalid) return false;
  return p.plan.create + p.plan.update > 0 || (p.mode === "REPLACE" && !!p.replace && p.replace.archive > 0 && p.validRows > 0);
};

/** Rows that would be written (the import has something to do). */
export const willWrite = (p: PreviewResult) => p.plan.create + p.plan.update;

export const progressPct = (r: Pick<RunView, "processedRows" | "totalRows"> | undefined) => (!r || !r.totalRows ? 0 : Math.min(100, Math.floor((r.processedRows / r.totalRows) * 100)));

/** Error report as CSV (UTF-8 with byte order mark so Excel shows Arabic), formula-safe. */
export function errorReportCsv(issues: Issue[], headers: { row: string; severity: string; code: string; message: string }): string {
  const cell = (v: string | number | null) => { let s = v === null ? "" : String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return `\uFEFF${[[headers.row, headers.severity, headers.code, headers.message], ...issues.map((i) => [i.rowNo, i.severity, i.code, i.message])].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
}

/** Why the confirm button of the reset dialog is (not) enabled. The server compares again. */
export function resetConfirmOk(typed: string, pharmacyName: string, words: string[]): boolean {
  const n = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  const t = n(typed);
  return t !== "" && (t === n(pharmacyName) || words.some((w) => n(w) === t));
}

export interface ResetSummary {
  pharmacyName: string; retentionDays: number;
  remove: { items: number; own: number; adopted: number; pricedItems: number; priceEntries: number; packUnits: number; reorderPolicies: number };
  protected: { items: number; stock: number; orders: number; purchaseOrders: number; prescriptions: number };
  kept: { stockLots: number; stockMovements: number; sales: number; dispensings: number; purchaseOrders: number; nationalListItems: number; sharedDemoItems: number };
  canReset: boolean;
  batches: Array<{ id: string; status: string; itemCount: number; createdAt: string; expiresAt: string; canUndo: boolean }>;
}
export const undoable = (s: ResetSummary | undefined) => s?.batches.find((b) => b.canUndo);
export const daysLeft = (iso: string, now = Date.now()) => Math.max(0, Math.ceil((new Date(iso).getTime() - now) / 86_400_000));
