/**
 * WP5 (e-Prescription and Digital Trust, spec section 21): the dispensing ENTITLEMENT model. Pure, no I/O, unit tested.
 *
 * What it is: how much of a prescription may still be dispensed, per prescription and per medication line:
 * authorised, dispensed, reserved (open reservations) and remaining = authorised - dispensed - reserved.
 *
 * What it is NOT, on purpose (spec: keep these five separate):
 *  1. inventory reservation: a stock lot held for a dispensing (FEFO, `StockLedger`);
 *  2. entitlement reservation: this module (a claim on the prescription's remaining quantity, with an expiry);
 *  3. payment authorisation: Kiorly Pay; it NEVER creates or extends an entitlement and never authorises dispensing (see `fulfilment-stages.core.ts`);
 *  4. dispensing: a licensed pharmacist's approved clinical transaction (commit here);
 *  5. physical handover: pickup or delivery confirmation (OTP), after dispensing.
 *
 * Strong consistency is NOT done here: callers (the Prisma ledger, the Platform ledger) run every decision under a row lock in one
 * transaction, so these functions see the true state. Every decision returns the next state or a stable rejection code; nothing is mutated.
 */
export type EntitlementStatus = "ACTIVE" | "SUSPENDED" | "REVOKED" | "EXPIRED" | "EXHAUSTED";

export const ENTITLEMENT_CODES = [
  "NOT_FOUND", "LINE_UNKNOWN", "QUANTITY_INVALID", "EXCEEDS_REMAINING", "ENTITLEMENT_REVOKED", "ENTITLEMENT_SUSPENDED", "ENTITLEMENT_EXPIRED", "NOT_YET_VALID",
  "REFILL_INTERVAL_NOT_ELAPSED", "FILL_BOUNDARY_CROSSED", "RESERVATION_NOT_FOUND", "RESERVATION_NOT_OPEN", "RESERVATION_EXPIRED", "COMMIT_EXCEEDS_RESERVED",
  "CORRECTION_INVALID", "IDEMPOTENCY_KEY_REUSED", "ENTITLEMENT_EXISTS_DIFFERENT",
] as const;
export type EntitlementCode = (typeof ENTITLEMENT_CODES)[number];
/** Client-side only, never sent by a server: the ledger could not be asked. Always means "block digital dispensing". */
export type LedgerUnavailable = { ok: false; code: "UNAVAILABLE" };

export interface LineState { lineNo: number; authorisedQty: number; fillSize: number; dispensedQty: number; reservedQty: number; lastFillCompletedAt: Date | null }
export interface EntitlementState {
  ref: string; status: EntitlementStatus; version: number; validFrom: Date; validUntil: Date; refillsAuthorised: number; refillIntervalDays: number | null; lines: LineState[];
}
export type ReservationStatus = "OPEN" | "COMMITTED" | "RELEASED" | "EXPIRED";
export interface ReservationLine { lineNo: number; quantity: number; committedQty?: number }
export interface ReservationState { id: string; entitlementRef: string; pharmacyRef: string; status: ReservationStatus; expiresAt: Date; lines: ReservationLine[] }

export type Decision<T> = ({ ok: true } & T) | { ok: false; code: EntitlementCode };
const no = (code: EntitlementCode): { ok: false; code: EntitlementCode } => ({ ok: false, code });
const DAY = 86_400_000;

export const remainingOf = (l: LineState) => l.authorisedQty - l.dispensedQty - l.reservedQty;
export function totals(s: EntitlementState) {
  return s.lines.reduce((t, l) => ({ authorisedQty: t.authorisedQty + l.authorisedQty, dispensedQty: t.dispensedQty + l.dispensedQty, reservedQty: t.reservedQty + l.reservedQty, remainingQty: t.remainingQty + remainingOf(l) }), { authorisedQty: 0, dispensedQty: 0, reservedQty: 0, remainingQty: 0 });
}
/** Status as seen at `now`: validity ending or nothing left turns ACTIVE into EXPIRED or EXHAUSTED. REVOKED and SUSPENDED are never lifted by time. */
export function effectiveStatus(s: EntitlementState, now: Date): EntitlementStatus {
  if (s.status !== "ACTIVE") return s.status;
  if (s.lines.every((l) => l.dispensedQty >= l.authorisedQty)) return "EXHAUSTED";
  return now.getTime() > s.validUntil.getTime() ? "EXPIRED" : "ACTIVE";
}
const bump = (s: EntitlementState, lines: LineState[]): EntitlementState => ({ ...s, lines, version: s.version + 1 });
const gate = (s: EntitlementState, now: Date): EntitlementCode | null => {
  const st = effectiveStatus(s, now);
  if (st === "REVOKED") return "ENTITLEMENT_REVOKED";
  if (st === "SUSPENDED") return "ENTITLEMENT_SUSPENDED";
  if (st === "EXPIRED") return "ENTITLEMENT_EXPIRED";
  if (st === "EXHAUSTED") return "EXCEEDS_REMAINING";
  if (now.getTime() < s.validFrom.getTime()) return "NOT_YET_VALID";
  return null;
};
const qtyOk = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

