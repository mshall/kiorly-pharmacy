import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";

/** W424: `/auth/me` carries `kuxf.offline` (catalogued, ON by default), so the till no longer relies on an absent key. */
describe("kuxf.offline in /auth/me", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); });
  after(async () => { await t.close(); });
  it("the key is present and true for a cashier", async () => {
    const me = await t.http.get("/api/v1/auth/me").set(auth(f.users.cashier.token));
    assert.equal(me.status, 200);
    assert.equal("kuxf.offline" in me.body.flags, true); assert.equal(me.body.flags["kuxf.offline"], true);
  });
});
