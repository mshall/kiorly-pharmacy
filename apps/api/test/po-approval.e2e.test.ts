import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("PO approval tiers (E27)", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); });
  after(async () => { await t.close(); });
  const owner = () => auth(f.users.owner.token), mgr = () => auth(f.users.manager.token), ops = () => auth(f.users.chainOps.token);

  async function po(total: { qty: number; cost: string }) {
    const sup = (await t.http.post("/api/v1/suppliers").set(owner()).send({ name: `S-${Math.random()}`, phone: "01000000009", email: "s@x.test", paymentTerms: "30 days" })).body;
    const drug = await seedDrug(t, f);
    const r = await t.http.post("/api/v1/purchase-orders").set(ops()).send({ branchId: f.branchId, supplierId: sup.id, lines: [{ drugId: drug.id, qtyOrdered: total.qty, unitCost: total.cost }] });
    assert.equal(r.status, 201, JSON.stringify(r.body)); return { id: r.body.id as string, drugId: drug.id as string };
  }
  const send = (id: string) => t.http.post(`/api/v1/purchase-orders/${id}/send`).set(ops()).send({ via: "EMAIL" });

  it("policy off (default): sending behaves exactly as before", async () => {
    const p = await po({ qty: 10, cost: "9000.00" });
    assert.equal((await send(p.id)).status, 201);
  });

  it("policy on: needs the tier's number of different approvers; requester and repeats are refused; edits void approvals", async () => {
    const bad = await t.http.put("/api/v1/purchasing/po-approval-policy").set(owner()).send({ enabled: true, tiers: [{ upTo: "100", approvers: 1 }] });
    assert.equal(bad.status, 400);
    assert.equal((await t.http.put("/api/v1/purchasing/po-approval-policy").set(ops()).send({ enabled: true })).status, 403, "CHAIN_OPS has no po.approve");
    const on = await t.http.put("/api/v1/purchasing/po-approval-policy").set(owner()).send({ enabled: true, tiers: [{ upTo: "5000.00", approvers: 1 }, { upTo: null, approvers: 2 }] });
    assert.equal(on.status, 200, JSON.stringify(on.body));

    const small = await po({ qty: 10, cost: "100.00" });
    assert.equal((await send(small.id)).body.code, "PO_APPROVAL_REQUIRED");
    assert.equal((await t.http.post(`/api/v1/purchasing/purchase-orders/${small.id}/approve`).set(mgr())).status, 201);
    assert.equal((await send(small.id)).status, 201, "one approval is enough below 5000");

    const big = await po({ qty: 10, cost: "9000.00" }); // 90,000
    const first = await t.http.post(`/api/v1/purchasing/purchase-orders/${big.id}/approve`).set(mgr());
    assert.equal(first.body.required, 2); assert.equal(first.body.remaining, 1);
    assert.equal((await t.http.post(`/api/v1/purchasing/purchase-orders/${big.id}/approve`).set(mgr())).body.code, "ALREADY_APPROVED");
    assert.equal((await send(big.id)).body.code, "PO_APPROVAL_REQUIRED");
    // editing voids the approval
    const edit = await t.http.patch(`/api/v1/purchasing/purchase-orders/${big.id}`).set(ops()).send({ lines: [{ drugId: big.drugId, qtyOrdered: 11, unitCost: "9000.00" }] });
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    assert.equal((await t.http.get(`/api/v1/purchasing/purchase-orders/${big.id}/approvals`).set(mgr())).body.approved, 0);
    await t.http.post(`/api/v1/purchasing/purchase-orders/${big.id}/approve`).set(mgr());
    await t.http.post(`/api/v1/purchasing/purchase-orders/${big.id}/approve`).set(owner());
    assert.equal((await send(big.id)).status, 201);
    const rows = await t.prisma.auditLog.count({ where: { orgId: f.orgId, action: "po.approve" } });
    assert.ok(rows >= 4, "every approval is audited");
  });

  it("the requester cannot approve their own PO", async () => {
    const own = await t.http.post("/api/v1/purchase-orders").set(mgr()).send({ branchId: f.branchId, supplierId: (await t.http.post("/api/v1/suppliers").set(owner()).send({ name: "Own", phone: "01000000008", email: "o@x.test", paymentTerms: "30 days" })).body.id, lines: [{ drugId: (await seedDrug(t, f)).id, qtyOrdered: 1, unitCost: "10.00" }] });
    assert.equal(own.status, 201, JSON.stringify(own.body));
    const r = await t.http.post(`/api/v1/purchasing/purchase-orders/${own.body.id}/approve`).set(mgr());
    assert.equal(r.body.code, "REQUESTER_CANNOT_APPROVE");
  });
});
