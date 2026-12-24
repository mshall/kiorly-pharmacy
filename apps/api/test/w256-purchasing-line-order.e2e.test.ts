import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, isoDate, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { forcePhysicalOrder, physicalIds } from "./physical-order";

/** W256 item 2: purchase order and goods receipt lines are shown, printed and matched in the order they were written, whatever the physical row order is (W229 pattern). */
describe("W256: purchase order and goods receipt lines keep their written order", () => {
  let t: TestApp, f: Fixture, supplierId: string;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t);
    supplierId = (await t.http.post("/api/v1/suppliers").set(auth(f.users.owner.token)).send({ name: `S-${Math.random()}`, phone: "01000000009", email: "s@x.test", paymentTerms: "30 days" })).body.id;
  });
  after(async () => { await t.close(); });
  const ops = () => auth(f.users.chainOps.token), owner = () => auth(f.users.owner.token);
  const createPo = async (lines: Array<{ drugId: string; qtyOrdered: number; unitCost: string }>) => {
    const r = await t.http.post("/api/v1/purchase-orders").set(ops()).send({ branchId: f.branchId, supplierId, lines });
    assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body as { id: string };
  };
  const logicalPoLines = async (poId: string) => (await t.prisma.purchaseOrderLine.findMany({ where: { purchaseOrderId: poId }, orderBy: [{ lineNo: "asc" }, { id: "asc" }] })).map((l) => l.id);

  it("PO read, list and print show the lines in written order; an edit renumbers them", async () => {
    const [a, b, c] = [await seedDrug(t, f, { brandName: "Alpha-Drug" }), await seedDrug(t, f, { brandName: "Bravo-Drug" }), await seedDrug(t, f, { brandName: "Charlie-Drug" })];
    const po = await createPo([{ drugId: a.id, qtyOrdered: 1, unitCost: "10.00" }, { drugId: b.id, qtyOrdered: 2, unitCost: "10.00" }, { drugId: c.id, qtyOrdered: 3, unitCost: "10.00" }]);
    const logical = await logicalPoLines(po.id);
    assert.equal(logical.length, 3);
    await forcePhysicalOrder(t.prisma, "PurchaseOrderLine", "purchaseOrderId", po.id, [...logical].reverse());
    const drugsOf = (lines: Array<{ drugId: string }>) => lines.map((l) => l.drugId);
    const got = await t.http.get(`/api/v1/purchase-orders/${po.id}`).set(ops());
    assert.deepEqual(drugsOf(got.body.lines), [a.id, b.id, c.id], "GET purchase order");
    const list = await t.http.get("/api/v1/purchase-orders").set(ops());
    assert.deepEqual(drugsOf(list.body.find((x: { id: string }) => x.id === po.id).lines), [a.id, b.id, c.id], "list purchase orders");
    const html = await t.http.get(`/api/v1/purchasing/purchase-orders/${po.id}/print.html`).set(ops());
    assert.equal(html.status, 200);
    assert.ok(html.text.indexOf("Alpha-Drug") < html.text.indexOf("Bravo-Drug") && html.text.indexOf("Bravo-Drug") < html.text.indexOf("Charlie-Drug"), "printed order lists the lines in written order");
    // editing rewrites the lines: the new order is the order sent
    const upd = await t.http.patch(`/api/v1/purchasing/purchase-orders/${po.id}`).set(ops()).send({ lines: [{ drugId: c.id, qtyOrdered: 3, unitCost: "10.00" }, { drugId: a.id, qtyOrdered: 1, unitCost: "10.00" }] });
    assert.equal(upd.status, 200, JSON.stringify(upd.body));
    assert.deepEqual(drugsOf(upd.body.lines), [c.id, a.id]);
    const again = await logicalPoLines(po.id);
    await forcePhysicalOrder(t.prisma, "PurchaseOrderLine", "purchaseOrderId", po.id, [...again].reverse());
    assert.deepEqual(drugsOf((await t.http.get(`/api/v1/purchase-orders/${po.id}`).set(ops())).body.lines), [c.id, a.id], "edited order survives a physical flip");
  });

  it("goods receipt list shows the lines in the order they were received", async () => {
    const drugs = [await seedDrug(t, f), await seedDrug(t, f), await seedDrug(t, f)];
    const r = await t.http.post("/api/v1/inventory/receipts").set(owner()).send({ branchId: f.branchId, supplierId, invoiceNo: `INV-${Math.random()}`, lines: drugs.map((d, i) => ({ drugId: d.id, lotNumber: `LOT-${i}-${Math.random().toString(36).slice(2, 7)}`, expiryDate: isoDate(365), quantity: 5 + i, unitCost: "30.00" })) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const receiptId: string = r.body.id;
    const logical = (await t.prisma.goodsReceiptLine.findMany({ where: { receiptId }, orderBy: [{ lineNo: "asc" }, { id: "asc" }] })).map((l) => l.id);
    assert.deepEqual((await t.prisma.goodsReceiptLine.findMany({ where: { receiptId }, orderBy: [{ lineNo: "asc" }, { id: "asc" }] })).map((l) => l.drugId), drugs.map((d) => d.id), "written in request order (lineNo)");
    await forcePhysicalOrder(t.prisma, "GoodsReceiptLine", "receiptId", receiptId, [...logical].reverse());
    assert.deepEqual((await physicalIds(t.prisma, "GoodsReceiptLine", "receiptId", receiptId)), [...logical].reverse());
    const list = await t.http.get("/api/v1/inventory/receipts").set(owner());
    assert.deepEqual(list.body.find((x: { id: string }) => x.id === receiptId).lines.map((l: { drugId: string }) => l.drugId), drugs.map((d) => d.id));
    // idempotent replay returns the same order
    const key = `idem-${Math.random()}`;
    const body = { branchId: f.branchId, supplierId, idempotencyKey: key, lines: drugs.map((d, i) => ({ drugId: d.id, lotNumber: `LOTR-${i}-${key.slice(-5)}`, expiryDate: isoDate(365), quantity: 1, unitCost: "30.00" })) };
    const first = await t.http.post("/api/v1/inventory/receipts").set(owner()).send(body);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const rid: string = first.body.id;
    const lg = (await t.prisma.goodsReceiptLine.findMany({ where: { receiptId: rid }, orderBy: [{ lineNo: "asc" }, { id: "asc" }] })).map((l) => l.id);
    await forcePhysicalOrder(t.prisma, "GoodsReceiptLine", "receiptId", rid, [...lg].reverse());
    const replay = await t.http.post("/api/v1/inventory/receipts").set(owner()).send(body);
    assert.equal(replay.status, 201, JSON.stringify(replay.body));
    assert.equal(replay.body.replayed, true);
    assert.deepEqual(replay.body.lines.map((l: { drugId: string }) => l.drugId), drugs.map((d) => d.id), "replayed receipt: same order");
  });

  it("receiving against a PO with two lines of one drug charges the FIRST written line (cost match and received quantity), whatever the physical order", async () => {
    const d = await seedDrug(t, f);
    const po = await createPo([{ drugId: d.id, qtyOrdered: 10, unitCost: "11.00" }, { drugId: d.id, qtyOrdered: 10, unitCost: "22.00" }]);
    assert.equal((await t.http.post(`/api/v1/purchase-orders/${po.id}/send`).set(ops()).send({ via: "EMAIL" })).status, 201);
    const logical = await logicalPoLines(po.id);
    await forcePhysicalOrder(t.prisma, "PurchaseOrderLine", "purchaseOrderId", po.id, [...logical].reverse());
    const r = await t.http.post("/api/v1/inventory/receipts").set(owner()).send({ branchId: f.branchId, supplierId, purchaseOrderId: po.id, lines: [{ drugId: d.id, lotNumber: `LOT-${Math.random().toString(36).slice(2, 7)}`, expiryDate: isoDate(365), quantity: 4, unitCost: "11.00" }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const [first, second] = await Promise.all(logical.map((id) => t.prisma.purchaseOrderLine.findUniqueOrThrow({ where: { id } })));
    assert.deepEqual([first!.qtyReceived, second!.qtyReceived], [4, 0], "the first written line takes the quantity");
    const rl = await t.prisma.goodsReceiptLine.findFirstOrThrow({ where: { receiptId: r.body.id } });
    assert.equal(rl.poUnitCost?.toString(), "11", "the receipt line's PO cost is the first written line's cost");
  });
});
