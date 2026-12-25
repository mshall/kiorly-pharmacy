/**
 * Sign-out with unsent POS sales (W424, W396 follow-up 2). Pure TypeScript (no DOM) so a node test drives it.
 * Rule: signing out NEVER removes anything from the device queue. When sales are still unsent the cashier is told how many and for how much,
 * can export them, or signs out anyway knowing they stay encrypted on this device for the next sign-in of the same person.
 */
export interface UnsentOp { status: string; idempotencyKey: string; body?: unknown; error?: string; serverState?: unknown; createdAt?: string }
export interface UnsentLegacy { idempotencyKey: string; total: string; clientCreatedAt?: string }
export interface UnsentSummary { count: number; totalMinor: number; total: string; pending: number; failed: number; conflict: number; legacy: number; /** a stored total that could not be read as a number is counted as 0 here and flagged */ unreadableTotals: number }

const minor = (v: unknown): number | null => { const n = typeof v === "string" || typeof v === "number" ? Number(v) : NaN; return Number.isFinite(n) ? Math.round(n * 100) : null; };
export const formatMinor = (m: number): string => `${m < 0 ? "-" : ""}${Math.floor(Math.abs(m) / 100)}.${String(Math.abs(m) % 100).padStart(2, "0")}`;

/** Every queued sale of this cashier counts, whatever its state (waiting, refused, parked), plus anything an older build left in the plain store. */
export function summarizeUnsentPosSales(ops: readonly UnsentOp[], legacy: readonly UnsentLegacy[] = []): UnsentSummary {
  let totalMinor = 0, unreadable = 0;
  const add = (t: unknown) => { const m = minor(t); if (m === null) unreadable++; else totalMinor += m; };
  for (const o of ops) add((o.body as { total?: unknown } | null)?.total);
  for (const l of legacy) add(l.total);
  const by = (s: string) => ops.filter((o) => o.status === s).length;
  return { count: ops.length + legacy.length, totalMinor, total: formatMinor(totalMinor), pending: by("pending"), failed: by("failed"), conflict: by("conflict"), legacy: legacy.length, unreadableTotals: unreadable };
}

export type SignOutDecision = { kind: "proceed" } | { kind: "confirm"; summary: UnsentSummary };
/** No unsent sale: sign out at once. Any unsent sale: a blocking confirmation first. */
export const signOutDecision = (s: UnsentSummary): SignOutDecision => (s.count === 0 ? { kind: "proceed" } : { kind: "confirm", summary: s });

export interface PosQueueExport { filename: string; mime: "application/json"; json: string }
/** A readable copy of every unsent sale (nothing is removed by exporting). No credentials or tokens are in it. */
export function buildPosQueueExport(ops: readonly UnsentOp[], legacy: readonly UnsentLegacy[], now: Date): PosQueueExport {
  const s = summarizeUnsentPosSales(ops, legacy);
  const doc = {
    kind: "kiorly.pos.unsent-sales", version: 1, exportedAt: now.toISOString(), count: s.count, total: s.total,
    sales: [
      ...ops.map((o) => ({ idempotencyKey: o.idempotencyKey, status: o.status, reason: o.error ?? (o.serverState as { reason?: string } | undefined)?.reason ?? null, sale: o.body })),
      ...legacy.map((l) => ({ idempotencyKey: l.idempotencyKey, status: "legacy", reason: null, sale: l })),
    ],
  };
  return { filename: `kiorly-pos-unsent-${now.toISOString().slice(0, 10)}.json`, mime: "application/json", json: JSON.stringify(doc, null, 2) };
}
