import { Prisma, type PrismaClient } from "../../../generated/prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

/** Why an item of the pharmacy's own catalogue cannot be archived by a reset right now. */
export interface ProtectReasons { stock: boolean; orders: boolean; purchaseOrders: boolean; prescriptions: boolean }
export const PROTECT_KEYS = ["stock", "orders", "purchaseOrders", "prescriptions"] as const;

/**
 * Items of THIS pharmacy that open work still points at: stock on hand or reserved (any branch), a Kiorex order not yet closed, a purchase order not yet received or cancelled,
 * a prescription still being worked. A reset never archives them (it would strand a sale, a pick or a receipt); they stay in the catalogue and are listed to the admin.
 * Scope is `orgId` only: shared seed rows (orgId null) and the national list are never part of this.
 */
export async function protectedDrugs(db: Db, orgId: string): Promise<Map<string, ProtectReasons>> {
  const rows = await db.$queryRaw<Array<{ id: string; stock: boolean; orders: boolean; po: boolean; rx: boolean }>>(Prisma.sql`
    SELECT d.id,
      EXISTS (SELECT 1 FROM "StockLot" l WHERE l."drugId" = d.id AND l."orgId" = ${orgId} AND (l."qtyOnHand" > 0 OR l."qtyReserved" > 0)) AS stock,
      EXISTS (SELECT 1 FROM "KiorexOrderLine" ol JOIN "KiorexOrder" o ON o.id = ol."orderId" WHERE ol."drugId" = d.id AND o."orgId" = ${orgId} AND o.status::text NOT IN ('DISPENSED','CANCELLED','REJECTED','EXPIRED')) AS orders,
      EXISTS (SELECT 1 FROM "PurchaseOrderLine" pl JOIN "PurchaseOrder" p ON p.id = pl."purchaseOrderId" WHERE pl."drugId" = d.id AND p."orgId" = ${orgId} AND p.status::text IN ('DRAFT','SENT','PARTIALLY_RECEIVED')) AS po,
      EXISTS (SELECT 1 FROM "PrescriptionLine" rl JOIN "Prescription" r ON r.id = rl."prescriptionId" WHERE rl."drugId" = d.id AND r."orgId" = ${orgId} AND r.status::text IN ('RECEIVED','VALIDATING','VALIDATED','PARTIALLY_DISPENSED')) AS rx
    FROM "Drug" d WHERE d."orgId" = ${orgId} AND d.active = true AND d."archivedAt" IS NULL`);
  const out = new Map<string, ProtectReasons>();
  for (const r of rows) if (r.stock || r.orders || r.po || r.rx) out.set(r.id, { stock: r.stock, orders: r.orders, purchaseOrders: r.po, prescriptions: r.rx });
  return out;
}

export const retentionDays = () => { const n = Number(process.env.CATALOGUE_RESET_RETENTION_DAYS ?? 30); return Number.isFinite(n) && n >= 1 && n <= 365 ? Math.floor(n) : 30; };
/** Resets per pharmacy per hour. */
export const resetsPerHour = () => { const n = Number(process.env.CATALOGUE_RESET_PER_HOUR ?? 3); return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 3; };
/** Words that confirm a reset next to the pharmacy name (English and Arabic). */
export const CONFIRM_WORDS = ["RESET", "إعادة تعيين"] as const;
export const confirmMatches = (typed: string, pharmacyName: string) => {
  const norm = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  const t = norm(typed); return t !== "" && (t === norm(pharmacyName) || CONFIRM_WORDS.some((w) => norm(w) === t));
};
