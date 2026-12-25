import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createMemoryStorage, createTestVault } from "@kiorly/offline/testing";
import { createPosOfflineQueue, createPosTombstones, discardFailedPosSale, enqueuePosSale, flushPosQueue, parkedPosSales, PosDiscardError, POS_TOMBSTONE_KEY, reportPosTombstones, type DiscardFailedBody, type PosSale } from "./pos-offline-core";

/** W424 (W396 follow-up 1): discarding a refused sale never loses the record before the server holds the final decision. Synthetic fixtures only. */
const OWNER = "user-1"; const CAT = new Set(["d1"]);
const sale = (key: string): PosSale => ({ idempotencyKey: key, clientCreatedAt: "2026-12-26T10:00:00.000Z", lines: [{ drugId: "d1", quantity: 2 }], payments: [{ method: "CASH", amount: "20.00" }], total: "20.00", label: "2× Test drug", branchId: "b1" });
class Http extends Error { constructor(public status: number, public code = "X") { super(code); } get isNetwork() { return this.status === 0; } }
const env = () => { const storage = createMemoryStorage(); const vault = createTestVault(); const q = createPosOfflineQueue({ storage, vault }); const tombs = createPosTombstones({ storage, vault }); return { storage, q, tombs }; };
const failed = async (e: ReturnType<typeof env>, key: string) => {
  await enqueuePosSale(e.q, OWNER, sale(key), CAT);
  await flushPosQueue(e.q, OWNER, async () => { throw new Http(400, "VALIDATION"); });
  return e.q.getQueue().find((o) => o.idempotencyKey === key)!;
};
const okPost = (seen: DiscardFailedBody[] = []) => async (b: DiscardFailedBody) => { seen.push(b); return { discarded: true }; };

