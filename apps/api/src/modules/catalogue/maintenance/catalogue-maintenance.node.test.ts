import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readTable } from "../reference/table-reader";
import { buildSupplierRows, mapSupplierHeaders } from "../reference/supplier-import";
import { CatalogueIndex, planRows, summarisePlan, type ExistingDrug } from "./import-plan";
import { csvWriter, xlsxWriter } from "@kiorly/engines";
import { confirmMatches } from "./catalogue-guard";
import { TEMPLATE_HEADERS, CatalogueImportService } from "./catalogue-import.service";

const ex = (o: Partial<ExistingDrug> = {}): ExistingDrug => ({ id: "d1", sourceKey: "supplier:A1", gtin: "6221030000011", edaRegNo: "REG-1", origin: "OWN", brandName: "Old Name", brandNameAr: null, activeIngredient: "Paracetamol", strength: "500 mg", dosageForm: "tablet", packSize: "20", manufacturer: null, category: null, rxOnly: false, otc: true, coldChain: false, controlledSchedule: "NONE", baseUnit: "pack", price: "10.00", ...o });
const H = ["name", "active ingredient", "strength", "dosage form", "pack size", "barcode", "price", "supplier code", "eda reg no"];

describe("template and files", () => {
  it("the CSV template is UTF-8 with a BOM and the auto-detection maps every template column", () => {
    const t = new CatalogueImportService(null as never, null as never, null as never, null as never).template("csv");
    assert.equal((t.body as string).charCodeAt(0), 0xfeff);
    const table = readTable(Buffer.from(t.body as string, "utf8"), "t.csv");
    const m = mapSupplierHeaders(table.headers);
    assert.deepEqual(m.missing, []); assert.deepEqual(m.unmapped, []); assert.equal(table.headers.length, TEMPLATE_HEADERS.length);
    assert.match(table.rows[0]![1]!, /مثال/);
  });
  it("the XLSX template round-trips through the reader, Arabic included", () => {
    const t = new CatalogueImportService(null as never, null as never, null as never, null as never).template("xlsx");
    const table = readTable(t.body as Buffer, "t.xlsx");
    assert.equal(table.format, "xlsx"); assert.deepEqual(table.headers, TEMPLATE_HEADERS); assert.match(table.rows[0]![1]!, /مثال/);
  });
  it("xlsx writer keeps special characters; csv neutralises formulas and quotes commas", () => {
    const x = readTable(xlsxWriter.xlsxSimple("S", ["a", "b"], [["x & <y>", "عربي"]]), "a.xlsx");
    assert.deepEqual(x.rows[0], ["x & <y>", "عربي"]);
    const c = csvWriter.toCsv([["a", "b"], ["=SUM(A1)", 'he said "hi", ok'], ["-12.5", "ok"]]);
    assert.ok(c.includes("'=SUM(A1)")); assert.ok(c.includes('"he said ""hi"", ok"')); assert.ok(c.includes("-12.5"));
  });
  it("semicolon CSV with Arabic digits and decimal separator is read", () => {
    const t = readTable(Buffer.from("name;active ingredient;strength;dosage form;pack size;barcode;price\nباراسيتول;Paracetamol;500;tablet;20;٦٢٢١٠٣٠٠٠٠٠١١;١٢٫٥٠\n", "utf8"), "a.csv");
    const b = buildSupplierRows(t.headers, t.rows);
    assert.equal(b.errorCount, 0); assert.equal(b.rows[0]!.gtin, "6221030000011"); assert.equal(b.rows[0]!.price, "12.50"); // Arabic-Indic digits and decimal separator normalised
  });
});

describe("validation and mapping", () => {
  it("an explicit mapping replaces auto-detection; unknown fields and repeated columns are dropped", () => {
    const m = mapSupplierHeaders(["A", "B", "C", "D", "E"], { brandName: 0, activeIngredient: 1, dosageForm: 2, packSize: 3, price: 3, bogus: 4, gtin: 99 });
    assert.deepEqual(m.by, { brandName: 0, activeIngredient: 1, dosageForm: 2, packSize: 3 }); assert.deepEqual(m.missing, []);
  });
  it("update-only mode needs a key per row, not the core columns", () => {
    const b = buildSupplierRows(["barcode", "price"], [["6221030000011", "12"], ["", "5"]], { mode: "UPDATE_EXISTING" });
    assert.equal(b.rows.length, 1); assert.equal(b.errorRows.size, 1); assert.equal(b.issues[0]!.code, "MISSING_KEY");
    assert.equal(buildSupplierRows(["price"], [["1"]], { mode: "UPDATE_EXISTING" }).issues[0]!.code, "MISSING_COLUMN");
  });
  it("duplicates by item key or EDA number, bad gtin, price and schedule are per-row errors", () => {
    const b = buildSupplierRows([...H, "schedule"], [["A", "I", "1", "tab", "1", "", "1", "S1", "R1", ""], ["B", "I", "1", "tab", "1", "123", "x", "S2", "R1", "9"], ["C", "I", "1", "tab", "1", "", "1", "S1", "", ""], ["D", "I", "1", "tab", "1", "", "1", "S4", "R1", "2"]]);
    const codes = b.issues.map((i) => `${i.rowNo}:${i.code}`);
    assert.ok(codes.includes("3:BAD_GTIN") && codes.includes("3:BAD_PRICE") && codes.includes("3:BAD_SCHEDULE") && codes.includes("4:DUPLICATE_ITEM") && codes.includes("5:DUPLICATE_ITEM"), codes.join());
    assert.equal(b.rows.length, 1); assert.deepEqual([...b.errorRows].sort(), [3, 4, 5]);
  });
});

