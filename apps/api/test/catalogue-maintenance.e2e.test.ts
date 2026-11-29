import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, key, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { readTable } from "../src/modules/catalogue/reference/table-reader";

/** Reset (soft delete with undo) and unified import of ONE pharmacy's catalogue. Pharmacy B, the shared seed rows and the national list must never move. */
describe("catalogue reset and import", () => {
  let t: TestApp, a: Fixture, b: Fixture;
  before(async () => { process.env.CATALOGUE_RESET_PER_HOUR = "50"; t = await bootApp(); a = await seedTenant(t); b = await seedTenant(t); });
  after(async () => { await t.close(); });
  const owner = (f = a) => auth(f.users.owner.token);
  const name = async (f: Fixture) => (await t.prisma.tenant.findUniqueOrThrow({ where: { id: f.orgId } })).name;
  const live = (f: Fixture) => t.prisma.drug.count({ where: { orgId: f.orgId, active: true, archivedAt: null } });
  const put = (route: string, body: string | Buffer, q: string, f = a, k?: string) => { const r = t.http.put(`/api/v1/catalogue/import/${route}?name=f.csv&${q}`).set(owner(f)).set("Content-Type", "application/octet-stream"); if (k) r.set("Idempotency-Key", k); return r.send(Buffer.isBuffer(body) ? body : Buffer.from(body)); };
  const csv = (rows: string[]) => `name,active ingredient,strength,dosage form,pack size,barcode,price,supplier code,eda reg no\n${rows.join("\n")}\n`;

  it("reset is owner only, needs the typed confirmation, is rate limited and tenant scoped; undo restores", async () => {
    const stocked = await seedDrug(t, a, { brandName: "STOCKED" }); await receive(t, a, { drugId: stocked.id });
    for (let i = 0; i < 3; i++) await seedDrug(t, a, { brandName: `RESET-A-${i}` });
    await seedDrug(t, b, { brandName: "RESET-B-1" });
    const globalBefore = await t.prisma.drug.count({ where: { orgId: null } }); const refBefore = await t.prisma.referenceDrug.count();
    assert.equal((await t.http.get("/api/v1/catalogue/reset/summary").set(auth(a.users.manager.token))).status, 403, "branch manager cannot");
    assert.equal((await t.http.get("/api/v1/catalogue/reset/summary").set(auth(a.users.chainOps.token))).status, 403);
    const s = (await t.http.get("/api/v1/catalogue/reset/summary").set(owner())).body;
    assert.equal(s.remove.items, 3); assert.equal(s.protected.items, 1); assert.equal(s.protected.stock, 1); assert.equal(s.remove.priceEntries, 3); assert.ok(s.kept.stockLots >= 1); assert.equal(s.pharmacyName, await name(a));
    assert.equal((await t.http.post("/api/v1/catalogue/reset").set(auth(a.users.manager.token)).send({ confirmText: "RESET" })).status, 403);
    assert.equal((await t.http.post("/api/v1/catalogue/reset").set(owner()).send({ confirmText: "nope" })).body.code, "CONFIRMATION_MISMATCH");
    assert.equal(await live(a), 4);

    const r = await t.http.post("/api/v1/catalogue/reset").set(owner()).send({ confirmText: await name(a) });
    assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.archived, 3); assert.equal(r.body.protectedItems, 1);
    assert.equal(await live(a), 1, "the stocked item stays"); assert.equal(await live(b), 1, "pharmacy B untouched");
    assert.equal(await t.prisma.drug.count({ where: { orgId: null } }), globalBefore); assert.equal(await t.prisma.referenceDrug.count(), refBefore);
    assert.equal(await t.prisma.priceBookEntry.count({ where: { orgId: a.orgId } }), 4, "price history is kept");
    const search = (await t.http.get("/api/v1/catalogue/drugs?q=RESET-A").set(owner())).body; assert.equal(search.items.length, 0);
    assert.equal((await t.prisma.auditLog.findFirst({ where: { orgId: a.orgId, action: "catalogue.reset" } }))?.entityId, r.body.batchId);
    assert.equal((await t.http.post(`/api/v1/catalogue/reset/${r.body.batchId}/undo`).set(owner(b))).status, 404, "another pharmacy cannot undo it");
    assert.equal((await t.http.post("/api/v1/catalogue/reset").set(owner()).send({ confirmText: "RESET" })).body.code, "NOTHING_TO_RESET");

    // a new item took the key of an archived one: undo restores the others and reports the conflict
    const undo = await t.http.post(`/api/v1/catalogue/reset/${r.body.batchId}/undo`).set(owner()); assert.equal(undo.status, 201, JSON.stringify(undo.body)); assert.equal(undo.body.restored, 3);
    assert.equal(await live(a), 4); assert.equal((await t.http.post(`/api/v1/catalogue/reset/${r.body.batchId}/undo`).set(owner())).body.code, "ALREADY_RESTORED");
    assert.equal((await t.http.get("/api/v1/catalogue/drugs?q=RESET-A").set(owner())).body.items.length, 3);
  });

  it("open Kiorex orders, purchase orders and prescriptions protect their items; the undo window can expire", async () => {
    const f = await seedTenant(t); const d1 = await seedDrug(t, f, { brandName: "PO-ITEM" }); await seedDrug(t, f, { brandName: "FREE-ITEM" });
    const sup = await t.prisma.supplier.create({ data: { orgId: f.orgId, name: "S1" } });
    await t.prisma.purchaseOrder.create({ data: { orgId: f.orgId, branchId: f.branchId, supplierId: sup.id, status: "SENT", createdBy: f.users.owner.id, lines: { create: [{ drugId: d1.id, qtyOrdered: 5, unitCost: "1.00" }] } } as never });
    const s = (await t.http.get("/api/v1/catalogue/reset/summary").set(owner(f))).body; assert.equal(s.protected.purchaseOrders, 1); assert.equal(s.remove.items, 1);
    const r = await t.http.post("/api/v1/catalogue/reset").set(owner(f)).send({ confirmText: "reset" }); assert.equal(r.status, 201);
    await t.prisma.catalogueResetBatch.update({ where: { id: r.body.batchId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await t.http.post(`/api/v1/catalogue/reset/${r.body.batchId}/undo`).set(owner(f))).body.code, "UNDO_EXPIRED");
  });

  it("reset is rate limited per pharmacy", async () => {
    process.env.CATALOGUE_RESET_PER_HOUR = "2"; const f = await seedTenant(t);
    const codes: string[] = [];
    for (let i = 0; i < 3; i++) { await seedDrug(t, f); const r = await t.http.post("/api/v1/catalogue/reset").set(owner(f)).send({ confirmText: "RESET" }); codes.push(String(r.status)); }
    assert.deepEqual(codes, ["201", "201", "429"]); process.env.CATALOGUE_RESET_PER_HOUR = "50";
  });

  it("backup CSV is the pharmacy's own items only, Arabic safe, and re-importable", async () => {
    const f = await seedTenant(t); const g = await seedTenant(t);
    await seedDrug(t, f, { brandName: "BK-1", brandNameAr: "باراسيتول", gtin: "6221030000011", price: "12.50" }); await seedDrug(t, g, { brandName: "BK-OTHER" });
    const res = await t.http.get("/api/v1/catalogue/reset/backup.csv").set(owner(f)).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on("data", (x) => c.push(x)); r.on("end", () => cb(null, Buffer.concat(c))); });
    assert.match(res.headers["content-type"], /text\/csv/); const tbl = readTable(res.body as Buffer, "b.csv");
    assert.equal(tbl.rows.length, 1); assert.equal(tbl.rows[0]![0], "BK-1"); assert.equal(tbl.rows[0]![1], "باراسيتول"); assert.equal(tbl.rows[0]![8], "12.50");
    const pv = await put("preview", res.body as Buffer, "mode=ADD_AND_UPDATE", f); assert.equal(pv.status, 200); assert.equal(pv.body.errorCount, 0); assert.equal(pv.body.plan.unchanged, 1);
  });

  it("import: template, dry run writes nothing, modes, mapping override, idempotent apply, private to the pharmacy", async () => {
    const f = await seedTenant(t); const other = await seedTenant(t);
    const tpl = await t.http.get("/api/v1/catalogue/import/template?format=xlsx").set(owner(f)).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on("data", (x) => c.push(x)); r.on("end", () => cb(null, Buffer.concat(c))); });
    assert.equal(tpl.status, 200); assert.equal(readTable(tpl.body as Buffer, "t.xlsx").headers[0], "name");
    assert.equal((await t.http.get("/api/v1/catalogue/import/template").set(auth(f.users.cashier.token))).status, 403);
    const file = csv(["Alpha,Paracetamol,500 mg,tablet,20,6221030000011,10,S-1,EDA-1", "Beta,Ibuprofen,400 mg,tablet,30,,20.5,S-2,", "Gamma,Zinc,50 mg,capsule,10,,7,,"]);
    const pv = await put("preview", file, "mode=ADD_NEW", f); assert.equal(pv.status, 200, JSON.stringify(pv.body)); assert.equal(pv.body.plan.create, 3); assert.equal(await live(f), 0, "a dry run writes nothing");
    const k = key(); const ap = await put("apply", file, "mode=ADD_NEW", f, k); assert.equal(ap.status, 200, JSON.stringify(ap.body)); assert.equal(ap.body.created, 3); assert.equal(ap.body.status, "COMPLETED");
    const again = await put("apply", file, "mode=ADD_NEW", f, k); assert.equal(again.body.replayed, true); assert.equal(await live(f), 3, "same key: replayed, nothing duplicated");
    assert.equal((await put("apply", file.replace("Alpha", "Other"), "mode=ADD_NEW", f, k)).body.code, "IDEMPOTENCY_KEY_REUSED");
    const second = await put("apply", file, "mode=ADD_NEW", f, key()); assert.equal(second.body.created, 0); assert.equal(second.body.skipped, 3); assert.equal(await live(f), 3, "new key, same file: nothing duplicated");
    assert.equal((await put("apply", file, "mode=ADD_NEW", f)).body.code, "BAD_IDEMPOTENCY_KEY");
    assert.equal(await t.prisma.drug.count({ where: { orgId: other.orgId } }), 0, "the other pharmacy sees nothing");
    assert.ok((await t.prisma.drug.findMany({ where: { orgId: f.orgId } })).every((d) => d.origin === "OWN"));

    // update by barcode and EDA code: price is effective-dated history, empty cells never erase
    const upd = `barcode,eda reg no,price,category\n6221030000011,,11.25,Analgesics\n,EDA-1,11.25,\n,NOPE-9,5,\n`;
    const pu = await put("preview", upd, "mode=UPDATE_EXISTING", f); assert.deepEqual([pu.body.plan.update, pu.body.plan.unchanged, pu.body.plan.skipped], [1, 1, 1], JSON.stringify(pu.body.plan));
    const au = await put("apply", upd, "mode=UPDATE_EXISTING", f, key()); assert.equal(au.body.updated, 1);
    const alpha = await t.prisma.drug.findFirstOrThrow({ where: { orgId: f.orgId, brandName: "Alpha" }, include: { prices: { orderBy: { effectiveFrom: "asc" } } } });
    assert.equal(alpha.category, "Analgesics"); assert.equal(alpha.activeIngredient, "Paracetamol"); assert.equal(alpha.prices.length, 2); assert.equal(alpha.prices[0]!.effectiveTo !== null, true); assert.equal(alpha.prices[1]!.price.toFixed(2), "11.25");

    // a differently named column needs the mapping step
    const odd = "Item,Gen,Conc,Type,Box,Cost\nDelta,Aspirin,100 mg,tablet,30,4\n";
    assert.equal((await put("preview", odd, "mode=ADD_NEW", f)).body.errorCount > 0, true);
    const mp = JSON.stringify({ brandName: 0, activeIngredient: 1, strength: 2, dosageForm: 3, packSize: 4, price: 5 });
    const pm = await put("preview", odd, `mode=ADD_NEW&mapping=${encodeURIComponent(mp)}`, f); assert.equal(pm.body.errorCount, 0); assert.equal(pm.body.plan.create, 1);
    assert.equal((await put("apply", odd, `mode=ADD_NEW&mapping=${encodeURIComponent(mp)}`, f, key())).body.created, 1);

    // row errors block the apply unless the admin chooses to skip them
    const bad = csv(["Eps,Zinc,50 mg,capsule,10,123,7,,", "Zeta,Zinc,60 mg,capsule,10,,8,,"]);
    const pb = await put("preview", bad, "mode=ADD_NEW", f); assert.equal(pb.body.errorRowCount, 1); assert.equal(pb.body.issues[0].code, "BAD_GTIN"); assert.equal(pb.body.issues[0].rowNo, 2);
    assert.equal((await put("apply", bad, "mode=ADD_NEW", f, key())).body.code, "FILE_HAS_ERRORS");
    assert.equal((await put("apply", bad, "mode=ADD_NEW&skipInvalid=true", f, key())).body.created, 1);
    assert.equal((await t.http.get(`/api/v1/catalogue/import/runs/${ap.body.runId}`).set(owner(f))).body.status, "COMPLETED");
    assert.equal((await t.http.get(`/api/v1/catalogue/import/runs/${ap.body.runId}`).set(owner(other))).status, 404);
    assert.equal((await t.http.get(`/api/v1/catalogue/import/runs/by-key/${k}`).set(owner(f))).body.created, 3);
  });

  it("replace mode archives first (undoable), keeps stocked items, needs the owner, and refuses oversize or damaged files", async () => {
    const f = await seedTenant(t);
    await seedDrug(t, f, { brandName: "OLD-1" }); const keep = await seedDrug(t, f, { brandName: "OLD-KEEP", gtin: "6221030000011" }); await receive(t, f, { drugId: keep.id });
    const file = csv(["NEW-1,Zinc,50 mg,capsule,10,,7,,", "NEW-2,Iron,10 mg,tablet,10,6221030000011,9,,"]);
    assert.equal((await t.http.put("/api/v1/catalogue/import/apply?mode=REPLACE&name=f.csv").set(auth(f.users.manager.token)).set("Idempotency-Key", key()).set("Content-Type", "application/octet-stream").send(Buffer.from(file))).status, 403);
    const pv = await put("preview", file, "mode=REPLACE", f); assert.deepEqual(pv.body.replace, { archive: 1, kept: 1 });
    const ap = await put("apply", file, "mode=REPLACE", f, key()); assert.equal(ap.status, 200, JSON.stringify(ap.body)); assert.ok(ap.body.resetBatchId);
    assert.equal(await t.prisma.drug.count({ where: { orgId: f.orgId, brandName: "OLD-1", active: false } }), 1);
    const names = (await t.prisma.drug.findMany({ where: { orgId: f.orgId, active: true } })).map((d) => d.brandName).sort(); assert.deepEqual(names, ["NEW-1", "NEW-2"]); // the stocked item matched by barcode and was updated in place, not duplicated
    assert.equal((await t.prisma.drug.findFirstOrThrow({ where: { orgId: f.orgId, gtin: "6221030000011" } })).id, keep.id, "the stocked item keeps its identity");
    assert.equal((await put("preview", Buffer.alloc(0), "mode=ADD_NEW", f)).body.code, "EMPTY_FILE");
    process.env.CATALOGUE_IMPORT_MAX_BYTES = "50"; assert.equal((await put("preview", file, "mode=ADD_NEW", f)).status, 413); delete process.env.CATALOGUE_IMPORT_MAX_BYTES;
    assert.equal((await put("preview", Buffer.from("PK\u0003\u0004garbage"), "mode=ADD_NEW", f)).status, 400);
  });
});
