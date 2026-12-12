import { Inject, Injectable, Logger } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../../../prisma/prisma.service";
import { DomainError } from "../../../common/errors";
import { wp5Flags } from "../../../common/erx-policy.core";
import type { EntitlementLedgerPort, EntitlementView } from "./entitlement-ledger.port";
import { PrismaEntitlementLedger } from "./prisma-entitlement-ledger";
import { RemoteEntitlementLedger } from "./remote-entitlement-ledger";
import { DisabledNationalDuplicateCheck, safeDuplicateCheck, type DuplicateCheckResult, type NationalDuplicateCheck } from "./national-duplicate-check.port";

export interface RxForEntitlement {
  id: string; source: string; sourceRxRef: string | null; issuedAt: Date | null; validUntil: Date | null; refillsAllowed: number; refillIntervalDays: number | null;
  lines: Array<{ id: string; lineNo: number | null; quantity: number; refills: number | null }>;
}
export interface Committed { ref: string; reservationId: string; dispensingId: string; lines: Array<{ lineNo: number; quantity: number }> }

/** One place that turns ledger answers into dispensing decisions. Fail closed everywhere: no answer = no digital dispensing. Everything here is a no-op while ERX_ENTITLEMENT_LEDGER is off. */
@Injectable()
export class EntitlementGate {
  private readonly log = new Logger("EntitlementGate");
  private registry: NationalDuplicateCheck = new DisabledNationalDuplicateCheck();
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  enabled() { return wp5Flags().entitlement; }
  appliesTo(rx: { source: string } | null | undefined): boolean { return this.enabled() && rx?.source === "KIORLY_E_RX"; }
  /** Closed-network local ledger by default; the signed REST ledger when ERX_LEDGER_URL is set (the Platform hosts the issuer-of-record ledger). */
  ledger(): EntitlementLedgerPort {
    const url = process.env.ERX_LEDGER_URL?.trim(), secret = process.env.ERX_LEDGER_SECRET, clientKey = process.env.ERX_LEDGER_CLIENT_KEY;
    if (url) return secret && clientKey ? new RemoteEntitlementLedger({ baseUrl: url, secret, clientKey }) : { register: unavailable, get: unavailable, reserve: unavailable, commit: unavailable, release: unavailable, correct: unavailable } as unknown as EntitlementLedgerPort;
    return new PrismaEntitlementLedger(this.prisma);
  }
  setRegistry(r: NationalDuplicateCheck) { this.registry = r; }
  duplicateCheck(ref: string, country: string): Promise<DuplicateCheckResult> { return safeDuplicateCheck(this.registry, ref, country); }

  private static reject(code: string): never { throw new DomainError(code.startsWith("ENTITLEMENT_") ? code : `ENTITLEMENT_${code}`, `The prescription's dispensing entitlement refused this: ${code}`, 409, { code }); }
  private static unavailable(): never { throw new DomainError("ENTITLEMENT_UNAVAILABLE", "Kiorly cannot confirm how much of this prescription may still be dispensed right now, so digital dispensing is blocked. Try again, or use the pharmacy's approved alternative workflow", 503); }

