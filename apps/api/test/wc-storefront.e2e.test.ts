import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

const on = (t: TestApp) => t.flags.setSnapshot({ product: "kiorly-pharmacy", version: Date.now(), generatedAt: new Date().toISOString(), flags: [{ key: "pharmacy.storefront", class: "Launch-locked", launchLocked: true, gateSatisfied: true, scopes: {}, values: { global: "ON" } }] } as never);

describe("P06 own storefront, click and collect (pharmacy.storefront, launch-locked OFF)", () => {
  let t: TestApp, f: Fixture, otc: { id: string }, rx: { id: string };
  before(async () => { t = await bootApp(); f = await seedTenant(t); otc = await seedDrug(t, f, { price: "20.00" }); rx = await seedDrug(t, f, { rxOnly: true, price: "90.00" }); await receive(t, f, { drugId: otc.id }); await receive(t, f, { drugId: rx.id }); });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });

  it("OFF by default: the public storefront and the staff queue answer FEATURE_DISABLED", async () => {
    assert.equal((await t.http.get(`/api/v1/public/storefront/${f.branchId}`)).body.code, "FEATURE_DISABLED");
    assert.equal((await t.http.get("/api/v1/storefront/orders").set(auth(f.users.cashier.token))).body.code, "FEATURE_DISABLED");
  });

  it("with the gate: only in-stock non-prescription items are listed and orderable; staff move the order to collected", async () => {
    on(t);
    try {
      const c = await t.http.get(`/api/v1/public/storefront/${f.branchId}`);
      assert.equal(c.status, 200);
      assert.deepEqual(c.body.items.map((i: { id: string }) => i.id), [otc.id]);
      assert.equal((await t.http.post(`/api/v1/public/storefront/${f.branchId}/orders`).send({ customerName: "Web Buyer", phone: "+201000000999", lines: [{ drugId: rx.id, quantity: 1 }] })).body.code, "STOREFRONT_ITEM_NOT_AVAILABLE");
      const o = await t.http.post(`/api/v1/public/storefront/${f.branchId}/orders`).send({ customerName: "Web Buyer", phone: "+201000000999", lines: [{ drugId: otc.id, quantity: 3 }] });
      assert.deepEqual([o.status, o.body.total], [201, "60.00"]);
      const q = await t.http.get("/api/v1/storefront/orders").set(auth(f.users.cashier.token));
      const id = q.body[0].id;
      for (const to of ["READY", "COLLECTED"]) assert.equal((await t.http.post(`/api/v1/storefront/orders/${id}/move`).set(auth(f.users.cashier.token)).send({ to })).body.status, to);
    } finally { t.flags.setSnapshot(null); }
  });
});
