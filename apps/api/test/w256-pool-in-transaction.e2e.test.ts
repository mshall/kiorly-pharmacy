// Must run BEFORE the app boots: a pool of ONE connection and a short wait. A code path that, while its transaction holds the only connection, issues a query
// outside the transaction can then never get a connection, and fails after the wait; with a normal pool it only fails when as many requests as the pool size are in flight at once.
process.env.DB_POOL_MAX = "1";
{ const u = new URL(process.env.DATABASE_URL!); u.searchParams.set("connect_timeout", "2"); u.searchParams.set("pool_timeout", "2"); process.env.DATABASE_URL = u.toString(); }

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, isoDate, key, openShift, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/**
 * W256 item 4: `ledger-invariants` "customer credit: parallel charges ..." failed with a 500 `timeout exceeded when trying to connect` after exactly the pool wait (10 s) on a loaded host.
 * Root cause (product): `SalesService.persist` (and the return and receiving transactions) read the tenant settings through the shared pool WHILE their transaction held a
 * connection (and, for a credit sale, the account row lock). With as many concurrent requests as pool connections (10) every connection is held by a transaction waiting for
 * that lock, the lock holder waits for an 11th connection, and nothing moves until the pool wait expires. A pool of one makes the same defect deterministic.
 */
describe("W256: no transaction needs a second connection (pool of one)", () => {
  let t: TestApp, f: Fixture, drugId: string;
  before(async () => { t = await bootApp(); f = await seedTenant(t); drugId = (await seedDrug(t, f, { price: "10.00" })).id; 
    // stock goes in through the database, not the receiving endpoint, so the sale test below does not depend on the receiving fix
    const lot = await t.prisma.stockLot.create({ data: { orgId: f.orgId, branchId: f.branchId, drugId, lotNumber: `LOT-${key().slice(-6)}`, expiryDate: new Date(`${isoDate(365)}T00:00:00Z`), unitCost: "30.00", qtyOnHand: 100, status: "AVAILABLE" } });
    await t.prisma.stockMovement.create({ data: { orgId: f.orgId, branchId: f.branchId, lotId: lot.id, type: "RECEIPT", qtyDelta: 100, performedBy: f.users.owner.id } });
    await openShift(t, f);
  });
  after(async () => { await t.close(); });
  const cashier = () => auth(f.users.cashier.token), owner = () => auth(f.users.owner.token);

  it("a sale to a customer account (credit tender, loyalty accrual) and its return complete on one connection", async () => {
    const acct = (await t.http.post("/api/v1/pos/customers").set(cashier()).send({ displayName: `Cust-${key()}`, creditLimit: "500.00" })).body as { id: string };
    const sale = await t.http.post("/api/v1/pos/sales").set(cashier()).send({ idempotencyKey: key(), customerAccountId: acct.id, lines: [{ drugId, quantity: 3 }], payments: [{ method: "CUSTOMER_CREDIT", amount: "30.00" }] });
    assert.equal(sale.status, 201, JSON.stringify(sale.body));
    const ret = await t.http.post(`/api/v1/pos/sales/${sale.body.sale.id}/returns`).set(owner()).send({ lines: [{ saleLineId: sale.body.sale.lines[0].id, quantity: 1 }], reason: "unopened", refundMethod: "CUSTOMER_CREDIT", idempotencyKey: key() });
    assert.ok(ret.status < 300, `return ${ret.status} ${JSON.stringify(ret.body)}`);
  });

  it("a goods receipt (cost-variance tolerance) completes on one connection", async () => {
    const r = await t.http.post("/api/v1/inventory/receipts").set(owner()).send({ branchId: f.branchId, invoiceNo: `INV-${key()}`, lines: [{ drugId, lotNumber: `LOT-${key().slice(-6)}`, expiryDate: isoDate(365), quantity: 5, unitCost: "30.00" }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  });
});