  /** Reserves entitlement for the bound lines. Returns null when the gate does not apply. Throws a DomainError when the answer is no or unknown. */
  async reserve(rx: RxForEntitlement, country: string, who: { pharmacyRef: string; pharmacistRef: string }, wanted: Array<{ lineId: string; quantity: number }>): Promise<{ reservationId: string; expiresAt: string; state: EntitlementView } | null> {
    if (!this.appliesTo(rx)) return null;
    if (!rx.sourceRxRef || !rx.issuedAt || !rx.validUntil || rx.lines.some((l) => l.lineNo == null)) return EntitlementGate.reject("LEGACY_PRESCRIPTION");
    const ledger = this.ledger();
    if (!process.env.ERX_LEDGER_URL?.trim()) { // closed-network local ledger: the pharmacy registers the entitlement from the intake (idempotent)
      const reg = await ledger.register({ entitlementRef: rx.sourceRxRef, idempotencyKey: `reg:${rx.sourceRxRef}`, issuerRef: rx.sourceRxRef, country, validFrom: rx.issuedAt.toISOString(), validUntil: rx.validUntil.toISOString(), refillsAuthorised: rx.refillsAllowed, refillIntervalDays: rx.refillIntervalDays, lines: rx.lines.map((l) => ({ lineNo: l.lineNo!, fillSize: l.quantity, authorisedQty: l.quantity * (1 + (l.refills ?? rx.refillsAllowed ?? 0)) })) });
      if (reg.outcome === "UNAVAILABLE") return EntitlementGate.unavailable();
      if (reg.outcome === "REJECTED") return EntitlementGate.reject(reg.code);
    }
    const per = new Map<number, number>();
    for (const w of wanted) { const l = rx.lines.find((x) => x.id === w.lineId); if (!l) return EntitlementGate.reject("LINE_UNKNOWN"); per.set(l.lineNo!, (per.get(l.lineNo!) ?? 0) + w.quantity); }
    const r = await ledger.reserve({ entitlementRef: rx.sourceRxRef, idempotencyKey: `rsv:${randomUUID()}`, pharmacyRef: who.pharmacyRef, pharmacistRef: who.pharmacistRef, ttlSeconds: 4 * 3600, lines: [...per].map(([lineNo, quantity]) => ({ lineNo, quantity })) });
    if (r.outcome === "UNAVAILABLE") return EntitlementGate.unavailable();
    if (r.outcome === "REJECTED") return EntitlementGate.reject(r.code);
    return { reservationId: r.reservationId, expiresAt: r.expiresAt, state: r.state };
  }

  async release(reservationId: string, reason: "PHARMACIST_CANCELLED" | "PAYMENT_FAILED" | "OTHER" = "PHARMACIST_CANCELLED") {
    try { const r = await this.ledger().release({ reservationId, idempotencyKey: `rel:${reservationId}`, reasonCode: reason }); if (r.outcome === "UNAVAILABLE") this.log.warn(`release ${reservationId}: ledger unavailable, the reservation will expire`); } catch (e) { this.log.warn(`release ${reservationId}: ${(e as Error).message}`); }
  }

  /** Commits what is about to be dispensed. Called BEFORE any money is taken or stock leaves: if the ledger says no or cannot be reached, nothing else happens. */
  async commit(d: { id: string; entitlementReservationId: string | null; prescription: { sourceRxRef: string | null } | null; lines: Array<{ prescriptionLineId: string | null; quantity: number }> }): Promise<Committed | null> {
    if (!this.enabled() || !d.entitlementReservationId || !d.prescription?.sourceRxRef) return null;
    const ids = d.lines.map((l) => l.prescriptionLineId).filter((x): x is string => !!x);
    const rows = ids.length ? await this.prisma.prescriptionLine.findMany({ where: { id: { in: ids } }, select: { id: true, lineNo: true } }) : [];
    const per = new Map<number, number>();
    for (const l of d.lines) { const pl = rows.find((x) => x.id === l.prescriptionLineId); if (pl?.lineNo != null) per.set(pl.lineNo, (per.get(pl.lineNo) ?? 0) + l.quantity); }
    const lines = [...per].map(([lineNo, quantity]) => ({ lineNo, quantity }));
    const r = await this.ledger().commit({ reservationId: d.entitlementReservationId, idempotencyKey: `com:${d.id}`, dispensingRef: d.id, lines });
    if (r.outcome === "UNAVAILABLE") return EntitlementGate.unavailable();
    if (r.outcome === "REJECTED") return EntitlementGate.reject(r.code);
    return { ref: d.prescription.sourceRxRef, reservationId: d.entitlementReservationId, dispensingId: d.id, lines };
  }

  /** The commit happened but the dispensing did not complete (payment refused, stock moved, ...): put the quantity back, approved by the pharmacist who signed off. */
  async compensate(c: Committed, approvedByRef: string) {
    for (const l of c.lines) {
      const r = await this.ledger().correct({ entitlementRef: c.ref, idempotencyKey: `cmp:${c.dispensingId}:${l.lineNo}`, dispensingRef: c.dispensingId, lineNo: l.lineNo, deltaDispensedQty: -l.quantity, reasonCode: "DISPENSING_ERROR", approvedByRef });
      if (r.outcome !== "CORRECTED") this.log.error(`compensation for dispensing ${c.dispensingId} line ${l.lineNo} not applied (${r.outcome}); reconcile by hand`);
    }
  }
}
const unavailable = async () => ({ outcome: "UNAVAILABLE" as const });
