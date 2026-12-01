import { createHash } from "node:crypto";

/** E48: hash chain over audit rows. Pure functions; the service feeds rows in (at, id) order. */
export const GENESIS = "0".repeat(64);

export interface ChainRow { id: string; orgId: string; actorId: string | null; action: string; entityType: string; entityId: string; meta: unknown; at: Date }

/** JSON with sorted keys, so the same row always serialises to the same bytes regardless of how Postgres returned the jsonb. */
export function stableJson(v: unknown): string {
  if (v === undefined) return "null";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`;
}

export const canonicalRow = (r: ChainRow): string => stableJson([r.id, r.orgId, r.actorId, r.action, r.entityType, r.entityId, r.meta ?? null, r.at.toISOString()]);
export const chainStep = (prev: string, r: ChainRow): string => createHash("sha256").update(prev).update("\n").update(canonicalRow(r)).digest("hex");
export function chainOver(start: string, rows: Iterable<ChainRow>): { hash: string; count: number } {
  let h = start, n = 0;
  for (const r of rows) { h = chainStep(h, r); n++; }
  return { hash: h, count: n };
}
