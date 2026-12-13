import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, seedTenant, seedDrug, type Fixture, type TestApp } from "./helpers";
import { FakeFeed } from "./fake-reference-feed";
import { ReferenceSyncService } from "../src/modules/catalogue/reference/reference-sync";

/** National medicine list (ADR-063): signed pull into a read-only mirror, read-only for every pharmacy, adopt, match, changes, supplier file. Every row is SYNTHETIC and labelled TEST. */
const drug = (key: string, payload: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({ itemKey: key, code: key, nameEn: `TEST BRAND ${key}`, nameAr: "اختبار", payload: { edaRegNo: key, tradeNameEn: `TEST BRAND ${key}`, genericName: "TEST-GENERIC", strength: "100", strengthUnit: "mg", dosageForm: "TEST-FORM-TABLET", packDetails: "TEST PACK 10", applicant: "TEST APPLICANT", ...payload }, ...over });

describe("national reference list in Kiorly Pharmacy", () => {
  let t: TestApp, a: Fixture, b: Fixture; const feed = new FakeFeed("DRUG_EG");
  before(async () => {
    await feed.start(); feed.env(); t = await bootApp(); a = await seedTenant(t); b = await seedTenant(t);
    // the mirror is global and survives between runs on a reused test database: start from the empty state (only the sync-writer setting lets a statement touch it)
    await t.prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe(`SET LOCAL kiorly.reference_sync = 'on'`); await tx.$executeRawUnsafe(`TRUNCATE "ReferenceDrug"`); await tx.$executeRawUnsafe(`DELETE FROM "ReferenceCatalogueState"`); });
  });
  after(async () => { await t.close(); await feed.stop(); });
  const owner = (f = a) => auth(f.users.owner.token), cashier = () => auth(a.users.cashier.token);
  const sync = () => t.app.get(ReferenceSyncService).syncOnce("schedule");
  const get = async (path: string, f = a) => (await t.http.get(`/api/v1/catalogue/reference${path}`).set(owner(f))).body;

  it("before any import: empty state, feed reachable, the list is empty and says so", async () => {
    const r = await sync(); assert.equal(r.status, "unchanged");
    const s = await get("/status"); assert.equal(s.empty, true); assert.equal(s.configured, true); assert.equal(s.lastStatus, "OK"); assert.equal(s.snapshotSeq, 0);
    assert.deepEqual((await get("/drugs")).items, []);
    assert.match(s.officialSearchUrl, /edaegypt\.gov\.eg/);
  });

  it("sync pulls the signed snapshot into the mirror; every pharmacy sees the same read-only list with source, licence and as-of", async () => {
    feed.publish([drug("TEST-REG-1", { gtin: "6299000000019" }), drug("TEST-REG-2", {}, { nameEn: "TEST BRAND ALPHA", nameAr: "ألفا اختبار" }), drug("TEST-REG-3", { dosageForm: "TEST-FORM-SYRUP", genericName: null })]);
    const r = await sync(); assert.equal(r.status, "updated"); assert.equal(r.snapshotSeq, 1);
    const s = await get("/status"); assert.equal(s.empty, false); assert.equal(s.itemCount, 3); assert.equal(s.licenceCode, "TEST_FIXTURE"); assert.equal(s.asOf, "2026-11-01");
    for (const f of [a, b]) { const l = await get("/drugs", f); assert.equal(l.items.length, 3); assert.equal(l.items[0].licenceCode, "TEST_FIXTURE"); assert.equal(l.items[0].sourceAsOf, "2026-11-01"); }
    assert.equal((await t.http.get("/api/v1/catalogue/reference/drugs").set(cashier())).status, 200, "a cashier can read the list");
    assert.equal((await t.http.get("/api/v1/catalogue/reference/drugs")).status, 401);
  });

  it("nobody can change the list: no write route exists and the database refuses any writer except the sync", async () => {
    for (const [m, p] of [["post", "/api/v1/catalogue/reference/drugs"], ["patch", "/api/v1/catalogue/reference/drugs/TEST-REG-1"], ["put", "/api/v1/catalogue/reference/drugs/TEST-REG-1"], ["delete", "/api/v1/catalogue/reference/drugs/TEST-REG-1"]] as const) {
      const res = await (t.http as any)[m](p).set(owner()).send({ nameEn: "x" }); assert.ok([404, 405].includes(res.status), `${m} ${p} -> ${res.status}`);
    }
    await assert.rejects(t.prisma.$executeRawUnsafe(`UPDATE "ReferenceDrug" SET "nameEn" = 'hacked'`), /read-only/);
    await assert.rejects(t.prisma.$executeRawUnsafe(`DELETE FROM "ReferenceDrug"`), /read-only/);
    await assert.rejects(t.prisma.$executeRawUnsafe(`INSERT INTO "ReferenceDrug" ("itemKey", version, status, "edaRegNo", "nameEn", "sortKey", "searchText", payload, "snapshotSeq", "sourceName", "sourceAsOf", "licenceCode") VALUES ('X', 1, 'ACTIVE', 'X', 'X', 'x', 'x', '{}', 1, 'x', now(), 'x')`), /read-only/);
    await assert.rejects(t.prisma.$executeRawUnsafe(`TRUNCATE "ReferenceDrug"`), /read-only/);
    assert.equal(await t.prisma.referenceDrug.count(), 3);
  });

  it("search is Arabic aware, filtered, keyset paginated, and flags what this pharmacy already adopted", async () => {
    assert.deepEqual((await get(`/drugs?q=${encodeURIComponent("الفا")}`)).items.map((x: any) => x.itemKey), ["TEST-REG-2"]);
    assert.deepEqual((await get("/drugs?q=6299000000019")).items.map((x: any) => x.itemKey), ["TEST-REG-1"]);
    assert.deepEqual((await get("/drugs?form=TEST-FORM-SYRUP")).items.map((x: any) => x.itemKey), ["TEST-REG-3"]);
    const p1 = await get("/drugs?limit=2"); assert.equal(p1.items.length, 2); assert.ok(p1.nextCursor);
    const p2 = await get(`/drugs?limit=2&cursor=${p1.nextCursor}`); assert.equal(p2.items.length, 1); assert.equal(p2.nextCursor, null);
    assert.equal((await t.http.get("/api/v1/catalogue/reference/drugs?cursor=!!").set(owner())).status, 400);
    assert.deepEqual(await get("/forms"), ["TEST-FORM-SYRUP", "TEST-FORM-TABLET"]);
  });

  it("a failed or tampered sync leaves the previous version in place and shows the failure", async () => {
    feed.publish([drug("TEST-REG-4")]);
    for (const [name, setup, undo] of [["server down", () => { feed.down = true; }, () => { feed.down = false; }], ["tampered page", () => { feed.tamper = true; }, () => { feed.tamper = false; }], ["wrong secret", () => { feed.wrongSecret = true; }, () => { feed.wrongSecret = false; }]] as const) {
      setup(); const r = await sync(); undo();
      assert.equal(r.status, "failed", name); assert.equal(await t.prisma.referenceDrug.count(), 3, `${name}: nothing partial`);
      const s = await get("/status"); assert.equal(s.lastStatus, "FAILED"); assert.equal(s.snapshotSeq, 1); assert.ok(s.lastError);
      assert.equal((await get("/drugs")).items.length, 3, "the list still works");
    }
    assert.equal((await sync()).status, "updated"); assert.equal((await get("/status")).lastStatus, "OK"); assert.equal((await get("/status")).itemCount, 4);
  });

  it("manual sync is throttled and reports the state; an unconfigured product keeps its list and says so", async () => {
    await t.prisma.$executeRawUnsafe(`UPDATE "ReferenceCatalogueState" SET "lastAttemptAt" = now()`);
    const r = await t.http.post("/api/v1/catalogue/reference/sync").set(owner()); assert.equal(r.status, 200); assert.equal(r.body.status, "throttled");
    assert.equal((await t.http.post("/api/v1/catalogue/reference/sync").set(cashier())).status, 403);
    const saved = { ...process.env }; delete process.env.KIORLY_PRODUCT_SECRET;
    try { const s = await t.app.get(ReferenceSyncService).syncOnce("schedule"); assert.equal(s.status, "not-configured"); assert.equal((await get("/status")).configured, false); assert.equal((await get("/drugs")).items.length, 4); } finally { process.env.KIORLY_PRODUCT_SECRET = saved.KIORLY_PRODUCT_SECRET; }
  });

  it("adopt copies the entry into the pharmacy's own catalogue; price and stock are the pharmacy's own; the same entry cannot be adopted twice", async () => {
    const adopt = (key: string, body: object, f = a) => t.http.post(`/api/v1/catalogue/reference/drugs/${key}/adopt`).set(owner(f)).send(body);
    assert.equal((await adopt("TEST-REG-1", {})).status, 400, "classification required");
    assert.equal((await t.http.post("/api/v1/catalogue/reference/drugs/TEST-REG-1/adopt").set(cashier()).send({ legalClass: "OTC" })).status, 403);
    const r = await adopt("TEST-REG-1", { legalClass: "RX", price: "75.50", category: "TEST category" });
    assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.origin, "REFERENCE"); assert.equal(r.body.referenceItemId, "TEST-REG-1"); assert.equal(r.body.referenceVersionAtAdoption, 1);
    assert.equal(r.body.edaRegNo, "TEST-REG-1"); assert.equal(r.body.brandName, "TEST BRAND TEST-REG-1"); assert.equal(r.body.rxOnly, true); assert.equal(r.body.otc, false); assert.equal(r.body.gtin, "6299000000019"); assert.equal(r.body.strength, "100 mg");
    assert.equal(await t.prisma.stockLot.count({ where: { drugId: r.body.id } }), 0, "adoption never creates or changes stock");
    const price = await t.prisma.priceBookEntry.findFirstOrThrow({ where: { drugId: r.body.id } }); assert.equal(price.price.toString(), "75.5");
    assert.equal((await adopt("TEST-REG-1", { legalClass: "RX" })).body.code, "ALREADY_ADOPTED");
    assert.equal((await adopt("TEST-REG-1", { legalClass: "OTC" }, b)).status, 201, "another pharmacy adopts independently");
    assert.equal((await get("/drugs?adopted=true")).items.map((x: any) => x.itemKey).join(), "TEST-REG-1");
    assert.equal((await get("/drugs?adopted=true", b)).items.length, 1);
    const incomplete = await adopt("TEST-REG-3", { legalClass: "OTC" }); assert.equal(incomplete.status, 400); assert.equal(incomplete.body.code, "REFERENCE_INCOMPLETE"); assert.deepEqual(incomplete.body.details.missing, ["activeIngredient"]);
    assert.equal((await adopt("TEST-REG-3", { legalClass: "OTC", activeIngredient: "TEST-GENERIC-Z" })).status, 201);
    assert.equal((await adopt("NOPE", { legalClass: "OTC" })).status, 404);
    assert.equal((await adopt("TEST-REG-2", { legalClass: "OTC", controlledSchedule: "SCHEDULE_2" })).body.code, "CLASSIFICATION_CONFLICT");
  });

  it("reference fields of an adopted item are locked; the pharmacy's own fields stay editable; own items are unchanged", async () => {
    const d = await t.prisma.drug.findFirstOrThrow({ where: { orgId: a.orgId, referenceItemId: "TEST-REG-1" } });
    const patch = (body: object) => t.http.patch(`/api/v1/catalogue/drugs/${d.id}`).set(owner()).send(body);
    const locked = await patch({ brandName: "Renamed" }); assert.equal(locked.status, 403); assert.equal(locked.body.code, "DRUG_REFERENCE_LOCKED");
    assert.equal((await patch({ strength: "999 mg" })).status, 403); assert.equal((await patch({ edaRegNo: "OTHER" })).status, 403);
    assert.equal((await patch({ brandName: d.brandName })).status, 200, "an unchanged value is not an edit");
    assert.equal((await patch({ category: "New category", coldChain: true })).status, 200);
    const own = await seedDrug(t, a, { brandName: "TEST OWN ITEM" });
    const ed = await t.http.patch(`/api/v1/catalogue/drugs/${own.id}`).set(owner()).send({ brandName: "TEST OWN RENAMED", edaRegNo: "TEST-REG-2" }); assert.equal(ed.status, 200); assert.equal(ed.body.origin, "OWN");
  });

  it("matching proposes links by registration number then GTIN; only a person confirms; nothing else changes", async () => {
    const own = await t.prisma.drug.findFirstOrThrow({ where: { orgId: a.orgId, brandName: "TEST OWN RENAMED" } });
    const gt = await seedDrug(t, a, { brandName: "TEST OWN GTIN ITEM", gtin: "6299000000026", price: "10.00" });
    // reg 2 matches by registration number; gtin item has no list entry yet
    const scan = await t.http.post("/api/v1/catalogue/reference/matches/scan").set(owner()); assert.equal(scan.status, 200);
    assert.deepEqual(scan.body.items.map((x: any) => [x.drugId, x.itemKey, x.matchedBy]), [[own.id, "TEST-REG-2", "EDA_REG_NO"]]);
    assert.equal((await t.http.post("/api/v1/catalogue/reference/matches/scan").set(owner())).body.items.length, 1, "idempotent");
    feed.publish([drug("TEST-REG-5", { gtin: "6299000000026" })]); await t.prisma.$executeRawUnsafe(`UPDATE "ReferenceCatalogueState" SET "lastAttemptAt" = NULL`); await sync();
    const scan2 = await t.http.post("/api/v1/catalogue/reference/matches/scan").set(owner()); assert.deepEqual(scan2.body.items.map((x: any) => x.matchedBy).sort(), ["EDA_REG_NO", "GTIN"]);
    const before = await t.prisma.priceBookEntry.findMany({ where: { drugId: gt.id } });
    const m = scan2.body.items.find((x: any) => x.matchedBy === "GTIN");
    assert.equal((await t.http.post(`/api/v1/catalogue/reference/matches/${m.id}/confirm`).set(cashier())).status, 403);
    assert.equal((await t.http.post(`/api/v1/catalogue/reference/matches/${m.id}/confirm`).set(owner())).status, 200);
    const linked = await t.prisma.drug.findUniqueOrThrow({ where: { id: gt.id } }); assert.equal(linked.referenceItemId, "TEST-REG-5"); assert.equal(linked.origin, "OWN"); assert.equal(linked.brandName, "TEST OWN GTIN ITEM"); assert.equal(linked.edaRegNo, "TEST-REG-5");
    assert.deepEqual(await t.prisma.priceBookEntry.findMany({ where: { drugId: gt.id } }), before, "price untouched");
    const other = scan2.body.items.find((x: any) => x.matchedBy === "EDA_REG_NO");
    assert.equal((await t.http.post(`/api/v1/catalogue/reference/matches/${other.id}/dismiss`).set(owner())).status, 200);
    assert.equal((await t.http.post(`/api/v1/catalogue/reference/matches/${other.id}/dismiss`).set(owner())).status, 409);
    assert.equal((await t.prisma.drug.findUniqueOrThrow({ where: { id: own.id } })).referenceItemId, null, "a dismissed suggestion links nothing");
  });

  it("a changed or withdrawn list entry is flagged on the adopted item; accepting moves only reference fields", async () => {
    feed.publish([{ ...drug("TEST-REG-1", { gtin: "6299000000019" }), nameEn: "TEST BRAND RENAMED BY SOURCE" }, { itemKey: "TEST-REG-3", status: "WITHDRAWN" }]); await t.prisma.$executeRawUnsafe(`UPDATE "ReferenceCatalogueState" SET "lastAttemptAt" = NULL`); await sync();
    const ch = await get("/changes");
    const c1 = ch.items.find((x: any) => x.itemKey === "TEST-REG-1"); assert.equal(c1.currentVersion, 2); assert.deepEqual(c1.changes.map((x: any) => x.field), ["brandName"]);
    assert.equal(ch.items.find((x: any) => x.itemKey === "TEST-REG-3").withdrawn, true);
    const d = await t.prisma.drug.findFirstOrThrow({ where: { orgId: a.orgId, referenceItemId: "TEST-REG-1" } });
    const lots = await t.prisma.stockLot.count({ where: { drugId: d.id } });
    const res = await t.http.post(`/api/v1/catalogue/reference/changes/${d.id}/accept`).set(owner()); assert.equal(res.status, 200);
    const after = await t.prisma.drug.findUniqueOrThrow({ where: { id: d.id } });
    assert.equal(after.brandName, "TEST BRAND RENAMED BY SOURCE"); assert.equal(after.referenceVersionAtAdoption, 2); assert.equal(after.category, "New category"); assert.equal(after.coldChain, true);
    assert.equal((await t.prisma.priceBookEntry.findFirstOrThrow({ where: { drugId: d.id } })).price.toString(), "75.5"); assert.equal(await t.prisma.stockLot.count({ where: { drugId: d.id } }), lots);
    assert.equal((await t.http.post(`/api/v1/catalogue/reference/drugs/TEST-REG-3/adopt`).set(owner(b)).send({ legalClass: "OTC", activeIngredient: "x" })).body.code, "REFERENCE_WITHDRAWN");
    const d3 = await t.prisma.drug.findFirstOrThrow({ where: { orgId: a.orgId, referenceItemId: "TEST-REG-3" } });
    assert.equal((await t.http.post(`/api/v1/catalogue/reference/changes/${d3.id}/accept`).set(owner())).body.code, "REFERENCE_WITHDRAWN");
  });

  it("supplier file import: own items only, preview then apply, errors listed, idempotent, never touches the national list", async () => {
    const csv = ["Name,Active Ingredient,Strength,Dosage Form,Pack Size,GTIN,Price,Supplier Code", "TEST SUPPLIER ITEM A,TEST-GENERIC,10 mg,tablet,30,6299000000019,12.50,S-1", "TEST SUPPLIER ITEM B,TEST-GENERIC,20 mg,tablet,30,6299000000010,9.00,S-2", ",TEST-GENERIC,5 mg,tablet,10,,1.00,S-3"].join("\n");
    const put = (body: string, mode: string, f = a) => t.http.put(`/api/v1/catalogue/reference/supplier-import?mode=${mode}&name=supplier.csv`).set(owner(f)).set("Content-Type", "application/octet-stream").send(Buffer.from(body));
    const pv = await put(csv, "preview"); assert.equal(pv.status, 200); assert.equal(pv.body.applied, false); assert.equal(pv.body.errorCount, 2); assert.deepEqual(pv.body.issues.map((x: any) => x.code).sort(), ["BAD_GTIN", "MISSING_NAME"]);
    assert.equal((await put(csv, "apply")).body.code, "FILE_HAS_ERRORS");
    const ok = ["Name,Active Ingredient,Strength,Dosage Form,Pack Size,Price,Supplier Code,Rx", "TEST SUPPLIER ITEM A,TEST-GENERIC,10 mg,tablet,30,12.50,S-1,no", "TEST SUPPLIER ITEM B,TEST-GENERIC,20 mg,tablet,30,9.00,S-2,yes"].join("\n");
    const ap = await put(ok, "apply"); assert.equal(ap.status, 200); assert.deepEqual([ap.body.created, ap.body.updated], [2, 0]);
    const again = await put(ok.replace("12.50", "13.00"), "apply"); assert.deepEqual([again.body.created, again.body.updated], [0, 1]); // only the item whose price changed is updated (the unified import counts real changes)
    const rows = await t.prisma.drug.findMany({ where: { orgId: a.orgId, brandName: { startsWith: "TEST SUPPLIER" } } }); assert.equal(rows.length, 2); assert.ok(rows.every((r) => r.origin === "OWN" && r.referenceItemId === null));
    assert.equal(await t.prisma.referenceDrug.count(), 5, "the national list is untouched");
    assert.equal((await t.http.put("/api/v1/catalogue/reference/supplier-import?mode=apply").set(cashier()).set("Content-Type", "application/octet-stream").send(Buffer.from(ok))).status, 403);
    assert.equal((await t.http.put("/api/v1/catalogue/reference/supplier-import").set(owner()).send({ a: 1 })).status, 400);
  });

  it("the shared synthetic seed rows are marked LEGACY_SEED and never confused with the national list", async () => {
    const svc = (await import("../src/modules/catalogue/catalogue.service")).CatalogueService; const cs = t.app.get(svc);
    await cs.importDrugs(null, [{ sourceKey: "TEST-GLOBAL-SEED", brandName: "TEST DEMO SEED DRUG", activeIngredient: "TEST", strength: "1 mg", dosageForm: "tablet", packSize: "1" }]);
    const g = await t.prisma.drug.findUniqueOrThrow({ where: { sourceKey: "TEST-GLOBAL-SEED" } }); assert.equal(g.origin, "LEGACY_SEED");
    const found = (await t.http.get("/api/v1/catalogue/drugs?q=TEST DEMO SEED").set(owner())).body.items[0]; assert.equal(found.origin, "LEGACY_SEED");
    assert.equal((await get("/drugs?q=TEST DEMO SEED")).items.length, 0, "never part of the national list");
    process.env.CATALOGUE_HIDE_LEGACY_SEED = "true"; try { assert.equal((await t.http.get("/api/v1/catalogue/drugs?q=TEST DEMO SEED").set(owner())).body.items.length, 0); } finally { delete process.env.CATALOGUE_HIDE_LEGACY_SEED; }
  });

  it("syncs with its DEDICATED reference feed credential when the product has no product key; the plan-price pair is never used; with neither it is not configured", async () => {
    feed.publish([drug("TEST-REG-9")]); await t.prisma.$executeRawUnsafe(`UPDATE "ReferenceCatalogueState" SET "lastAttemptAt" = NULL`);
    feed.envClient();
    try { const r = await sync(); assert.equal(r.status, "updated"); assert.ok((await get("/drugs?q=TEST-REG-9")).items.some((x: { itemKey: string }) => x.itemKey === "TEST-REG-9"), "pulled with the dedicated reference feed credential");
      feed.wrongSecret = true; await t.prisma.$executeRawUnsafe(`UPDATE "ReferenceCatalogueState" SET "lastAttemptAt" = NULL`); feed.publish([drug("TEST-REG-10")]); assert.equal((await sync()).status, "failed"); feed.wrongSecret = false;
      delete process.env.KIORLY_REFERENCE_FEED_CLIENT_SECRET; assert.equal((await t.app.get(ReferenceSyncService).syncOnce("schedule")).status, "not-configured");
      process.env.KIORLY_PLANS_ADMIN_CLIENT_KEY = feed.clientKey; process.env.KIORLY_PLANS_ADMIN_CLIENT_SECRET = feed.clientSecret; assert.equal((await t.app.get(ReferenceSyncService).syncOnce("schedule")).status, "not-configured", "no fallback to the plan-price pair");
    } finally { delete process.env.KIORLY_PLANS_ADMIN_CLIENT_KEY; delete process.env.KIORLY_PLANS_ADMIN_CLIENT_SECRET; delete process.env.KIORLY_REFERENCE_FEED_CLIENT_KEY; delete process.env.KIORLY_REFERENCE_FEED_CLIENT_SECRET; feed.env(); }
  });
});
