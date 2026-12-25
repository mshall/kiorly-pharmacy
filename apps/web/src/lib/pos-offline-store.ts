/**
 * Browser adapters for the POS offline queue (KUXF-05b): an IndexedDB key-value store and a WebCrypto vault (AES-GCM, non-extractable key held in the same origin store).
 * The key is not exportable, so a copied database file or a backup of the browser profile is ciphertext; script running in the same origin is NOT protected against (stated limit).
 * If WebCrypto is missing (an insecure origin) the vault says it does not encrypt and the queue refuses to store a sale (typed OFFLINE_VAULT_UNENCRYPTED): the till shows it, nothing is saved in the clear.
 */
import type { KeyValueStore, VaultPort } from "@kiorly/offline";
import { createPosOfflineQueue, createPosTombstones, enqueuePosSale, type PosQueue, type PosSale, type PosTombstones } from "./pos-offline-core";
import { openPosDb, removeQueued, listQueue as listLegacyQueue } from "./offline";

const KV = "kv";

async function kvTx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openPosDb();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(KV, mode); const req = fn(t.objectStore(KV));
    t.oncomplete = () => { db.close(); resolve(req.result); };
    t.onerror = () => { db.close(); reject(t.error); };
    t.onabort = () => { db.close(); reject(t.error); };
  });
}
export const idbStore: KeyValueStore = {
  get: async (k) => ((await kvTx<unknown>("readonly", (s) => s.get(k))) as string | undefined) ?? null,
  set: async (k, v) => { await kvTx("readwrite", (s) => s.put(v, k)); },
  remove: async (k) => { await kvTx("readwrite", (s) => s.delete(k)); },
};

const KEY_NAME = "vault-key-v1";
const SEALED = "kpv1:";
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function createWebVault(): VaultPort {
  const subtle = typeof crypto !== "undefined" ? crypto.subtle : undefined;
  let keyP: Promise<CryptoKey> | null = null;
  const key = () => (keyP ??= (async () => {
    const have = await kvTx<unknown>("readonly", (s) => s.get(KEY_NAME));
    if (have) return have as CryptoKey;
    const k = await subtle!.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await kvTx("readwrite", (s) => s.put(k, KEY_NAME));
    return k;
  })().catch((e) => { keyP = null; throw e; }));
  return {
    encryptsAtRest: !!subtle,
    isSealed: (s) => s.startsWith(SEALED),
    async seal(text) {
      if (!subtle) throw new Error("NO_WEBCRYPTO");
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv }, await key(), new TextEncoder().encode(text)));
      return `${SEALED}${b64(iv)}.${b64(ct)}`;
    },
    async open(stored) {
      if (!stored.startsWith(SEALED)) return stored; // plain text written before encryption: the queue moves it under encryption
      if (!subtle) throw new Error("NO_WEBCRYPTO"); // cannot read right now: keep what is stored
      const [iv, ct] = stored.slice(SEALED.length).split(".");
      try { return new TextDecoder().decode(await subtle.decrypt({ name: "AES-GCM", iv: unb64(iv!) }, await key(), unb64(ct!))); } catch { return null; }
    },
  };
}

let queue: PosQueue | null = null;
let offlineEnabled = true;
/** Kill switch `kuxf.offline` (default ON; an absent flag is ON). Off: no new offline sale; what is already stored still replays and is never discarded. */
export const setPosOfflineEnabled = (on: boolean) => { offlineEnabled = on; };
/** One queue per page. */
export function posQueue(): PosQueue {
  return (queue ??= createPosOfflineQueue({ storage: idbStore, vault: createWebVault(), isEnabled: () => offlineEnabled }));
}
let tombstones: PosTombstones | null = null;
/** Discarded sales kept (sealed) until a sync reports them (W424). Same store and vault as the queue. */
export function posTombstones(): PosTombstones { return (tombstones ??= createPosTombstones({ storage: idbStore, vault: createWebVault() })); }
/** The signed-in cashier's queued sales, any status (pending, parked, failed). */
export async function listPosOps(owner: string) { return (await posQueue().loadQueue()).filter((o) => o.owner === owner); }
/** Sales waiting on this device for the header chip: durable queue plus anything an older build left to migrate. */
export async function posQueuedCount(owner: string): Promise<number> { return (await listPosOps(owner)).length + (await listLegacyQueue()).length; }

/** Everything a sign-out would leave behind on this device for this cashier (W424): the durable queue plus anything an older build left in the plain store. Read-only. */
export async function posUnsentForSignOut(owner: string) { return { ops: await listPosOps(owner), legacy: await listLegacyQueue() }; }

/**
 * Moves sales an older build stored in the plain `queue` object store into the durable queue. A sale leaves the old store only after the new queue has saved it
 * (enqueue persists before it returns), and a re-run after a crash finds the same idempotency key and does not queue it twice. Returns how many were moved.
 */
export async function migrateLegacyPosQueue(q: PosQueue, owner: string, branchId: string): Promise<number> {
  const old = await listLegacyQueue();
  let moved = 0;
  for (const s of old) {
    const sale: PosSale = { ...s, branchId };
    await enqueuePosSale(q, owner, sale, new Set(), { legacy: true });
    await removeQueued(s.idempotencyKey); moved++;
  }
  return moved;
}
