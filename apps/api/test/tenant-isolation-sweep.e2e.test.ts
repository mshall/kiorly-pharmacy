import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signKiorlyRequest } from "@kiorex/contracts";
import { buildOpenApi } from "../src/app.setup";
import { auth, bootApp, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/**
 * E03 (Phase 0): cross-tenant isolation sweep. Two tenants; tenant A holds data in many tables; tenant B's owner (every permission)
 * then calls EVERY route in the live OpenAPI document (read, write, list, export, print, id-addressed, machine API), and the suite
 * fails if any response carries a row id or marker of A, or if any row of A changed. A detector-sensitivity check proves the sweep
 * can actually see A's data (tenant A's own owner must "leak" to itself), so a green run is not vacuous.
 */
type Route = { method: "get" | "post" | "put" | "patch" | "delete"; path: string; params: string[] };

describe("E03 cross-tenant isolation sweep (every route class)", () => {
  let t: TestApp, a: Fixture, b: Fixture;
  const markers = ["ZZ-ISO-SUPPLIER", "ZZ-ISO-CUSTOMER", "ZZ-ISO-PATIENT", "ZZ-ISO-DRUG"];
  const idsByTable = new Map<string, string[]>();
  let allA: string[] = [];
  let routes: Route[] = [];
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
    allA = [...new Set([...idsByTable.values()].flat()), a.orgId, a.branchId, a.branch2Id, ...Object.values(a.users).map((u) => u.id)].filter((x) => x.length >= 8);

    const doc = buildOpenApi(t.app) as unknown as { paths: Record<string, Record<string, { parameters?: Array<{ name: string; in: string }> }>> };
    routes = [];
    for (const [path, methods] of Object.entries(doc.paths)) for (const [method, op] of Object.entries(methods)) {
      if (!["get", "post", "put", "patch", "delete"].includes(method)) continue;
      routes.push({ method: method as Route["method"], path, params: (op.parameters ?? []).filter((p) => p.in === "path").map((p) => p.name) });
    }
  });
  after(async () => { await t.close(); });

  /** candidate ids of A for one path param, picked by the resource segment that precedes it ("/suppliers/{id}" -> Supplier tables) */
  const candidates = (path: string, param: string): string[] => {
    if (/branch/i.test(param)) return [a.branchId, a.branch2Id];
    const before = path.slice(0, path.indexOf(`{${param}}`)).split("/").filter(Boolean).pop() ?? "";
    const stem = before.replace(/[^a-z]/gi, "").toLowerCase().replace(/(ies)$/, "y").replace(/s$/, "");
    const hit = stem.length >= 3 ? [...idsByTable.entries()].filter(([name]) => name.toLowerCase().includes(stem)).flatMap(([, v]) => v) : [];
    const pool = hit.length ? hit : allA;
    return [...new Set(pool)].slice(0, 12);
  };
  const expand = (r: Route): string[] => {
    if (!r.params.length) return [r.path];
    const lists = r.params.map((p) => candidates(r.path, p));
    const n = Math.max(...lists.map((l) => l.length));
    return Array.from({ length: n }, (_, i) => r.params.reduce((p, name, k) => p.replace(`{${name}}`, lists[k]![i % lists[k]!.length] ?? "x"), r.path));
  };
  const SKIP = /^\/api\/v1\/(auth|health)\b|\/docs|^\/api\/v1\/dev\//;
  const call = (token: string, method: Route["method"], url: string) => {
    const req = t.http[method](url).set(auth(token));
    return method === "get" || method === "delete" ? req : req.send({});
  };
  const leaks = (body: unknown, url: string): string[] => {
    const text = JSON.stringify(body ?? "");
    const hits = markers.filter((m) => text.includes(m));
    for (const id of allA) if (text.includes(id) && !url.includes(id)) hits.push(id);
    return hits;
  };

  it("coverage: the sweep reaches every route class (read, write, list, export, print, id-addressed, machine API)", () => {
    const swept = routes.filter((r) => !SKIP.test(r.path));
    const classes = {
      read: swept.filter((r) => r.method === "get").length, write: swept.filter((r) => r.method !== "get").length,
      list: swept.filter((r) => r.method === "get" && !r.params.length).length, byId: swept.filter((r) => r.params.length).length,
      exportOrPrint: swept.filter((r) => /export|print|receipt|csv|pdf|z-report|statement|label/i.test(r.path)).length,
    };
    console.log("E03 sweep classes", JSON.stringify(classes), `routes=${swept.length}`);
    assert.ok(swept.length > 300 && classes.exportOrPrint >= 5 && classes.byId > 50 && classes.list > 50);
    assert.ok(idsByTable.size > 20 && allA.length > 40, `tenant A seeded across ${idsByTable.size} tables, ${allA.length} ids`);
  });

  it("detector sensitivity: tenant A's own owner sees A's ids and markers on the same GET routes (a green sweep is not vacuous)", async () => {
    let seen = 0;
    for (const r of routes.filter((x) => x.method === "get" && !x.params.length && !SKIP.test(x.path))) {
      const res = await call(a.users.owner.token, "get", r.path);
      if (res.status < 300 && leaks(res.body, "").length) seen++;
    }
    assert.ok(seen >= 8, `the detector found A's own data on only ${seen} routes`);
  });

  it("tenant B (owner, all permissions) calling EVERY route never receives tenant A's rows, and no row of A changes", async () => {
    const before = await hashTables(a.orgId);
    const failures: string[] = [];
    let calls = 0;
    for (const r of routes.filter((x) => !SKIP.test(x.path))) {
      for (const url of expand(r)) {
        calls++;
        const res = await call(b.users.owner.token, r.method, url);
        if (res.status === 500) failures.push(`${r.method.toUpperCase()} ${url} -> ${res.status} (server error while probing)`);
        const h = leaks(res.status < 300 ? res.body : (res.body as { message?: unknown })?.message ?? "", url);
        if (h.length) failures.push(`${r.method.toUpperCase()} ${url} -> ${res.status} leaked ${h.slice(0, 3).join(",")}`);
      }
    }
    console.log(`E03 sweep issued ${calls} cross-tenant requests`);
    assert.deepEqual(failures, [], failures.join("\n"));
    assert.deepEqual(await hashTables(a.orgId), before, "no row of tenant A changed");
  });

  it("tenant B's lower-privilege roles (cashier, pharmacist) are equally blind to A, including A's branch ids on branch-scoped routes", async () => {
    for (const who of [b.users.cashier, b.users.pharmacist, b.users.manager]) {
      for (const r of routes.filter((x) => x.method === "get" && !SKIP.test(x.path))) {
        for (const url of expand(r).slice(0, 4)) {
          const res = await call(who.token, "get", url);
          assert.notEqual(res.status, 500, `${url} (${who.email}) -> 500`);
          const h = leaks(res.status < 300 ? res.body : "", url);
          assert.deepEqual(h, [], `${url} (${who.email}) -> ${res.status} leaked ${h.join(",")}`);
        }
      }
    }
  });

  it("query/header widening: orgId, branchId, x-org-id never switch tenant on list, export and print routes", async () => {
    const hdr = { ...auth(b.users.owner.token), "x-org-id": a.orgId, "x-tenant-id": a.orgId };
    for (const r of routes.filter((x) => x.method === "get" && !x.params.length && !SKIP.test(x.path))) {
      const res = await t.http.get(`${r.path}?orgId=${a.orgId}&tenantId=${a.orgId}&branchId=${a.branchId}`).set(hdr);
      assert.deepEqual(leaks(res.status < 300 ? res.body : "", ""), [], `${r.path} -> ${res.status}`);
    }
  });

  it("machine API (Kiorex HMAC): B's credentials never see or touch A's orders, stock or pharmacies; a client key addresses exactly one tenant", async () => {
    const machine = (f: Fixture, method: "GET" | "POST", path: string, body?: object) => {
      const raw = body ? JSON.stringify(body) : "";
      const s = signKiorlyRequest({ clientKey: f.client.key, clientSecret: f.client.secret, method, path, body: raw });
      const rq = (method === "GET" ? t.http.get(path) : t.http.post(path)).set({ ...s.headers, "content-type": "application/json" });
      return body ? rq.send(raw) : rq;
    };
    for (const p of ["/marketplace/v1/pharmacies", "/marketplace/v1/catalogue", "/marketplace/v1/availability"]) {
      const res = await machine(b, "GET", p);
      assert.ok(res.status < 500, `${p} -> ${res.status}`);
      assert.deepEqual(leaks(res.body, ""), [], `${p} leaked tenant A`);
    }
    const cancel = await machine(b, "POST", `/marketplace/v1/orders/${orderExt}/cancel`, {});
    assert.ok(cancel.status >= 400 && cancel.status < 500, `B cancelling A's Kiorex order -> ${cancel.status}`);
    const order = await t.prisma.kiorexOrder.findFirstOrThrow({ where: { orgId: a.orgId, externalOrderId: orderExt } });
    assert.ok(!/CANCEL/i.test(String(order.status)), "A's order was not cancelled by B");
    const hand = await machine(b, "POST", "/marketplace/v1/erx/handoff-state", { prescriptionIds: [randomUUID()] });
    assert.deepEqual(leaks(hand.body, ""), []);
    // B's staff routes for the same order
    const asB = await t.http.get(`/api/v1/kiorex-orders/${order.id}`).set(auth(b.users.owner.token));
    assert.ok(asB.status >= 400, `B reading A's Kiorex order via the staff route -> ${asB.status}`);
    // a request signed with A's key is A's, never B's: availability lists A's branch only
    const mine = await machine(a, "GET", "/marketplace/v1/availability");
    assert.equal(mine.status, 200);
    assert.ok(!JSON.stringify(mine.body).includes(b.branchId));
  });

  it("unauthenticated requests are refused on every staff route (public routes are an explicit allow-list)", async () => {
    const PUBLIC = /^\/api\/v1\/(auth|health|public|webhooks|dev|onboarding|feature-flags\/kiorex\/changed)\b|^\/marketplace\/v1\b|\/docs/;
    const open: string[] = [];
    for (const r of routes.filter((x) => !PUBLIC.test(x.path))) {
      const url = expand(r)[0]!;
      const res = await t.http[r.method](url);
      if (res.status !== 401) open.push(`${r.method.toUpperCase()} ${r.path} -> ${res.status}`);
    }
    assert.deepEqual(open, [], `routes reachable without a token:\n${open.join("\n")}`);
  });
});
