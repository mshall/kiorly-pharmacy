/**
 * KUXF-05b POLICY-02: stock-count lines are written with compare-and-set on the counted value the writer saw (`baseQtyCounted`),
 * never last-write-wins. Pure decision core; the service applies the decision inside one transaction with a conditional update.
 */
export interface CountLineWrite { lotId: string; qtyCounted: number; /** Counted value the writer saw: null = uncounted. Absent is read as null, so a line can never overwrite a counted lot. */ baseQtyCounted?: number | null }
export interface CountConflict { lotId: string; base: number | null; current: number | null; mine: number }
export interface CountDecision {
  apply: Array<{ lotId: string; base: number | null; qtyCounted: number }>;
  noop: string[];
  missing: string[];
  conflicts: CountConflict[];
  /** true only when nothing conflicts and nothing is missing: the request is applied whole or not at all. */
  ok: boolean;
}

export function decideCountLines(current: ReadonlyMap<string, number | null>, writes: readonly CountLineWrite[]): CountDecision {
  const out: CountDecision = { apply: [], noop: [], missing: [], conflicts: [], ok: true };
  const seen = new Set<string>();
  for (const w of writes) {
    const base = w.baseQtyCounted ?? null;
    if (!current.has(w.lotId)) { out.missing.push(w.lotId); continue; }
    const now = current.get(w.lotId) ?? null;
    if (seen.has(w.lotId)) { out.conflicts.push({ lotId: w.lotId, base, current: now, mine: w.qtyCounted }); continue; }
    seen.add(w.lotId);
    if (now === w.qtyCounted) out.noop.push(w.lotId);
    else if (now === base) out.apply.push({ lotId: w.lotId, base, qtyCounted: w.qtyCounted });
    else out.conflicts.push({ lotId: w.lotId, base, current: now, mine: w.qtyCounted });
  }
  out.ok = out.conflicts.length === 0 && out.missing.length === 0;
  return out;
}
