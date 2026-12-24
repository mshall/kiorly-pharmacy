import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isOfflineError } from "@kiorly/offline";
import { createMemoryStorage, createTestVault } from "@kiorly/offline/testing";
import { createPosOfflineQueue, enqueuePosSale, flushPosQueue, parkedPosSales, type PosSale, type PosSyncResult } from "./pos-offline-core";

/** KUXF-05b POLICY-01: POS offline sales ride the shared durable queue. Synthetic fixtures only. */
const OWNER = "user-1";
const sale = (key: string, payments: PosSale["payments"] = [{ method: "CASH", amount: "20.00" }]): PosSale => ({
  idempotencyKey: key, clientCreatedAt: "2026-12-26T10:00:00.000Z", lines: [{ drugId: "d1", quantity: 2 }], payments, total: "20.00", label: "2× Test drug", branchId: "b1",
});
const mk = (enabled = () => true) => { const storage = createMemoryStorage(); const q = createPosOfflineQueue({ storage, vault: createTestVault(), isEnabled: enabled, now: () => new Date("2026-12-26T10:00:00Z") }); return { q, storage }; };
const CAT = new Set(["d1"]);
const post = (results: PosSyncResult[] | Error, seen: unknown[] = []) => async (body: unknown) => { seen.push(body); if (results instanceof Error) throw results; return { results }; };
class Http extends Error { constructor(public status: number, public code = "X") { super(code); } get isNetwork() { return this.status === 0; } }

