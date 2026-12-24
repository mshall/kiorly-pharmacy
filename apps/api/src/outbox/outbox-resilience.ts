/**
 * F-03 follow-up (V20.2 section 12): long-outage resilience for the Pharmacy outbox. Pure helpers plus a small in-process breaker; no I/O.
 * Same behaviour as the Clinic, Lab and Dental outboxes (kiorly-clinic PR 524, kiorly-lab PR 58, kiorly-dental PR 67), adapted to this table and to the shared engine's store port.
 *
 * Before: a row was FAILED (dead letter) after 8 failed attempts (backoff 2^n seconds capped at 10 minutes), i.e. about 4 minutes of Kiorly outage.
 * Now: a retryable failure keeps the row PENDING until it is older than a wall-clock horizon (default 72 h, from `horizonStartedAt` when an operator replayed it,
 * else from `occurredAt`). After 8 fast attempts the row is "parked": still PENDING, slower jittered cadence. Only a permanent refusal (4xx other than 408/429) or
 * the horizon makes it FAILED. Rows of one aggregate are delivered oldest first.
 *
 * Environment (all optional, bounded):
 *   OUTBOX_DEAD_AFTER_MS        horizon before FAILED, default 72 h, clamped to 5 min .. 30 days
 *   OUTBOX_PARKED_RETRY_MS      parked-phase base cadence, default 600 s
 *   OUTBOX_BREAKER_THRESHOLD    consecutive retryable failures per organisation before the breaker opens, default 5
 *   OUTBOX_BREAKER_COOLDOWN_MS  how long the breaker stays open before ONE probe is allowed, default 30 s
 */
export const OUTBOX_FAST_ATTEMPTS = 8; // the historical attempt budget: now only the point where a row becomes "parked"
export const OUTBOX_DEFAULT_DEAD_AFTER_MS = 72 * 60 * 60 * 1000;

export type OutboxResilienceConfig = { deadAfterMs: number; parkedRetryMs: number; breakerThreshold: number; breakerCooldownMs: number };

const num = (v: string | undefined, d: number, min: number, max: number): number => {
  const n = Number(v);
  return Number.isFinite(n) && v?.trim() ? Math.min(max, Math.max(min, Math.floor(n))) : d;
};

export function outboxResilienceConfig(env: NodeJS.ProcessEnv = process.env): OutboxResilienceConfig {
  return {
    deadAfterMs: num(env.OUTBOX_DEAD_AFTER_MS, OUTBOX_DEFAULT_DEAD_AFTER_MS, 5 * 60_000, 30 * 24 * 3_600_000),
    parkedRetryMs: num(env.OUTBOX_PARKED_RETRY_MS, 600_000, 1_000, 3_600_000),
    breakerThreshold: num(env.OUTBOX_BREAKER_THRESHOLD, 5, 1, 1000),
    breakerCooldownMs: num(env.OUTBOX_BREAKER_COOLDOWN_MS, 30_000, 100, 3_600_000),
  };
}

/** Equal jitter: half fixed, half random, so a herd of rows spreads over [base/2, base]. Fast phase keeps the historical 2^n seconds (cap 10 minutes). */
export function outboxRetryDelayMs(attempts: number, cfg: OutboxResilienceConfig, random: () => number = Math.random): number {
  const base = attempts >= OUTBOX_FAST_ATTEMPTS ? cfg.parkedRetryMs : Math.min(2 ** Math.max(0, attempts), 600) * 1000;
  return Math.floor(base / 2 + random() * (base / 2));
}

export const outboxIsParked = (attempts: number): boolean => attempts >= OUTBOX_FAST_ATTEMPTS;

/** The horizon runs from the replay anchor when an operator replayed a FAILED row, else from the moment the event happened. */
export function outboxPastHorizon(row: { occurredAt: Date; horizonStartedAt?: Date | null }, nowMs: number, cfg: OutboxResilienceConfig): boolean {
  return nowMs - (row.horizonStartedAt ?? row.occurredAt).getTime() >= cfg.deadAfterMs;
}

/** A refusal retrying cannot fix: the receiver answered 4xx other than 408 (timeout) and 429 (rate limit). Same rule as the vertical framework's PermanentDeliveryError. */
export class OutboxPermanentRefusal extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "OutboxPermanentRefusal"; }
}
export const isPermanentStatus = (status: number): boolean => status >= 400 && status < 500 && status !== 408 && status !== 429;

/** Breaker key: the receiver configuration is per organisation, so one organisation's bad callback never stops another's events. */
export const outboxBreakerKey = (r: { orgId: string; target: string }): string => `${r.orgId}|${r.target}`;

/** Open after N consecutive failures; after the cooldown ONE probe is let through (half-open); a success closes it. */
export class OutboxBreaker {
  private readonly state = new Map<string, { fails: number; openUntil: number; probing: boolean }>();
  constructor(private readonly cfg: () => OutboxResilienceConfig = () => outboxResilienceConfig()) {}

  allow(key: string, nowMs: number): boolean {
    const s = this.state.get(key);
    if (!s || s.fails < this.cfg().breakerThreshold) return true;
    if (nowMs < s.openUntil || s.probing) return false;
    s.probing = true;
    return true;
  }
  /** an allowed delivery ended without an outcome (lost the claim, permanent refusal): let the next one probe */
  release(key: string): void {
    const s = this.state.get(key);
    if (s) s.probing = false;
  }
  success(key: string): void { this.state.delete(key); }
  /** true only when this failure moved the breaker from closed to open (a failed probe re-opens silently) */
  failure(key: string, nowMs: number): boolean {
    const c = this.cfg();
    const s = this.state.get(key) ?? { fails: 0, openUntil: 0, probing: false };
    s.fails += 1;
    s.probing = false;
    if (s.fails >= c.breakerThreshold) s.openUntil = nowMs + c.breakerCooldownMs;
    this.state.set(key, s);
    return s.fails === c.breakerThreshold;
  }
  openKeys(): string[] { return [...this.state.entries()].filter(([, s]) => s.fails >= this.cfg().breakerThreshold).map(([k]) => k); }
  reset(): void { this.state.clear(); }
}
