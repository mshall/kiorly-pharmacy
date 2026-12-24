-- F-03 follow-up (V20.2 section 12): the outbox keeps a failing row for a wall-clock horizon (default 72 h, from occurredAt) instead of 8 attempts (about 4 minutes). Additive only.
-- horizonStartedAt is set by the audited operator replay, so a replayed dead letter gets a fresh horizon instead of failing again on its first failure.
ALTER TABLE "OutboxEvent" ADD COLUMN "horizonStartedAt" TIMESTAMP(3);
