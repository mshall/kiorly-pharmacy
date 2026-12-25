/**
 * POS offline sales on the shared durable queue (KUXF-05b, POLICY-01). Pure TypeScript (no DOM), so a node test drives it with the package's memory storage.
 *
 * Rules (class table of `@kiorly/offline`, ratified 25 Dec 2026):
 * - a till-rung CASH sale is a record of goods and cash that already changed hands: class D, queued with its idempotency key, re-validated by the server at sync;
 * - every tender that moves or promises money through someone else (card, wallet, instant pay, store credit, loyalty, insurance) is class E: refused offline, typed error;
 * - an item that is not in the offline catalogue (the bundle holds only non-Rx, non-controlled stock) is dispensing: refused;
 * - the server refusing a sale (conflict) PARKS it: it stays on the device, is shown to the cashier, and is never sent again until a person asks to check again;
 * - a rejected request (4xx) is `failed` and shown, not retried forever; network loss and an expired session stop the flush and keep everything pending.
 */
import { createOfflineQueue, createOperationRegistry, OfflineError, type ErrorClassification, type KeyValueStore, type OfflineQueue, type QueuedOp, type VaultPort } from "@kiorly/offline";

/** Kill switch `kuxf.offline` as the till reads it from `me.flags`: absent (or no flags yet) is ON, only an explicit false is OFF. */
export const posOfflineFlagOn = (flags: Record<string, boolean | undefined> | undefined): boolean => flags?.["kuxf.offline"] !== false;

export const POS_PRODUCT = "pharmacy" as const;
export const POS_QUEUE_KEY = "kiorly-pos-offline-queue-v1";
export const POS_SYNC_PATH = "/pos/sync";

export const POS_OPERATIONS = createOperationRegistry([
  { kind: "pos.sale.cash", opClass: "D" },
  { kind: "pos.sale.legacy", opClass: "D" },
  { kind: "payment.take", opClass: "E", category: "payment" },
]);

export interface PosSale {
  idempotencyKey: string; clientCreatedAt: string; branchId: string;
  lines: Array<{ drugId: string; quantity: number }>;
  payments: Array<{ method: string; amount: string }>;
  customerAccountId?: string; total: string; label: string;
}
export interface PosSyncResult { idempotencyKey: string; status: "APPLIED" | "DUPLICATE" | "CONFLICT" | string; saleId?: string; reason?: string; conflictId?: string; /** the manager already decided (discarded) */ resolved?: boolean }
export type PosQueue = OfflineQueue<typeof POS_PRODUCT>;
export type PosOp = QueuedOp<typeof POS_PRODUCT>;

/** The server answered CONFLICT for this sale: park it. `isConflict` is the shape the queue's classifier reads. */
export class PosSyncConflict extends Error {
  readonly isConflict = true;
  constructor(public readonly code: string, public readonly details: { reason: string; conflictId?: string; resolved: boolean }) { super(code); }
}

export function classifyPosError(e: unknown): ErrorClassification {
  const x = (e && typeof e === "object" ? e : {}) as { isNetwork?: unknown; isConflict?: unknown; status?: unknown; code?: unknown; details?: unknown; message?: unknown };
  if (x.isNetwork === true || x.status === 0) return { kind: "network" };
  if (x.status === 401) return { kind: "network" }; // expired session: stop and keep everything pending for the next sign-in, never burn attempts or drop a sale
  if (x.isConflict === true) return { kind: "conflict", code: typeof x.code === "string" ? x.code : "POS_SYNC_CONFLICT", details: x.details ?? null };
  if (x.status === 429 || (typeof x.status === "number" && x.status >= 500)) return { kind: "retryable", message: typeof x.code === "string" ? x.code : "SERVER_ERROR" };
  return { kind: "rejected", message: typeof x.code === "string" ? x.code : "REJECTED" };
}

