import { randomBytes } from "node:crypto";

let lastMs = 0;
let seq = 0;
const SEQ_WIDTH = 4; // base36: 36^4 = 1,679,616 ids per millisecond before the clock part is bumped

/**
 * cuid-like sortable id for ids generated in app code (outbox event ids): `c` + time (ms, base36) + per-process sequence + random.
 * String order is creation order within a process, also inside one millisecond (W256: two events of one aggregate emitted in the same transaction share the
 * database timestamp, and the outbox breaks that tie by id, so a random tail there delivered them in random order). Across processes a same-millisecond tie stays unordered.
 */
export function createId(): string {
  const now = Date.now();
  if (now > lastMs) { lastMs = now; seq = 0; } else seq += 1; // a clock that stepped back keeps the last time part, so ids never go backwards
  if (seq >= 36 ** SEQ_WIDTH) { lastMs += 1; seq = 0; }
  return `c${lastMs.toString(36)}${seq.toString(36).padStart(SEQ_WIDTH, "0")}${randomBytes(7).toString("hex")}`;
}
