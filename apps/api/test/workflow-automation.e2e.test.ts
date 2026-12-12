import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";
import type { FlagSnapshot } from "../src/feature-flags/flag-snapshot";

const FLAG = "pharmacy.procurement_draft";
const snap = (on: boolean): FlagSnapshot => ({ product: "kiorly-pharmacy", version: Date.now(), generatedAt: new Date().toISOString(), flags: [
  { key: "pharmacy.module", class: "Module", scopes: ["global", "market", "org"], dependsOn: [], launchLocked: false, gateSatisfied: false, values: { global: "ON" } },
  { key: FLAG, class: "Module", scopes: ["global", "market", "org"], dependsOn: ["pharmacy.module"], launchLocked: true, gateSatisfied: on, values: { global: on ? "ON" : "OFF" } },
] }) as never;

describe("V5.1 workflow automation in the pharmacy (flag pharmacy.procurement_draft)", () => {
  let t: TestApp, f: Fixture, other: Fixture; let supplierId: string; let drugId: string;
  before(async () => {
    t = await bootApp(); f = await seedTenant(t); other = await seedTenant(t);
    supplierId = (await t.http.post("/api/v1/suppliers").set(auth(f.users.owner.token)).send({ name: "Nile Wholesale", phone: "+20100000001", email: "n@t.test", paymentTerms: "30 days" })).body.id;
    drugId = (await seedDrug(t, f)).id;
  });
  after(async () => { t.flags.setSnapshot(null); await t.close(); });
  const owner = () => auth(f.users.owner.token); const mgr = () => auth(f.users.manager.token);
  const body = (eventId: string) => ({ eventId, branchId: f.branchId, supplierId, drugId, qty: 40, unitCost: "12.50" });

  it("OFF: reads work and say so, every write is 403 FEATURE_DISABLED, nothing is created", async () => {
    t.flags.setSnapshot(snap(false));
    const st = await t.http.get("/api/v1/automation/status").set(owner()); assert.equal(st.status, 200);
    assert.deepEqual({ e: st.body.enabled, tax: st.body.taxBoundary, v: st.body.valueResults }, { e: false, tax: "PROHIBITED_BY_FOUNDER_POLICY", v: "NOT_MEASURED" });
    const w = await t.http.post("/api/v1/automation/executions").set(owner()).send(body("off-1"));
    assert.deepEqual({ s: w.status, c: w.body.code, k: w.body.key }, { s: 403, c: "FEATURE_DISABLED", k: FLAG });
    assert.equal(await t.prisma.workflowExecution.count(), 0);
  });

  it("ON: a restock waits for approval by a different person, then creates exactly one DRAFT purchase order, durably", async () => {
    t.flags.setSnapshot(snap(true));
    const s = await t.http.post("/api/v1/automation/executions").set(owner()).send(body("ev-1")); assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.deepEqual({ ok: s.body.ok, st: s.body.status }, { ok: true, st: "WAITING_APPROVAL" }); const id = s.body.id as string;
    assert.equal(await t.prisma.purchaseOrder.count({ where: { orgId: f.orgId, origin: "WORKFLOW" } }), 0, "nothing before approval");
    const dup = await t.http.post("/api/v1/automation/executions").set(owner()).send(body("ev-1")); assert.equal(dup.body.code, "DUPLICATE_TRIGGER");
    const self = await t.http.post(`/api/v1/automation/executions/${id}/approve`).set(owner()); assert.equal(self.body.code, "SEPARATION_OF_DUTIES");
    const other2 = await t.http.post(`/api/v1/automation/executions/${id}/approve`).set(auth(other.users.owner.token)); assert.equal(other2.status === 200 && other2.body.ok, false, "another organisation cannot approve");
    const ok = await t.http.post(`/api/v1/automation/executions/${id}/approve`).set(mgr()); assert.deepEqual({ ok: ok.body.ok, st: ok.body.status }, { ok: true, st: "COMPLETED" }, JSON.stringify(ok.body));
    const pos = await t.prisma.purchaseOrder.findMany({ where: { orgId: f.orgId, origin: "WORKFLOW" }, include: { lines: true } });
    assert.equal(pos.length, 1); assert.equal(pos[0]!.status, "DRAFT"); assert.equal(pos[0]!.lines[0]!.qtyOrdered, 40);
    const row = await t.prisma.workflowExecution.findUnique({ where: { id } }); assert.equal(row?.status, "COMPLETED"); assert.ok(row!.version > 1);
    assert.ok((await t.prisma.workflowAuditEvent.count({ where: { execId: id } })) >= 4);
    const mine = await t.http.get("/api/v1/automation/executions").set(owner()); assert.equal(mine.body.length, 1);
    const theirs = await t.http.get("/api/v1/automation/executions").set(auth(other.users.owner.token)); assert.equal(theirs.body.length, 0, "tenant isolation");
    const c = await t.http.get("/api/v1/automation/center").set(owner()); assert.equal(c.body.completed, 1); assert.equal(c.body.stp.rate, 0);
  });

  it("cancelling a waiting run leaves no purchase order; the dry run changes nothing", async () => {
    t.flags.setSnapshot(snap(true));
    const before = await t.prisma.purchaseOrder.count({ where: { orgId: f.orgId } });
    const s = await t.http.post("/api/v1/automation/executions").set(owner()).send(body("ev-2")); const c = await t.http.post(`/api/v1/automation/executions/${s.body.id}/cancel`).set(owner());
    assert.equal(c.body.ok, true);
    await t.http.post("/api/v1/automation/executions").set(owner()).send({ ...body("ev-3"), dryRun: true });
    assert.equal(await t.prisma.purchaseOrder.count({ where: { orgId: f.orgId } }), before);
  });
});
