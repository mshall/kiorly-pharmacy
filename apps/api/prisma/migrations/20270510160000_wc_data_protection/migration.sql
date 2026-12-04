-- S19 data protection: data-subject requests, legal holds, counsel-approved retention rules (vertical world-class wave 2). Additive.
CREATE TABLE "DataRequest" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "patientId" TEXT NOT NULL, "kind" TEXT NOT NULL, "state" TEXT NOT NULL, "receivedAt" TIMESTAMP(3) NOT NULL, "dueOn" DATE NOT NULL, "extended" BOOLEAN NOT NULL DEFAULT false, "identityMethod" TEXT, "outcome" JSONB, "history" JSONB NOT NULL DEFAULT '[]', "createdBy" TEXT NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DataRequest_pkey" PRIMARY KEY ("id"), CONSTRAINT "DataRequest_kind_check" CHECK ("kind" IN ('ACCESS', 'PORTABILITY', 'CORRECTION', 'ERASURE', 'OBJECTION')));
CREATE INDEX "DataRequest_orgId_state_idx" ON "DataRequest"("orgId", "state");
CREATE INDEX "DataRequest_orgId_patientId_idx" ON "DataRequest"("orgId", "patientId");
CREATE TABLE "LegalHold" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "patientId" TEXT, "recordType" TEXT, "reason" TEXT NOT NULL, "placedBy" TEXT NOT NULL, "placedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "releasedAt" TIMESTAMP(3), "releasedBy" TEXT,
  CONSTRAINT "LegalHold_pkey" PRIMARY KEY ("id"));
CREATE INDEX "LegalHold_orgId_releasedAt_idx" ON "LegalHold"("orgId", "releasedAt");
CREATE TABLE "RetentionRule" ("id" TEXT NOT NULL, "orgId" TEXT NOT NULL, "recordType" TEXT NOT NULL, "months" INTEGER, "anchor" TEXT NOT NULL DEFAULT 'LAST_ACTIVITY', "basis" TEXT NOT NULL, "approvedBy" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RetentionRule_pkey" PRIMARY KEY ("id"), CONSTRAINT "RetentionRule_months" CHECK ("months" IS NULL OR "months" > 0), CONSTRAINT "RetentionRule_anchor" CHECK ("anchor" IN ('CREATED', 'LAST_ACTIVITY', 'CLOSED')));
CREATE UNIQUE INDEX "RetentionRule_orgId_recordType_key" ON "RetentionRule"("orgId", "recordType");
