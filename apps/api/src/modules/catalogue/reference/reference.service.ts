import { Inject, Injectable } from "@nestjs/common";
import { EDA_SEARCH_URL, normaliseSearchText } from "@kiorex/contracts";
import { Prisma } from "../../../generated/prisma/client";
import { PrismaService } from "../../../prisma/prisma.service";
import { DomainError, notFound } from "../../../common/errors";
import { CatalogueService, type DrugInput } from "../catalogue.service";
import { buildSupplierRows } from "./supplier-import";
import { readTable, TableReadError } from "./table-reader";
import { KIND, ReferenceSyncService } from "./reference-sync";

type Row = Record<string, any>;
const MAX_PAGE = 100;
export const MAX_SUPPLIER_ROWS = 5000;

export interface ReferenceFilters { q?: string; form?: string; status?: string; adopted?: string; hasArabic?: string; cursor?: string; limit?: string }
export interface AdoptInput {
  /** Required: the pharmacist confirms the dispensing class; it is never taken from the source unless the source states it (and even then the dialog preselects, a person confirms). */
  legalClass: "RX" | "OTC";
  controlledSchedule?: "NONE" | "SCHEDULE_1" | "SCHEDULE_2" | "SCHEDULE_3" | "SCHEDULE_4";
  coldChain?: boolean; price?: string; vatRate?: string; category?: string; baseUnit?: string;
  /** Only when the list entry has none: the pharmacy states what the list leaves empty. */
  activeIngredient?: string; dosageForm?: string; packSize?: string; strength?: string;
}

const LOCKED_TO_COLUMNS = (r: Row) => ({
  brandName: r.nameEn as string, brandNameAr: (r.nameAr as string | null) ?? null, activeIngredient: r.genericName as string | null, strength: r.strength as string | null, dosageForm: r.dosageForm as string | null,
  packSize: r.packDetails as string | null, gtin: r.gtin as string | null, manufacturer: ((r.manufacturer ?? r.applicant) as string | null) ?? null, edaRegNo: r.edaRegNo as string,
});

