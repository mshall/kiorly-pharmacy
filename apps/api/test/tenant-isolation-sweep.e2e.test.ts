import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signKiorlyRequest } from "@kiorly/contracts";
import { tenantSweep as ts } from "@kiorly/engines/testkit";
import { buildOpenApi } from "../src/app.setup";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/**
 * E03 (Phase 0): cross-tenant isolation sweep. Two tenants; tenant A holds data in many tables; tenant B's owner (every permission)
 * then calls EVERY route in the live OpenAPI document (read, write, list, export, print, id-addressed, machine API), and the suite
 * fails if any response carries a row id or marker of A, or if any row of A changed. A detector-sensitivity check proves the sweep
 * can actually see A's data (tenant A's own owner must "leak" to itself), so a green run is not vacuous.
 * The sweep itself (route expansion, leak detector, sweeps, coverage guard) is @kiorly/engines/testkit tenantSweep; this file supplies only the fixtures.
 */
describe("E03 cross-tenant isolation sweep (every route class)", () => {
  let t: TestApp, a: Fixture, b: Fixture;
  const markers = ["ZZ-ISO-SUPPLIER", "ZZ-ISO-CUSTOMER", "ZZ-ISO-PATIENT", "ZZ-ISO-DRUG"];
  const idsByTable = new Map<string, string[]>();
  let inventory: ts.IdInventory;
  let routes: ts.SweepRoute[] = [];
  let cfg: ts.SweepConfig;
  let orderExt = "";

  const hashTables = async (orgId: string) => {
    const out: Record<string, string> = {};
    for (const table of idsByTable.keys()) {
      const rows = await t.prisma.$queryRawUnsafe<Array<{ n: bigint; h: string | null }>>(`select count(*)::bigint n, md5(coalesce(string_agg(x::text, ',' order by x::text), '')) h from "${table}" x where "orgId" = $1`, orgId);
      out[table] = `${rows[0]!.n}:${rows[0]!.h}`;
    }
    return out;
  };

  before(async () => {
    t = await bootApp(); a = await seedTenant(t); b = await seedTenant(t);
    await openShift(t, a);
    await t.http.put(`/api/v1/kiorex-orders/settings/${a.branchId}`).set(auth(a.users.owner.token)).send({ optedIn: true, deliveryRadiusKm: "7.5", prepMinutes: 25, slaMinutes: 10 });
    const rxDrug = await seedDrug(t, a, { brandName: "ZZ-ISO-DRUG-RX", rxOnly: true, price: "10.00" });
    const otc = await seedDrug(t, a, { brandName: "ZZ-ISO-DRUG-OTC", price: "10.00" });
    const lot = await receive(t, a, { drugId: rxDrug.id });
    await receive(t, a, { drugId: otc.id });
    const sup = (await t.http.post("/api/v1/suppliers").set(auth(a.users.owner.token)).send({ name: "ZZ-ISO-SUPPLIER", phone: "010" })).body;
    const rx = (await t.http.post("/api/v1/prescriptions/paper").set(auth(a.users.pharmacist.token)).send({ patient: { displayName: "ZZ-ISO-PATIENT" }, prescriberName: "Dr ZZ", prescriberLicenceNo: "L", lines: [{ drugId: rxDrug.id, quantity: 1, directions: "x" }] })).body;
    await t.http.post(`/api/v1/prescriptions/${rx.id}/validate`).set(auth(a.users.pharmacist.token));
    await t.http.post("/api/v1/dispensings").set(auth(a.users.pharmacist.token)).send({ prescriptionId: rx.id, items: [{ drugId: rxDrug.id, quantity: 1 }] });
    await t.http.post("/api/v1/pos/sales").set(auth(a.users.cashier.token)).send({ idempotencyKey: key(), lines: [{ drugId: otc.id, quantity: 1 }], payments: [{ method: "CASH", amount: "10" }] });
    await t.http.post("/api/v1/pos/customers").set(auth(a.users.cashier.token)).send({ displayName: "ZZ-ISO-CUSTOMER", creditLimit: "50" });
    await t.http.post("/api/v1/purchase-orders").set(auth(a.users.owner.token)).send({ branchId: a.branchId, supplierId: sup.id, lines: [{ drugId: rxDrug.id, qtyOrdered: 1, unitCost: "1.00" }] });
    void lot;
    orderExt = `ord-${randomUUID()}`;
    const raw = JSON.stringify({ orderId: orderExt, branchId: a.branchId, lines: [{ sku: otc.id, quantity: 1, unitPrice: "10.00" }] });
    const s = signKiorlyRequest({ clientKey: a.client.key, clientSecret: a.client.secret, method: "POST", path: "/marketplace/v1/orders", body: raw });
    const o = await t.http.post("/marketplace/v1/orders").set({ ...s.headers, "content-type": "application/json" }).send(raw);
    assert.ok(o.status < 300, `tenant A kiorex order seeded ${o.status} ${JSON.stringify(o.body)}`);

    // every id of tenant A in every table that carries orgId
    const tables = await t.prisma.$queryRawUnsafe<Array<{ table_name: string }>>(`select c.table_name from information_schema.columns c join information_schema.columns i on i.table_name = c.table_name and i.table_schema = c.table_schema and i.column_name = 'id' where c.column_name = 'orgId' and c.table_schema = 'public'`);
    for (const { table_name } of tables) {
      const rows = await t.prisma.$queryRawUnsafe<Array<{ id: string }>>(`select id::text from "${table_name}" where "orgId" = $1 limit 200`, a.orgId);
      idsByTable.set(table_name, rows.map((r) => r.id));
    }
    inventory = ts.buildInventory(idsByTable, [a.orgId, a.branchId, a.branch2Id, ...Object.values(a.users).map((u) => u.id)], [a.branchId, a.branch2Id]);
    routes = ts.routesFromOpenApi(buildOpenApi(t.app) as never);
    cfg = { routes, inventory, skip: SKIP, leaks: ts.makeLeakDetector(markers, inventory) };
  });
  after(async () => { await t.close(); });

  const SKIP = /^\/api\/v1\/(auth|health)\b|\/docs|^\/api\/v1\/dev\//;
  /** A caller bound to one actor's bearer token. */
  const as = (token: string): ts.Caller => async (method, url, opts) => {
    const req = t.http[method](url).set({ ...auth(token), ...(opts?.headers ?? {}) });
    const res = method === "get" || method === "delete" ? await req : await req.send((opts?.body as object) ?? {});
    return { status: res.status, body: res.body };
  };
  const anonymous: ts.Caller = async (method, url) => { const res = method === "get" ? await t.http.get(url) : await t.http[method](url).send({}); return { status: res.status, body: res.body }; };

  it("coverage: the sweep reaches every route class (read, write, list, export, print, id-addressed, machine API)", () => {
    console.log("E03 sweep classes", JSON.stringify(ts.assertCoverage(cfg, { routes: 300, exportOrPrint: 5, byId: 50, list: 50, tables: 20, ids: 40 })));
  });

  it("detector sensitivity: tenant A's own owner sees A's ids and markers on the same GET routes (a green sweep is not vacuous)", async () => {
    const seen = await ts.detectorSeesOwnData(cfg, as(a.users.owner.token));
    assert.ok(seen >= 8, `the detector found A's own data on only ${seen} routes`);
  });

  it("tenant B (owner, all permissions) calling EVERY route never receives tenant A's rows, and no row of A changes", async () => {
    await ts.assertUnchanged(() => hashTables(a.orgId), async () => {
      const r = await ts.crossTenantSweep(cfg, as(b.users.owner.token));
      console.log(`E03 sweep issued ${r.calls} cross-tenant requests`);
      assert.deepEqual(r.failures, [], r.failures.join("\n"));
    });
  });

  it("tenant B's lower-privilege roles (cashier, pharmacist) are equally blind to A, including A's branch ids on branch-scoped routes", async () => {
    const failures = await ts.lowPrivilegeSweep(cfg, [b.users.cashier, b.users.pharmacist, b.users.manager].map((u) => ({ name: u.email, call: as(u.token) })));
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("query/header widening: orgId, branchId, x-org-id never switch tenant on list, export and print routes", async () => {
    const failures = await ts.wideningSweep(cfg, as(b.users.owner.token), `orgId=${a.orgId}&tenantId=${a.orgId}&branchId=${a.branchId}`, { "x-org-id": a.orgId, "x-tenant-id": a.orgId });
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("machine API (Kiorly HMAC): B's credentials never see or touch A's orders, stock or pharmacies; a client key addresses exactly one tenant", async () => {
    const machine = (f: Fixture, method: "GET" | "POST", path: string, body?: object) => {
      const raw = body ? JSON.stringify(body) : "";
      const s = signKiorlyRequest({ clientKey: f.client.key, clientSecret: f.client.secret, method, path, body: raw });
      const rq = (method === "GET" ? t.http.get(path) : t.http.post(path)).set({ ...s.headers, "content-type": "application/json" });
      return body ? rq.send(raw) : rq;
    };
    for (const p of ["/marketplace/v1/pharmacies", "/marketplace/v1/catalogue", "/marketplace/v1/availability"]) {
      const res = await machine(b, "GET", p);
      assert.ok(res.status < 500, `${p} -> ${res.status}`);
      assert.deepEqual(cfg.leaks(res.body, ""), [], `${p} leaked tenant A`);
    }
    const cancel = await machine(b, "POST", `/marketplace/v1/orders/${orderExt}/cancel`, {});
    assert.ok(cancel.status >= 400 && cancel.status < 500, `B cancelling A's Kiorly order -> ${cancel.status}`);
    const order = await t.prisma.kiorexOrder.findFirstOrThrow({ where: { orgId: a.orgId, externalOrderId: orderExt } });
    assert.ok(!/CANCEL/i.test(String(order.status)), "A's order was not cancelled by B");
    const hand = await machine(b, "POST", "/marketplace/v1/erx/handoff-state", { prescriptionIds: [randomUUID()] });
    assert.deepEqual(cfg.leaks(hand.body, ""), []);
    // B's staff routes for the same order
    const asB = await t.http.get(`/api/v1/kiorex-orders/${order.id}`).set(auth(b.users.owner.token));
    assert.ok(asB.status >= 400, `B reading A's Kiorly order via the staff route -> ${asB.status}`);
    // a request signed with A's key is A's, never B's: availability lists A's branch only
    const mine = await machine(a, "GET", "/marketplace/v1/availability");
    assert.equal(mine.status, 200);
    assert.ok(!JSON.stringify(mine.body).includes(b.branchId));
  });

  it("unauthenticated requests are refused on every staff route (public routes are an explicit allow-list)", async () => {
    const PUBLIC = /^\/api\/v1\/(auth|health|public|webhooks|dev|onboarding|feature-flags\/kiorex\/changed|integration\/v1\/kiorly-pay\/events|integration\/v1\/refill-requests|verify)\b|^\/marketplace\/v1\b|^\/vertical\/v1\b|\/docs/;
    const open = await ts.unauthenticatedSweep(cfg, anonymous, PUBLIC);
    assert.deepEqual(open, [], `routes reachable without a token:\n${open.join("\n")}`);
  });
});
