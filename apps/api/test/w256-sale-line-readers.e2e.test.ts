import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { readZip } from "./wc-zip";
import { reversePhysicalOrder, physicalIds } from "./physical-order";

/** W256 item 1: the sale-line readers outside POS (accounting export, data-subject export bundle) must not depend on the physical row order of SaleLine / PrescriptionLine (W229 pattern). */
describe("W256: sale and prescription lines are read in their logical order by accounting, privacy and admin export", () => {
  let t: TestApp, f: Fixture, patientId: string, saleId: string, early: { id: string }, late: { id: string };
  const own = () => auth(f.users.owner.token);
  const bin = (r: import("supertest").Test) => r.buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on("data", (d: Buffer) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); });
  before(async () => {
    t = await bootApp(); f = await seedTenant(t, { settings: { taxNumber: "TN-9", taxRates: [{ code: "STD", label: "Standard 14%", rate: "0.14" }] } });
    patientId = (await t.prisma.patientRef.create({ data: { orgId: f.orgId, displayName: "Order Subject", phone: "+201000000256" } })).id;
    const drug = await seedDrug(t, f, { price: "40.00" });
    early = await receive(t, f, { drugId: drug.id, expiryDays: 60, quantity: 3, lotNumber: "EARLY" });
    late = await receive(t, f, { drugId: drug.id, expiryDays: 400, quantity: 10, lotNumber: "LATE" });
    await openShift(t, f);
    const s = await t.http.post("/api/v1/pos/sales").set(auth(f.users.cashier.token)).send({ branchId: f.branchId, idempotencyKey: key(), patientId, lines: [{ drugId: drug.id, quantity: 5 }], payments: [{ method: "CASH", amount: "200.00" }] });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    saleId = s.body.sale.id;
    // Logical order = FEFO order (3 from the early lot, then 2 from the late lot). Force the PHYSICAL order to be the opposite.
    const logical = (await t.prisma.saleLine.findMany({ where: { saleId }, orderBy: [{ lineNo: "asc" }, { id: "asc" }] })).map((l) => l.id);
    assert.equal(logical.length, 2);
    await reversePhysicalOrder(t.prisma, "SaleLine", "saleId", saleId, logical);
    assert.deepEqual(await physicalIds(t.prisma, "SaleLine", "saleId", saleId), [...logical].reverse(), "precondition: the physical order is the reverse of the logical one");
  });
  after(async () => { await t.close(); });

  it("accounting export lists the invoice lines in priced order (lineNo 1 = 3 units, lineNo 2 = 2 units)", async () => {
    const month = new Date().toISOString().slice(0, 7);
    const csv = await t.http.get("/api/v1/accounting/export.csv").set(own()).query({ month, branchId: f.branchId });
    assert.equal(csv.status, 200);
    const rows = csv.text.trim().split(/\r?\n/);
    const head = rows[0]!.split('","').map((h) => h.replace(/"/g, ""));
    const iLine = head.indexOf("line_no"), iQty = head.indexOf("quantity");
    assert.ok(iLine >= 0 && iQty >= 0, `columns: ${head.join(",")}`);
    const inv = rows.slice(1).filter((r) => r.includes('"INVOICE"')).map((r) => r.split('","').map((c) => c.replace(/"/g, "")));
    assert.deepEqual(inv.map((c) => [c[iLine], c[iQty]]), [["1", "3"], ["2", "2"]], "line 1 is the first priced line (3 from the early lot), not whichever row is physically first");
  });

  it("data-subject export bundle lists sale lines in priced order, and the order is part of the hashed content", async () => {
    const r = await t.http.post("/api/v1/data-requests").set(own()).send({ patientId, kind: "ACCESS" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    await t.http.post(`/api/v1/data-requests/${r.body.id}/move`).set(own()).send({ to: "IDENTITY_VERIFIED", identityMethod: "national ID seen at the counter" });
    const z = await bin(t.http.get(`/api/v1/data-requests/${r.body.id}/export`).set(own()));
    assert.equal(z.status, 200);
    const sales = JSON.parse(readZip(z.body as Buffer).get("sale.json")!.toString("utf8")) as Array<{ id: string; lines: Array<{ lotId: string; quantity: number }> }>;
    const mine = sales.find((s) => s.id === saleId)!;
    assert.deepEqual(mine.lines.map((l) => [l.lotId, l.quantity]), [[early.id, 3], [late.id, 2]]);
  });

  it("admin export prescriptions lists the lines in prescribed order (lineNo), whatever the physical order", async () => {
    const rx = await t.prisma.prescription.create({ data: { orgId: f.orgId, branchId: f.branchId, patientId, source: "MANUAL_ENTRY", status: "VALIDATED", prescriberName: "Dr Order", lines: { create: [
      { quantity: 1, drugName: "Alpha", lineNo: 1 }, { quantity: 1, drugName: "Bravo", lineNo: 2 }, { quantity: 1, drugName: "Charlie", lineNo: 3 } ] } }, include: { lines: true } });
    const logical = [...rx.lines].sort((a, b) => (a.lineNo ?? 0) - (b.lineNo ?? 0)).map((l) => l.id);
    await reversePhysicalOrder(t.prisma, "PrescriptionLine", "prescriptionId", rx.id, logical);
    assert.deepEqual(await physicalIds(t.prisma, "PrescriptionLine", "prescriptionId", rx.id), [...logical].reverse());
    const csv = await t.http.get("/api/v1/admin/export/prescriptions").set(own());
    assert.equal(csv.status, 200);
    assert.ok(csv.text.includes("Alpha x1;Bravo x1;Charlie x1"), csv.text);
  });
});
