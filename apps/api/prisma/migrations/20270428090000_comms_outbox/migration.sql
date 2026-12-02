-- ADR-101 single communication layer, product side (additive): durable outbox of requests to the Kiorex MessagingHub (mirrors @kiorex/engines COMMS_OUTBOX_DDL).
-- Contact data lives in request.recipient only; it is purged when a row is final + 7 days (retention job). Unused until pharmacy.comms_via_hub is ON for an organisation.
CREATE TABLE "CommsOutbox" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "request" JSONB NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "leaseUntil" TIMESTAMP(3) NOT NULL DEFAULT '1970-01-01 00:00:00',
  "communicationId" TEXT,
  "acceptStatus" TEXT,
  "lastError" TEXT,
  "notificationId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CommsOutbox_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CommsOutbox_state_check" CHECK ("state" IN ('PENDING','SENT','FAILED','EXPIRED'))
);
CREATE UNIQUE INDEX "CommsOutbox_orgId_idempotencyKey_key" ON "CommsOutbox"("orgId", "idempotencyKey");
CREATE INDEX "CommsOutbox_due_idx" ON "CommsOutbox"("nextAttemptAt") WHERE "state" = 'PENDING';
CREATE INDEX "CommsOutbox_communicationId_idx" ON "CommsOutbox"("communicationId");
