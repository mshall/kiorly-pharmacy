import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { forcePhysicalOrder } from "./physical-order";

/** W256 item 2: stock transfer lines are listed, dispatched and received in the order they were requested, whatever the physical row order is. */
describe("W256: stock transfer lines keep their requested order", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t, { edition: "CHAIN" }); });
  after(async () => { await t.close(); });
  const owner = () => auth(f.users.owner.token);

  it("request, list, dispatch and receive show the lines in requested order", async () => {
    const lots = [await receive(t, f, { drugId: (await seedDrug(t, f)).id, quantity: 10 }), await receive(t, f, { drugId: (await seedDrug(t, f)).id, quantity: 10 }), await receive(t, f, { drugId: (await seedDrug(t, f)).id, quantity: 10 })];
    const want = lots.map((l) => l.id);
    const tr = await t.http.post("/api/v1/inventory/transfers").set(owner()).send({ fromBranchId: f.branchId, toBranchId: f.branch2Id, lines: lots.map((l, i) => ({ lotId: l.id, quantity: i + 1 })) });
    assert.equal(tr.status, 201, JSON.stringify(tr.body));
    const lotIds = (lines: Array<{ lotId: string }>) => lines.map((l) => l.lotId);
    assert.deepEqual(lotIds(tr.body.lines), want, "create response");
    const flip = async () => forcePhysicalOrder(t.prisma, "StockTransferLine", "transferId", tr.body.id, (await t.prisma.stockTransferLine.findMany({ where: { transferId: tr.body.id }, orderBy: [{ lineNo: "asc" }, { id: "asc" }] })).map((l) => l.id).reverse());
    await flip();
    const list = await t.http.get("/api/v1/inventory/transfers").set(owner());
    assert.deepEqual(lotIds(list.body.find((x: { id: string }) => x.id === tr.body.id).lines), want, "list");
    const disp = await t.http.post(`/api/v1/inventory/transfers/${tr.body.id}/dispatch`).set(owner()).send({});
    assert.equal(disp.status, 201, JSON.stringify(disp.body));
    assert.deepEqual(lotIds(disp.body.lines), want, "dispatch response");
    // the TRANSFER_OUT movements are posted in the same order (movement ids are creation-ordered)
    const out = await t.prisma.stockMovement.findMany({ where: { refType: "StockTransfer", refId: tr.body.id, type: "TRANSFER_OUT" }, orderBy: { id: "asc" } });
    assert.deepEqual(out.map((m) => m.lotId), want, "movements posted in line order");
    await flip();
    const rec = await t.http.post(`/api/v1/inventory/transfers/${tr.body.id}/receive`).set(owner()).send({});
    assert.equal(rec.status, 201, JSON.stringify(rec.body));
    assert.deepEqual(lotIds(rec.body.lines), want, "receive response");
  });
});
