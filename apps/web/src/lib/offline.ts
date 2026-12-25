/**
 * POS offline support (KPPOS01): IndexedDB holds the catalogue bundle for lookups. Sales rung up offline NO LONGER use the `queue` store here:
 * they go through the shared durable queue (`pos-offline-core.ts`, KUXF-05b). `queueSale` is gone; `listQueue` and `removeQueued` stay only so
 * `migrateLegacyPosQueue` can move what an older build stored (a sale leaves this store only after the new queue has saved it).
 */
export interface OfflineItem { id: string; brandName: string; brandNameAr: string | null; gtin: string | null; strength: string; dosageForm: string; available: number; price: string }
export interface QueuedSale { idempotencyKey: string; clientCreatedAt: string; lines: Array<{ drugId: string; quantity: number }>; payments: Array<{ method: string; amount: string }>; customerAccountId?: string; total: string; label: string }

const DB = "kiorly-pos";
/** Version 2 adds the `kv` store of the durable sale queue; the existing stores (and any legacy queued sale) are kept as they are. */
export function openPosDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains("queue")) d.createObjectStore("queue", { keyPath: "idempotencyKey" });
      if (!d.objectStoreNames.contains("catalogue")) d.createObjectStore("catalogue", { keyPath: "id" });
      if (!d.objectStoreNames.contains("meta")) d.createObjectStore("meta");
      if (!d.objectStoreNames.contains("kv")) d.createObjectStore("kv");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
const open = openPosDb;
async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => { db.close(); resolve(req ? (req.result as T) : undefined); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

export const listQueue = async (): Promise<QueuedSale[]> => ((await tx<QueuedSale[]>("queue", "readonly", (st) => st.getAll())) ?? []).sort((a, b) => a.clientCreatedAt.localeCompare(b.clientCreatedAt));
export const removeQueued = (key: string) => tx("queue", "readwrite", (st) => { st.delete(key); });
export async function saveCatalogue(items: OfflineItem[], generatedAt: string): Promise<void> {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction(["catalogue", "meta"], "readwrite");
    const c = t.objectStore("catalogue"); c.clear(); for (const i of items) c.put(i);
    t.objectStore("meta").put(generatedAt, "catalogueAt");
    t.oncomplete = () => { db.close(); resolve(); }; t.onerror = () => { db.close(); reject(t.error); };
  });
}
export const loadCatalogue = async (): Promise<OfflineItem[]> => (await tx<OfflineItem[]>("catalogue", "readonly", (s) => s.getAll())) ?? [];
export function searchOffline(items: OfflineItem[], q: string): OfflineItem[] {
  const s = q.trim().toLowerCase();
  if (!s) return items.slice(0, 40);
  return items.filter((i) => i.gtin === s || i.brandName.toLowerCase().includes(s) || (i.brandNameAr ?? "").includes(s)).slice(0, 40);
}

export function registerServiceWorker(): void {
  if ("serviceWorker" in navigator && import.meta.env.PROD) void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
}
