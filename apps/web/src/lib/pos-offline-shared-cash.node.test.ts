import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createMemoryStorage, createTestVault } from "@kiorly/offline/testing";
import { CASH_OFFLINE_OPERATION_KIND } from "@kiorly/offline/cash";
import {
  POS_OPERATIONS, createPosOfflineQueue, enqueuePosSale, flushPosQueue, posOfflineFlagOn, classifyPosError,
  cashDecimalToMinor, cashMinorToDecimal, createCashRecognitionState, applyCashSyncToRecognition, summarizeTenantCash, reconcileOfflineCashDrawer,
  type PosSale,
} from "./pos-offline-core";

const OWNER = "cashier-shared-1";
const CAT = new Set(["d1"]);
const sale = (key: string, over: Partial<PosSale> = {}): PosSale => ({
  idempotencyKey: key, clientCreatedAt: "2026-12-26T10:00:00.000Z", branchId: "b1",
  lines: [{ drugId: "d1", quantity: 2 }], payments: [{ method: "CASH", amount: "20.00" }], total: "20.00", label: "2× Test drug", ...over,
});

describe("KIMI-RES 1b pharmacy web adopts shared @kiorly/offline/cash", () => {
  it("pins and resolves the shared 0.2.0 cash subpath in the pharmacy node test runtime", () => {
    assert.equal(cashDecimalToMinor("1.15"), 115);
    assert.equal(cashDecimalToMinor("0.29"), 29);
    assert.equal(cashMinorToDecimal(1250), "12.50");
    assert.equal(cashMinorToDecimal(-50), "-0.50");
    assert.throws(() => cashDecimalToMinor("1.234"), (e: unknown) => (e as { code?: string }).code === "CASH_AMOUNT_INVALID");
  });

  it("flag helper is the shared kuxf.offline helper (absent ON, only explicit false OFF)", () => {
    assert.equal(posOfflineFlagOn(undefined), true);
    assert.equal(posOfflineFlagOn({}), true);
    assert.equal(posOfflineFlagOn({ "kuxf.offline": true }), true);
    assert.equal(posOfflineFlagOn({ "kuxf.offline": false }), false);
  });

  it("POS registry keeps legacy POS kinds and payment.take class E, and recognises shared cash kind class D", () => {
    assert.equal(POS_OPERATIONS.classOf("pos.sale.cash"), "D");
    assert.equal(POS_OPERATIONS.classOf("pos.sale.legacy"), "D");
    assert.equal(POS_OPERATIONS.classOf("payment.take"), "E");
    assert.equal(POS_OPERATIONS.entry("payment.take")?.category, "payment");
    assert.equal(POS_OPERATIONS.classOf(CASH_OFFLINE_OPERATION_KIND), "D");
  });

  it("POS error classifier uses shared classifier and preserves POS fallback conflict code", () => {
    assert.equal(classifyPosError({ status: 401 }).kind, "network");
    assert.equal(classifyPosError({ status: 0 }).kind, "network");
    assert.equal(classifyPosError({ isConflict: true }).code, "POS_SYNC_CONFLICT");
    assert.equal(classifyPosError({ status: 409, code: "SERVER_CONFLICT" }).code, "SERVER_CONFLICT");
    assert.equal(classifyPosError({ status: 503 }).kind, "retryable");
    assert.equal(classifyPosError({ status: 422 }).kind, "rejected");
  });

  it("POS sync outcomes recorded in shared recognition ledger recognise once and never after final discard", async () => {
    const q = createPosOfflineQueue({ storage: createMemoryStorage(), vault: createTestVault(), now: () => new Date("2026-12-26T10:00:00Z") });
    await enqueuePosSale(q, OWNER, sale("k-ledger-01"), CAT);
    await enqueuePosSale(q, OWNER, sale("k-ledger-02"), CAT);
    await flushPosQueue(q, OWNER, async (body) => ({ results: [{ idempotencyKey: body.sales[0]!.idempotencyKey, status: "APPLIED", saleId: "srv-1" }] }));

    let state = createCashRecognitionState();
    const e1 = applyCashSyncToRecognition(state, { tenantId: "t1", idempotencyKey: "k-ledger-01", outcome: "APPLIED", currency: "EGP", cashRetainedMinor: cashDecimalToMinor("20.00"), occurredAtIso: "2026-12-26T10:00:05.000Z", serverSaleId: "srv-1" });
    state = e1.state;
    const dup = applyCashSyncToRecognition(state, { tenantId: "t1", idempotencyKey: "k-ledger-01", outcome: "DUPLICATE", currency: "EGP", cashRetainedMinor: 2000, occurredAtIso: "2026-12-26T10:00:06.000Z" });
    assert.equal(dup.transition, "DUPLICATE_IGNORED");
    assert.equal(dup.recognitionAddedMinor, 0);
    state = dup.state;

    state = applyCashSyncToRecognition(state, { tenantId: "t1", idempotencyKey: "k-ledger-02", outcome: "CONFLICT", currency: "EGP", cashRetainedMinor: 2000, occurredAtIso: "2026-12-26T10:00:07.000Z" }).state;
    state = applyCashSyncToRecognition(state, { tenantId: "t1", idempotencyKey: "k-ledger-02", outcome: "CONFLICT", resolved: true, currency: "EGP", cashRetainedMinor: 2000, occurredAtIso: "2026-12-26T10:00:08.000Z" }).state;
    const afterDiscard = applyCashSyncToRecognition(state, { tenantId: "t1", idempotencyKey: "k-ledger-02", outcome: "APPLIED", currency: "EGP", cashRetainedMinor: 2000, occurredAtIso: "2026-12-26T10:00:09.000Z" });
    assert.equal(afterDiscard.transition, "DUPLICATE_AFTER_DISCARD_BLOCKED");
    state = afterDiscard.state;

    // Other tenant with the same idempotency key is isolated, never merged with t1.
    state = applyCashSyncToRecognition(state, { tenantId: "t2", idempotencyKey: "k-ledger-01", outcome: "APPLIED", currency: "EGP", cashRetainedMinor: 500, occurredAtIso: "2026-12-26T10:00:10.000Z" }).state;

    assert.equal(summarizeTenantCash(state, { tenantId: "t1", currency: "EGP" }).recognizedCashMinor, 2000);
    assert.equal(summarizeTenantCash(state, { tenantId: "t2", currency: "EGP" }).recognizedCashMinor, 500);

    const rec = reconcileOfflineCashDrawer({ tenantId: "t1", currency: "EGP", openingFloatMinor: 10000, localPendingCashRetainedMinor: 0, countedPhysicalCashMinor: 12000, state });
    assert.equal(rec.expectedPhysicalCashMinor, 12000);
    assert.equal(rec.varianceMinor, 0);
    assert.equal(rec.status, "BALANCED");
    assert.equal(rec.parkedConflictCount, 0);
    assert.equal(rec.finalDiscardCount, 1);
  });
});
