import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "../../../generated/prisma/client";
import { PrismaService } from "../../../prisma/prisma.service";
import { DomainError } from "../../../common/errors";
import { PriceService } from "../price.service";
import { CatalogueService } from "../catalogue.service";
import { readTable, TableReadError } from "../reference/table-reader";
import { buildSupplierRows, IMPORT_FIELDS, IMPORT_MODES, type ColumnMapping, type ImportMode, type SupplierRow } from "../reference/supplier-import";
import { CatalogueResetService } from "./catalogue-reset.service";
import { protectedDrugs } from "./catalogue-guard";
import { CatalogueIndex, planRows, summarisePlan, type ExistingDrug, type PlanItem } from "./import-plan";
import { csvWriter, xlsxWriter } from "@kiorex/engines";
/** First row = header; every cell is text (the template is filled in by hand). */
const textSheet = (name: string, rows: string[][]): xlsxWriter.XlsxSheet => ({ name, columns: rows[0]!.map((header) => ({ header, kind: "text" as const })), rows: rows.slice(1), freezeHeader: true });

export const MAX_IMPORT_ROWS = 10_000;
export const maxImportBytes = () => { const n = Number(process.env.CATALOGUE_IMPORT_MAX_BYTES ?? 5 * 1024 * 1024); return Number.isFinite(n) && n > 0 ? n : 5 * 1024 * 1024; };
const CHUNK = 250;
const MAX_ISSUES = 5000;

/** Template columns: the canonical header of each field (the same words the auto-detection knows, English). */
export const TEMPLATE_HEADERS = ["name", "arabic name", "active ingredient", "strength", "dosage form", "pack size", "barcode", "manufacturer", "price", "category", "eda reg no", "supplier code", "rx only", "otc", "cold chain", "controlled schedule", "base unit"];
const TEMPLATE_EXAMPLES = [
  ["EXAMPLE Paracetamol 500 mg (delete this row)", "مثال باراسيتامول (احذف هذا الصف)", "Paracetamol", "500 mg", "tablet", "20 tablets", "", "Example Pharma", "25.00", "Analgesics", "", "EX-001", "no", "yes", "no", "NONE", "pack"],
  ["EXAMPLE Amoxicillin 500 mg (delete this row)", "مثال أموكسيسيلين (احذف هذا الصف)", "Amoxicillin", "500 mg", "capsule", "16 capsules", "", "Example Pharma", "62.50", "Antibiotics", "", "EX-002", "yes", "no", "no", "NONE", "pack"],
];
const HELP: string[][] = [["column", "meaning"], ["name", "Trade name (required for new items)"], ["arabic name", "Arabic trade name"], ["active ingredient", "Generic name (required for new items)"], ["strength", "For example 500 mg"], ["dosage form", "tablet, capsule, syrup ... (required for new items)"], ["pack size", "For example 20 tablets (required for new items)"], ["barcode", "GTIN / EAN, 8 to 14 digits, used to find existing items"], ["price", "Your selling price, up to 2 decimals"], ["eda reg no", "EDA registration number, used to find existing items"], ["supplier code", "Your supplier's item code, used to find existing items"], ["rx only / otc / cold chain", "yes or no"], ["controlled schedule", "NONE or 1 to 4"], ["base unit", "pack, strip, bottle ..."]];

type Lines = ReturnType<typeof readTable>;
export interface ImportInput { name: string; body: Buffer }

