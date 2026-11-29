-- eRx P3-1 (contracts 1.16.0): the issuing Clinic can cancel or replace a prescription after it reached the pharmacy. Additive.
ALTER TYPE "RxStatus" ADD VALUE IF NOT EXISTS 'SUPERSEDED';

ALTER TABLE "Prescription" ADD COLUMN "erxState" TEXT;
ALTER TABLE "Prescription" ADD COLUMN "erxStateAt" TIMESTAMP(3);
ALTER TABLE "Prescription" ADD COLUMN "erxStateEventId" TEXT;
ALTER TABLE "Prescription" ADD COLUMN "erxReasonCode" TEXT;
ALTER TABLE "Prescription" ADD COLUMN "supersededByRef" TEXT;
ALTER TABLE "Prescription" ADD COLUMN "needsReview" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Prescription" ADD COLUMN "reviewReason" TEXT;
CREATE INDEX "Prescription_orgId_sourceRxRef_idx" ON "Prescription"("orgId", "sourceRxRef");

-- One row per lifecycle event received (duplicate protection by eventId, audit, and the memory that lets a PrescriptionIssued that arrives AFTER its own cancellation be born cancelled).
CREATE TABLE "ErxLifecycleEvent" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "sourceRxRef" TEXT NOT NULL,
  "supersededByRef" TEXT,
  "reasonCode" TEXT,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "matched" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "ErxLifecycleEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ErxLifecycleEvent_orgId_eventId_key" ON "ErxLifecycleEvent"("orgId", "eventId");
CREATE INDEX "ErxLifecycleEvent_orgId_sourceRxRef_idx" ON "ErxLifecycleEvent"("orgId", "sourceRxRef");
