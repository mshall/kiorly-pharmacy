// Must run BEFORE the app boots: a pool of ONE connection and a short wait (see w256-pool-in-transaction.e2e.test.ts).
process.env.DB_POOL_MAX = "1";
{ const u = new URL(process.env.DATABASE_URL!); u.searchParams.set("connect_timeout", "2"); u.searchParams.set("pool_timeout", "2"); process.env.DATABASE_URL = u.toString(); }

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, isoDate, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/**
 * W256 item 4, third finding of the pool-of-one sweep: goods receiving looked up the pack unit factor and the scanned drug through the shared pool for every line while the
 * receiving transaction held the only connection, and linking a passport customer wrote its audit row outside the transaction that updated the customer.
 */
describe("W256: pack-unit and scan receipt lines and the passport link need no second connection (pool of one)", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); });
  after(async () => { await t.close(); });
  const owner = () => auth(f.users.owner.token);

  it("a receipt line in boxes (pack factor) completes on one connection", async () => {
    const d = await seedDrug(t, f, { price: "10.00" });
    assert.equal((await t.http.post(`/api/v1/inventory/uoms/${d.id}`).set(owner()).send({ name: "Box", factor: 12 })).status, 201);
    const rc = await t.http.post("/api/v1/inventory/receipts").set(owner()).send({ branchId: f.branchId, lines: [{ drugId: d.id, lotNumber: "BX1", expiryDate: isoDate(300), quantity: 3, unitCost: "60.00", uom: "box" }] });
    assert.equal(rc.status, 201, JSON.stringify(rc.body));
    assert.equal((await t.prisma.stockLot.findFirstOrThrow({ where: { id: rc.body.lines[0].lotId } })).qtyOnHand, 36);
  });

  it("a receipt line that is a GS1 scan completes on one connection", async () => {
    await seedDrug(t, f, { gtin: "06223000998877" });
    const rc = await t.http.post("/api/v1/inventory/receipts").set(owner()).send({ branchId: f.branchId, lines: [{ scan: "(01)06223000998877(17)281231(10)BATCH88", quantity: 4, unitCost: "9.00" }] });
    assert.equal(rc.status, 201, JSON.stringify(rc.body));
  });

  it("linking a customer to a passport reference completes on one connection", async () => {
    const c = (await t.http.post("/api/v1/customers").set(owner()).send({ displayName: "Link Pool Person", phone: "01077770999" })).body as { id: string };
    const l = await t.http.post("/api/v1/customers/identity/passport/confirm").set(owner()).send({ action: "LINK", kiorlyPatientRef: "kxpr_poolcheck0001", customerId: c.id });
    assert.equal(l.status, 201, JSON.stringify(l.body));
    assert.equal((await t.prisma.patientRef.findUniqueOrThrow({ where: { id: c.id } })).kiorlyPassportRef, "kxpr_poolcheck0001");
  });
});