describe("import plan (modes, matching, idempotency)", () => {
  const rows = (data: string[][], mode: "ADD_NEW" | "UPDATE_EXISTING" | "ADD_AND_UPDATE" | "REPLACE" = "ADD_AND_UPDATE") => buildSupplierRows(H, data, { mode }).rows;
  const file = [["New Name", "Paracetamol", "500 mg", "tablet", "20", "6221030000011", "12.50", "", ""], ["Brand New", "Ibuprofen", "400 mg", "tablet", "30", "", "20", "NEW-1", ""]];
  it("ADD_NEW creates unknown rows and skips existing ones", () => {
    const s = summarisePlan(planRows(rows(file, "ADD_NEW"), new CatalogueIndex([ex()]), "ADD_NEW"));
    assert.deepEqual([s.create, s.update, s.skipped, s.skippedBy.EXISTS], [1, 0, 1, 1]);
  });
  it("UPDATE_EXISTING matches by barcode then EDA code, changes only present values, skips the rest", () => {
    const p = planRows(rows(file, "UPDATE_EXISTING"), new CatalogueIndex([ex()]), "UPDATE_EXISTING");
    assert.equal(p[0]!.action, "update"); assert.deepEqual(p[0]!.changed.sort(), ["brandName", "price"]); assert.equal(p[0]!.price, "12.50");
    assert.equal(p[1]!.action, "skip"); assert.equal(p[1]!.reason, "NOT_FOUND");
    const byEda = planRows(buildSupplierRows(["eda reg no", "price"], [["reg-1", "10"]], { mode: "UPDATE_EXISTING" }).rows, new CatalogueIndex([ex()]), "UPDATE_EXISTING");
    assert.equal(byEda[0]!.action, "unchanged"); // case-insensitive match, same price
  });
  it("running the same file again changes nothing (idempotent): second pass is all unchanged", () => {
    const idx = new CatalogueIndex([ex()]);
    const first = planRows(rows(file), idx, "ADD_AND_UPDATE");
    assert.deepEqual([first[0]!.action, first[1]!.action], ["update", "create"]);
    const second = planRows(rows(file), idx, "ADD_AND_UPDATE");
    assert.deepEqual(second.map((p) => p.action), ["unchanged", "unchanged"]);
  });
  it("adopted (national list) items keep their locked fields; price and flags still update", () => {
    const p = planRows(rows(file, "UPDATE_EXISTING"), new CatalogueIndex([ex({ origin: "REFERENCE" })]), "UPDATE_EXISTING");
    assert.deepEqual(p[0]!.changed, ["price"]);
  });
  it("controlled implies Rx and never OTC; the EDA number wins over the barcode; an ambiguous barcode is skipped", () => {
    const c = planRows(buildSupplierRows(["barcode", "schedule"], [["6221030000011", "2"]], { mode: "UPDATE_EXISTING" }).rows, new CatalogueIndex([ex()]), "UPDATE_EXISTING");
    assert.deepEqual(c[0]!.patch, { controlledSchedule: "SCHEDULE_2", rxOnly: true, otc: false });
    const k = planRows(buildSupplierRows(["barcode", "eda reg no", "price"], [["6221030000011", "REG-2", "5"]], { mode: "UPDATE_EXISTING" }).rows, new CatalogueIndex([ex(), ex({ id: "d2", gtin: null, edaRegNo: "REG-2", sourceKey: null })]), "UPDATE_EXISTING");
    assert.equal(k[0]!.existingId, "d2"); // the EDA registration number wins over the barcode
    const a = planRows(buildSupplierRows(["barcode", "price"], [["6221030000011", "1"]], { mode: "UPDATE_EXISTING" }).rows, new CatalogueIndex([ex(), ex({ id: "d2", edaRegNo: null, sourceKey: null })]), "UPDATE_EXISTING");
    assert.equal(a[0]!.reason, "AMBIGUOUS");
  });
});

describe("reset confirmation", () => {
  it("accepts the exact pharmacy name or the confirmation word, nothing else", () => {
    assert.ok(confirmMatches("  Al Noor  Pharmacy ", "Al Noor Pharmacy")); assert.ok(confirmMatches("reset", "X")); assert.ok(confirmMatches("إعادة تعيين", "X"));
    assert.ok(!confirmMatches("", "X")); assert.ok(!confirmMatches("Al Noor", "Al Noor Pharmacy")); assert.ok(!confirmMatches("yes", "X"));
  });
});
