// E27 three-way match completed (2 Dec 2026): ADVISORY by default (report only, payments unchanged); ENFORCE refuses a supplier payment while a received
// order of that supplier does not match and nobody accepted the variance; acceptance is maker-checker (po.approve, not the creator or a receiver), audited,
// idempotent and tenant-scoped. Also: supplier payments are idempotent under parallel retries with the same key.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { auth, bootApp, isoDate, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("E27 three-way match: advisory by default, enforceable with maker-checker acceptance", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t, { edition: "CHAIN" }); g = await seedTenant(t, { edition: "CHAIN" }); });
  after(async () => { await t.close(); });
  const owner = () => auth(f.users.owner.token), ops = () => auth(f.users.chainOps.token);
  const policy = (mode?: "ENFORCE") => t.prisma.tenant.update({ where: { id: f.orgId }, data: { settings: { ownerPhone: "+201000000000", ...(mode ? { threeWayMatch: mode } : {}) } } });

  /** PO of 10 x 10.00 created by chainOps, received by the owner at 12.00 with an invoice of 130.00: cost above PO and invoice above received value. */
  async function mismatched() {
    const sup = (await t.http.post("/api/v1/suppliers").set(owner()).send({ name: `S-${randomUUID().slice(0, 5)}`, phone: "01000000009", paymentTerms: "30 days" })).body;
    const drug = await seedDrug(t, f);
    const po = await t.http.post("/api/v1/purchase-orders").set(ops()).send({ branchId: f.branchId, supplierId: sup.id, lines: [{ drugId: drug.id, qtyOrdered: 10, unitCost: "10.00" }] });
    assert.equal(po.status, 201, JSON.stringify(po.body));
    await t.http.post(`/api/v1/purchase-orders/${po.body.id}/send`).set(ops()).send({ via: "EMAIL" });
    const rc = await t.http.post("/api/v1/inventory/receipts").set(owner()).send({ branchId: f.branchId, purchaseOrderId: po.body.id, supplierId: sup.id, invoiceNo: `INV-${randomUUID().slice(0, 4)}`, invoiceTotal: "130.00", lines: [{ drugId: drug.id, lotNumber: `M-${randomUUID().slice(0, 4)}`, expiryDate: isoDate(300), quantity: 10, unitCost: "12.00" }] });
    assert.equal(rc.status, 201, JSON.stringify(rc.body));
    return { supplierId: sup.id as string, poId: po.body.id as string };
  }
  const pay = (supplierId: string, idempotencyKey = `p-${randomUUID()}`, who = owner()) => t.http.post(`/api/v1/suppliers/${supplierId}/payments`).set(who).send({ amount: "50.00", idempotencyKey });
  const accept = (poId: string, who: Fixture["users"][keyof Fixture["users"]], reason = "Supplier price rise agreed by phone") => t.http.post(`/api/v1/purchasing/purchase-orders/${poId}/match/accept`).set(auth(who.token)).send({ reason });

  it("ADVISORY (default): the report lists the problems and a payment goes through as before", async () => {
    await policy();
    const m = await mismatched();
    const r = await t.http.get(`/api/v1/purchasing/purchase-orders/${m.poId}/match`).set(owner());
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.ok, r.body.policy, r.body.orderedValue, r.body.receivedValue, r.body.invoicedValue], [false, "ADVISORY", "100.00", "120.00", "130.00"]);
    assert.deepEqual(r.body.problems.map((p: { kind: string }) => p.kind).sort(), ["COST_ABOVE_PO", "INVOICE_ABOVE_RECEIVED_VALUE"]);
    assert.equal((await pay(m.supplierId)).status, 201);
  });

  it("ENFORCE: payment refused until a second person accepts; creator and receiver cannot accept; acceptance is audited and idempotent", async () => {
    await policy("ENFORCE");
    const m = await mismatched();
    const refused = await pay(m.supplierId);
    assert.equal(refused.status, 409, JSON.stringify(refused.body)); assert.equal(refused.body.code, "THREE_WAY_MATCH_UNRESOLVED");
    assert.equal(refused.body.details.purchaseOrders[0].purchaseOrderId, m.poId);
    assert.equal((await t.prisma.supplierLedgerEntry.count({ where: { supplierId: m.supplierId, type: "PAYMENT" } })), 0, "nothing posted");
    assert.equal((await accept(m.poId, f.users.cashier)).status, 403, "no po.approve");
    const receiver = await accept(m.poId, f.users.owner);
    assert.equal(receiver.status, 403, JSON.stringify(receiver.body)); assert.equal(receiver.body.code, "MAKER_CHECKER");
    assert.equal((await t.http.post(`/api/v1/purchasing/purchase-orders/${m.poId}/match/accept`).set(owner()).send({ reason: "x" })).status, 400);
    // a second approver: a director who neither created nor received
    const dir = await t.prisma.staffUser.create({ data: { orgId: f.orgId, displayName: "Director", email: `dir.${randomUUID().slice(0, 6)}@test.kiorly.local`, passwordHash: (await t.prisma.staffUser.findUniqueOrThrow({ where: { id: f.users.owner.id } })).passwordHash, role: "OWNER" } });
    const login = await t.http.post("/api/v1/auth/login").send({ email: dir.email, password: "Passw0rd!x" });
    const director = { id: dir.id, email: dir.email!, token: login.body.accessToken as string };
    const ok = await accept(m.poId, director);
    assert.equal(ok.status, 201, JSON.stringify(ok.body)); assert.equal(ok.body.accepted.by, dir.id);
    assert.equal((await accept(m.poId, director)).status, 201, "idempotent");
    assert.equal(await t.prisma.auditLog.count({ where: { orgId: f.orgId, action: "po.match_accept", entityId: m.poId } }), 1);
    assert.equal((await pay(m.supplierId)).status, 201, "accepted: payment goes through");
    // another organisation can neither read nor accept it
    assert.equal((await t.http.get(`/api/v1/purchasing/purchase-orders/${m.poId}/match`).set(auth(g.users.owner.token))).status, 404);
    assert.equal((await accept(m.poId, g.users.owner)).status, 404);
  });

  it("ENFORCE: a matching order never blocks, and accepting a matching order is refused", async () => {
    await policy("ENFORCE");
    const sup = (await t.http.post("/api/v1/suppliers").set(owner()).send({ name: `S-${randomUUID().slice(0, 5)}`, phone: "01000000009" })).body;
    const drug = await seedDrug(t, f);
    const po = (await t.http.post("/api/v1/purchase-orders").set(ops()).send({ branchId: f.branchId, supplierId: sup.id, lines: [{ drugId: drug.id, qtyOrdered: 5, unitCost: "10.00" }] })).body;
    await t.http.post(`/api/v1/purchase-orders/${po.id}/send`).set(ops()).send({ via: "EMAIL" });
    await t.http.post("/api/v1/inventory/receipts").set(owner()).send({ branchId: f.branchId, purchaseOrderId: po.id, supplierId: sup.id, invoiceTotal: "50.00", lines: [{ drugId: drug.id, lotNumber: `OK-${randomUUID().slice(0, 4)}`, expiryDate: isoDate(300), quantity: 5, unitCost: "10.00" }] });
    assert.equal((await pay(sup.id)).status, 201);
    const a = await accept(po.id, f.users.manager);
    assert.ok(a.status === 409 || a.status === 403, JSON.stringify(a.body));
    await policy();
  });

  it("supplier payments: 5 parallel retries with one idempotency key post once", async () => {
    await policy();
    const sup = (await t.http.post("/api/v1/suppliers").set(owner()).send({ name: `S-${randomUUID().slice(0, 5)}`, phone: "01000000009" })).body;
    const k = `p-${randomUUID()}`;
    const res = await Promise.all(Array.from({ length: 5 }, () => pay(sup.id, k)));
    assert.ok(res.every((r) => r.status === 201), res.map((r) => `${r.status}:${r.body?.code ?? ""}`).join(" "));
    assert.equal(new Set(res.map((r) => r.body.entry.id)).size, 1);
    assert.equal(await t.prisma.supplierLedgerEntry.count({ where: { supplierId: sup.id, type: "PAYMENT" } }), 1);
    assert.equal((await t.prisma.supplier.findUniqueOrThrow({ where: { id: sup.id } })).balance.toString(), "-50");
  });
});
