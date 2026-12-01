import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";
import { apiStats } from "../src/modules/observability/api-stats";

describe("E50 GET /ops/slo: process-local availability SLO with burn-rate alerting", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); });
  after(async () => { await t.close(); });

  it("owner reads the SLO; real requests are counted; aggregate only", async () => {
    for (let i = 0; i < 5; i++) await t.http.get("/api/v1/suppliers").set(auth(f.users.owner.token));
    const r = await t.http.get("/api/v1/ops/slo").set(auth(f.users.owner.token));
    assert.equal(r.status, 200); assert.equal(r.body.slo.name, "pharmacy-api-availability"); assert.equal(r.body.slo.target, 0.999);
    assert.ok(r.body.samples.m5 >= 5, `samples ${JSON.stringify(r.body.samples)}`);
    assert.match(r.body.scope, /this process only/);
    assert.ok(!JSON.stringify(r.body).includes(f.orgId), "no tenant identifiers in the response");
  });
  it("a burst of server errors raises a burn-rate PAGE; permission is required", async () => {
    const before_ = (await t.http.get("/api/v1/ops/slo").set(auth(f.users.owner.token))).body;
    for (let i = 0; i < 400; i++) apiStats.record("GET", "/api/v1/probe", 503, 10);
    const r = (await t.http.get("/api/v1/ops/slo").set(auth(f.users.owner.token))).body;
    assert.equal(r.alert.severity, "PAGE", JSON.stringify(r.alert)); assert.ok(r.alert.burn.h1 > 14);
    assert.notEqual(before_.alert.severity, "PAGE");
    for (const who of [f.users.cashier, f.users.pharmacist]) assert.equal((await t.http.get("/api/v1/ops/slo").set(auth(who.token))).status, 403);
    assert.equal((await t.http.get("/api/v1/ops/slo")).status, 401);
  });
});
