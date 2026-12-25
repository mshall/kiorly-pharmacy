import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { forcePhysicalOrder } from "./physical-order";
import { readZip } from "./wc-zip";

/** W256 item 2: dispensing lines (the dispensing sheet, the label, the data-subject export, the re-pick and the sale priced from them on completion) keep the order they were written in (FEFO lot order), whatever the physical row order is. */
describe("W256: dispensing lines keep their written (FEFO) order", () => {
  let t: TestApp, f: Fixture, patientId: string;
  const ph = () => auth(f.users.pharmacist.token), owner = () => auth(f.users.owner.token);
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); await openShift(t, f);
    patientId = (await t.http.post("/api/v1/customers").set(owner()).send({ displayName: `Pt ${randomUUID().slice(0, 5)}`, phone: `010${Math.floor(Math.random() * 1e8)}` })).body.id;
  });
  after(async () => { await t.close(); });

  async function twoLotDispensing() {
    const drug = await seedDrug(t, f, { rxOnly: true, activeIngredient: `ing-${randomUUID().slice(0, 6)}`, strength: "400 mg", price: "10.00" });
    const early = await receive(t, f, { drugId: drug.id, expiryDays: 60, quantity: 3, lotNumber: "EARLY" });
    const late = await receive(t, f, { drugId: drug.id, expiryDays: 400, quantity: 20, lotNumber: "LATE" });
    const rx = await t.http.post("/api/v1/prescriptions/manual").set(ph()).send({ patientId, prescriberName: "Dr Z", prescriberLicenceNo: `L-${randomUUID().slice(0, 6)}`, lines: [{ drugId: drug.id, quantity: 5, directions: "1 tablet daily" }] });
    assert.equal(rx.status, 201, JSON.stringify(rx.body));
    assert.equal((await t.http.post(`/api/v1/prescriptions/${rx.body.id}/validate`).set(ph())).body.validated, true);
    const d = await t.http.post("/api/v1/dispensings").set(ph()).send({ branchId: f.branchId, prescriptionId: rx.body.id, items: [{ drugId: drug.id, quantity: 5 }] });
    assert.equal(d.status, 201, JSON.stringify(d.body));
    const logical = (await t.prisma.dispensingLine.findMany({ where: { dispensingId: d.body.id }, orderBy: [{ lineNo: "asc" }, { id: "asc" }] }));
    assert.deepEqual(logical.map((l) => [l.lotId, l.quantity]), [[early.id, 3], [late.id, 2]], "FEFO order, numbered");
    await forcePhysicalOrder(t.prisma, "DispensingLine", "dispensingId", d.body.id, logical.map((l) => l.id).reverse());
    return { id: d.body.id as string, early, late, expected: [[early.id, 3], [late.id, 2]] };
  }
  const lots = (lines: Array<{ lotId: string; quantity: number }>) => lines.map((l) => [l.lotId, l.quantity]);

  it("GET, list and the data-subject export list the lines in FEFO order", async () => {
    const s = await twoLotDispensing();
    assert.deepEqual(lots((await t.http.get(`/api/v1/dispensings/${s.id}`).set(ph())).body.lines), s.expected, "GET dispensing");
    const list = await t.http.get("/api/v1/dispensings").set(ph()).query({ take: 100 });
    assert.deepEqual(lots(list.body.items.find((x: { id: string }) => x.id === s.id).lines), s.expected, "list dispensings");
    const r = await t.http.post("/api/v1/data-requests").set(owner()).send({ patientId, kind: "ACCESS" });
    await t.http.post(`/api/v1/data-requests/${r.body.id}/move`).set(owner()).send({ to: "IDENTITY_VERIFIED", identityMethod: "national ID seen at the counter" });
    const z = await t.http.get(`/api/v1/data-requests/${r.body.id}/export`).set(owner()).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on("data", (d: Buffer) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); });
    const disp = JSON.parse(readZip(z.body as Buffer).get("dispensing.json")!.toString("utf8")) as Array<{ id: string; lines: Array<{ lotId: string; quantity: number }> }>;
    assert.deepEqual(lots(disp.find((x) => x.id === s.id)!.lines), s.expected, "data-subject export");
  });

  it("the sale made on completion is priced in the dispensing's line order (sale line numbers follow it)", async () => {
    const s = await twoLotDispensing();
    assert.equal((await t.http.post(`/api/v1/dispensings/${s.id}/signoff`).set(ph()).send({})).status, 201);
    const done = await t.http.post(`/api/v1/dispensings/${s.id}/complete`).set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), payments: [{ method: "CASH", amount: "1000.00" }] });
    assert.equal(done.status, 201, JSON.stringify(done.body));
    const rows = await t.prisma.saleLine.findMany({ where: { saleId: done.body.sale.id }, orderBy: [{ lineNo: "asc" }, { id: "asc" }] });
    assert.deepEqual(rows.map((l) => [l.lineNo, l.lotId, l.quantity]), [[0, s.early.id, 3], [1, s.late.id, 2]]);
  });

  it("re-pick rewrites the lines in order and numbers them from 0", async () => {
    const s = await twoLotDispensing();
    const r = await t.http.post(`/api/v1/dispensings/${s.id}/repick`).set(ph()).send({});
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const rows = await t.prisma.dispensingLine.findMany({ where: { dispensingId: s.id }, orderBy: [{ lineNo: "asc" }, { id: "asc" }] });
    assert.deepEqual(rows.map((l) => [l.lineNo, l.lotId, l.quantity]), [[0, s.early.id, 3], [1, s.late.id, 2]]);
  });
});
