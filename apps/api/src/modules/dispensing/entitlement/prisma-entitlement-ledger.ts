import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "../../../generated/prisma/client";
import {
  applyExpiry, canonicalJson, decideCommit, decideCorrect, decideRelease, decideReserve, decideSetStatus, effectiveStatus, register, remainingOf, reservationDue, totals,
  type EntitlementCode, type EntitlementState, type ReservationLine, type ReservationState,
} from "./entitlement.core";
import type {
  CommitRequest, CommitResult, CorrectRequest, CorrectResult, EntitlementAdmin, EntitlementLedgerPort, EntitlementView, GetResult, RegisterRequest, RegisterResult,
  ReleaseRequest, ReleaseResult, ReserveRequest, ReserveResult,
} from "./entitlement-ledger.port";

type Tx = Prisma.TransactionClient;
const hash = (v: unknown) => createHash("sha256").update(canonicalJson(v)).digest("hex");
const strip = <T extends { idempotencyKey: string }>(r: T) => { const { idempotencyKey: _k, ...rest } = r; return rest; };

export function toView(s: EntitlementState, now: Date): EntitlementView {
  return {
    entitlementRef: s.ref, status: effectiveStatus(s, now), version: s.version, validFrom: s.validFrom.toISOString(), validUntil: s.validUntil.toISOString(), refillsAuthorised: s.refillsAuthorised, refillIntervalDays: s.refillIntervalDays,
    lines: s.lines.map((l) => ({ lineNo: l.lineNo, authorisedQty: l.authorisedQty, dispensedQty: l.dispensedQty, reservedQty: l.reservedQty, remainingQty: remainingOf(l), fillSize: l.fillSize, lastFillCompletedAt: l.lastFillCompletedAt?.toISOString() ?? null })),
    totals: totals(s),
  };
}

/**
 * The durable, strongly consistent ledger for the closed network. Every operation is ONE transaction that locks the entitlement row (`SELECT ... FOR UPDATE`),
 * re-reads the balances under the lock, decides with the pure rules in entitlement.core and writes balances + journal together. N parallel callers for the same
 * remaining quantity are serialised by the lock: exactly one wins. Idempotency: accepted outcomes are journalled under (entitlement, kind, key) with a payload hash;
 * a repeat returns the stored response with replayed=true, the same key with other content is IDEMPOTENCY_KEY_REUSED. Rejections are journalled too (under a unique
 * suffix, so a later retry with the same key can succeed) for suspicious-activity review.
 */
export class PrismaEntitlementLedger implements EntitlementLedgerPort, EntitlementAdmin {
  constructor(private readonly prisma: PrismaClient, private readonly clock: () => Date = () => new Date()) {}

