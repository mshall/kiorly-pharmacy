// V6 Wave 3: profit-center HTTP wires (SKU, quote comparison, redistribution, lost-sales).
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import type { FlagSnapshot } from "../src/feature-flags/flag-snapshot";

const redistSnap = (on: boolean): FlagSnapshot => ({ product: "kiorly-pharmacy", version: Date.now(), generatedAt: new Date().toISOString(), flags: [
  { key: "pharmacy.module", class: "Module", scopes: ["global", "market", "org"], dependsOn: [], launchLocked: false, gateSatisfied: false, values: { global: "ON" } },
  { key: "pharmacy.redistribution_proposals", class: "Launch-locked", scopes: ["global", "market", "org"], dependsOn: ["pharmacy.module"], launchLocked: true, gateSatisfied: on, values: { global: on ? "ON" : "OFF" } },
] }) as never;

describe("profit-center (V6 Wave 3)", () => {
  let t: TestApp; let f: Fixture; let drugId: string;
  before(async () => { t = await bootApp(); f = await seedTenant(t); drugId = (await seedDrug(t, f)).id; });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });

  it("compare-quotes ranks effective unit cost (stateless)", async () => {
    const r = await t.http.post("/api/v1/profit-center/compare-quotes").set(auth(f.users.owner.token)).send({
      qty: 100,
      costOfCapitalPctYear: 10,
      quotes: [
        { supplierId: "a", unitPrice: 1000, available: true },
        { supplierId: "b", unitPrice: 1100, discountPct: 15, available: true },
        { supplierId: "c", unitPrice: 500, blocked: true },
      ],
    });
    assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
    assert.equal(r.body.assessments[0].supplierId, "b");
    assert.equal(r.body.assessments.find((x: { supplierId: string }) => x.supplierId === "c")!.status, "BLOCKED");
  });

  it("sku-profitability answers from sales rows", async () => {
    const r = await t.http.get(`/api/v1/profit-center/sku-profitability?branchId=${f.branchId}`).set(auth(f.users.owner.token));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(Array.isArray(r.body.rows));
  });

  it("redistribution proposals are FEATURE_DISABLED until the flag is on", async () => {
    t.flags.setSnapshot(redistSnap(false));
    const off = await t.http.get(`/api/v1/profit-center/redistribution-proposals?drugId=${drugId}`).set(auth(f.users.owner.token));
    assert.deepEqual([off.status, off.body.key], [403, "pharmacy.redistribution_proposals"]);
    t.flags.setSnapshot(redistSnap(true));
    const on = await t.http.get(`/api/v1/profit-center/redistribution-proposals?drugId=${drugId}`).set(auth(f.users.owner.token));
    assert.equal(on.status, 200);
    assert.equal(on.body.mode, "PROPOSAL_ONLY");
  });

  it("lost-sales estimate uses stockout events when recorded", async () => {
    const from = new Date("2026-01-01");
    const to = new Date("2026-01-31");
    await t.prisma.stockoutEvent.create({
      data: { orgId: f.orgId, branchId: f.branchId, drugId, startedOn: new Date("2026-01-10"), endedOn: new Date("2026-01-12") },
    });
    const r = await t.http.get(`/api/v1/profit-center/lost-sales-estimate?drugId=${drugId}&from=${from.toISOString()}&to=${to.toISOString()}&branchId=${f.branchId}`).set(auth(f.users.owner.token));
    assert.equal(r.status, 200);
    assert.equal(r.body.basis, "ESTIMATE");
    assert.ok(r.body.stockoutDays >= 3);
  });
});