export interface RegisterInput { ref: string; validFrom: Date; validUntil: Date; refillsAuthorised: number; refillIntervalDays: number | null; lines: Array<{ lineNo: number; fillSize: number; authorisedQty: number }> }
/** Builds the first state. A malformed registration is refused (fail closed), never repaired. */
export function register(i: RegisterInput): Decision<{ state: EntitlementState }> {
  if (!i.lines.length || new Set(i.lines.map((l) => l.lineNo)).size !== i.lines.length) return no("LINE_UNKNOWN");
  if (i.lines.some((l) => !qtyOk(l.authorisedQty) || !qtyOk(l.fillSize) || !Number.isSafeInteger(l.lineNo) || l.lineNo < 1 || l.fillSize > l.authorisedQty)) return no("QUANTITY_INVALID");
  if (i.validUntil.getTime() <= i.validFrom.getTime() || !Number.isSafeInteger(i.refillsAuthorised) || i.refillsAuthorised < 0 || (i.refillIntervalDays != null && (!Number.isSafeInteger(i.refillIntervalDays) || i.refillIntervalDays < 1))) return no("QUANTITY_INVALID");
  return { ok: true, state: { ref: i.ref, status: "ACTIVE", version: 1, validFrom: i.validFrom, validUntil: i.validUntil, refillsAuthorised: i.refillsAuthorised, refillIntervalDays: i.refillIntervalDays, lines: i.lines.map((l) => ({ lineNo: l.lineNo, authorisedQty: l.authorisedQty, fillSize: l.fillSize, dispensedQty: 0, reservedQty: 0, lastFillCompletedAt: null })).sort((a, b) => a.lineNo - b.lineNo) } };
}

export interface ReserveInput { lines: Array<{ lineNo: number; quantity: number }>; now: Date; ttlSeconds: number }
/** Reserve entitlement for one pharmacy. Rules: validity, remaining quantity, fill boundary and refill interval. */
export function decideReserve(s: EntitlementState, i: ReserveInput): Decision<{ state: EntitlementState; lines: ReservationLine[]; expiresAt: Date }> {
  if (!i.lines.length || new Set(i.lines.map((l) => l.lineNo)).size !== i.lines.length || i.lines.some((l) => !qtyOk(l.quantity))) return no("QUANTITY_INVALID");
  if (!Number.isSafeInteger(i.ttlSeconds) || i.ttlSeconds < 60 || i.ttlSeconds > 86_400) return no("QUANTITY_INVALID");
  const blocked = gate(s, i.now);
  if (blocked) return no(blocked);
  const byNo = new Map(s.lines.map((l) => [l.lineNo, l]));
  for (const w of i.lines) {
    const l = byNo.get(w.lineNo);
    if (!l) return no("LINE_UNKNOWN");
    if (w.quantity > remainingOf(l)) return no("EXCEEDS_REMAINING");
    if (s.refillIntervalDays != null) {
      const pos = l.dispensedQty + l.reservedQty;
      const room = l.fillSize - (pos % l.fillSize); // units left in the current fill (a full fill when a new one is starting)
      if (w.quantity > room) return no("FILL_BOUNDARY_CROSSED");
      if (pos > 0 && pos % l.fillSize === 0) { // this reservation starts the next fill: the previous one must be dispensed and the interval must have passed
        if (l.reservedQty > 0 || !l.lastFillCompletedAt) return no("REFILL_INTERVAL_NOT_ELAPSED");
        if (i.now.getTime() < l.lastFillCompletedAt.getTime() + s.refillIntervalDays * DAY) return no("REFILL_INTERVAL_NOT_ELAPSED");
      }
    }
  }
  const want = new Map(i.lines.map((l) => [l.lineNo, l.quantity]));
  const lines = s.lines.map((l) => (want.has(l.lineNo) ? { ...l, reservedQty: l.reservedQty + want.get(l.lineNo)! } : l));
  return { ok: true, state: bump(s, lines), lines: i.lines.map((l) => ({ lineNo: l.lineNo, quantity: l.quantity })), expiresAt: new Date(i.now.getTime() + i.ttlSeconds * 1000) };
}

/** An OPEN reservation whose time has run out: it must be expired (stored as EXPIRED, quantity returned) before anything else touches it. */
export const reservationDue = (r: ReservationState, now: Date) => r.status === "OPEN" && now.getTime() >= r.expiresAt.getTime();

function returnReserved(s: EntitlementState, r: ReservationState, committed: Map<number, number>, now: Date, completeFills: boolean): EntitlementState {
  const held = new Map(r.lines.map((l) => [l.lineNo, l.quantity]));
  const lines = s.lines.map((l) => {
    const h = held.get(l.lineNo);
    if (h == null) return l;
    const c = committed.get(l.lineNo) ?? 0;
    const crossed = completeFills && Math.floor((l.dispensedQty + c) / l.fillSize) > Math.floor(l.dispensedQty / l.fillSize);
    return { ...l, reservedQty: l.reservedQty - h, dispensedQty: l.dispensedQty + c, lastFillCompletedAt: crossed ? now : l.lastFillCompletedAt };
  });
  return bump(s, lines);
}

