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
import { createOfflineQueue, createOperationRegistry, OfflineError, type ErrorClassification, type KeyValueStore, type OfflineQueue, type QueuedOp, type OperationEntry, type VaultPort } from "@kiorly/offline";
import { cashOfflineFlagOn, classifyCashSyncError, createCashOperationRegistry } from "@kiorly/offline/cash";

export { parseDecimalMinor as cashDecimalToMinor, formatMinorUnits as cashMinorToDecimal, createCashRecognitionState, applyCashSyncToRecognition, summarizeTenantCash, reconcileOfflineCashDrawer } from "@kiorly/offline/cash";
export type { CashRecognitionState, CashRecognitionEvent, CashRecognitionResult } from "@kiorly/offline/cash";

/** Kill switch `kuxf.offline` as the till reads it from `me.flags`: absent (or no flags yet) is ON, only an explicit false is OFF. */
export const posOfflineFlagOn = (flags: Record<string, boolean | undefined> | undefined): boolean => cashOfflineFlagOn(flags);

export const POS_PRODUCT = "pharmacy" as const;
export const POS_QUEUE_KEY = "kiorly-pos-offline-queue-v1";
export const POS_SYNC_PATH = "/pos/sync";

const BASE_POS_OPERATIONS: readonly OperationEntry[] = [
  { kind: "pos.sale.cash", opClass: "D" },
  { kind: "pos.sale.legacy", opClass: "D" },
  { kind: "payment.take", opClass: "E", category: "payment" },
];
export const POS_OPERATIONS = createOperationRegistry([
  ...BASE_POS_OPERATIONS,
  ...createCashOperationRegistry().list().filter((e) => !BASE_POS_OPERATIONS.some((b) => b.kind === e.kind)),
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
  const c = classifyCashSyncError(e);
  const raw = (e && typeof e === "object" ? e : {}) as { code?: unknown };
  if (c.kind === "conflict" && typeof raw.code !== "string") return { ...c, code: "POS_SYNC_CONFLICT" };
  return c;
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

// ---------------------------------------------------------------- discard of a failed sale (W424)

export const POS_TOMBSTONE_KEY = "kiorly-pos-discard-tombstones-v1";
/**
 * What stays on the device after a cashier discards a refused (4xx) sale. The whole sale is kept (sealed with the queue's vault) until a successful sync says the server holds the
 * manager-approved final decision, so no money-relevant record disappears before the server has it. `confirmed`: the server accepted the discard; `reported` drops the record.
 */
export interface PosTombstone { idempotencyKey: string; owner: string; discardedAt: string; reason: string; confirmed: boolean; sale: PosSale }
export class PosDiscardError extends Error { constructor(public readonly code: "POS_DISCARD_NOT_FAILED" | "POS_DISCARD_NOT_FOUND" | "POS_DISCARD_UNENCRYPTED", message?: string) { super(message ?? code); } }

export interface PosTombstones {
  list(owner?: string): Promise<PosTombstone[]>;
  put(t: PosTombstone): Promise<void>;
  remove(owner: string, idempotencyKey: string): Promise<void>;
}
/** Tombstones live in the same key-value store as the queue, sealed with the same vault; a vault that does not encrypt stores nothing. */
export function createPosTombstones(cfg: { storage: KeyValueStore; vault: VaultPort; allowPlaintextStore?: boolean }): PosTombstones {
  const readAll = async (): Promise<PosTombstone[]> => {
    const raw = await cfg.storage.get(POS_TOMBSTONE_KEY);
    if (!raw) return [];
    const text = await cfg.vault.open(raw);
    if (text === null) throw new PosDiscardError("POS_DISCARD_UNENCRYPTED", "tombstones cannot be read right now; they are kept as stored");
    try { const v = JSON.parse(text) as unknown; return Array.isArray(v) ? (v as PosTombstone[]) : []; } catch { return []; }
  };
  const writeAll = async (all: PosTombstone[]) => {
    if (!all.length) { await cfg.storage.remove(POS_TOMBSTONE_KEY); return; }
    if (!cfg.vault.encryptsAtRest && !cfg.allowPlaintextStore) throw new PosDiscardError("POS_DISCARD_UNENCRYPTED", "this device cannot encrypt: nothing is stored in the clear");
    await cfg.storage.set(POS_TOMBSTONE_KEY, await cfg.vault.seal(JSON.stringify(all)));
  };
  return {
    list: async (owner) => (await readAll()).filter((t) => !owner || t.owner === owner),
    put: async (t) => { const all = (await readAll()).filter((x) => !(x.owner === t.owner && x.idempotencyKey === t.idempotencyKey)); await writeAll([...all, t]); },
    remove: async (owner, key) => { await writeAll((await readAll()).filter((x) => !(x.owner === owner && x.idempotencyKey === key))); },
  };
}

export interface DiscardFailedBody { branchId: string; idempotencyKey: string; reason: string; approval?: { email: string; password: string } }
export type PostDiscard = (body: DiscardFailedBody) => Promise<{ discarded: boolean }>;

/**
 * Removes a REFUSED (`failed`) sale from the till only after: (1) a sealed tombstone with the whole sale is stored, (2) the server accepted a manager-approved, final discard
 * (a replay of the key is never applied), (3) the tombstone is marked confirmed. Only then the queue entry goes. Any failure before (3) leaves the sale in the queue
 * and removes the unconfirmed tombstone; a crash after (3) leaves both, and the next sync parks the sale as "manager discarded" (removable) without ever applying it.
 */
export async function discardFailedPosSale(q: PosQueue, tombs: PosTombstones, owner: string, opId: string, reason: string, post: PostDiscard, approval?: { email: string; password: string }, now: () => Date = () => new Date()): Promise<PosTombstone> {
  const op = (await q.loadQueue()).find((o) => o.id === opId && o.owner === owner);
  if (!op) throw new PosDiscardError("POS_DISCARD_NOT_FOUND");
  if (op.status !== "failed") throw new PosDiscardError("POS_DISCARD_NOT_FAILED"); // pending sales still sync; conflicts are a manager's decision on the server
  const sale = op.body as PosSale;
  const tomb: PosTombstone = { idempotencyKey: op.idempotencyKey, owner, discardedAt: now().toISOString(), reason, confirmed: false, sale };
  await tombs.put(tomb);
  try {
    const r = await post({ branchId: sale.branchId, idempotencyKey: op.idempotencyKey, reason, approval });
    if (r.discarded !== true) throw new PosDiscardError("POS_DISCARD_NOT_FOUND", "server did not confirm the discard");
  } catch (e) { await tombs.remove(owner, op.idempotencyKey).catch(() => undefined); throw e; }
  const confirmed = { ...tomb, confirmed: true };
  await tombs.put(confirmed);
  await q.resolve(opId, "discard", { confirmClinical: true });
  return confirmed;
}

export type PostSyncReport = (body: { branchId: string; sales: []; discardedKeys: string[] }) => Promise<{ discardAcks?: Array<{ idempotencyKey: string; acknowledged: boolean }> }>;
/** After a successful sync call: ask the server which confirmed discards it holds; a tombstone goes away only when the server says `acknowledged: true` for its key. Offline or an old server: nothing is dropped. */
export async function reportPosTombstones(tombs: PosTombstones, owner: string, post: PostSyncReport): Promise<number> {
  const mine = (await tombs.list(owner)).filter((t) => t.confirmed);
  let dropped = 0;
  for (const branchId of new Set(mine.map((t) => t.sale.branchId))) {
    const group = mine.filter((t) => t.sale.branchId === branchId);
    const r = await post({ branchId, sales: [], discardedKeys: group.map((t) => t.idempotencyKey) });
    const ok = new Set((r.discardAcks ?? []).filter((a) => a.acknowledged === true).map((a) => a.idempotencyKey));
    for (const t of group) if (ok.has(t.idempotencyKey)) { await tombs.remove(owner, t.idempotencyKey); dropped++; }
  }
  return dropped;
}
