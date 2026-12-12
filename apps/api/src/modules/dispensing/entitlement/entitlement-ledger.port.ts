/**
 * The entitlement ledger as the Pharmacy sees it. Same shapes as contracts 1.86.0 `kiorly-entitlement-ledger.v1.openapi.json`.
 * Two implementations: `PrismaEntitlementLedger` (closed network, durable, FOR UPDATE) and `RemoteEntitlementLedger` (signed REST to the Platform verification gateway).
 * `UNAVAILABLE` is produced by the client only and always means: do not dispense digitally.
 */
import type { EntitlementCode, EntitlementStatus } from "./entitlement.core";

export interface LineView { lineNo: number; authorisedQty: number; dispensedQty: number; reservedQty: number; remainingQty: number; fillSize: number; lastFillCompletedAt: string | null }
export interface EntitlementView {
  entitlementRef: string; status: EntitlementStatus; version: number; validFrom: string; validUntil: string; refillsAuthorised: number; refillIntervalDays: number | null;
  lines: LineView[]; totals: { authorisedQty: number; dispensedQty: number; reservedQty: number; remainingQty: number };
}
export interface RegisterRequest { entitlementRef: string; idempotencyKey: string; issuerRef: string; country: string; validFrom: string; validUntil: string; refillsAuthorised: number; refillIntervalDays?: number | null; lines: Array<{ lineNo: number; fillSize: number; authorisedQty: number }> }
export interface ReserveRequest { entitlementRef: string; idempotencyKey: string; pharmacyRef: string; pharmacistRef?: string; ttlSeconds: number; lines: Array<{ lineNo: number; quantity: number }> }
export interface CommitRequest { reservationId: string; idempotencyKey: string; dispensingRef: string; lines: Array<{ lineNo: number; quantity: number }> }
export interface ReleaseRequest { reservationId: string; idempotencyKey: string; reasonCode: "PHARMACIST_CANCELLED" | "PAYMENT_FAILED" | "PATIENT_DECLINED" | "OUT_OF_STOCK" | "CLARIFICATION_REQUESTED" | "OTHER" }
export interface CorrectRequest { entitlementRef: string; idempotencyKey: string; dispensingRef: string; lineNo: number; deltaDispensedQty: number; reasonCode: "DISPENSING_ERROR" | "RETURN_PERMITTED" | "WRONG_QUANTITY" | "OTHER"; approvedByRef: string }

export type RegisterResult = { outcome: "REGISTERED"; replayed: boolean; state: EntitlementView } | { outcome: "REJECTED"; replayed: boolean; code: EntitlementCode } | { outcome: "UNAVAILABLE" };
export type ReserveResult = { outcome: "RESERVED"; replayed: boolean; reservationId: string; expiresAt: string; state: EntitlementView } | { outcome: "REJECTED"; replayed: boolean; code: EntitlementCode; state?: EntitlementView } | { outcome: "UNAVAILABLE" };
export type CommitResult = { outcome: "COMMITTED"; replayed: boolean; state: EntitlementView } | { outcome: "REJECTED"; replayed: boolean; code: EntitlementCode; state?: EntitlementView } | { outcome: "UNAVAILABLE" };
export type ReleaseResult = { outcome: "RELEASED"; replayed: boolean; state: EntitlementView } | { outcome: "REJECTED"; replayed: boolean; code: EntitlementCode; state?: EntitlementView } | { outcome: "UNAVAILABLE" };
export type CorrectResult = { outcome: "CORRECTED"; replayed: boolean; state: EntitlementView } | { outcome: "REJECTED"; replayed: boolean; code: EntitlementCode; state?: EntitlementView } | { outcome: "UNAVAILABLE" };
export type GetResult = { outcome: "FOUND"; state: EntitlementView } | { outcome: "REJECTED"; code: "NOT_FOUND" } | { outcome: "UNAVAILABLE" };

export interface EntitlementLedgerPort {
  register(r: RegisterRequest): Promise<RegisterResult>;
  get(entitlementRef: string): Promise<GetResult>;
  reserve(r: ReserveRequest): Promise<ReserveResult>;
  commit(r: CommitRequest): Promise<CommitResult>;
  release(r: ReleaseRequest): Promise<ReleaseResult>;
  correct(r: CorrectRequest): Promise<CorrectResult>;
}
/** Issuer-side operations the Pharmacy ledger also supports (revoke from a signed PrescriptionCancelled / Revoked event, reservation expiry sweep). Not part of the pharmacy-facing contract. */
export interface EntitlementAdmin {
  setStatus(entitlementRef: string, to: "SUSPENDED" | "REVOKED" | "ACTIVE", idempotencyKey: string): Promise<{ outcome: "UPDATED"; state: EntitlementView } | { outcome: "REJECTED"; code: EntitlementCode }>;
  expireDue(now?: Date): Promise<{ expired: number }>;
}
export const ENTITLEMENT_LEDGER = Symbol("ENTITLEMENT_LEDGER");
