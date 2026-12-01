import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("E24 price-list approval (maker-checker, off by default)", () => {
  let t: TestApp, f: Fixture, drugId: string;
  before(async () => { t = await bootApp(); f = await seedTenant(t); drugId = (await seedDrug(t, f, { price: "10.00" })).id; });
  after(async () => { await t.close(); });
  const owner = () => auth(f.users.owner.token), mgr = () => auth(f.users.manager.token), chain = () => auth(f.users.chainOps.token);
  const body = (price: string) => ({ effectiveFrom: new Date(Date.now() + 1000).toISOString(), items: [{ drugId, price }] });
  const current = async () => (await t.http.get(`/api/v1/catalogue/prices/${drugId}/at`).set(owner())).body.price as string;

  it("off by default: a bulk change applies immediately and nothing is parked", async () => {
    assert.equal((await t.http.get("/api/v1/catalogue/price-approvals/policy").set(owner())).body.enabled, false);
    const r = await t.http.post("/api/v1/catalogue/prices/bulk").set(chain()).send(body("11.00"));
    assert.ok(r.status < 300); assert.equal(r.body.updated, 1);
    assert.equal(await t.prisma.priceChangeRequest.count({ where: { orgId: f.orgId } }), 0);
  });

  it("on: the change is parked, the price does not move, a different approver applies it, the requester cannot", async () => {
    assert.equal((await t.http.put("/api/v1/catalogue/price-approvals/policy").set(chain()).send({ enabled: true })).status, 403, "price.write is not price.approve");
    assert.equal((await t.http.put("/api/v1/catalogue/price-approvals/policy").set(owner()).send({ enabled: true })).status, 200);
    const before_ = await current();
    const r = await t.http.post("/api/v1/catalogue/prices/bulk").set(chain()).send(body("15.00"));
    assert.equal(r.body.pending, true); assert.equal(r.body.updated, 0);
    assert.equal(await current(), before_, "price unchanged while pending");
    const id = r.body.requestId as string;
    assert.equal((await t.http.post(`/api/v1/catalogue/price-approvals/${id}/approve`).set(chain())).status, 403, "chain ops lacks price.approve");
    // the owner as requester cannot approve their own request
    const own = await t.http.post("/api/v1/catalogue/prices/bulk").set(owner()).send(body("16.00"));
    const selfTry = await t.http.post(`/api/v1/catalogue/price-approvals/${own.body.requestId}/approve`).set(owner());
    assert.equal(selfTry.status, 403); assert.equal(selfTry.body.code, "SELF_APPROVAL");
    const ok = await t.http.post(`/api/v1/catalogue/price-approvals/${id}/approve`).set(mgr());
    assert.equal(ok.status, 201, JSON.stringify(ok.body)); assert.equal(ok.body.state, "APPROVED");
    await new Promise((r2) => setTimeout(r2, 1100));
    assert.equal(await current(), "15.00");
    assert.equal((await t.http.post(`/api/v1/catalogue/price-approvals/${id}/approve`).set(mgr())).status, 409, "no double apply");
    const rej = await t.http.post(`/api/v1/catalogue/price-approvals/${own.body.requestId}/reject`).set(mgr()).send({ note: "too high" });
    assert.equal(rej.body.state, "REJECTED"); assert.equal(await current(), "15.00");
    assert.ok((await t.prisma.auditLog.count({ where: { orgId: f.orgId, action: { startsWith: "price.change_" } } })) >= 4);
  });

  it("an invalid parked change (unknown drug) stays pending instead of being half applied; other tenants are separate", async () => {
    const r = await t.http.post("/api/v1/catalogue/prices/bulk").set(chain()).send({ effectiveFrom: new Date(Date.now() + 5000).toISOString(), items: [{ drugId: "nope", price: "1.00" }] });
    const a = await t.http.post(`/api/v1/catalogue/price-approvals/${r.body.requestId}/approve`).set(mgr());
    assert.equal(a.status, 404);
    assert.equal((await t.prisma.priceChangeRequest.findUniqueOrThrow({ where: { id: r.body.requestId } })).state, "PENDING");
    const g = await seedTenant(t);
    assert.equal((await t.http.get("/api/v1/catalogue/price-approvals").set(auth(g.users.owner.token))).body.length, 0);
    assert.equal((await t.http.get("/api/v1/catalogue/price-approvals/policy").set(auth(g.users.owner.token))).body.enabled, false);
  });
});