  private async lockByRef(tx: Tx, ref: string): Promise<{ id: string } | null> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "DispensingEntitlement" WHERE ref = ${ref} FOR UPDATE`;
    return rows[0] ?? null;
  }
  private async load(tx: Tx, id: string): Promise<EntitlementState> {
    const e = await tx.dispensingEntitlement.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    return { ref: e.ref, status: e.status as EntitlementState["status"], version: e.version, validFrom: e.validFrom, validUntil: e.validUntil, refillsAuthorised: e.refillsAuthorised, refillIntervalDays: e.refillIntervalDays, lines: e.lines.map((l) => ({ lineNo: l.lineNo, authorisedQty: l.authorisedQty, fillSize: l.fillSize, dispensedQty: l.dispensedQty, reservedQty: l.reservedQty, lastFillCompletedAt: l.lastFillCompletedAt })) };
  }
  private async save(tx: Tx, id: string, s: EntitlementState) {
    for (const l of s.lines) await tx.dispensingEntitlementLine.update({ where: { entitlementId_lineNo: { entitlementId: id, lineNo: l.lineNo } }, data: { dispensedQty: l.dispensedQty, reservedQty: l.reservedQty, lastFillCompletedAt: l.lastFillCompletedAt } });
    await tx.dispensingEntitlement.update({ where: { id }, data: { version: s.version, status: s.status === "EXPIRED" || s.status === "EXHAUSTED" ? "ACTIVE" : s.status } });
  }
  private rsv(r: { id: string; entitlementId: string; pharmacyRef: string; status: string; expiresAt: Date; lines: unknown }, ref: string): ReservationState {
    return { id: r.id, entitlementRef: ref, pharmacyRef: r.pharmacyRef, status: r.status as ReservationState["status"], expiresAt: r.expiresAt, lines: r.lines as ReservationLine[] };
  }
  private async replay<T>(tx: Tx, entitlementId: string, kind: string, key: string, h: string): Promise<{ replay: T } | { reused: true } | null> {
    const j = await tx.entitlementJournal.findUnique({ where: { entitlementId_kind_idempotencyKey: { entitlementId, kind, idempotencyKey: key } } });
    if (!j) return null;
    return j.payloadHash === h ? { replay: { ...(j.result as object), replayed: true } as T } : { reused: true };
  }
  /** The tenant is the org part of pharmacyRef ("<orgId>:<branchId>"); a ref with no separator is not attributable. */
  private tenantOf(ref?: string | null): string | undefined { return ref && ref.includes(":") ? ref.split(":")[0] : undefined; }
  private async journal(tx: Tx, e: { entitlementId: string; kind: string; key: string; hash: string; reservationId?: string; pharmacyRef?: string; actorRef?: string; outcome: string; code?: string; delta: unknown; result: unknown }) {
    const rejected = e.outcome === "REJECTED";
    await tx.entitlementJournal.create({ data: { entitlementId: e.entitlementId, kind: e.kind, idempotencyKey: rejected ? `${e.key}#rejected#${randomUUID()}` : e.key, payloadHash: e.hash, reservationId: e.reservationId, tenantId: this.tenantOf(e.pharmacyRef), pharmacyRef: e.pharmacyRef, actorRef: e.actorRef, outcome: e.outcome, code: e.code, delta: e.delta as Prisma.InputJsonValue, result: e.result as Prisma.InputJsonValue } });
  }
  /** Returns open reservations whose time ran out to the balance (inside the lock), journalled once each. */
  private async sweep(tx: Tx, id: string, s: EntitlementState, now: Date): Promise<EntitlementState> {
    const due = await tx.entitlementReservation.findMany({ where: { entitlementId: id, status: "OPEN", expiresAt: { lte: now } } });
    let cur = s;
    for (const row of due) {
      const r = this.rsv(row, s.ref);
      if (!reservationDue(r, now)) continue;
      const x = applyExpiry(cur, r, now); cur = x.state;
      await tx.entitlementReservation.update({ where: { id: row.id }, data: { status: "EXPIRED", settledAt: now } });
      await tx.entitlementJournal.upsert({ where: { entitlementId_kind_idempotencyKey: { entitlementId: id, kind: "EXPIRE", idempotencyKey: `exp:${row.id}` } }, create: { entitlementId: id, kind: "EXPIRE", idempotencyKey: `exp:${row.id}`, payloadHash: hash({ id: row.id }), reservationId: row.id, pharmacyRef: row.pharmacyRef, outcome: "EXPIRED", delta: { lines: r.lines as unknown as Prisma.InputJsonValue }, result: {} }, update: {} });
    }
    if (cur !== s) await this.save(tx, id, cur);
    return cur;
  }

  async register(req: RegisterRequest): Promise<RegisterResult> {
    const now = this.clock();
    const { validUntil: _vu, ...stable } = strip(req); // the closed-network ledger keys the registration on what the issuer signed; each pharmacy's own validity default must not make two copies of one prescription look different
    const h = hash(stable);
    const parsed = register({ ref: req.entitlementRef, validFrom: new Date(req.validFrom), validUntil: new Date(req.validUntil), refillsAuthorised: req.refillsAuthorised, refillIntervalDays: req.refillIntervalDays ?? null, lines: req.lines });
    if (!parsed.ok || [req.validFrom, req.validUntil].some((d) => Number.isNaN(new Date(d).getTime()))) return { outcome: "REJECTED", replayed: false, code: "QUANTITY_INVALID" };
    const s = parsed.state;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await this.lockByRef(tx, req.entitlementRef);
        if (existing) {
          const e = await tx.dispensingEntitlement.findUniqueOrThrow({ where: { id: existing.id } });
          if (e.registerHash !== h) return { outcome: "REJECTED" as const, replayed: false, code: "ENTITLEMENT_EXISTS_DIFFERENT" as const };
          return { outcome: "REGISTERED" as const, replayed: true, state: toView(await this.load(tx, existing.id), now) };
        }
        const created = await tx.dispensingEntitlement.create({ data: { ref: s.ref, issuerRef: req.issuerRef, country: req.country, status: "ACTIVE", validFrom: s.validFrom, validUntil: s.validUntil, refillsAuthorised: s.refillsAuthorised, refillIntervalDays: s.refillIntervalDays, registerHash: h, lines: { create: s.lines.map((l) => ({ lineNo: l.lineNo, authorisedQty: l.authorisedQty, fillSize: l.fillSize })) } } });
        const view = toView(s, now);
        await this.journal(tx, { entitlementId: created.id, kind: "REGISTER", key: req.idempotencyKey, hash: h, outcome: "REGISTERED", delta: { lines: req.lines }, result: { outcome: "REGISTERED", replayed: false, state: view } });
        return { outcome: "REGISTERED" as const, replayed: false, state: view };
      });
    } catch (e) {
      if ((e as { code?: string }).code === "P2002") return this.register(req); // two first registrations raced: the loser replays the winner's row
      throw e;
    }
  }

  async get(ref: string): Promise<GetResult> {
    const now = this.clock();
    return this.prisma.$transaction(async (tx) => {
      const l = await this.lockByRef(tx, ref);
      if (!l) return { outcome: "REJECTED" as const, code: "NOT_FOUND" as const };
      const s = await this.sweep(tx, l.id, await this.load(tx, l.id), now);
      return { outcome: "FOUND" as const, state: toView(s, now) };
    });
  }

  async reserve(req: ReserveRequest): Promise<ReserveResult> {
    const now = this.clock();
    const h = hash(strip(req));
    return this.prisma.$transaction(async (tx) => {
      const l = await this.lockByRef(tx, req.entitlementRef);
      if (!l) return { outcome: "REJECTED" as const, replayed: false, code: "NOT_FOUND" as const };
      const rp = await this.replay<ReserveResult>(tx, l.id, "RESERVE", req.idempotencyKey, h);
      if (rp) return "replay" in rp ? rp.replay : { outcome: "REJECTED" as const, replayed: false, code: "IDEMPOTENCY_KEY_REUSED" as const };
      const s = await this.sweep(tx, l.id, await this.load(tx, l.id), now);
      const d = decideReserve(s, { lines: req.lines, now, ttlSeconds: req.ttlSeconds });
      if (!d.ok) {
        const result = { outcome: "REJECTED" as const, replayed: false, code: d.code, state: toView(s, now) };
        await this.journal(tx, { entitlementId: l.id, kind: "RESERVE", key: req.idempotencyKey, hash: h, pharmacyRef: req.pharmacyRef, actorRef: req.pharmacistRef, outcome: "REJECTED", code: d.code, delta: { lines: req.lines }, result });
        return result;
      }
      const row = await tx.entitlementReservation.create({ data: { entitlementId: l.id, tenantId: this.tenantOf(req.pharmacyRef), pharmacyRef: req.pharmacyRef, pharmacistRef: req.pharmacistRef, expiresAt: d.expiresAt, lines: d.lines as unknown as Prisma.InputJsonValue } });
      await this.save(tx, l.id, d.state);
      const result = { outcome: "RESERVED" as const, replayed: false, reservationId: row.id, expiresAt: d.expiresAt.toISOString(), state: toView(d.state, now) };
      await this.journal(tx, { entitlementId: l.id, kind: "RESERVE", key: req.idempotencyKey, hash: h, reservationId: row.id, pharmacyRef: req.pharmacyRef, actorRef: req.pharmacistRef, outcome: "RESERVED", delta: { lines: d.lines }, result });
      return result;
    });
  }

  /** Commit and release start from a reservation id: find its entitlement, lock that row, then re-read the reservation under the lock. */
  private async withReservation<R>(reservationId: string, kind: "COMMIT" | "RELEASE", key: string, h: string, run: (tx: Tx, e: { id: string }, s: EntitlementState, r: ReservationState, now: Date) => Promise<R>): Promise<R | { outcome: "REJECTED"; replayed: boolean; code: EntitlementCode; state?: EntitlementView }> {
    const now = this.clock();
    return this.prisma.$transaction(async (tx) => {
      const probe = await tx.entitlementReservation.findUnique({ where: { id: reservationId }, select: { entitlementId: true } });
      if (!probe) return { outcome: "REJECTED" as const, replayed: false, code: "RESERVATION_NOT_FOUND" as const };
      const ent = await tx.dispensingEntitlement.findUniqueOrThrow({ where: { id: probe.entitlementId }, select: { ref: true } });
      const l = await this.lockByRef(tx, ent.ref);
      const rp = await this.replay<R>(tx, l!.id, kind, key, h);
      if (rp) return "replay" in rp ? rp.replay : { outcome: "REJECTED" as const, replayed: false, code: "IDEMPOTENCY_KEY_REUSED" as const };
      let s = await this.load(tx, l!.id);
      const row = await tx.entitlementReservation.findUniqueOrThrow({ where: { id: reservationId } });
      const r0 = this.rsv(row, s.ref);
      if (reservationDue(r0, now)) { // time ran out: persist the expiry, then say so
        s = await this.sweep(tx, l!.id, s, now);
        return { outcome: "REJECTED" as const, replayed: false, code: "RESERVATION_EXPIRED" as const, state: toView(s, now) };
      }
      return run(tx, l!, s, r0, now);
    });
  }

  async commit(req: CommitRequest): Promise<CommitResult> {
    const h = hash(strip(req));
    return this.withReservation<CommitResult>(req.reservationId, "COMMIT", req.idempotencyKey, h, async (tx, e, s, r, now) => {
      const d = decideCommit(s, r, { lines: req.lines, now });
      if (!d.ok) {
        const result = { outcome: "REJECTED" as const, replayed: false, code: d.code, state: toView(s, now) };
        await this.journal(tx, { entitlementId: e.id, kind: "COMMIT", key: req.idempotencyKey, hash: h, reservationId: r.id, pharmacyRef: r.pharmacyRef, outcome: "REJECTED", code: d.code, delta: { lines: req.lines }, result });
        return result;
      }
      await tx.entitlementReservation.update({ where: { id: r.id }, data: { status: "COMMITTED", settledAt: now, dispensingRef: req.dispensingRef, lines: d.reservation.lines as unknown as Prisma.InputJsonValue } });
      await this.save(tx, e.id, d.state);
      const result = { outcome: "COMMITTED" as const, replayed: false, state: toView(d.state, now) };
      await this.journal(tx, { entitlementId: e.id, kind: "COMMIT", key: req.idempotencyKey, hash: h, reservationId: r.id, pharmacyRef: r.pharmacyRef, outcome: "COMMITTED", delta: { dispensingRef: req.dispensingRef, lines: req.lines }, result });
      return result;
    }) as Promise<CommitResult>;
  }

  async release(req: ReleaseRequest): Promise<ReleaseResult> {
    const h = hash(strip(req));
    return this.withReservation<ReleaseResult>(req.reservationId, "RELEASE", req.idempotencyKey, h, async (tx, e, s, r, now) => {
      const d = decideRelease(s, r, now);
      if (!d.ok) {
        const result = { outcome: "REJECTED" as const, replayed: false, code: d.code, state: toView(s, now) };
        await this.journal(tx, { entitlementId: e.id, kind: "RELEASE", key: req.idempotencyKey, hash: h, reservationId: r.id, pharmacyRef: r.pharmacyRef, outcome: "REJECTED", code: d.code, delta: {}, result });
        return result;
      }
      await tx.entitlementReservation.update({ where: { id: r.id }, data: { status: "RELEASED", settledAt: now } });
      await this.save(tx, e.id, d.state);
      const result = { outcome: "RELEASED" as const, replayed: false, state: toView(d.state, now) };
      await this.journal(tx, { entitlementId: e.id, kind: "RELEASE", key: req.idempotencyKey, hash: h, reservationId: r.id, pharmacyRef: r.pharmacyRef, outcome: "RELEASED", delta: { reasonCode: req.reasonCode, lines: r.lines }, result });
      return result;
    }) as Promise<ReleaseResult>;
  }

  async correct(req: CorrectRequest): Promise<CorrectResult> {
    const now = this.clock();
    const h = hash(strip(req));
    return this.prisma.$transaction(async (tx) => {
      const l = await this.lockByRef(tx, req.entitlementRef);
      if (!l) return { outcome: "REJECTED" as const, replayed: false, code: "NOT_FOUND" as const };
      const rp = await this.replay<CorrectResult>(tx, l.id, "CORRECT", req.idempotencyKey, h);
      if (rp) return "replay" in rp ? rp.replay : { outcome: "REJECTED" as const, replayed: false, code: "IDEMPOTENCY_KEY_REUSED" as const };
      const s = await this.sweep(tx, l.id, await this.load(tx, l.id), now);
      const d = !req.approvedByRef?.trim() ? ({ ok: false, code: "CORRECTION_INVALID" } as const) : decideCorrect(s, { lineNo: req.lineNo, deltaDispensedQty: req.deltaDispensedQty });
      if (!d.ok) {
        const result = { outcome: "REJECTED" as const, replayed: false, code: d.code, state: toView(s, now) };
        await this.journal(tx, { entitlementId: l.id, kind: "CORRECT", key: req.idempotencyKey, hash: h, actorRef: req.approvedByRef, outcome: "REJECTED", code: d.code, delta: { lineNo: req.lineNo, delta: req.deltaDispensedQty }, result });
        return result;
      }
      await this.save(tx, l.id, d.state);
      const result = { outcome: "CORRECTED" as const, replayed: false, state: toView(d.state, now) };
      await this.journal(tx, { entitlementId: l.id, kind: "CORRECT", key: req.idempotencyKey, hash: h, actorRef: req.approvedByRef, outcome: "CORRECTED", delta: { dispensingRef: req.dispensingRef, lineNo: req.lineNo, delta: req.deltaDispensedQty, reasonCode: req.reasonCode }, result });
      return result;
    });
  }

  async setStatus(ref: string, to: "SUSPENDED" | "REVOKED" | "ACTIVE", key: string) {
    const now = this.clock();
    return this.prisma.$transaction(async (tx) => {
      const l = await this.lockByRef(tx, ref);
      if (!l) return { outcome: "REJECTED" as const, code: "NOT_FOUND" as const };
      const s = await this.sweep(tx, l.id, await this.load(tx, l.id), now);
      const d = decideSetStatus(s, to);
      if (!d.ok) return { outcome: "REJECTED" as const, code: d.code };
      if (d.state !== s) {
        await this.save(tx, l.id, d.state);
        await tx.entitlementJournal.upsert({ where: { entitlementId_kind_idempotencyKey: { entitlementId: l.id, kind: "SET_STATUS", idempotencyKey: key } }, create: { entitlementId: l.id, kind: "SET_STATUS", idempotencyKey: key, payloadHash: hash({ to }), outcome: to, delta: { to }, result: {} }, update: {} });
      }
      return { outcome: "UPDATED" as const, state: toView(d.state, now) };
    });
  }

  async expireDue(now: Date = this.clock()) {
    const due = await this.prisma.entitlementReservation.findMany({ where: { status: "OPEN", expiresAt: { lte: now } }, select: { entitlementId: true }, distinct: ["entitlementId"] });
    let expired = 0;
    for (const { entitlementId } of due) {
      await this.prisma.$transaction(async (tx) => {
        const e = await tx.dispensingEntitlement.findUniqueOrThrow({ where: { id: entitlementId }, select: { ref: true } });
        const l = await this.lockByRef(tx, e.ref);
        const before = await tx.entitlementReservation.count({ where: { entitlementId, status: "OPEN", expiresAt: { lte: now } } });
        await this.sweep(tx, l!.id, await this.load(tx, l!.id), now);
        expired += before;
      });
    }
    return { expired };
  }
}
