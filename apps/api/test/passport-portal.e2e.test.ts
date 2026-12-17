import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, seedTenant, type Fixture, type TestApp } from "./helpers";

/** PASSPORT_SCALE_01 ps-09 (Pharmacy): branded public page. Flag pharmacy.passport_portal, launch-locked OFF. Synthetic pharmacies only, private database, nothing real. */
describe("Pharmacy branded public page (passport portal)", () => {
  let t: TestApp, f: Fixture, g: Fixture;
  const on = () => t.flags.setSnapshot({ product: "kiorly-pharmacy", version: Date.now(), generatedAt: new Date().toISOString(), flags: [{ key: "pharmacy.passport_portal", class: "Launch-locked", launchLocked: true, gateSatisfied: true, scopes: {}, values: { global: "ON" } }] } as never);
  const off = () => t.flags.setSnapshot(null);
  const slug = () => `pp-${f.orgId.slice(-10).toLowerCase()}`;
  const body = (over: object = {}) => ({ slug: slug(), displayName: "Synthetic Test Pharmacy", primaryColor: "#1E3A8A", hours: "Daily 09:00-23:00", directions: "Synthetic address, Cairo", publicContact: "+20 100 000 0000", services: [{ name: "Blood pressure check", priceMinor: 5000, currency: "EGP" }, { name: "Glucose check", priceMinor: null, currency: "EGP" }], ...over });
  const put = (u: Fixture, over: object = {}, who: keyof Fixture["users"] = "owner") => t.http.put("/api/v1/passport-portal").set(auth(u.users[who].token)).send(body(over));
  const pub = (s: string) => t.http.get(`/api/v1/public/portal/${s}`);

  before(async () => { t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t); });
  after(async () => { off(); await t.close(); });

  it("flag OFF by default: staff routes 403 FEATURE_DISABLED and the public page is a 404", async () => {
    const r = await put(f);
    assert.equal(r.status, 403); assert.equal(r.body.code, "FEATURE_DISABLED");
    assert.equal((await t.http.get("/api/v1/passport-portal").set(auth(f.users.owner.token))).status, 403);
    assert.equal((await pub(slug())).status, 404);
  });

  it("draft by default; no public projection; draft, unknown, and QR are the identical 404 with noindex", async () => {
    on();
    const r = await put(f);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, "DRAFT");
    const draft = await pub(slug()), unknown = await pub("no-such-pharmacy-xyz");
    assert.equal(draft.status, 404); assert.equal(unknown.status, 404);
    assert.deepEqual(draft.body, unknown.body);
    assert.equal(draft.headers["x-robots-tag"], "noindex, nofollow"); assert.equal(draft.headers["cache-control"], "no-store");
    const qd = await t.http.get(`/api/v1/public/portal/${slug()}/qr.svg`);
    assert.equal(qd.status, 404); assert.deepEqual(qd.body, unknown.body);
  });

  it("publish needs a name and a service; published projection is an allow-list; unpublish and flag OFF return the same 404", async () => {
    on();
    await put(f, { services: [] });
    const notReady = await t.http.post("/api/v1/passport-portal/publish").set(auth(f.users.owner.token));
    assert.equal(notReady.status, 400); assert.equal(notReady.body.code, "PORTAL_NOT_READY");
    await put(f);
    assert.equal((await t.http.post("/api/v1/passport-portal/publish").set(auth(f.users.owner.token))).status, 200);
    const ok = await pub(slug());
    assert.equal(ok.status, 200); assert.equal(ok.headers["x-robots-tag"], "index, follow");
    assert.deepEqual(Object.keys(ok.body).sort(), ["brand", "contact", "directions", "displayName", "hours", "services", "slug"]);
    assert.deepEqual(ok.body.services[0], { name: "Blood pressure check", price: { minor: 5000, currency: "EGP" } });
    assert.equal(ok.body.services[1].price, null);
    // print-ready QR: slug and source label only
    const prev = { w: process.env.PUBLIC_WEB_BASE_URL };
    process.env.PUBLIC_WEB_BASE_URL = "https://pharmacies.test.kiorly.com";
    try {
      const qr = await t.http.get(`/api/v1/public/portal/${slug()}/qr.svg`);
      assert.equal(qr.status, 200); assert.match(String(qr.headers["content-type"]), /image\/svg\+xml/);
    } finally { if (prev.w === undefined) delete process.env.PUBLIC_WEB_BASE_URL; else process.env.PUBLIC_WEB_BASE_URL = prev.w; }
    const unknown = await pub("no-such-pharmacy-xyz");
    off();
    const flagOff = await pub(slug());
    assert.equal(flagOff.status, 404); assert.deepEqual(flagOff.body, unknown.body);
    assert.equal((await t.http.get(`/api/v1/public/portal/${slug()}/qr.svg`)).status, 404);
    on();
    assert.equal((await t.http.post("/api/v1/passport-portal/unpublish").set(auth(f.users.owner.token))).status, 200);
    const un = await pub(slug());
    assert.equal(un.status, 404); assert.deepEqual(un.body, unknown.body);
  });

  it("validation: reserved word, double hyphen, colour, logo, widget origin; slug owned by one organisation; roles", async () => {
    on();
    const bad = async (over: object, code: string) => { const r = await put(g, over); assert.equal(r.status, 400, JSON.stringify(r.body)); assert.equal(r.body.code, code); };
    await bad({ slug: "marketplace" }, "PORTAL_SLUG_RESERVED");
    await bad({ slug: "my--shop" }, "PORTAL_SLUG_DOUBLE_HYPHEN");
    await bad({ slug: "Bad_Slug" }, "PORTAL_SLUG_FORMAT");
    await bad({ slug: "ok-slug-1", primaryColor: "red" }, "PORTAL_COLOR_INVALID");
    await bad({ slug: "ok-slug-1", logoAssetPath: "//evil.test/x.png" }, "PORTAL_LOGO_INVALID");
    await bad({ slug: "ok-slug-1", allowedWidgetOrigins: ["http://insecure.test"] }, "PORTAL_ORIGIN_INVALID");
    await put(f);
    const clash = await put(g, { slug: slug() });
    assert.equal(clash.status, 409); assert.equal(clash.body.code, "PORTAL_SLUG_TAKEN");
    assert.equal((await put(f, {}, "cashier")).status, 403);
    assert.equal((await t.http.put("/api/v1/passport-portal").send(body())).status, 401);
  });

  it("tenant isolation: another organisation sees no page of this one and cannot publish it", async () => {
    on();
    await put(f);
    const mine = await t.http.get("/api/v1/passport-portal").set(auth(g.users.owner.token));
    assert.equal(mine.status, 200); assert.ok(!mine.body || mine.body.slug !== slug());
    assert.equal((await t.http.post("/api/v1/passport-portal/publish").set(auth(g.users.owner.token))).status, 404);
  });
});