describe("W396 POS offline queue (POLICY-01)", () => {
  it("a cash sale is queued as class D with its idempotency key; electronic and credit tenders are class E and refused", async () => {
    const { q } = mk();
    const op = await enqueuePosSale(q, OWNER, sale("k-cash-0001"), CAT);
    assert.equal(op.opClass, "D"); assert.equal(op.idempotencyKey, "k-cash-0001"); assert.equal(op.status, "pending");
    for (const m of ["CARD", "INSTAPAY", "FAWRY", "WALLET", "CUSTOMER_CREDIT", "LOYALTY_POINTS", "INSURANCE"]) {
      await assert.rejects(() => enqueuePosSale(q, OWNER, sale(`k-${m}-0001`, [{ method: m, amount: "20.00" }]), CAT), (e: unknown) => isOfflineError(e) && e.code === "OFFLINE_CLASS_E_REFUSED");
    }
    await assert.rejects(() => enqueuePosSale(q, OWNER, sale("k-split-0001", [{ method: "CASH", amount: "10.00" }, { method: "CARD", amount: "10.00" }]), CAT), (e: unknown) => isOfflineError(e));
    assert.equal(q.getQueue().length, 1, "nothing but the cash sale was stored");
  });
  it("an item that is not in the offline catalogue (Rx or controlled are never bundled) cannot be sold offline", async () => {
    const { q } = mk();
    await assert.rejects(() => enqueuePosSale(q, OWNER, { ...sale("k-rx-00001"), lines: [{ drugId: "rx-1", quantity: 1 }] }, CAT), (e: unknown) => isOfflineError(e) && e.code === "OFFLINE_CLASS_E_REFUSED");
    assert.equal(q.getQueue().length, 0);
  });
  it("applied and duplicate results remove the sale; the same key goes out on every attempt", async () => {
    const { q } = mk(); const seen: Array<{ sales: Array<{ idempotencyKey: string }> }> = [];
    await enqueuePosSale(q, OWNER, sale("k-a-000001"), CAT); await enqueuePosSale(q, OWNER, sale("k-b-000001"), CAT);
    const r = await flushPosQueue(q, OWNER, async (b) => { seen.push(b as never); const k = (b as typeof seen[0]).sales[0]!.idempotencyKey; return { results: [{ idempotencyKey: k, status: k === "k-a-000001" ? "APPLIED" : "DUPLICATE", saleId: "s1" }] }; });
    assert.equal(r.sent, 2); assert.equal(q.getQueue().length, 0);
    assert.deepEqual(seen.map((s) => s.sales[0]!.idempotencyKey), ["k-a-000001", "k-b-000001"], "oldest first");
  });
  it("a server CONFLICT parks the sale: it stays on the device, is shown, and is never sent again by a later flush", async () => {
    const { q } = mk(); const seen: unknown[] = [];
    await enqueuePosSale(q, OWNER, sale("k-c-000001"), CAT);
    const conflict: PosSyncResult = { idempotencyKey: "k-c-000001", status: "CONFLICT", reason: "INSUFFICIENT_STOCK: lot blocked", conflictId: "c1" };
    const r1 = await flushPosQueue(q, OWNER, post([conflict], seen));
    assert.equal(r1.conflicts, 1);
    const parked = parkedPosSales(q.getQueue());
    assert.equal(parked.length, 1); assert.equal(parked[0]!.reason, "INSUFFICIENT_STOCK: lot blocked"); assert.equal(parked[0]!.final, false);
    await flushPosQueue(q, OWNER, post([{ ...conflict, status: "APPLIED" }], seen));
    assert.equal(seen.length, 1, "a parked sale is not replayed by the queue");
    assert.equal(q.getQueue().length, 1);
  });
  it("a manager DISCARD is reported as final; only then (and with a confirmation) may the cashier remove it from the device", async () => {
    const { q } = mk();
    await enqueuePosSale(q, OWNER, sale("k-d-000001"), CAT);
    await flushPosQueue(q, OWNER, post([{ idempotencyKey: "k-d-000001", status: "CONFLICT", reason: "DISCARDED: a manager discarded this sale", resolved: true, conflictId: "c9" }]));
    assert.equal(parkedPosSales(q.getQueue())[0]!.final, true);
    const id = q.getQueue()[0]!.id;
    assert.equal(await q.resolve(id, "discard"), false, "discard of a sale record needs an explicit confirmation");
    assert.equal(await q.resolve(id, "discard", { confirmClinical: true }), true);
    assert.equal(q.getQueue().length, 0);
  });
  it("a request the server refused (4xx) is failed and shown, not retried forever", async () => {
    const { q } = mk(); const seen: unknown[] = [];
    await enqueuePosSale(q, OWNER, sale("k-e-000001"), CAT);
    const r = await flushPosQueue(q, OWNER, post(new Http(400, "VALIDATION"), seen));
    assert.equal(r.failed, 1); assert.equal(q.getQueue()[0]!.status, "failed");
    await flushPosQueue(q, OWNER, post(new Http(400, "VALIDATION"), seen));
    assert.equal(seen.length, 1);
    assert.equal(parkedPosSales(q.getQueue()).length, 1, "failed sales are listed for the cashier too");
  });
  it("network loss and an expired session (401) stop the flush and keep every sale pending: nothing lost, nothing double sent", async () => {
    for (const err of [new Http(0, "NETWORK"), new Http(401, "UNAUTHORIZED")]) {
      const { q } = mk(); const seen: unknown[] = [];
      await enqueuePosSale(q, OWNER, sale("k-f-000001"), CAT); await enqueuePosSale(q, OWNER, sale("k-g-000001"), CAT);
      const r = await flushPosQueue(q, OWNER, post(err, seen));
      assert.equal(r.offline, true); assert.equal(seen.length, 1, "stops at the first failure"); assert.deepEqual(q.getQueue().map((o) => o.status), ["pending", "pending"]);
    }
  });
  it("a 5xx is retried and the sale becomes failed (visible) only after the attempts are used", async () => {
    const { q } = mk();
    await enqueuePosSale(q, OWNER, sale("k-h-000001"), CAT);
    for (let i = 0; i < 6; i++) await flushPosQueue(q, OWNER, post(new Http(503, "DOWN")));
    assert.equal(q.getQueue()[0]!.status, "failed");
  });
  it("a sale stored by an older build (legacy store, may carry customer credit) is kept and sent as class D, never refused or dropped", async () => {
    const { q } = mk();
    const op = await enqueuePosSale(q, OWNER, sale("k-l-000001", [{ method: "CUSTOMER_CREDIT", amount: "20.00" }]), CAT, { legacy: true });
    assert.equal(op.opClass, "D"); assert.equal(op.kind, "pos.sale.legacy");
  });
  it("kill switch kuxf.offline off: no new offline sale, but what is stored still replays", async () => {
    let on = true; const { q } = mk(() => on);
    await enqueuePosSale(q, OWNER, sale("k-i-000001"), CAT);
    on = false;
    await assert.rejects(() => enqueuePosSale(q, OWNER, sale("k-j-000001"), CAT), (e: unknown) => isOfflineError(e) && e.code === "OFFLINE_DISABLED");
    const r = await flushPosQueue(q, OWNER, post([{ idempotencyKey: "k-i-000001", status: "APPLIED" }]));
    assert.equal(r.sent, 1);
  });
  it("one cashier never replays another cashier's sales", async () => {
    const { q } = mk(); const seen: unknown[] = [];
    await enqueuePosSale(q, "user-2", sale("k-k-000001"), CAT);
    await flushPosQueue(q, OWNER, post([{ idempotencyKey: "k-k-000001", status: "APPLIED" }], seen));
    assert.equal(seen.length, 0);
  });
});
