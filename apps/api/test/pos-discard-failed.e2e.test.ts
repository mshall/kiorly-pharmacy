import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { auth, bootApp, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

/** W424 (W396 follow-up 1): a manager-approved, server-final discard of an offline sale the till could not get accepted (4xx). Synthetic data only. */
describe("POS discard of a failed offline sale (W424)", () => {
  let t: TestApp, f: Fixture;
  before(async () => { t = await bootApp(); f = await seedTenant(t); await openShift(t, f, "100.00"); });
  after(async () => { await t.close(); });
  const cashier = () => auth(f.users.cashier.token);
  const mgr = () => ({ email: f.users.manager.email, password: "Passw0rd!x" });
  const k = () => `w424-${Math.random().toString(36).slice(2, 12)}`;
  const body = (key: string, extra: Record<string, unknown> = {}) => ({ idempotencyKey: key, reason: "request refused by the server, sale re-rung on paper", ...extra });

  it("the cashier alone cannot discard: manager approval is required and nothing is recorded", async () => {
    const key = k();
    const r = await t.http.post("/api/v1/pos/sync/discard-failed").set(cashier()).send(body(key));
    assert.equal(r.status, 403); assert.equal(r.body.code, "APPROVAL_REQUIRED");
    assert.equal(await t.prisma.syncConflict.count({ where: { orgId: f.orgId, idempotencyKey: key } }), 0);
    const wrong = await t.http.post("/api/v1/pos/sync/discard-failed").set(cashier()).send(body(key, { approval: { email: f.users.cashier.email, password: "Passw0rd!x" } }));
    assert.equal(wrong.status, 403, "a second cashier is not a manager");
    assert.equal(await t.prisma.syncConflict.count({ where: { orgId: f.orgId, idempotencyKey: key } }), 0);
  });

  it("a manager approval makes the discard final: audited with the approver, and a later replay is never applied", async () => {
    const drug = await seedDrug(t, f, { price: "10.00" }); await receive(t, f, { drugId: drug.id, quantity: 5 });
    const key = k();
    const r = await t.http.post("/api/v1/pos/sync/discard-failed").set(cashier()).send(body(key, { approval: mgr() }));
    assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.discarded, true); assert.ok(r.body.conflictId);
    const audit = await t.prisma.auditLog.findFirst({ where: { orgId: f.orgId, action: "pos.sync_failed_discard", entityId: r.body.conflictId } });
    assert.ok(audit, "the decision is audited");
    assert.equal((audit!.meta as { approvedBy?: string }).approvedBy, f.users.manager.id);
    assert.equal(audit!.actorId, f.users.cashier.id);
    const replay = await t.http.post("/api/v1/pos/sync").set(cashier()).send({ sales: [{ idempotencyKey: key, clientCreatedAt: new Date(Date.now() - 60_000).toISOString(), lines: [{ drugId: drug.id, quantity: 1 }], payments: [{ method: "CASH", amount: "10.00" }] }] });
    assert.equal(replay.body.results[0].status, "CONFLICT"); assert.equal(replay.body.results[0].resolved, true);
    assert.equal(await t.prisma.sale.count({ where: { orgId: f.orgId, idempotencyKey: key } }), 0, "stock and money untouched");
  });

  it("is idempotent: the same key twice leaves one record", async () => {
    const key = k();
    const a = await t.http.post("/api/v1/pos/sync/discard-failed").set(cashier()).send(body(key, { approval: mgr() }));
    const b = await t.http.post("/api/v1/pos/sync/discard-failed").set(cashier()).send(body(key, { approval: mgr() }));
    assert.equal(b.status, 201); assert.equal(b.body.conflictId, a.body.conflictId);
    assert.equal(await t.prisma.syncConflict.count({ where: { orgId: f.orgId, idempotencyKey: key } }), 1);
  });

  it("refuses to discard a sale the server already applied: money is never dropped", async () => {
    const drug = await seedDrug(t, f, { price: "10.00" }); await receive(t, f, { drugId: drug.id, quantity: 5 });
    const key = k();
    const ok = await t.http.post("/api/v1/pos/sync").set(cashier()).send({ sales: [{ idempotencyKey: key, clientCreatedAt: new Date(Date.now() - 1000).toISOString(), lines: [{ drugId: drug.id, quantity: 1 }], payments: [{ method: "CASH", amount: "10.00" }] }] });
    assert.equal(ok.body.results[0].status, "APPLIED");
    const r = await t.http.post("/api/v1/pos/sync/discard-failed").set(cashier()).send(body(key, { approval: mgr() }));
    assert.equal(r.status, 409); assert.equal(r.body.code, "SALE_ALREADY_APPLIED");
    assert.equal(await t.prisma.sale.count({ where: { orgId: f.orgId, idempotencyKey: key } }), 1);
    assert.equal(await t.prisma.syncConflict.count({ where: { orgId: f.orgId, idempotencyKey: key } }), 0);
  });

  it("a reason is required", async () => {
    const r = await t.http.post("/api/v1/pos/sync/discard-failed").set(cashier()).send({ idempotencyKey: k(), approval: mgr() });
    assert.equal(r.status, 400);
  });

  it("an existing unresolved conflict for the key is resolved by the discard, not duplicated", async () => {
    const drug = await seedDrug(t, f, { price: "10.00" }); // no stock: the sale conflicts
    const key = k();
    const first = await t.http.post("/api/v1/pos/sync").set(cashier()).send({ sales: [{ idempotencyKey: key, clientCreatedAt: new Date(Date.now() - 1000).toISOString(), lines: [{ drugId: drug.id, quantity: 1 }], payments: [{ method: "CASH", amount: "10.00" }] }] });
    assert.equal(first.body.results[0].status, "CONFLICT");
    const r = await t.http.post("/api/v1/pos/sync/discard-failed").set(cashier()).send(body(key, { approval: mgr() }));
    assert.equal(r.status, 201); assert.equal(r.body.conflictId, first.body.results[0].conflictId);
    const row = await t.prisma.syncConflict.findUniqueOrThrow({ where: { id: r.body.conflictId } });
    assert.equal(row.resolved, true);
  });

  it("the next sync reports discarded keys: acknowledged only when the server really holds a final discard in this tenant", async () => {
    const drug = await seedDrug(t, f, { price: "10.00" }); await receive(t, f, { drugId: drug.id, quantity: 5 });
    const done = k(), unknown = k(), applied = k();
    await t.http.post("/api/v1/pos/sync/discard-failed").set(cashier()).send(body(done, { approval: mgr() }));
    await t.http.post("/api/v1/pos/sync").set(cashier()).send({ sales: [{ idempotencyKey: applied, clientCreatedAt: new Date(Date.now() - 1000).toISOString(), lines: [{ drugId: drug.id, quantity: 1 }], payments: [{ method: "CASH", amount: "10.00" }] }] });
    const other = await seedTenant(t); const otherKey = k();
    await t.prisma.syncConflict.create({ data: { orgId: other.orgId, branchId: "b", idempotencyKey: otherKey, reason: "x", payload: {}, resolved: true } });
    const r = await t.http.post("/api/v1/pos/sync").set(cashier()).send({ sales: [], discardedKeys: [done, unknown, applied, otherKey] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const ack = Object.fromEntries((r.body.discardAcks as Array<{ idempotencyKey: string; acknowledged: boolean }>).map((a) => [a.idempotencyKey, a.acknowledged]));
    assert.deepEqual(ack, { [done]: true, [unknown]: false, [applied]: false, [otherKey]: false });
    const none = await t.http.post("/api/v1/pos/sync").set(cashier()).send({ sales: [] });
    assert.equal(none.body.discardAcks, undefined, "old clients see the unchanged answer");
  });
});
