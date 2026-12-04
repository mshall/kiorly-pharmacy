import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, openShift, seedTenant, type Fixture, type TestApp } from "./helpers";
import { flagsOff } from "./wc-helpers";

describe("P02 home delivery with S25 sequencing and cash-on-delivery reconciliation", () => {
  let t: TestApp, f: Fixture, other: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); other = await seedTenant(t); await openShift(t, f, "100.00", f.users.manager.token); });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });
  const mgr = () => auth(f.users.manager.token);
  const drv = () => auth(f.users.cashier.token);
  const mk = async (o: Record<string, unknown> = {}) => {
    const r = await t.http.post("/api/v1/delivery/orders").set(mgr()).send({ recipientName: "Customer One", phone: "+201000000111", address: "12 Tahrir St, Cairo", codAmount: "0", ...o });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body as { order: { id: string; number: string; requiresCode: boolean }; handoverCode: string | null };
  };

  it("a run is sequenced nearest-first by the shared planner once the branch has a location (ESTIMATED)", async () => {
    assert.equal((await t.http.put(`/api/v1/delivery/branches/${f.branchId}/location`).set(auth(f.users.owner.token)).send({ lat: 30.0444, lng: 31.2357 })).status, 200);
    const far = await mk({ lat: 30.10, lng: 31.2357 }), near = await mk({ lat: 30.05, lng: 31.2357 }), noLoc = await mk();
    const r = await t.http.post("/api/v1/delivery/runs").set(mgr()).send({ driverId: f.users.cashier.id, orderIds: [far.order.id, noLoc.order.id, near.order.id] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.run.planBasis, "ESTIMATED");
    assert.deepEqual(r.body.sequence, [near.order.id, far.order.id, noLoc.order.id]);
    // the driver is busy until this run is finished
    const busy = await t.http.post("/api/v1/delivery/runs").set(mgr()).send({ driverId: f.users.cashier.id, orderIds: [(await mk()).order.id] });
    assert.deepEqual([busy.status, busy.body.code], [409, "DRIVER_BUSY"]);
    // finish this run so later tests can use the driver
    const runId = r.body.run.id as string;
    assert.equal((await t.http.post(`/api/v1/delivery/runs/${runId}/start`).set(drv()).send()).status, 200);
    for (const id of [near.order.id, far.order.id, noLoc.order.id]) assert.equal((await t.http.post(`/api/v1/delivery/orders/${id}/deliver`).set(drv()).send({ receivedBy: "Customer" })).status, 200);
    assert.equal((await t.http.post(`/api/v1/delivery/runs/${runId}/reconcile`).set(mgr()).send({ countedCash: "0.00" })).status, 200);
  });

  it("route planning OFF: the run keeps the order given (MANUAL)", async () => {
    const a = await mk({ lat: 30.10, lng: 31.2357 }), b = await mk({ lat: 30.05, lng: 31.2357 });
    flagsOff(t, "pharmacy.route_planning");
    try {
      const r = await t.http.post("/api/v1/delivery/runs").set(mgr()).send({ driverId: f.users.pharmacist.id, orderIds: [a.order.id, b.order.id] });
      assert.deepEqual([r.status, r.body.run.planBasis, r.body.sequence], [201, "MANUAL", [a.order.id, b.order.id]]);
      await t.http.post(`/api/v1/delivery/runs/${r.body.run.id}/start`).set(auth(f.users.pharmacist.token)).send();
      for (const o of [a, b]) await t.http.post(`/api/v1/delivery/orders/${o.order.id}/fail`).set(auth(f.users.pharmacist.token)).send({ reason: "nobody home" });
      await t.http.post(`/api/v1/delivery/runs/${r.body.run.id}/reconcile`).set(mgr()).send({ countedCash: "0" });
    } finally { t.flags.setSnapshot(null); }
  });

  it("handover: code required when asked, exact cash on delivery, reconciliation posts counted cash to the shift with the variance", async () => {
    const coded = await mk({ requireCode: true, codAmount: "150.00" });
    assert.match(coded.handoverCode!, /^\d{4}$/);
    const cod = await mk({ codAmount: "80.50" });
    const failed = await mk({ codAmount: "40.00" });
    const run = (await t.http.post("/api/v1/delivery/runs").set(mgr()).send({ driverId: f.users.cashier.id, orderIds: [coded.order.id, cod.order.id, failed.order.id] })).body.run;
    assert.equal(run.codExpected, "270.50");
    // not out yet: cannot deliver
    assert.equal((await t.http.post(`/api/v1/delivery/orders/${cod.order.id}/deliver`).set(drv()).send({ receivedBy: "Someone", codCollected: "80.50" })).body.code, "DELIVERY_NOT_OUT");
    // another driver cannot start this run
    assert.equal((await t.http.post(`/api/v1/delivery/runs/${run.id}/start`).set(auth(other.users.cashier.token)).send()).status, 404);
    assert.equal((await t.http.post(`/api/v1/delivery/runs/${run.id}/start`).set(drv()).send()).status, 200);
    const wrong = coded.handoverCode === "0000" ? "1111" : "0000";
    assert.equal((await t.http.post(`/api/v1/delivery/orders/${coded.order.id}/deliver`).set(drv()).send({ receivedBy: "Customer One", code: wrong, codCollected: "150.00" })).body.code, "HANDOVER_CODE_INVALID");
    assert.equal((await t.http.post(`/api/v1/delivery/orders/${coded.order.id}/deliver`).set(drv()).send({ receivedBy: "Customer One", code: coded.handoverCode, codCollected: "100.00" })).body.code, "COD_AMOUNT_MISMATCH");
    const ok = await t.http.post(`/api/v1/delivery/orders/${coded.order.id}/deliver`).set(drv()).send({ receivedBy: "Customer One", code: coded.handoverCode, codCollected: "150.00" });
    assert.deepEqual([ok.status, ok.body.status, ok.body.podKind, ok.body.codCollected], [200, "DELIVERED", "CODE", "150.00"]);
    // reconcile refuses while an order is still out
    assert.equal((await t.http.post(`/api/v1/delivery/runs/${run.id}/reconcile`).set(mgr()).send({ countedCash: "150.00" })).body.code, "RUN_HAS_OPEN_ORDERS");
    await t.http.post(`/api/v1/delivery/orders/${cod.order.id}/deliver`).set(drv()).send({ receivedBy: "Neighbour", codCollected: "80.50" });
    await t.http.post(`/api/v1/delivery/orders/${failed.order.id}/fail`).set(drv()).send({ reason: "wrong address" });
    // the driver cannot reconcile (needs delivery.manage)
    assert.equal((await t.http.post(`/api/v1/delivery/runs/${run.id}/reconcile`).set(drv()).send({ countedCash: "230.50" })).status, 403);
    const rec = await t.http.post(`/api/v1/delivery/runs/${run.id}/reconcile`).set(mgr()).send({ countedCash: "225.50" });
    assert.equal(rec.status, 200, JSON.stringify(rec.body));
    assert.deepEqual([rec.body.expected, rec.body.counted, rec.body.variance, rec.body.delivered, rec.body.failed], ["230.50", "225.50", "-5.00", 2, 1]);
    const m = await t.prisma.cashMovement.findUniqueOrThrow({ where: { id: rec.body.cashMovementId } });
    assert.deepEqual([m.kind, m.category, m.amount.toFixed(2), m.refType], ["IN", "DELIVERY_COD", "225.50", "DeliveryRun"]);
    assert.equal((await t.http.post(`/api/v1/delivery/runs/${run.id}/reconcile`).set(mgr()).send({ countedCash: "225.50" })).body.code, "RUN_NOT_OUT");
    // the failed order can go on a new run now
    assert.equal((await t.http.post(`/api/v1/delivery/orders/${failed.order.id}/retry`).set(mgr()).send()).status, 200);
  });

  it("parallel run creation for the same orders assigns each order once", async () => {
    const a = await mk(), b = await mk();
    const rs = await Promise.all([f.users.owner.id, f.users.pharmacist.id].map((d) => t.http.post("/api/v1/delivery/runs").set(mgr()).send({ driverId: d, orderIds: [a.order.id, b.order.id] })));
    assert.equal(rs.filter((r) => r.status === 201).length, 1, JSON.stringify(rs.map((r) => [r.status, r.body.code])));
    assert.equal(new Set((await t.prisma.deliveryOrder.findMany({ where: { id: { in: [a.order.id, b.order.id] } } })).map((o) => o.runId)).size, 1);
  });

  it("cancel only before leaving; another organisation sees nothing; flag OFF answers 403 and keeps data", async () => {
    const o = await mk();
    assert.equal((await t.http.post(`/api/v1/delivery/orders/${o.order.id}/cancel`).set(mgr()).send({ reason: "customer called" })).status, 200);
    assert.equal((await t.http.post(`/api/v1/delivery/orders/${o.order.id}/cancel`).set(mgr()).send({ reason: "again" })).body.code, "DELIVERY_NOT_CANCELLABLE");
    const ox = auth(other.users.manager.token);
    assert.equal((await t.http.get("/api/v1/delivery/orders").set(ox)).body.length, 0);
    assert.equal((await t.http.post(`/api/v1/delivery/orders/${o.order.id}/retry`).set(ox)).status, 404);
    flagsOff(t, "pharmacy.delivery");
    try {
      const r = await t.http.get("/api/v1/delivery/orders").set(mgr());
      assert.deepEqual([r.status, r.body.code], [403, "FEATURE_DISABLED"]);
    } finally { t.flags.setSnapshot(null); }
  });
});
