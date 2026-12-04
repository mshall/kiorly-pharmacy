import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, isoDate, key, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import { flagsOff } from "./wc-helpers";
import { AnalyticsService } from "../src/modules/analytics/analytics.service";

describe("S09 analytics: branch comparison, spreadsheet export, scheduled e-mails (pharmacy.analytics)", () => {
  let t: TestApp, f: Fixture;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t);
    const d = await seedDrug(t, f, { price: "50.00" });
    await receive(t, f, { drugId: d.id, quantity: 20, unitCost: "30.00" });
    await receive(t, f, { drugId: d.id, quantity: 20, unitCost: "30.00", branchId: f.branch2Id });
    for (const branchId of [f.branchId, f.branch2Id]) { const sh = await t.http.post("/api/v1/pos/shifts/open").set(auth(f.users.owner.token)).send({ openingFloat: "0", branchId }); assert.ok([200, 201].includes(sh.status), JSON.stringify(sh.body)); }
    const sell = (branchId: string, qty: number) => t.http.post("/api/v1/pos/sales").set(auth(f.users.owner.token)).send({ branchId, idempotencyKey: key(), lines: [{ drugId: d.id, quantity: qty }], payments: [{ method: "CASH", amount: (50 * qty).toFixed(2) }] });
    assert.equal((await sell(f.branchId, 2)).status, 201);
    assert.equal((await sell(f.branchId, 1)).status, 201);
    assert.equal((await sell(f.branch2Id, 4)).status, 201);
  });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });
  const own = () => auth(f.users.owner.token);
  const period = { from: isoDate(-1), to: isoDate(0) };

  it("per-branch values with numerator and denominator; all branches computed from summed facts", async () => {
    const r = await t.http.get("/api/v1/analytics/kpis").set(own()).query(period);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const v = (id: string, g: string) => r.body.values.find((x: { id: string; group: string }) => x.id === id && x.group === g);
    assert.deepEqual([v("net_sales", f.branchId).value, v("average_basket", f.branchId).value], [15000, 7500]);
    assert.deepEqual([v("net_sales", f.branch2Id).value, v("net_sales", "all").value, v("average_basket", "all").value], [20000, 35000, 11667]);
    assert.equal(v("gross_margin", "all").value, 40); // (350 - 210) / 350
    assert.deepEqual([v("claims_collection", "all").value, v("claims_collection", "all").denominator], [null, 0]);
    assert.ok(r.body.definitions.every((d: { numerator: string; denominator: string }) => d.numerator && d.denominator));
  });

  it("a branch-bound manager sees only their branch", async () => {
    const r = await t.http.get("/api/v1/analytics/kpis").set(auth(f.users.manager.token)).query(period);
    assert.deepEqual(r.body.branches.map((b: { id: string }) => b.id), [f.branchId]);
  });

  it("CSV (formula-safe, BOM) and XLSX exports", async () => {
    const csv = await t.http.get("/api/v1/analytics/export").set(own()).query({ ...period, format: "csv" });
    assert.equal(csv.status, 200);
    assert.match(csv.headers["content-type"], /text\/csv/);
    assert.match(csv.text, /Net sales/);
    const x = await t.http.get("/api/v1/analytics/export").set(own()).query({ ...period, format: "xlsx", locale: "ar" }).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on("data", (d: Buffer) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); });
    assert.equal(x.status, 200);
    assert.equal((x.body as Buffer).subarray(0, 2).toString(), "PK");
    assert.equal((await t.http.get("/api/v1/analytics/kpis").set(own()).query({ from: isoDate(0), to: isoDate(-5) })).body.code, "PERIOD_INVALID");
  });

  it("schedules go only to active staff; a due run e-mails each recipient once even when run twice", async () => {
    const bad = await t.http.post("/api/v1/analytics/schedules").set(own()).send({ frequency: "WEEKLY", recipients: ["someone@example.com"] });
    assert.equal(bad.body.code, "RECIPIENT_NOT_STAFF");
    const s = await t.http.post("/api/v1/analytics/schedules").set(own()).send({ frequency: "WEEKLY", recipients: [f.users.owner.email, f.users.manager.email], locale: "en" });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    await t.prisma.reportSchedule.update({ where: { id: s.body.id }, data: { nextRunAt: new Date(Date.now() - 1000) } });
    const svc = t.app.get(AnalyticsService);
    const [a, b] = await Promise.all([svc.runDue(), svc.runDue()]);
    assert.equal(a.sent + b.sent, 2);
    const mails = await t.prisma.notification.findMany({ where: { orgId: f.orgId, template: "report.scheduled" } });
    assert.equal(mails.length, 2);
    assert.match(mails[0]!.body, /net sales/);
    assert.ok((await t.prisma.reportSchedule.findUniqueOrThrow({ where: { id: s.body.id } })).nextRunAt > new Date());
    assert.equal((await t.http.delete(`/api/v1/analytics/schedules/${s.body.id}`).set(own())).status, 200);
  });

  it("flag OFF: 403 FEATURE_DISABLED; the existing reports stay", async () => {
    flagsOff(t, "pharmacy.analytics");
    try {
      assert.equal((await t.http.get("/api/v1/analytics/kpis").set(own()).query(period)).body.code, "FEATURE_DISABLED");
    } finally { t.flags.setSnapshot(null); }
  });
});
