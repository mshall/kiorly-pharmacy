// Depth Master V3, slice K2, section 12.1 (Pharmacy deep acceptance test) and T13 (daily workflow, exception, recovery). Real Postgres (private database, see scripts/run-e2e.mjs).
// One scarce drug across two branches while these intersect: a Kiorly order holds stock, offline till sales replay, a return, a partial fulfilment, a cancellation
// and a branch transfer. After every step the lot projection must equal the ledger, available = on hand - reserved, and nothing is deducted twice.
// Exceptions (an offline sale that no longer has stock) go to a pharmacist, never to the cashier; the cashier cannot see or resolve them.
// Synthetic data only, mock providers, no deploy.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { signKiorlyRequest } from "@kiorly/contracts";
import type { PrismaClient } from "../src/generated/prisma/client";
import { auth, bootApp, key, ledgerOnHand, openShift, receive, seedDrug, seedTenant, type Fixture, type TestApp } from "./helpers";

async function ledgerReserved(prisma: PrismaClient, lotId: string) {
  const rows = await prisma.stockMovement.groupBy({ by: ["type"], where: { lotId, type: { in: ["RESERVE", "RELEASE_RESERVATION"] } }, _sum: { qtyDelta: true } });
  const by = new Map(rows.map((r) => [r.type, Math.abs(r._sum.qtyDelta ?? 0)]));
  return (by.get("RESERVE") ?? 0) - (by.get("RELEASE_RESERVATION") ?? 0);
}