/** Time ran out on an open reservation: nothing dispensed, the quantity goes back to remaining. */
export function applyExpiry(s: EntitlementState, r: ReservationState, now: Date): { state: EntitlementState; reservation: ReservationState } {
  return { state: returnReserved(s, r, new Map(), now, false), reservation: { ...r, status: "EXPIRED" } };
}

export interface CommitInput { lines: Array<{ lineNo: number; quantity: number }>; now: Date }
/** Commit what the pharmacist actually dispensed (0 to the reserved quantity per line). The unused part returns to remaining. */
export function decideCommit(s: EntitlementState, r: ReservationState, i: CommitInput): Decision<{ state: EntitlementState; reservation: ReservationState }> {
  if (r.status !== "OPEN") return no("RESERVATION_NOT_OPEN");
  if (reservationDue(r, i.now)) return no("RESERVATION_EXPIRED");
  const blocked = gate(s, i.now);
  if (blocked && blocked !== "EXCEEDS_REMAINING") return no(blocked); // an exhausted-looking Rx is still committable: its last quantity is held by this reservation
  if (new Set(i.lines.map((l) => l.lineNo)).size !== i.lines.length || i.lines.some((l) => !Number.isSafeInteger(l.quantity) || l.quantity < 0)) return no("QUANTITY_INVALID");
  const held = new Map(r.lines.map((l) => [l.lineNo, l.quantity]));
  const committed = new Map<number, number>();
  for (const l of i.lines) {
    if (!held.has(l.lineNo)) return no("LINE_UNKNOWN");
    if (l.quantity > held.get(l.lineNo)!) return no("COMMIT_EXCEEDS_RESERVED");
    committed.set(l.lineNo, l.quantity);
  }
  return { ok: true, state: returnReserved(s, r, committed, i.now, true), reservation: { ...r, status: "COMMITTED", lines: r.lines.map((l) => ({ ...l, committedQty: committed.get(l.lineNo) ?? 0 })) } };
}

export function decideRelease(s: EntitlementState, r: ReservationState, now: Date): Decision<{ state: EntitlementState; reservation: ReservationState }> {
  if (r.status !== "OPEN") return no("RESERVATION_NOT_OPEN");
  return { ok: true, state: returnReserved(s, r, new Map(), now, false), reservation: { ...r, status: "RELEASED" } };
}

export interface CorrectInput { lineNo: number; deltaDispensedQty: number }
/** After fulfilment a licensed pharmacist may correct the dispensed quantity (error, permitted return). The journal keeps both entries. Allowed in any status. */
export function decideCorrect(s: EntitlementState, i: CorrectInput): Decision<{ state: EntitlementState }> {
  if (!Number.isSafeInteger(i.deltaDispensedQty) || i.deltaDispensedQty === 0) return no("CORRECTION_INVALID");
  const l = s.lines.find((x) => x.lineNo === i.lineNo);
  if (!l) return no("LINE_UNKNOWN");
  const next = l.dispensedQty + i.deltaDispensedQty;
  if (next < 0 || next + l.reservedQty > l.authorisedQty) return no("CORRECTION_INVALID");
  return { ok: true, state: bump(s, s.lines.map((x) => (x.lineNo === i.lineNo ? { ...x, dispensedQty: next } : x))) };
}

/** Issuer-driven status change (revoke, suspend, lift suspension). REVOKED is final; open reservations cannot commit afterwards and must be released by the caller. */
export function decideSetStatus(s: EntitlementState, to: "SUSPENDED" | "REVOKED" | "ACTIVE"): Decision<{ state: EntitlementState }> {
  if (s.status === "REVOKED") return to === "REVOKED" ? { ok: true, state: s } : no("ENTITLEMENT_REVOKED");
  if (s.status === to) return { ok: true, state: s };
  return { ok: true, state: { ...s, status: to, version: s.version + 1 } };
}

/** Stable digest input for idempotency: same key + same canonical payload = replay; same key + other payload = IDEMPOTENCY_KEY_REUSED. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

/** The disclosure the workstation shows wherever dispensing eligibility is stated (spec 21: never claim more than the network can see). English first; the Arabic text is the same statement. */
export const DUPLICATE_DISPENSING_DISCLOSURE = {
  en: "Kiorly checks remaining quantity only across pharmacies connected to the Kiorly network. Dispensing at a pharmacy outside the network cannot be seen or prevented unless a national registry reports it.",
  ar: "تتحقق كيورلي من الكمية المتبقية بين الصيدليات المتصلة بشبكة كيورلي فقط. لا يمكن رؤية الصرف في صيدلية خارج الشبكة ولا منعه ما لم يبلغ عنه سجل وطني.",
} as const;
