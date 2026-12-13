// V4.2 Financial Intelligence, forecast evaluation and Business Action Center on a real database:
// every figure equals the sum of its source rows, access is permission-, branch- and organisation-bound, money statement figures and the action state machine are the shared @kiorly/engines ones.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { auth, bootApp, isoDate, key, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { flagsOff } from "./wc-helpers";

interface Metric { id: string; value: string | null; kind: string; currency: string | null; unit: string; formula: { en: string; ar: string }; basis: { en: string }; source: string[]; freshness: string | null; period: unknown; scope: string }

describe("V4.2 intelligence and action center", () => {
  let t: TestApp, f: Fixture, g: Fixture, drugId: string, lotId: string;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); g = await seedTenant(t);
    const drug = await seedDrug(t, f, { price: "10.00" });
    drugId = drug.id;
    const sup = (await t.http.post("/api/v1/suppliers").set(auth(f.users.owner.token)).send({ name: "Intel Supplier", phone: "01000000009" })).body;
    lotId = (await receive(t, f, { drugId, quantity: 50, unitCost: "6.00", supplierId: sup.id })).id;
    await openShift(t, f);
    const s = await t.http.post("/api/v1/pos/sales").set(auth(f.users.cashier.token)).send({ idempotencyKey: key(), lines: [{ drugId, quantity: 5 }], payments: [{ method: "CASH", amount: "50.00" }] });
    assert.equal(s.status, 201, JSON.stringify(s.body));
  });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });
  const owner = () => auth(f.users.owner.token);
  const metrics = async (who = owner()) => { const r = await t.http.get("/api/v1/intelligence/metrics").set(who); assert.equal(r.status, 200, JSON.stringify(r.body)); return new Map((r.body.metrics as Metric[]).map((m) => [m.id, m])); };
  interface Item { id: string; ruleId: string; status: string; version: number; estimatedImpactMinor: number | null; realisedMinor: number | null; title: { ar: string } }
  const actions = async (who = owner()) => (await t.http.get(`/api/v1/fi/actions?branchId=${f.branchId}`).set(who)).body.items as Item[];
  const refresh = async () => { const r = await t.http.post(`/api/v1/fi/actions/refresh?branchId=${f.branchId}`).set(owner()); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body as { created: number; notChecked: string[] }; };
  const center = async (who = owner(), query = "") => { const r = await t.http.get(`/api/v1/fi/command-center${query}`).set(who); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const run = (id: string, command: object, expectedVersion: number, who = owner()) => t.http.post(`/api/v1/fi/actions/${id}/commands`).set(who).send({ command, expectedVersion });

  it("every metric states formula, basis, currency, period, source, freshness and actual or estimate", async () => {
    const m = await metrics();
    for (const x of m.values()) {
      assert.ok(x.formula.en && x.formula.ar && x.basis.en && x.source.length, x.id);
      assert.ok(["ACTUAL", "ESTIMATE"].includes(x.kind), x.id);
      assert.equal(x.currency, x.unit === "MONEY" ? "EGP" : null, x.id);
    }
    assert.equal(m.get("trade_working_capital")!.value, "-30.00");
    assert.equal(m.get("stockout_rate")!.value, null, "no reorder level is no data, not zero");
    assert.equal(m.get("expiry_risk_cost")!.kind, "ESTIMATE");
    assert.ok(m.get("average_basket")!.freshness);
  });

  it("drill-down rows add up to the figure", async () => {
    const m = await metrics();
    for (const id of ["cash_variance", "expired_stock_cost", "expiry_risk_cost", "dead_stock_cost", "trade_working_capital"]) {
      const r = await t.http.get(`/api/v1/intelligence/metrics/${id}`).set(owner());
      assert.equal(r.status, 200);
      const sum = (r.body.rows as Array<{ amount: string }>).reduce((a, x) => a + Number(x.amount), 0);
      assert.equal(sum.toFixed(2), m.get(id)!.value, id);
      assert.equal(r.body.value, m.get(id)!.value, id);
    }
    assert.equal((await t.http.get("/api/v1/intelligence/metrics/nothing").set(owner())).status, 404);
  });

  it("figures are bound by permission, branch and organisation, and the flag", async () => {
    assert.equal((await t.http.get("/api/v1/intelligence/metrics").set(auth(f.users.cashier.token))).status, 403);
    assert.equal((await t.http.get("/api/v1/intelligence/metrics")).status, 401);
    assert.equal((await t.http.get(`/api/v1/intelligence/metrics?branchId=${f.branch2Id}`).set(auth(f.users.manager.token))).status, 403, "branch-bound staff cannot read another branch");
    assert.equal((await t.http.get(`/api/v1/intelligence/metrics?branchId=${f.branchId}`).set(auth(g.users.owner.token))).status, 403, "another organisation's branch");
    const other = await metrics(auth(g.users.owner.token));
    assert.equal(other.get("trade_working_capital")!.value, "0.00");
    assert.equal(other.get("gross_margin_pct")!.value, null);
    assert.equal((await t.http.get("/api/v1/intelligence/metrics?from=2026-02-01&to=2026-01-01").set(owner())).status, 422);
    assert.equal((await t.http.get("/api/v1/intelligence/metrics?from=nonsense").set(owner())).status, 400);
    flagsOff(t, "pharmacy.analytics");
    try { assert.equal((await t.http.get("/api/v1/intelligence/metrics").set(owner())).body.code, "FEATURE_DISABLED"); } finally { t.flags.setSnapshot(null); }
  });

  it("profitability by sku, basket and branch, supplier prices and forecast evaluation answer from the same records", async () => {
    for (const by of ["sku", "basket", "branch"]) {
      const r = await t.http.get(`/api/v1/intelligence/profitability?by=${by}`).set(owner());
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.rows.length, 1, by);
      assert.equal(r.body.rows[0].cost, "30.00", by);
    }
    const p = await t.http.get("/api/v1/intelligence/supplier-prices").set(owner());
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.equal(p.body.items[0].suppliers[0].lastCost, "6.00");
    const fc = await t.http.get(`/api/v1/intelligence/forecast-evaluation?branchId=${f.branchId}`).set(owner());
    assert.equal(fc.status, 200, JSON.stringify(fc.body));
    // today is not a completed day: the drug has no history yet
    assert.ok(fc.body.items.every((i: { status: string }) => i.status === "INSUFFICIENT_HISTORY"));
    assert.equal((await t.http.get(`/api/v1/intelligence/forecast-evaluation?branchId=${f.branchId}&days=1`).set(owner())).status, 400);
  });

  it("the shared command center reconciles to the records and says what it cannot know", async () => {
    const c = await center();
    const v = new Map((c.sections.howIsBusiness as Array<{ id: string; status: string; valueMinor: number | null; nature: string; sources: unknown[] }>).map((m) => [m.id, m]));
    const net = v.get("FI.REV.NET")!;
    assert.equal(v.get("FI.COST.DIRECT")!.valueMinor, 3000);
    assert.equal(v.get("FI.MARGIN.GROSS")!.valueMinor, net.valueMinor! - 3000);
    assert.equal(v.get("FI.CASH.COLLECTED")!.valueMinor, 5000);
    assert.equal(v.get("FI.INV.VALUE")!.valueMinor, 27000);
    assert.equal(v.get("FI.AP.OUTSTANDING")!.valueMinor, 30000);
    assert.ok(net.sources.length);
    assert.equal(v.get("FI.CASH.BALANCE")!.status, "UNSUPPORTED", "no bank balance is held: unsupported, not zero");
    assert.equal(v.get("FI.PROFIT.NET")!.status, "INSUFFICIENT_DATA", "expenses may be incomplete");
    assert.ok(c.notChecked.includes("UNBILLED_SERVICE"));
    assert.equal(c.dir, "ltr");
    assert.equal((await center(owner(), "?locale=ar")).dir, "rtl");
    const past = new Map(((await center(owner(), "?from=2020-01-01&to=2020-01-31")).sections.howIsBusiness as Array<{ id: string; status: string }>).map((m) => [m.id, m]));
    assert.equal(past.get("FI.INV.VALUE")!.status, "UNSUPPORTED", "today's balance is never back-dated");
    const other = new Map(((await center(auth(g.users.owner.token))).sections.howIsBusiness as Array<{ id: string; sources: unknown[] }>).map((m) => [m.id, m]));
    assert.equal(other.get("FI.REV.NET")!.sources.length, 0);
    assert.equal((await t.http.get("/api/v1/fi/command-center").set(auth(f.users.cashier.token))).status, 403);
    assert.equal((await t.http.get(`/api/v1/fi/command-center?branchId=${f.branch2Id}`).set(auth(f.users.manager.token))).status, 403);
    assert.equal((await t.http.get(`/api/v1/fi/command-center?branchId=${f.branchId}`).set(auth(g.users.owner.token))).status, 403);
    flagsOff(t, "pharmacy.analytics");
    try { assert.equal((await t.http.get("/api/v1/fi/command-center").set(owner())).body.code, "FEATURE_DISABLED"); } finally { t.flags.setSnapshot(null); }
  });

  it("records each finding once and runs it through the shared state machine with separate people", async () => {
    await t.prisma.stockLot.update({ where: { id: lotId }, data: { expiryDate: new Date(`${isoDate(-1)}T00:00:00.000Z`) } });
    await Promise.all([refresh(), refresh()]);
    const expired = (await actions()).filter((a) => a.ruleId === "EXPIRED_ON_SHELF");
    assert.equal(expired.length, 1, "parallel refreshes make one item");
    const item = expired[0]!;
    assert.equal(item.estimatedImpactMinor, 27000);
    assert.ok(item.title.ar);
    assert.equal((await refresh()).created, 0);

    const manager = auth(f.users.manager.token);
    assert.equal((await run(item.id, { type: "investigate" }, item.version, auth(f.users.cashier.token))).status, 403);
    assert.equal((await run(item.id, { type: "investigate" }, item.version, auth(g.users.owner.token))).status, 404, "another organisation");
    assert.equal((await run(item.id, { type: "approve" }, item.version)).status, 409, "illegal transition");
    const first = await Promise.all([1, 2, 3].map(() => run(item.id, { type: "investigate" }, item.version)));
    assert.equal(first.filter((r) => r.status === 201).length, 1, first.map((r) => r.status).join(","));
    let v = item.version + 1;
    const step = async (command: object, who = owner(), expect = 201) => { const r = await run(item.id, command, v, who); assert.equal(r.status, expect, JSON.stringify(r.body)); if (expect === 201) v = r.body.version; return r.body; };
    await step({ type: "analyze", facts: ["lot checked on the shelf"], causes: ["expiry review missed"] });
    await step({ type: "recommend", recommendation: "quarantine and write off" });
    await step({ type: "approve" }, owner(), 403); // the recommender cannot approve
    await step({ type: "approve" }, auth(f.users.pharmacist.token), 403);
    await step({ type: "approve" }, manager);
    await step({ type: "assign", assigneeId: f.users.cashier.id }, manager, 422); // may not carry the work out
    await step({ type: "assign", assigneeId: f.users.pharmacist.id }, manager);
    const pharmacist = auth(f.users.pharmacist.token);
    await step({ type: "start" }, owner(), 403); // only the assignee
    await step({ type: "start" }, pharmacist);
    await step({ type: "complete", evidence: [] }, pharmacist, 422);
    for (const ref of [{ sourceType: "StockLot", sourceId: "typed-by-hand" }, { sourceType: "Anything", sourceId: lotId }]) await step({ type: "complete", evidence: [ref] }, pharmacist, 422); // not a record of this pharmacy
    await step({ type: "complete", evidence: [{ sourceType: "StockLot", sourceId: lotId }] }, pharmacist);
    await step({ type: "measure", measurement: { method: "write-off recorded", direction: "DECREASE", baselineMinor: 27000, observedMinor: 0, currency: "EGP", sources: [{ sourceType: "StockLot", sourceId: lotId }] } }, pharmacist);
    const done = await step({ type: "verify" }, manager);
    assert.equal(done.status, "VERIFIED");
    assert.equal(done.realisedMinor, 27000);
    assert.equal((await t.http.get(`/api/v1/fi/actions/${item.id}/events`).set(owner())).body.length, v);
    assert.equal((await t.http.get(`/api/v1/fi/actions/${item.id}/events`).set(auth(g.users.owner.token))).status, 404);
    assert.equal((await center()).sections.valueDelivered.verifiedRealisedMinor, 27000);
  });

  it("a dismissed finding is not raised again; the database refuses history changes and a second item for one finding", async () => {
    await t.prisma.reorderPolicy.create({ data: { orgId: f.orgId, branchId: f.branchId, drugId, minQty: 100, maxQty: 140 } });
    await refresh();
    const reorder = (await actions()).find((a) => a.ruleId === "REORDER")!;
    assert.equal((await run(reorder.id, { type: "dismiss", reason: "" }, reorder.version)).status, 422);
    const d = await run(reorder.id, { type: "dismiss", reason: "bought elsewhere already" }, reorder.version);
    assert.equal(d.status, 201, JSON.stringify(d.body));
    await refresh();
    assert.deepEqual((await actions()).filter((a) => a.ruleId === "REORDER").map((a) => a.status), ["DISMISSED"]);
    const q = t.prisma;
    await assert.rejects(q.$executeRaw`DELETE FROM fi_action_event WHERE org_id = ${f.orgId}`, /append-only/);
    await assert.rejects(q.$executeRaw`INSERT INTO fi_action (org_id, id, dedupe_key, status, version, body) SELECT org_id, ${randomUUID()}, dedupe_key, 'DETECTED', 1, '{}'::jsonb FROM fi_action WHERE org_id = ${f.orgId} AND id = ${reorder.id}`, /fi_action_one_per_finding|unique/i);
    await assert.rejects(q.$executeRaw`UPDATE fi_action SET realised_minor = 5 WHERE org_id = ${f.orgId} AND id = ${reorder.id}`, /fi_action_realised_only_verified/);
  });

  it("works out an action's result from the records, and says when it cannot", async () => {
    const items = await actions();
    assert.ok(items.length > 0);
    let computed = 0;
    for (const a of items) {
      const r = await t.http.get(`/api/v1/fi/actions/${a.id}/computed-outcome`).set(owner());
      assert.equal(r.status, 200, JSON.stringify(r.body));
      if (r.body.measurement) { computed++; assert.equal(r.body.measurement.baselineMinor, a.estimatedImpactMinor); assert.ok(r.body.measurement.observedMinor <= a.estimatedImpactMinor!); }
      else assert.ok(r.body.reason);
    }
    assert.ok(computed > 0, "at least one finding is measurable from lots or claims");
    assert.equal((await t.http.get(`/api/v1/fi/actions/${items[0]!.id}/computed-outcome`).set(auth(g.users.owner.token))).status, 404);
  });
});
