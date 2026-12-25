/**
 * D-FIN-PERIOD-CLOSE-1 U7 (Pharmacy): adapter over the period tables (merged migration 20271442000200).
 * Every rule lives in @kiorly/engines accountingPeriod; this module only maps rows and calls the engine.
 */
import { accountingPeriodGuard, auditChain } from '@kiorly/engines';

export interface AccountingPeriodRowLike {
  id: string; kind: string; state: string; localStart: Date | string; localEnd: Date | string;
}
const localDate = (v: Date | string): string => (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10));

export function toPeriodRef(row: AccountingPeriodRowLike): accountingPeriodGuard.PeriodRef {
  return {
    id: row.id,
    kind: row.kind as accountingPeriodGuard.PeriodRef['kind'],
    state: row.state as accountingPeriodGuard.PeriodRef['state'],
    localStart: localDate(row.localStart),
    localEnd: localDate(row.localEnd),
  };
}

export function decidePostingAt(input: accountingPeriodGuard.PostInput): accountingPeriodGuard.PostDecision {
  return accountingPeriodGuard.decidePost(input);
}

export function postingAllowed(decision: accountingPeriodGuard.PostDecision): boolean {
  return decision.allow;
}

/** PeriodTransition row as the engine audit-chain sees it (one hash-chained row per decision/refusal). */
export interface PeriodTransitionChainRowLike {
  id: string; orgId: string; actorId: string | null; action: string; entityType: string; entityId: string; meta: unknown; at: Date;
}
export const PERIOD_TRANSITION_GENESIS = auditChain.GENESIS;
export function toChainRow(t: PeriodTransitionChainRowLike): auditChain.ChainRow {
  return { id: t.id, orgId: t.orgId, actorId: t.actorId, action: t.action, entityType: t.entityType, entityId: t.entityId, meta: t.meta, at: t.at };
}
/** Next hash of the PeriodTransition chain: chainStep(previous hash, row); the first row uses GENESIS. */
export function nextTransitionHash(prevHash: string, t: PeriodTransitionChainRowLike): string {
  return auditChain.chainStep(prevHash, toChainRow(t));
}
