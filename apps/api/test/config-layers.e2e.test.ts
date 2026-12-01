import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";

describe("E07 layered configuration (global > org > branch, locks), nothing consumes it yet", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); });
  after(async () => { await t.close(); });
  const owner = () => auth(f.users.owner.token);
  const resolve = async (key: string, branchId?: string, who = owner()) => (await t.http.get(`/api/v1/config/resolve?key=${key}${branchId ? `&branchId=${branchId}` : ""}`).set(who)).body;
  const set = (b: object, who = owner()) => t.http.put("/api/v1/config/entries").set(who).send(b);

  it("default, org override, branch override: most specific wins; other branches and tenants keep their own view", async () => {
    assert.deepEqual([(await resolve("pos.discount_max_pct")).value, (await resolve("pos.discount_max_pct")).level], [20, "global"]);
    assert.equal((await set({ key: "pos.discount_max_pct", level: "org", value: 10 })).status, 200);
    assert.deepEqual([(await resolve("pos.discount_max_pct", f.branchId)).value, (await resolve("pos.discount_max_pct", f.branchId)).level], [10, "org"]);
    assert.equal((await set({ key: "pos.discount_max_pct", level: "branch", branchId: f.branchId, value: 5 })).status, 200);
    assert.equal((await resolve("pos.discount_max_pct", f.branchId)).value, 5);
    assert.equal((await resolve("pos.discount_max_pct", f.branch2Id)).value, 10, "branch 2 has no override");
    assert.equal((await resolve("pos.discount_max_pct", undefined, auth(g.users.owner.token))).value, 20, "another tenant is unaffected");
    assert.equal((await t.http.delete(`/api/v1/config/entries?key=pos.discount_max_pct&level=branch&branchId=${f.branchId}`).set(owner())).body.removed, 1);
    assert.equal((await resolve("pos.discount_max_pct", f.branchId)).value, 10);
  });

  it("an org-level lock stops branch overrides; a globally locked regulatory key cannot be overridden at all", async () => {
    assert.equal((await set({ key: "inventory.expiry_warning_days", level: "org", value: 60, lock: true })).status, 200);
    const blocked = await set({ key: "inventory.expiry_warning_days", level: "branch", branchId: f.branchId, value: 30 });
    assert.equal(blocked.status, 409); assert.equal(blocked.body.code, "CONFIG_LOCKED");
    assert.equal((await resolve("inventory.expiry_warning_days", f.branchId)).value, 60);
    const reg = await set({ key: "dispensing.pharmacist_signoff_required", level: "org", value: false });
    assert.equal(reg.status, 409);
    assert.deepEqual([(await resolve("dispensing.pharmacist_signoff_required", f.branchId)).value, (await resolve("dispensing.pharmacist_signoff_required")).locked], [true, true]);
  });

  it("validation, tenancy and permission: unknown key, wrong type, range, foreign branch, cashier", async () => {
    assert.equal((await set({ key: "nope", level: "org", value: 1 })).status, 404);
    assert.equal((await set({ key: "pos.discount_max_pct", level: "org", value: "ten" })).status, 400);
    assert.equal((await set({ key: "pos.discount_max_pct", level: "org", value: 101 })).status, 400);
    assert.equal((await set({ key: "pos.discount_max_pct", level: "branch", branchId: g.branchId, value: 1 })).status, 404, "another tenant's branch");
    assert.equal((await set({ key: "pos.discount_max_pct", level: "org", value: 1 }, auth(f.users.cashier.token))).status, 403);
    assert.equal((await t.http.get("/api/v1/config/keys").set(owner())).body.length, 4);
    assert.ok((await t.prisma.auditLog.count({ where: { orgId: f.orgId, action: { startsWith: "config." } } })) >= 3);
  });
});