describe("W424 discard a failed offline sale", () => {
  it("sealed tombstone with the whole sale is stored BEFORE the server is asked, and the queue entry goes only after the server confirmed", async () => {
    const e = env(); const op = await failed(e, "k-fail-0001"); const order: string[] = [];
    const r = await discardFailedPosSale(e.q, e.tombs, OWNER, op.id, "refused twice", async (b) => {
      order.push(`post tomb=${(await e.tombs.list(OWNER)).length} queue=${e.q.getQueue().length}`); void b; return { discarded: true };
    }, { email: "m@test.local", password: "x" });
    assert.deepEqual(order, ["post tomb=1 queue=1"], "tombstone exists and the sale is still queued while the server decides");
    assert.equal(r.confirmed, true); assert.equal(e.q.getQueue().length, 0);
    const [t] = await e.tombs.list(OWNER);
    assert.equal(t!.confirmed, true); assert.equal(t!.sale.total, "20.00"); assert.deepEqual(t!.sale.lines, sale("x").lines, "the whole sale is kept");
  });
  it("the server gets the key, branch, reason and the manager's approval; a manager's own session sends none", async () => {
    const e = env(); const op = await failed(e, "k-fail-0002"); const seen: DiscardFailedBody[] = [];
    await discardFailedPosSale(e.q, e.tombs, OWNER, op.id, "why", okPost(seen), { email: "m@test.local", password: "pw" });
    assert.deepEqual(seen[0], { branchId: "b1", idempotencyKey: "k-fail-0002", reason: "why", approval: { email: "m@test.local", password: "pw" } });
    const op2 = await failed(e, "k-fail-0003"); const s2: DiscardFailedBody[] = [];
    await discardFailedPosSale(e.q, e.tombs, OWNER, op2.id, "why", okPost(s2));
    assert.equal(s2[0]!.approval, undefined);
  });
  it("server refusal (no approval, 403) or no network keeps the sale in the queue and leaves no unconfirmed tombstone", async () => {
    for (const err of [new Http(403, "APPROVAL_DENIED"), new Http(0, "NETWORK"), new Http(409, "SALE_ALREADY_APPLIED")]) {
      const e = env(); const op = await failed(e, "k-fail-0004");
      await assert.rejects(() => discardFailedPosSale(e.q, e.tombs, OWNER, op.id, "r", async () => { throw err; }), (x: unknown) => x === err);
      assert.equal(e.q.getQueue().length, 1, "the sale is still on the device"); assert.equal((await e.tombs.list()).length, 0);
    }
  });
  it("a server answer that is not an explicit discard keeps everything", async () => {
    const e = env(); const op = await failed(e, "k-fail-0005");
    await assert.rejects(() => discardFailedPosSale(e.q, e.tombs, OWNER, op.id, "r", async () => ({ discarded: false })));
    assert.equal(e.q.getQueue().length, 1); assert.equal((await e.tombs.list()).length, 0);
  });
  it("only a refused (failed) sale of this cashier can be discarded: pending, conflict and another cashier's sale are refused", async () => {
    const e = env();
    const pending = await enqueuePosSale(e.q, OWNER, sale("k-pend-0001"), CAT);
    await assert.rejects(() => discardFailedPosSale(e.q, e.tombs, OWNER, pending.id, "r", okPost()), (x: unknown) => x instanceof PosDiscardError && x.code === "POS_DISCARD_NOT_FAILED");
    await flushPosQueue(e.q, OWNER, async () => ({ results: [{ idempotencyKey: "k-pend-0001", status: "CONFLICT", reason: "LOT_BLOCKED", conflictId: "c1" }] }));
    await assert.rejects(() => discardFailedPosSale(e.q, e.tombs, OWNER, pending.id, "r", okPost()), (x: unknown) => x instanceof PosDiscardError && x.code === "POS_DISCARD_NOT_FAILED");
    const f = await failed(e, "k-fail-0006");
    await assert.rejects(() => discardFailedPosSale(e.q, e.tombs, "user-2", f.id, "r", okPost()), (x: unknown) => x instanceof PosDiscardError && x.code === "POS_DISCARD_NOT_FOUND");
    assert.equal(e.q.getQueue().length, 2); assert.equal((await e.tombs.list()).length, 0);
  });
  it("the tombstone is encrypted at rest (no sale data in clear text) and a device that cannot encrypt stores nothing", async () => {
    const e = env(); const op = await failed(e, "k-fail-0007");
    await discardFailedPosSale(e.q, e.tombs, OWNER, op.id, "r", okPost());
    const raw = (e.storage.dump() as Record<string, string>)[POS_TOMBSTONE_KEY]!;
    assert.ok(raw.startsWith("enc-test:")); assert.ok(!raw.includes("k-fail-0007") && !raw.includes("Test drug"));
    const plain = createPosTombstones({ storage: createMemoryStorage(), vault: { ...createTestVault(), encryptsAtRest: false } });
    await assert.rejects(() => plain.put({ idempotencyKey: "k", owner: OWNER, discardedAt: "x", reason: "r", confirmed: true, sale: sale("k") }), (x: unknown) => x instanceof PosDiscardError && x.code === "POS_DISCARD_UNENCRYPTED");
  });
  it("the tombstone survives until a sync reports it: dropped only on acknowledged true; offline, not-acknowledged and old-server answers keep it", async () => {
    const e = env(); const a = await failed(e, "k-fail-0008"); const b = await failed(e, "k-fail-0009");
    await discardFailedPosSale(e.q, e.tombs, OWNER, a.id, "r", okPost()); await discardFailedPosSale(e.q, e.tombs, OWNER, b.id, "r", okPost());
    await assert.rejects(() => reportPosTombstones(e.tombs, OWNER, async () => { throw new Http(0, "NETWORK"); }));
    assert.equal((await e.tombs.list()).length, 2);
    assert.equal(await reportPosTombstones(e.tombs, OWNER, async () => ({})), 0, "an old server that does not answer acks");
    assert.equal(await reportPosTombstones(e.tombs, OWNER, async (body) => ({ discardAcks: body.discardedKeys.map((k) => ({ idempotencyKey: k, acknowledged: k === "k-fail-0008" })) })), 1);
    assert.deepEqual((await e.tombs.list()).map((t) => t.idempotencyKey), ["k-fail-0009"]);
    assert.equal(await reportPosTombstones(e.tombs, OWNER, async (body) => ({ discardAcks: body.discardedKeys.map((k) => ({ idempotencyKey: k, acknowledged: true })) })), 1);
    assert.equal((await e.tombs.list()).length, 0);
    assert.equal((e.storage.dump() as Record<string, string>)[POS_TOMBSTONE_KEY], undefined, "an empty list leaves no record");
  });
  it("only confirmed tombstones of this cashier are reported", async () => {
    const e = env(); const a = await failed(e, "k-fail-0010");
    await discardFailedPosSale(e.q, e.tombs, OWNER, a.id, "r", okPost());
    await e.tombs.put({ idempotencyKey: "k-unconf-001", owner: OWNER, discardedAt: "x", reason: "r", confirmed: false, sale: sale("k-unconf-001") });
    await e.tombs.put({ idempotencyKey: "k-other-0001", owner: "user-2", discardedAt: "x", reason: "r", confirmed: true, sale: sale("k-other-0001") });
    const sent: string[][] = [];
    await reportPosTombstones(e.tombs, OWNER, async (b) => { sent.push(b.discardedKeys); return { discardAcks: [] }; });
    assert.deepEqual(sent, [["k-fail-0010"]]);
  });
  it("a crash after the server confirmed leaves the sale queued: the next sync parks it as manager-discarded and never applies it", async () => {
    const e = env(); const op = await failed(e, "k-fail-0011");
    await e.tombs.put({ idempotencyKey: op.idempotencyKey, owner: OWNER, discardedAt: "x", reason: "r", confirmed: true, sale: sale(op.idempotencyKey) });
    await e.q.resolve(op.id, "retry");
    await flushPosQueue(e.q, OWNER, async () => ({ results: [{ idempotencyKey: op.idempotencyKey, status: "CONFLICT", reason: "DISCARDED: a manager discarded this sale", resolved: true, conflictId: "c1" }] }));
    const p = parkedPosSales(e.q.getQueue()); assert.equal(p.length, 1); assert.equal(p[0]!.final, true);
  });
});