describe("K2 pharmacy: reserved and available quantities across branches (T13, 12.1)", () => {
  let t: TestApp, f: Fixture, drugId: string, lotA: string, lotB: string;
  before(async () => {
    t = await bootApp();
    f = await seedTenant(t, { edition: "CHAIN", settings: { ownerPhone: "+201000000000", mode: "INTEGRATED" } });
    await openShift(t, f);
    for (const branchId of [f.branchId, f.branch2Id]) await t.http.put(`/api/v1/kiorex-orders/settings/${branchId}`).set(auth(f.users.owner.token)).send({ optedIn: true, deliveryRadiusKm: "7.5", prepMinutes: 25, slaMinutes: 10 });
    drugId = (await seedDrug(t, f, { price: "10.00" })).id;
    lotA = (await receive(t, f, { drugId, quantity: 10, branchId: f.branchId })).id; // branch 1: 10
    lotB = (await receive(t, f, { drugId, quantity: 6, branchId: f.branch2Id })).id; // branch 2: 6
  });
  after(async () => { await t.close(); });

  const owner = () => auth(f.users.owner.token);
  const pharm = () => auth(f.users.pharmacist.token);
  const cash = () => auth(f.users.cashier.token);
  const approval = () => ({ approval: { email: f.users.manager.email, password: "Passw0rd!x" } });
  const lot = (id: string) => t.prisma.stockLot.findUniqueOrThrow({ where: { id } });

  /** The books must agree at every step: projection = ledger for on hand and for reserved, in every lot of the organisation. */
  async function assertBooksEqual(step: string) {
    const lots = await t.prisma.stockLot.findMany({ where: { orgId: f.orgId } });
    for (const l of lots) {
      assert.equal(l.qtyOnHand, await ledgerOnHand(t.prisma, l.id), `${step}: on hand of ${l.lotNumber}`);
      assert.equal(l.qtyReserved, await ledgerReserved(t.prisma, l.id), `${step}: reserved of ${l.lotNumber}`);
      assert.ok(l.qtyOnHand - l.qtyReserved >= 0, `${step}: ${l.lotNumber} sellable never negative`);
    }
  }
  /** What the marketplace is told is available, per branch, through the signed machine API (the patient-facing number). */
  async function marketAvailable(branchId: string): Promise<number> {
    const s = signKiorlyRequest({ clientKey: f.client.key, clientSecret: f.client.secret, method: "GET", path: "/marketplace/v1/availability", body: "" });
    const r = await t.http.get("/marketplace/v1/availability").set(s.headers);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const b = (r.body.branches as Array<{ branchId: string; items: Array<{ sku: string; availableQty: number }> }>).find((x) => x.branchId === branchId);
    return b?.items.find((i) => i.sku === drugId)?.availableQty ?? 0;
  }
  async function placeOrder(branchId: string, quantity: number) {
    const orderId = `k2-${randomUUID()}`;
    const raw = JSON.stringify({ orderId, branchId, prepaid: true, lines: [{ sku: drugId, quantity, unitPrice: "10.00" }] });
    const s = signKiorlyRequest({ clientKey: f.client.key, clientSecret: f.client.secret, method: "POST", path: "/marketplace/v1/orders", body: raw });
    const r = await t.http.post("/marketplace/v1/orders").set({ ...s.headers, "content-type": "application/json" }).send(raw);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const o = await t.prisma.kiorexOrder.findFirstOrThrow({ where: { orgId: f.orgId, externalOrderId: orderId } });
    return { orderId, id: o.id };
  }
  async function cancelFromMarketplace(orderId: string) {
    const body = JSON.stringify({});
    const s = signKiorlyRequest({ clientKey: f.client.key, clientSecret: f.client.secret, method: "POST", path: `/marketplace/v1/orders/${orderId}/cancel`, body });
    return t.http.post(`/marketplace/v1/orders/${orderId}/cancel`).set({ ...s.headers, "content-type": "application/json" }).send(body);
  }

  const ids: { o1?: { orderId: string; id: string }; o2?: { orderId: string; id: string }; saleKeys: string[]; saleIds: string[]; conflictId?: string } = { saleKeys: [], saleIds: [] };

  it("1. a marketplace order reserves 6 of 10 at branch 1: available is 4 there, 6 at branch 2, and the marketplace is told the same", async () => {
    const o1 = ids.o1 = await placeOrder(f.branchId, 6);
    const acc = await t.http.post(`/api/v1/kiorex-orders/${o1.id}/accept`).set(pharm()).send({});
    assert.equal(acc.status, 201, JSON.stringify(acc.body));
    const a = await lot(lotA);
    assert.deepEqual([a.qtyOnHand, a.qtyReserved], [10, 6]);
    assert.deepEqual([await marketAvailable(f.branchId), await marketAvailable(f.branch2Id)], [4, 6]);
    await assertBooksEqual("after reserve");
  });

  it("2. a till that was offline replays 5 sales of 1: 4 apply, the 5th has no stock left (the order's 6 are protected) and becomes ONE exception; replaying the whole queue deducts nothing twice", async () => {
    const t0 = Date.now() - 3_600_000;
    const queue = Array.from({ length: 5 }, (_, i) => ({ idempotencyKey: `k2-off-${i}-${randomUUID()}`, clientCreatedAt: new Date(t0 + i * 60_000).toISOString(), lines: [{ drugId, quantity: 1 }], payments: [{ method: "CASH", amount: "10.00" }] }));
    ids.saleKeys = queue.map((q) => q.idempotencyKey);
    const first = await t.http.post("/api/v1/pos/sync").set(cash()).send({ sales: queue });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.deepEqual(first.body.results.map((r: { status: string }) => r.status), ["APPLIED", "APPLIED", "APPLIED", "APPLIED", "CONFLICT"]);
    assert.match(first.body.results[4].reason, /INSUFFICIENT_STOCK|NO_SELLABLE_LOT/);
    ids.conflictId = first.body.results[4].conflictId;
    ids.saleIds = first.body.results.filter((r: { saleId?: string }) => r.saleId).map((r: { saleId: string }) => r.saleId);
    const again = await t.http.post("/api/v1/pos/sync").set(cash()).send({ sales: queue });
    assert.deepEqual(again.body.results.map((r: { status: string }) => r.status), ["DUPLICATE", "DUPLICATE", "DUPLICATE", "DUPLICATE", "CONFLICT"]);
    assert.equal(again.body.results[4].conflictId, ids.conflictId, "the same exception, not a second one");
    assert.equal(await t.prisma.syncConflict.count({ where: { orgId: f.orgId } }), 1);
    assert.equal(await t.prisma.stockMovement.count({ where: { orgId: f.orgId, lotId: lotA, type: "SALE" } }), 4, "one SALE movement per applied sale, none for the replay");
    const a = await lot(lotA);
    assert.deepEqual([a.qtyOnHand, a.qtyReserved], [6, 6], "the order's reservation survived the offline sales");
    assert.equal(await marketAvailable(f.branchId), 0);
    await assertBooksEqual("after offline sync");
  });

  it("3. the exception goes to the pharmacist: the cashier cannot list or resolve it; the pharmacist resolves it once, with an audit record", async () => {
    assert.equal((await t.http.get("/api/v1/pos/sync/conflicts").set(cash())).status, 403);
    assert.equal((await t.http.post(`/api/v1/pos/sync/conflicts/${ids.conflictId}/resolve`).set(cash()).send({ action: "DISCARD" })).status, 403);
    const list = await t.http.get("/api/v1/pos/sync/conflicts").set(pharm());
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.map((c: { id: string }) => c.id), [ids.conflictId]);
    const done = await t.http.post(`/api/v1/pos/sync/conflicts/${ids.conflictId}/resolve`).set(pharm()).send({ action: "DISCARD" });
    assert.equal(done.body.resolved, true);
    assert.equal((await t.http.post(`/api/v1/pos/sync/conflicts/${ids.conflictId}/resolve`).set(pharm()).send({ action: "DISCARD" })).status, 409, "a second resolution is refused");
    assert.deepEqual((await t.http.get("/api/v1/pos/sync/conflicts").set(pharm())).body, [], "the exception queue is empty again");
    const audit = await t.prisma.auditLog.findMany({ where: { orgId: f.orgId, action: { in: ["pos.sync_conflict", "pos.sync_conflict_resolve"] } } });
    assert.deepEqual(audit.map((a) => a.action).sort(), ["pos.sync_conflict", "pos.sync_conflict_resolve"]);
    assert.equal(audit.find((a) => a.action === "pos.sync_conflict_resolve")!.actorId, f.users.pharmacist.id);
    assert.equal(await t.prisma.stockMovement.count({ where: { orgId: f.orgId, lotId: lotA, type: "SALE" } }), 4, "discarding sells nothing");
  });

  it("4. a return of one unit, retried one after another and in parallel with the same key, restocks and refunds once", async () => {
    const sale = await t.prisma.sale.findFirstOrThrow({ where: { id: ids.saleIds[0]! }, include: { lines: true } });
    const k = `k2-ret-${randomUUID()}`;
    const ret = () => t.http.post(`/api/v1/pos/sales/${sale.id}/returns`).set(cash()).send({ lines: [{ saleLineId: sale.lines[0]!.id, quantity: 1 }], reason: "customer returned", refundMethod: "CASH", idempotencyKey: k, ...approval() });
    const first = await ret();
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const par = await Promise.all([ret(), ret(), ret()]);
    assert.ok(par.every((r) => r.status === 201 && r.body.replayed === true), par.map((r) => `${r.status}:${r.body?.code ?? ""}`).join(" "));
    assert.equal(await t.prisma.saleReturn.count({ where: { saleId: sale.id } }), 1);
    assert.equal(await t.prisma.stockMovement.count({ where: { refId: sale.id, type: "RETURN_FROM_CUSTOMER" } }), 1);
    const a = await lot(lotA);
    assert.deepEqual([a.qtyOnHand, a.qtyReserved], [7, 6]);
    assert.equal(await marketAvailable(f.branchId), 1, "the returned unit is sellable again, the order's 6 are still held");
    // a second unit cannot be returned beyond what was sold on that line
    const over = await t.http.post(`/api/v1/pos/sales/${sale.id}/returns`).set(cash()).send({ lines: [{ saleLineId: sale.lines[0]!.id, quantity: 1 }], reason: "again", refundMethod: "CASH", idempotencyKey: `k2-ret2-${randomUUID()}`, ...approval() });
    assert.equal(over.status, 409); assert.equal(over.body.code, "SALE_NOT_RETURNABLE");
    await assertBooksEqual("after return");
  });

  it("5. branch 2 can fill only 6 of 9: a partial fulfilment completes, the marketplace is told 6 of 9, and a third order with no stock is rejected without touching any lot", async () => {
    const o2 = ids.o2 = await placeOrder(f.branch2Id, 9);
    const acc = await t.http.post(`/api/v1/kiorex-orders/${o2.id}/accept`).set(owner()).send({});
    assert.equal(acc.status, 201, JSON.stringify(acc.body));
    const accepted = await t.prisma.kiorexOrder.findUniqueOrThrow({ where: { id: o2.id }, include: { lines: true } });
    assert.equal(accepted.status, "PARTIALLY_ACCEPTED");
    assert.deepEqual([accepted.lines[0]!.qtyRequested, accepted.lines[0]!.qtyAccepted], [9, 6]);
    assert.deepEqual([(await lot(lotB)).qtyOnHand, (await lot(lotB)).qtyReserved], [6, 6]);
    assert.equal(await marketAvailable(f.branch2Id), 0);
    // a further order for the same scarce stock cannot be accepted and must not reserve anything
    const o3 = await placeOrder(f.branch2Id, 3);
    const none = await t.http.post(`/api/v1/kiorex-orders/${o3.id}/accept`).set(owner()).send({});
    assert.equal(none.status, 409); assert.equal(none.body.code, "NO_STOCK");
    assert.equal((await t.http.post(`/api/v1/kiorex-orders/${o3.id}/reject`).set(owner()).send({ reason: "out of stock", reasonCode: "OUT_OF_STOCK" })).status, 201);
    assert.equal((await t.prisma.kiorexOrder.findUniqueOrThrow({ where: { id: o3.id } })).status, "REJECTED");
    assert.equal((await lot(lotB)).qtyReserved, 6, "the rejected order reserved nothing");
    // sign off, mark ready, complete: the lot is consumed once
    const dispensingId = acc.body.dispensing.id as string;
    assert.equal((await t.http.post(`/api/v1/dispensings/${dispensingId}/signoff`).set(owner()).send({})).status, 201);
    assert.equal((await t.http.post(`/api/v1/kiorex-orders/${o2.id}/ready`).set(owner())).status, 201);
    const k = key();
    const done = await t.http.post(`/api/v1/dispensings/${dispensingId}/complete`).set(owner()).send({ idempotencyKey: k });
    assert.equal(done.status, 201, JSON.stringify(done.body));
    const again = await t.http.post(`/api/v1/dispensings/${dispensingId}/complete`).set(owner()).send({ idempotencyKey: k });
    assert.ok(again.status < 300 || again.status === 409, `a repeated completion is replayed or refused, never applied twice (${again.status})`);
    const b = await lot(lotB);
    assert.deepEqual([b.qtyOnHand, b.qtyReserved], [0, 0]);
    assert.equal(await t.prisma.stockMovement.count({ where: { orgId: f.orgId, lotId: lotB, type: "DISPENSE" } }), 1);
    const events = await t.prisma.outboxEvent.findMany({ where: { orgId: f.orgId, aggregateId: o2.orderId, type: "DispenseCompleted" } });
    assert.equal(events.length, 1, "one completion event for the marketplace");
    const data = (events[0]!.payload as { data?: { partial?: boolean; lines?: Array<{ quantityRequested: number; quantityDispensed: number }> } }).data ?? (events[0]!.payload as { partial?: boolean; lines?: Array<{ quantityRequested: number; quantityDispensed: number }> });
    assert.equal(data.partial, true);
    assert.deepEqual([data.lines![0]!.quantityRequested, data.lines![0]!.quantityDispensed], [9, 6]);
    await assertBooksEqual("after partial fulfilment");
  });

  it("6. the marketplace cancels the branch 1 order: the reservation is released once (retries and a parallel retry change nothing); a cancel of the dispensed order is refused and stock stays consumed", async () => {
    const o1 = ids.o1!;
    const rs = await Promise.all([cancelFromMarketplace(o1.orderId), cancelFromMarketplace(o1.orderId), cancelFromMarketplace(o1.orderId)]);
    assert.ok(rs.every((r) => r.status < 300), rs.map((r) => `${r.status}:${r.body?.code ?? ""}`).join(" "));
    assert.equal((await t.prisma.kiorexOrder.findUniqueOrThrow({ where: { id: o1.id } })).status, "CANCELLED");
    const a = await lot(lotA);
    assert.deepEqual([a.qtyOnHand, a.qtyReserved], [7, 0]);
    assert.equal(await ledgerReserved(t.prisma, lotA), 0, "released exactly once, never below zero");
    assert.equal(await marketAvailable(f.branchId), 7);
    const late = await cancelFromMarketplace(ids.o2!.orderId);
    assert.equal(late.status, 409); assert.equal(late.body.code, "ALREADY_DISPENSED");
    assert.equal((await lot(lotB)).qtyOnHand, 0);
    await assertBooksEqual("after cancellation");
  });

  it("7. a transfer of 3 units from branch 1 to branch 2 conserves the organisation's stock and the marketplace sees both branches change", async () => {
    const tr = await t.http.post("/api/v1/inventory/transfers").set(owner()).send({ fromBranchId: f.branchId, toBranchId: f.branch2Id, lines: [{ lotId: lotA, quantity: 3 }] });
    assert.equal(tr.status, 201, JSON.stringify(tr.body));
    assert.equal((await t.http.post(`/api/v1/inventory/transfers/${tr.body.id}/dispatch`).set(owner()).send({})).status, 201);
    assert.equal((await t.http.post(`/api/v1/inventory/transfers/${tr.body.id}/receive`).set(owner()).send({})).status, 201);
    assert.deepEqual([await marketAvailable(f.branchId), await marketAvailable(f.branch2Id)], [4, 3]);
    await assertBooksEqual("after transfer");
  });

  it("8. end of day: stock, sales, refunds and audit reconcile to the unit and to the piastre", async () => {
    // units: 16 received - 4 sold + 1 returned - 6 dispensed = 7 on hand, nothing reserved
    const lots = await t.prisma.stockLot.findMany({ where: { orgId: f.orgId } });
    assert.equal(lots.reduce((s, l) => s + l.qtyOnHand, 0), 16 - 4 + 1 - 6);
    assert.equal(lots.reduce((s, l) => s + l.qtyReserved, 0), 0);
    const mv = await t.prisma.stockMovement.groupBy({ by: ["type"], where: { orgId: f.orgId, type: { in: ["RECEIPT", "SALE", "DISPENSE", "RETURN_FROM_CUSTOMER"] } }, _sum: { qtyDelta: true } });
    const by = Object.fromEntries(mv.map((m) => [m.type, m._sum.qtyDelta ?? 0]));
    assert.deepEqual([by.RECEIPT, by.SALE, by.DISPENSE, by.RETURN_FROM_CUSTOMER], [16, -4, -6, 1]);
    // every applied sale line has exactly one SALE movement (no duplicate deduction), the discarded one has none
    const saleLines = await t.prisma.saleLine.findMany({ where: { sale: { orgId: f.orgId, idempotencyKey: { in: ids.saleKeys } } } });
    assert.equal(saleLines.length, 4);
    for (const l of saleLines) assert.equal(await t.prisma.stockMovement.count({ where: { orgId: f.orgId, type: "SALE", refId: l.saleId } }), 1);
    // money: 4 sales of 10.00, one refund of 10.00; payments equal totals; net 30.00
    const sales = await t.prisma.sale.findMany({ where: { orgId: f.orgId, idempotencyKey: { in: ids.saleKeys } }, include: { payments: true, returns: true } });
    const billed = sales.reduce((s, x) => s + Number(x.total), 0);
    const collected = sales.reduce((s, x) => s + x.payments.reduce((p, y) => p + Number(y.amount), 0), 0);
    const refunded = sales.reduce((s, x) => s + x.returns.reduce((p, y) => p + Number(y.refund), 0), 0);
    assert.deepEqual([billed, collected, refunded, collected - refunded], [40, 40, 10, 30]);
    // no marketplace order is left holding stock; statuses are the honest ones
    const orders = await t.prisma.kiorexOrder.findMany({ where: { orgId: f.orgId }, select: { status: true } });
    assert.deepEqual(orders.map((o) => o.status).sort(), ["CANCELLED", "DISPENSED", "REJECTED"].sort());
    const actions = (await t.prisma.auditLog.findMany({ where: { orgId: f.orgId }, select: { action: true } })).map((a) => a.action);
    for (const [a, n] of [["order.accept", 2], ["order.cancel_by_kiorex", 1], ["sale.return", 1], ["pos.sync_conflict", 1], ["pos.sync_conflict_resolve", 1]] as const) assert.equal(actions.filter((x) => x === a).length, n, a);
    await assertBooksEqual("end of day");
  });
});