@Injectable()
export class ReferenceService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(CatalogueService) private readonly catalogue: CatalogueService, @Inject(ReferenceSyncService) private readonly sync: ReferenceSyncService) {}

  /** What the screen needs to say the right thing: mirror state, sync result, whether the feed is configured. Never an error when empty. */
  async status() {
    const s = await this.sync.state();
    const empty = !s || s.snapshotSeq === 0 || s.itemCount === 0;
    return {
      kind: KIND, officialSearchUrl: EDA_SEARCH_URL, configured: this.sync.configured(), empty,
      name: s?.name ?? "Registered medicines (Egyptian Drug Authority)", nameAr: s?.nameAr ?? null, licenceCode: s?.licenceCode ?? null, attributionText: s?.attributionText ?? "", snapshotSeq: s?.snapshotSeq ?? 0,
      asOf: s?.asOf ? s.asOf.toISOString().slice(0, 10) : null, sourceName: s?.sourceName ?? null, sourceVersion: s?.sourceVersion ?? null, itemCount: s?.itemCount ?? 0,
      lastSyncAt: s?.lastSyncAt ?? null, lastAttemptAt: s?.lastAttemptAt ?? null, lastStatus: s?.lastStatus ?? "NEVER", lastError: s?.lastError ?? null,
    };
  }

  private filter(orgId: string, f: ReferenceFilters) {
    const where: Prisma.Sql[] = [Prisma.sql`true`];
    if (f.form) where.push(Prisma.sql`r."dosageForm" = ${f.form}`);
    where.push(f.status === "WITHDRAWN" ? Prisma.sql`r.status = 'WITHDRAWN'` : f.status === "ALL" ? Prisma.sql`true` : Prisma.sql`r.status = 'ACTIVE'`);
    if (f.hasArabic === "true") where.push(Prisma.sql`r."nameAr" IS NOT NULL`);
    if (f.adopted === "true") where.push(Prisma.sql`d.id IS NOT NULL`); else if (f.adopted === "false") where.push(Prisma.sql`d.id IS NULL`);
    for (const tok of normaliseSearchText(f.q).split(" ").filter(Boolean).slice(0, 8)) where.push(Prisma.sql`r."searchText" LIKE ${`%${tok.replace(/[\\%_]/g, "\\$&")}%`}`);
    void orgId;
    return where;
  }

  async list(orgId: string, f: ReferenceFilters) {
    const where = this.filter(orgId, f);
    const limit = Math.min(MAX_PAGE, Math.max(1, Number(f.limit) || 50));
    if (f.cursor) {
      let cur: [string, string];
      try { cur = JSON.parse(Buffer.from(f.cursor, "base64url").toString("utf8")); if (!Array.isArray(cur) || cur.length !== 2) throw new Error(); } catch { throw new DomainError("BAD_CURSOR", "Bad cursor", 400); }
      where.push(Prisma.sql`(r."sortKey", r."itemKey") > (${String(cur[0])}, ${String(cur[1])})`);
    }
    const rows = await this.prisma.$queryRaw<Row[]>`SELECT r."itemKey", r.version, r.status, r."edaRegNo", r."nameEn", r."nameAr", r."genericName", r.strength, r."dosageForm", r."packDetails", r.gtin, r.applicant, r.manufacturer, r."productType", r."registrationStatus", r."sortKey", r."sourceName", r."sourceAsOf", r."sourceVersion", r."licenceCode", r."snapshotSeq", d.id AS "adoptedDrugId"
      FROM "ReferenceDrug" r LEFT JOIN "Drug" d ON d."orgId" = ${orgId} AND d."referenceItemId" = r."itemKey" WHERE ${Prisma.join(where, " AND ")} ORDER BY r."sortKey", r."itemKey" LIMIT ${limit + 1}`;
    const page = rows.slice(0, limit); const last = page[page.length - 1];
    return { items: page.map((r) => ({ ...r, sourceAsOf: (r.sourceAsOf as Date).toISOString().slice(0, 10), sortKey: undefined })), nextCursor: rows.length > limit && last ? Buffer.from(JSON.stringify([last.sortKey, last.itemKey])).toString("base64url") : null, officialSearchUrl: EDA_SEARCH_URL };
  }

  async forms() { return (await this.prisma.$queryRaw<Array<{ v: string }>>`SELECT DISTINCT "dosageForm" AS v FROM "ReferenceDrug" WHERE "dosageForm" IS NOT NULL ORDER BY 1 LIMIT 200`).map((x) => x.v); }

  async get(orgId: string, itemKey: string) {
    const r = await this.prisma.referenceDrug.findUnique({ where: { itemKey } });
    if (!r) throw notFound("ReferenceDrug", itemKey);
    const d = await this.prisma.drug.findFirst({ where: { orgId, referenceItemId: itemKey }, select: { id: true } });
    return { ...r, sourceAsOf: r.sourceAsOf.toISOString().slice(0, 10), adoptedDrugId: d?.id ?? null, officialSearchUrl: EDA_SEARCH_URL };
  }

  /**
   * Adopt = COPY one list entry into this pharmacy's own catalogue (origin REFERENCE, linked by itemKey and version). The pharmacist confirms the dispensing class; price is optional and is only what the
   * pharmacy types; stock is never touched. A withdrawn entry cannot be adopted. The same entry cannot be adopted twice (database unique index).
   */
  async adopt(orgId: string, actorId: string, itemKey: string, dto: AdoptInput) {
    const r = await this.prisma.referenceDrug.findUnique({ where: { itemKey } });
    if (!r) throw notFound("ReferenceDrug", itemKey);
    if (r.status !== "ACTIVE") throw new DomainError("REFERENCE_WITHDRAWN", "This entry was withdrawn by the source and cannot be adopted", 409);
    if (dto.legalClass !== "RX" && dto.legalClass !== "OTC") throw new DomainError("CLASSIFICATION_REQUIRED", "Confirm whether the item is prescription-only (RX) or over the counter (OTC)", 400);
    const existing = await this.prisma.drug.findFirst({ where: { orgId, referenceItemId: itemKey }, select: { id: true } });
    if (existing) throw new DomainError("ALREADY_ADOPTED", "This entry is already in your catalogue", 409, { drugId: existing.id });
    const c = LOCKED_TO_COLUMNS(r);
    const activeIngredient = c.activeIngredient ?? dto.activeIngredient?.trim() ?? null, dosageForm = c.dosageForm ?? dto.dosageForm?.trim() ?? null, packSize = c.packSize ?? dto.packSize?.trim() ?? null;
    const missing = [!activeIngredient && "activeIngredient", !dosageForm && "dosageForm", !packSize && "packSize"].filter(Boolean);
    if (missing.length) throw new DomainError("REFERENCE_INCOMPLETE", `The list entry has no ${missing.join(", ")}: enter it to adopt`, 400, { missing });
    const controlled = dto.controlledSchedule ?? "NONE";
    if (controlled !== "NONE" && dto.legalClass === "OTC") throw new DomainError("CLASSIFICATION_CONFLICT", "A controlled item cannot be over the counter", 400);
    const input: DrugInput = {
      sourceKey: `ref:${KIND}:${itemKey}`, brandName: c.brandName, brandNameAr: c.brandNameAr, activeIngredient: activeIngredient!, strength: c.strength ?? dto.strength?.trim() ?? "", dosageForm: dosageForm!, packSize: packSize!, gtin: c.gtin, manufacturer: c.manufacturer,
      rxOnly: dto.legalClass === "RX", otc: dto.legalClass === "OTC", controlledSchedule: controlled, coldChain: dto.coldChain ?? false, vatRate: dto.vatRate ?? null, category: dto.category ?? null, baseUnit: dto.baseUnit ?? null,
      price: dto.price ?? null, edaRegNo: c.edaRegNo, marketCodes: { EG: { edaCode: c.edaRegNo } }, extra: { origin: "REFERENCE", referenceItemId: itemKey, referenceVersionAtAdoption: r.version },
    };
    try { await this.catalogue.importDrugs(orgId, [input], actorId); } catch (e) {
      if ((e as { code?: string }).code === "P2002" || /Unique constraint|unique/i.test(String((e as Error).message))) { const x = await this.prisma.drug.findFirst({ where: { orgId, OR: [{ referenceItemId: itemKey }, { edaRegNo: c.edaRegNo }] }, select: { id: true } }); throw new DomainError("ALREADY_ADOPTED", "This registration is already in your catalogue", 409, { drugId: x?.id ?? null }); }
      throw e;
    }
    await this.prisma.auditLog.create({ data: { orgId, actorId, action: "catalogue.reference_adopt", entityType: "Drug", entityId: itemKey, meta: { itemKey, version: r.version } } });
    return this.catalogue.get(orgId, (await this.prisma.drug.findFirstOrThrow({ where: { orgId, referenceItemId: itemKey } })).id);
  }

  // ───────────── matching own drugs to the list (proposals, a person confirms) ─────────────

  async scanMatches(orgId: string) {
    const created = await this.prisma.$executeRaw`
      INSERT INTO "ReferenceMatch" (id, "orgId", "drugId", "itemKey", "matchedBy")
      SELECT gen_random_uuid()::text, ${orgId}, d.id, r."itemKey", m.by
        FROM "Drug" d
        JOIN LATERAL (
          SELECT (SELECT r2."itemKey" FROM "ReferenceDrug" r2 WHERE r2.status = 'ACTIVE' AND r2."edaRegNo" = COALESCE(d."edaRegNo", d."marketCodes"->'EG'->>'edaCode') LIMIT 1) AS "itemKey", 'EDA_REG_NO' AS by
          WHERE COALESCE(d."edaRegNo", d."marketCodes"->'EG'->>'edaCode') IS NOT NULL
          UNION ALL
          SELECT (SELECT r3."itemKey" FROM "ReferenceDrug" r3 WHERE r3.status = 'ACTIVE' AND r3.gtin = d.gtin LIMIT 1), 'GTIN' WHERE d.gtin IS NOT NULL
        ) m ON m."itemKey" IS NOT NULL
        JOIN "ReferenceDrug" r ON r."itemKey" = m."itemKey"
       WHERE d."orgId" = ${orgId} AND d.origin = 'OWN' AND d."referenceItemId" IS NULL AND d.active = true
         AND NOT EXISTS (SELECT 1 FROM "Drug" a WHERE a."orgId" = ${orgId} AND a."referenceItemId" = r."itemKey")
      ON CONFLICT ("orgId", "drugId", "itemKey") DO NOTHING`;
    return { proposed: Number(created), ...(await this.matches(orgId)) };
  }

  async matches(orgId: string) {
    const rows = await this.prisma.$queryRaw<Row[]>`SELECT m.id, m."matchedBy", m."drugId", m."itemKey", d."brandName", d.strength AS "drugStrength", d."dosageForm" AS "drugForm", d.gtin AS "drugGtin", r."nameEn", r.strength, r."dosageForm", r."edaRegNo", r.gtin
      FROM "ReferenceMatch" m JOIN "Drug" d ON d.id = m."drugId" JOIN "ReferenceDrug" r ON r."itemKey" = m."itemKey" WHERE m."orgId" = ${orgId} AND m.status = 'PROPOSED' ORDER BY m."createdAt" LIMIT 200`;
    return { items: rows };
  }

  /** A person confirms: the own drug is linked to the list entry (reference id and version), nothing else changes: not its names, price, flags or stock. */
  async decideMatch(orgId: string, actorId: string, id: string, decision: "CONFIRMED" | "DISMISSED") {
    const m = await this.prisma.referenceMatch.findFirst({ where: { id, orgId } });
    if (!m) throw notFound("ReferenceMatch", id);
    if (m.status !== "PROPOSED") throw new DomainError("MATCH_DECIDED", "This suggestion was already decided", 409);
    await this.prisma.$transaction(async (tx) => {
      if (decision === "CONFIRMED") {
        const r = await tx.referenceDrug.findUnique({ where: { itemKey: m.itemKey } });
        if (!r || r.status !== "ACTIVE") throw new DomainError("REFERENCE_WITHDRAWN", "The list entry is no longer active", 409);
        const clash = await tx.drug.findFirst({ where: { orgId, referenceItemId: m.itemKey }, select: { id: true } });
        if (clash) throw new DomainError("ALREADY_ADOPTED", "Another item of yours is already linked to this entry", 409, { drugId: clash.id });
        const d = await tx.drug.findFirstOrThrow({ where: { id: m.drugId, orgId } });
        await tx.drug.update({ where: { id: m.drugId }, data: { referenceItemId: m.itemKey, referenceVersionAtAdoption: r.version, ...(d.edaRegNo ? {} : { edaRegNo: r.edaRegNo }) } });
      }
      await tx.referenceMatch.update({ where: { id }, data: { status: decision, decidedBy: actorId, decidedAt: new Date() } });
      await tx.auditLog.create({ data: { orgId, actorId, action: `catalogue.reference_match_${decision.toLowerCase()}`, entityType: "Drug", entityId: m.drugId, meta: { itemKey: m.itemKey, matchedBy: m.matchedBy } } });
    });
    return { id, status: decision };
  }

  // ───────────── a list entry changed after adoption ─────────────

  async changes(orgId: string) {
    const rows = await this.prisma.$queryRaw<Row[]>`SELECT d.id AS "drugId", d."brandName", d."brandNameAr", d."activeIngredient", d.strength, d."dosageForm", d."packSize", d.gtin, d.manufacturer, d.origin, d."referenceVersionAtAdoption" AS "adoptedVersion",
        r."itemKey", r.version AS "currentVersion", r.status, r."nameEn", r."nameAr", r."genericName", r.strength AS "refStrength", r."dosageForm" AS "refForm", r."packDetails", r.gtin AS "refGtin", COALESCE(r.manufacturer, r.applicant) AS "refManufacturer"
      FROM "Drug" d JOIN "ReferenceDrug" r ON r."itemKey" = d."referenceItemId" WHERE d."orgId" = ${orgId} AND (r.version > COALESCE(d."referenceVersionAtAdoption", 0) OR r.status = 'WITHDRAWN') ORDER BY d."brandName" LIMIT 500`;
    return { items: rows.map((r) => ({ drugId: r.drugId, itemKey: r.itemKey, brandName: r.brandName, origin: r.origin, withdrawn: r.status === "WITHDRAWN", adoptedVersion: r.adoptedVersion, currentVersion: r.currentVersion, changes: r.origin === "REFERENCE" ? diffFields(r) : [] })) };
  }

  /** Accept the list's update on an ADOPTED drug: only the reference fields and the recorded version move. Price, stock, flags, category and VAT are never touched. For a linked own item only the version moves. */
  async acceptChange(orgId: string, actorId: string, drugId: string) {
    const d = await this.prisma.drug.findFirst({ where: { id: drugId, orgId } });
    if (!d || !d.referenceItemId) throw notFound("Drug", drugId);
    const r = await this.prisma.referenceDrug.findUnique({ where: { itemKey: d.referenceItemId } });
    if (!r) throw notFound("ReferenceDrug", d.referenceItemId);
    if (r.status === "WITHDRAWN" && d.origin === "REFERENCE") throw new DomainError("REFERENCE_WITHDRAWN", "The source withdrew this entry: keep the item as it is or deactivate it", 409);
    const c = LOCKED_TO_COLUMNS(r);
    const data: Prisma.DrugUncheckedUpdateInput = { referenceVersionAtAdoption: r.version };
    if (d.origin === "REFERENCE") Object.assign(data, { brandName: c.brandName, brandNameAr: c.brandNameAr, ...(c.activeIngredient ? { activeIngredient: c.activeIngredient } : {}), ...(c.strength !== null ? { strength: c.strength } : {}), ...(c.dosageForm ? { dosageForm: c.dosageForm } : {}), ...(c.packSize ? { packSize: c.packSize } : {}), gtin: c.gtin, manufacturer: c.manufacturer, edaRegNo: c.edaRegNo });
    await this.prisma.$transaction(async (tx) => {
      await tx.drug.update({ where: { id: drugId }, data });
      await tx.auditLog.create({ data: { orgId, actorId, action: "catalogue.reference_accept", entityType: "Drug", entityId: drugId, meta: { itemKey: r.itemKey, from: d.referenceVersionAtAdoption, to: r.version } } });
    });
    return this.catalogue.get(orgId, drugId);
  }

  // ───────────── the pharmacy's own supplier file ─────────────

  async supplierImport(orgId: string, actorId: string, file: { name: string; body: Buffer }, mode: "preview" | "apply") {
    if (!file.body.length) throw new DomainError("EMPTY_FILE", "The file is empty", 400);
    let table;
    try { table = readTable(file.body, file.name); } catch (e) { if (e instanceof TableReadError) throw new DomainError(e.code, e.message, 400); throw e; }
    const built = buildSupplierRows(table.headers, table.rows);
    const report = { format: table.format, rowCount: table.rows.length, valid: built.rows.length, errorCount: built.errorCount, warningCount: built.warningCount, issues: built.issues, unmapped: built.unmapped, sample: built.rows.slice(0, 5).map((r) => ({ brandName: r.brandName, activeIngredient: r.activeIngredient, strength: r.strength, dosageForm: r.dosageForm, price: r.price })) };
    if (mode === "preview") return { applied: false, ...report };
    if (built.errorCount > 0) throw new DomainError("FILE_HAS_ERRORS", "Fix the errors in the file first (rows with errors are not imported)", 409, { errorCount: built.errorCount });
    if (built.rows.length === 0) throw new DomainError("EMPTY_FILE", "The file has no rows", 400);
    if (built.rows.length > MAX_SUPPLIER_ROWS) throw new DomainError("TOO_MANY_ROWS", `At most ${MAX_SUPPLIER_ROWS} rows per file`, 400);
    const res = await this.catalogue.importDrugs(orgId, built.rows.map(({ rowNo: _r, ...r }) => r), actorId);
    await this.prisma.auditLog.create({ data: { orgId, actorId, action: "catalogue.supplier_import", entityType: "Drug", entityId: "bulk", meta: { ...res, rows: built.rows.length } } });
    return { applied: true, ...report, ...res };
  }
}

function diffFields(r: Row) {
  const out: Array<{ field: string; from: unknown; to: unknown }> = [];
  const cmp = (field: string, from: unknown, to: unknown) => { if ((to ?? null) !== null && (from ?? null) !== (to ?? null)) out.push({ field, from: from ?? null, to }); };
  cmp("brandName", r.brandName, r.nameEn); cmp("brandNameAr", r.brandNameAr, r.nameAr); cmp("activeIngredient", r.activeIngredient, r.genericName); cmp("strength", r.strength, r.refStrength); cmp("dosageForm", r.dosageForm, r.refForm);
  cmp("packSize", r.packSize, r.packDetails); cmp("gtin", r.gtin, r.refGtin); cmp("manufacturer", r.manufacturer, r.refManufacturer);
  return out;
}