export function createPosOfflineQueue(cfg: { storage: KeyValueStore; vault: VaultPort; isEnabled?: () => boolean; now?: () => Date; maxAttempts?: number; allowPlaintextStore?: boolean }): PosQueue {
  return createOfflineQueue<typeof POS_PRODUCT>({ ...cfg, storageKey: POS_QUEUE_KEY, registry: POS_OPERATIONS, classifyError: classifyPosError });
}

const isCashOnly = (p: PosSale["payments"]) => p.length > 0 && p.every((x) => x.method === "CASH");

/**
 * Queues one sale. Throws a typed OfflineError when the sale is not allowed offline (class E tender, an item outside the offline catalogue, kill switch off, no vault).
 * `legacy` is for a sale an older build already rang up and stored: it is a completed transaction, so it is carried to the server as class D whatever its tender.
 */
export async function enqueuePosSale(q: PosQueue, owner: string, sale: PosSale, catalogueIds: ReadonlySet<string>, opts: { legacy?: boolean } = {}): Promise<PosOp> {
  if (!opts.legacy && !sale.lines.every((l) => catalogueIds.has(l.drugId))) throw new OfflineError("OFFLINE_CLASS_E_REFUSED", "dispensing");
  const kind = opts.legacy ? "pos.sale.legacy" : isCashOnly(sale.payments) ? "pos.sale.cash" : "payment.take";
  const existing = (await q.loadQueue()).find((o) => o.idempotencyKey === sale.idempotencyKey && o.owner === owner);
  if (existing) return existing; // a double tap or a re-run migration never queues the same sale twice
  return q.enqueue({ product: POS_PRODUCT, owner, method: "POST", path: POS_SYNC_PATH, body: sale, label: sale.label, kind, clinical: true, idempotencyKey: sale.idempotencyKey });
}

type PostSync = (body: { branchId: string; sales: Array<Pick<PosSale, "idempotencyKey" | "clientCreatedAt" | "lines" | "payments" | "customerAccountId">> }) => Promise<{ results: PosSyncResult[] }>;

/** Sends the queued sales one at a time (oldest first), each with its own idempotency key. */
export function flushPosQueue(q: PosQueue, owner: string, post: PostSync) {
  return q.flush({
    owner,
    send: async (op) => {
      const s = op.body as PosSale;
      const r = await post({ branchId: s.branchId, sales: [{ idempotencyKey: op.idempotencyKey, clientCreatedAt: s.clientCreatedAt, lines: s.lines, payments: s.payments, customerAccountId: s.customerAccountId }] });
      const x = r.results.find((y) => y.idempotencyKey === op.idempotencyKey);
      if (!x) throw Object.assign(new Error("NO_RESULT"), { status: 502, code: "NO_RESULT" }); // never read a missing answer as success
      if (x.status === "APPLIED" || x.status === "DUPLICATE") return x;
      if (x.status === "CONFLICT") throw new PosSyncConflict("POS_SYNC_CONFLICT", { reason: x.reason ?? "CONFLICT", conflictId: x.conflictId, resolved: x.resolved === true });
      throw Object.assign(new Error("UNKNOWN_STATUS"), { status: 502, code: "UNKNOWN_STATUS" });
    },
  });
}

export interface ParkedPosSale { id: string; label: string; total: string; clientCreatedAt: string; status: "conflict" | "failed"; reason: string; /** a manager decided: the sale will never be applied */ final: boolean; conflictId?: string }

/** What the cashier must see: sales the server parked or refused. Pending ones are just "waiting". */
export function parkedPosSales(ops: readonly PosOp[]): ParkedPosSale[] {
  return ops.filter((o) => o.status === "conflict" || o.status === "failed").map((o) => {
    const s = o.body as PosSale; const st = (o.serverState ?? {}) as { reason?: string; conflictId?: string; resolved?: boolean };
    return { id: o.id, label: s.label, total: s.total, clientCreatedAt: s.clientCreatedAt, status: o.status as "conflict" | "failed", reason: st.reason ?? o.error ?? "ERROR", final: st.resolved === true, conflictId: st.conflictId };
  });
}