@Injectable()
export class CatalogueImportService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(CatalogueService) private readonly catalogue: CatalogueService, @Inject(CatalogueResetService) private readonly reset: CatalogueResetService, @Inject(PriceService) private readonly prices: PriceService) {}

  template(format: "csv" | "xlsx"): { body: Buffer | string; type: string; ext: string } {
    if (format === "xlsx") return { body: xlsxWriter.xlsxWorkbook([textSheet("Catalogue", [TEMPLATE_HEADERS, ...TEMPLATE_EXAMPLES]), textSheet("Help", HELP)]), type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx" };
    return { body: csvWriter.toCsv([TEMPLATE_HEADERS, ...TEMPLATE_EXAMPLES]), type: "text/csv; charset=utf-8", ext: "csv" };
  }

  private read(file: ImportInput): Lines {
    if (!file.body.length) throw new DomainError("EMPTY_FILE", "The file is empty", 400);
    if (file.body.length > maxImportBytes()) throw new DomainError("FILE_TOO_LARGE", `The file is larger than ${Math.round(maxImportBytes() / 1048576)} MB`, 413);
    try { return readTable(file.body, file.name); } catch (e) { if (e instanceof TableReadError) throw new DomainError(e.code, e.message, 400); throw e; }
  }

  private async loadIndex(orgId: string, only?: Set<string>): Promise<CatalogueIndex> {
    const drugs = await this.prisma.drug.findMany({ where: { orgId, active: true, archivedAt: null, ...(only ? { id: { in: [...only] } } : {}) } });
    const prices = new Map((await this.prisma.priceBookEntry.findMany({ where: { orgId, branchId: null, effectiveTo: null }, select: { drugId: true, price: true } })).map((p) => [p.drugId, p.price.toFixed(2)]));
    const prefix = `${orgId}:`;
    return new CatalogueIndex(drugs.map((d): ExistingDrug => ({ id: d.id, sourceKey: d.sourceKey?.startsWith(prefix) ? d.sourceKey.slice(prefix.length) : null, gtin: d.gtin, edaRegNo: d.edaRegNo, origin: d.origin, brandName: d.brandName, brandNameAr: d.brandNameAr, activeIngredient: d.activeIngredient, strength: d.strength, dosageForm: d.dosageForm, packSize: d.packSize, manufacturer: d.manufacturer, category: d.category, rxOnly: d.rxOnly, otc: d.otc, coldChain: d.coldChain, controlledSchedule: d.controlledSchedule, baseUnit: d.baseUnit, price: prices.get(d.id) ?? null })));
  }

  /** The existing items a mode compares the file against: all live own items, or (replace) only those a reset would keep because open work or stock points at them. */
  private async indexFor(orgId: string, mode: ImportMode) {
    if (mode !== "REPLACE") return { idx: await this.loadIndex(orgId), archive: 0, kept: 0 };
    const prot = await protectedDrugs(this.prisma, orgId);
    const total = await this.prisma.drug.count({ where: { orgId, active: true, archivedAt: null } });
    return { idx: await this.loadIndex(orgId, new Set(prot.keys())), archive: total - prot.size, kept: prot.size };
  }

  /** Dry run: validates every row and says what would happen, writes nothing. */
  async preview(orgId: string, file: ImportInput, mode: ImportMode, mapping?: ColumnMapping) {
    const table = this.read(file);
    if (table.rows.length > MAX_IMPORT_ROWS) throw new DomainError("TOO_MANY_ROWS", `At most ${MAX_IMPORT_ROWS} rows per file; split the file`, 400, { max: MAX_IMPORT_ROWS });
    const auto = buildSupplierRows(table.headers, table.rows, { mode, maxIssues: MAX_ISSUES }).mapping;
    const built = buildSupplierRows(table.headers, table.rows, { mode, mapping: mapping ?? undefined, maxIssues: MAX_ISSUES });
    const { idx, archive, kept } = await this.indexFor(orgId, mode);
    const plan = planRows(built.rows, idx, mode);
    const issues = [...built.issues];
    for (const p of plan) if (p.action === "skip" && issues.length < MAX_ISSUES) issues.push({ rowNo: p.rowNo, severity: "WARNING", code: p.reason === "EXISTS" ? "ALREADY_EXISTS" : p.reason === "NOT_FOUND" ? "NOT_FOUND" : p.reason === "KEY_CONFLICT" ? "KEY_CONFLICT" : "AMBIGUOUS_MATCH", message: skipMessage(p.reason) });
    const name = (r: SupplierRow) => r.brandName || r.gtin || r.edaRegNo || r.sourceKey;
    return {
      mode, fileName: file.name.slice(0, 200), fileHash: createHash("sha256").update(file.body).digest("hex"), format: table.format, delimiter: table.delimiter ?? null,
      rowCount: table.rows.length, headers: table.headers, autoMapping: auto, mapping: built.mapping, fields: IMPORT_FIELDS, sampleRows: table.rows.slice(0, 5),
      validRows: built.rows.length, errorRowCount: built.errorRows.size, errorCount: built.errorCount, warningCount: built.warningCount + plan.filter((p) => p.action === "skip").length,
      issues: issues.slice(0, MAX_ISSUES), issuesTruncated: built.errorCount + built.warningCount > MAX_ISSUES, unmapped: built.unmapped,
      plan: summarisePlan(plan), replace: mode === "REPLACE" ? { archive, kept } : null,
      planSample: plan.filter((p) => p.action !== "unchanged").slice(0, 30).map((p) => ({ rowNo: p.rowNo, action: p.action, reason: p.reason ?? null, name: name(p.row), changed: p.changed })),
      limits: { maxRows: MAX_IMPORT_ROWS, maxBytes: maxImportBytes() },
    };
  }

  async apply(orgId: string, actorId: string, file: ImportInput, o: { mode: ImportMode; mapping?: ColumnMapping; idempotencyKey: string; skipInvalid?: boolean }) {
    if (!IMPORT_MODES.includes(o.mode)) throw new DomainError("BAD_MODE", "Unknown import mode", 400);
    if (!/^[A-Za-z0-9._:-]{8,100}$/.test(o.idempotencyKey)) throw new DomainError("BAD_IDEMPOTENCY_KEY", "Send an Idempotency-Key of 8 to 100 letters, digits or . _ : -", 400);
    const table = this.read(file);
    if (table.rows.length > MAX_IMPORT_ROWS) throw new DomainError("TOO_MANY_ROWS", `At most ${MAX_IMPORT_ROWS} rows per file; split the file`, 400, { max: MAX_IMPORT_ROWS });
    const fileHash = createHash("sha256").update(file.body).digest("hex");
    const sig = `${o.mode}|${JSON.stringify(Object.entries(o.mapping ?? {}).sort())}|${o.skipInvalid ? 1 : 0}`;
    const mapHash = createHash("sha256").update(sig).digest("hex").slice(0, 16);
    const prev = await this.prisma.catalogueImportRun.findUnique({ where: { orgId_idempotencyKey: { orgId, idempotencyKey: o.idempotencyKey } } });
    if (prev) {
      if (prev.fileHash !== `${fileHash}:${mapHash}`) throw new DomainError("IDEMPOTENCY_KEY_REUSED", "This key was used for a different file or settings", 409);
      if (prev.status === "COMPLETED") return { replayed: true, ...runView(prev) };
      if (prev.status === "RUNNING" && Date.now() - prev.startedAt.getTime() < 10 * 60_000) throw new DomainError("IMPORT_IN_PROGRESS", "This import is still running", 409, runView(prev));
    }
    const busy = await this.prisma.catalogueImportRun.findFirst({ where: { orgId, status: "RUNNING", startedAt: { gt: new Date(Date.now() - 10 * 60_000) }, ...(prev ? { id: { not: prev.id } } : {}) } });
    if (busy) throw new DomainError("IMPORT_IN_PROGRESS", "Another import of this pharmacy is still running", 409, runView(busy));

    const built = buildSupplierRows(table.headers, table.rows, { mode: o.mode, mapping: o.mapping, maxIssues: 50 });
    if (built.errorRows.size > 0 && !o.skipInvalid) throw new DomainError("FILE_HAS_ERRORS", "Fix the errors in the file first, or choose to skip the rows with errors", 409, { errorRows: built.errorRows.size });
    if (!built.rows.length) throw new DomainError("EMPTY_FILE", "There are no valid rows to import", 400);

    const run = prev
      ? await this.prisma.catalogueImportRun.update({ where: { id: prev.id }, data: { status: "RUNNING", error: null, finishedAt: null } })
      : await this.prisma.catalogueImportRun.create({ data: { orgId, actorId, idempotencyKey: o.idempotencyKey, fileName: file.name.slice(0, 200), fileHash: `${fileHash}:${mapHash}`, mode: o.mode, totalRows: built.rows.length } }).catch((e: unknown) => { throw (e as { code?: string }).code === "P2002" ? new DomainError("IMPORT_IN_PROGRESS", "This import is already running", 409) : e; });
    try {
      let resetBatchId = run.resetBatchId;
      if (o.mode === "REPLACE" && !resetBatchId) {
        try { resetBatchId = (await this.reset.reset(orgId, actorId, "", "IMPORT_REPLACE", true)).batchId; } catch (e) { if (!(e instanceof DomainError && e.code === "NOTHING_TO_RESET")) throw e; }
        if (resetBatchId) await this.prisma.catalogueImportRun.update({ where: { id: run.id }, data: { resetBatchId } });
      }
      const idx = await this.loadIndex(orgId);
      const plan = planRows(built.rows, idx, o.mode);
      const counts = { created: 0, updated: 0, unchanged: plan.filter((p) => p.action === "unchanged").length, skipped: plan.filter((p) => p.action === "skip").length };
      const work = plan.filter((p) => p.action === "create" || p.action === "update");
      let processed = counts.unchanged + counts.skipped;
      await this.prisma.catalogueImportRun.update({ where: { id: run.id }, data: { processedRows: processed, unchanged: counts.unchanged, skipped: counts.skipped } });
      for (let i = 0; i < work.length; i += CHUNK) {
        const chunk = work.slice(i, i + CHUNK);
        const r = await this.writeChunk(orgId, actorId, chunk);
        counts.created += r.created; counts.updated += r.updated; processed += chunk.length;
        await this.prisma.catalogueImportRun.update({ where: { id: run.id }, data: { processedRows: processed, created: counts.created, updated: counts.updated } });
      }
      const done = await this.prisma.catalogueImportRun.update({ where: { id: run.id }, data: { status: "COMPLETED", finishedAt: new Date(), processedRows: built.rows.length, ...counts } });
      await this.prisma.auditLog.create({ data: { orgId, actorId, action: "catalogue.import", entityType: "Drug", entityId: run.id, meta: { runId: run.id, mode: o.mode, ...counts, rows: built.rows.length, skippedInvalid: built.errorRows.size, resetBatchId, fileHash } } });
      return { replayed: false, ...runView(done), skippedInvalid: built.errorRows.size };
    } catch (e) {
      await this.prisma.catalogueImportRun.update({ where: { id: run.id }, data: { status: "FAILED", finishedAt: new Date(), error: String((e as Error).message ?? e).slice(0, 500) } }).catch(() => undefined);
      throw e;
    }
  }

  private async writeChunk(orgId: string, actorId: string, items: PlanItem[]) {
    let created = 0, updated = 0;
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`catalogue:${orgId}`}))`;
      for (const p of items) {
        const r = p.row;
        if (p.action === "create") {
          const controlled = r.controlledSchedule ?? "NONE"; const rx = (r.rxOnly ?? controlled !== "NONE") || controlled !== "NONE"; const otc = controlled !== "NONE" || rx ? false : r.otc ?? true;
          const groupId = await this.catalogue.ensureGroup(tx, r);
          const d = await tx.drug.create({ data: { orgId, brandName: r.brandName, brandNameAr: r.brandNameAr ?? null, activeIngredient: r.activeIngredient.trim(), strength: r.strength.trim(), dosageForm: r.dosageForm.trim(), packSize: r.packSize, gtin: r.gtin ?? null, manufacturer: r.manufacturer ?? null, rxOnly: rx, controlledSchedule: controlled, coldChain: r.coldChain ?? false, otc, category: r.category ?? null, ...(r.baseUnit ? { baseUnit: r.baseUnit } : {}), edaRegNo: r.edaRegNo ?? null, sourceKey: `${orgId}:${r.sourceKey}`, origin: "OWN", substitutionGroupId: groupId } });
          if (r.price != null) await tx.priceBookEntry.create({ data: { orgId, drugId: d.id, price: r.price, effectiveFrom: new Date("2000-01-01T00:00:00.000Z"), createdBy: actorId } });
          created++;
        } else {
          const { count } = await tx.drug.updateMany({ where: { id: p.existingId!, orgId, archivedAt: null }, data: p.patch as Prisma.DrugUpdateManyMutationInput });
          if (!count) continue;
          if (p.patch && ["activeIngredient", "strength", "dosageForm"].some((k) => k in p.patch!)) {
            const cur = await tx.drug.findUniqueOrThrow({ where: { id: p.existingId! } });
            await tx.drug.update({ where: { id: cur.id }, data: { substitutionGroupId: await this.catalogue.ensureGroup(tx, cur) } });
          }
          if (p.price) {
            // a new central version now (or just after the newest one), through the kernel's nextPrice (append-only)
            const newest = await tx.priceBookEntry.findFirst({ where: { orgId, drugId: p.existingId!, branchId: null }, orderBy: { effectiveFrom: "desc" }, select: { effectiveFrom: true } });
            const from = new Date(Math.max(Date.now(), (newest?.effectiveFrom.getTime() ?? 0) + 1));
            await this.prices.writeVersion(tx, { orgId, drugId: p.existingId!, branchId: null, price: String(p.price), at: from, actorId });
          }
          updated++;
        }
      }
    }, { timeout: 60_000, maxWait: 20_000 });
    return { created, updated };
  }

  async run(orgId: string, id: string) { const r = await this.prisma.catalogueImportRun.findFirst({ where: { id, orgId } }); if (!r) throw new DomainError("NOT_FOUND", "Import not found", 404); return runView(r); }
  async runByKey(orgId: string, key: string) { const r = await this.prisma.catalogueImportRun.findUnique({ where: { orgId_idempotencyKey: { orgId, idempotencyKey: key } } }); return r ? runView(r) : { status: "NONE" as const }; }
}

const skipMessage = (r?: string) => r === "EXISTS" ? "Already in your catalogue; skipped (add-new mode)" : r === "NOT_FOUND" ? "No item with this barcode, EDA registration number or supplier code; skipped (update-only mode)" : r === "KEY_CONFLICT" ? "The EDA registration number belongs to another item of yours; skipped" : "More than one item has this barcode; skipped";
const runView = (r: { id: string; status: string; mode: string; totalRows: number; processedRows: number; created: number; updated: number; unchanged: number; skipped: number; resetBatchId: string | null; error: string | null; startedAt: Date; finishedAt: Date | null }) => ({ runId: r.id, status: r.status, mode: r.mode, totalRows: r.totalRows, processedRows: r.processedRows, created: r.created, updated: r.updated, unchanged: r.unchanged, skipped: r.skipped, resetBatchId: r.resetBatchId, error: r.error, startedAt: r.startedAt, finishedAt: r.finishedAt });
